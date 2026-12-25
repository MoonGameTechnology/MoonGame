import { isPrivateMatch } from '@void/protocol';
/**
 * Speeding up a queue for Sovereigns ◆ (TEC-3.1, `docs/time-economy-roadmap.md`): the host
 * route `POST /matches/:id/speedup`.
 *
 * The core action `queue.speedup` is host-only (TEC-3): ◆ live on the account, outside the
 * match, so no client can send it. This route is the one way in. For the session's account
 * and its seat in the match it
 *
 * 1. prices the order with the core's own `speedupPrice` on the room's live context;
 * 2. debits that price under the request's receipt (`MatchSovereignLedger.spend`);
 * 3. submits `queue.speedup` carrying the price — the core re-checks it on its own world;
 * 4. records the room's verdict (`settle`): accepted keeps the ◆, refused returns them.
 *
 * A retry with the same `requestId` never debits twice: a settled request replays its
 * outcome; an unsettled one resumes at step 3 with the amount already taken, and the room's
 * receipt for the order's id says whether it was applied. When the room's answer is unknown
 * (its write failed, an unexpected throw) nothing is settled and the client gets
 * `E_UNAVAILABLE` (503): repeating the same request resolves it.
 *
 * The same path sells resources for ◆ (`POST /matches/:id/resources`, TEC-4): the core action
 * `resources.buy`, the same budget K, price and ledger.
 *
 * Requests of one account run one at a time in this process. Two speed-ups priced off the
 * same world would leave the second one's price stale, and two copies of one request racing
 * to settle could record a refusal for an order the room applied.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  hasTimeValue,
  hoursToMs,
  resourceForHours,
  resourceCardHours,
  speedupLeftHours,
  speedupPrice,
  type Action,
  type Context,
  type GameState,
  type QueueRef,
} from '@void/shared-core';
import { CONSUMABLE_CARDS_ENABLED, MATCH_PURCHASES_ENABLED, MAX_QUEUE_SPEEDUP_HOURS, type MatchRulesCatalog } from '@void/protocol';
import type { Identity } from './matchApi';
import { metaEconomyFingerprint } from './metaEconomy';
import type { MatchQuote, MatchReplay, MatchSovereignLedger } from './matchSovereigns';
import { slidingWindowIpLimiter } from './rateLimit';

/** What the route needs from a match room (`MatchRoom` satisfies it). */
export interface SpeedupRoom {
  readonly rulesCatalog?: Pick<MatchRulesCatalog, 'view'>;
  readonly state: GameState;
  liveContext(): Context;
  submitServerAction(playerId: string, action: Action): Promise<{ ok: boolean; code?: string }>;
}

/** The host's rooms (`RoomRegistry` satisfies it): a hibernated match wakes for the order. */
export interface SpeedupRooms {
  get(matchId: string): SpeedupRoom | undefined;
  resolve?(matchId: string): Promise<SpeedupRoom | undefined>;
  release?(matchId: string): void;
}

export interface MatchSpeedupApiDeps {
  purchasesEnabled?: boolean;
  cardsEnabled?: boolean;
  ledger: MatchSovereignLedger;
  /** A card of the meta catalog (TEC-6): what it does and for how many hours; `null` — the
   *  id is not a card. Without it the card route is not mounted. */
  card?(cardId: string): { kind: 'speedup' | 'resources'; hours: number; resource?: string; units?: number } | null;
  identify(request: FastifyRequest): Promise<Identity | null>;
  /** The account's seat in the match (`AccountStore.seatOf`), by its login. */
  seatOf(matchId: string, login: string): Promise<string | null>;
  rooms: SpeedupRooms;
  now?: () => number;
  rateMax?: number;
}

interface SpeedupOrder {
  requestId: string;
  ref: QueueRef;
  hours: number;
  maxPrice?: number;
  finish?: true;
}

/** One order from the budget K, paid in ◆ — a speed-up or a resource purchase (TEC-4) — or
 *  by a card from the account (`card`, TEC-6). */
interface PaidOrder {
  requestId: string;
  hours: number;
  type: 'queue.speedup' | 'resources.buy' | 'card.speedup' | 'card.resources';
  card?: string;
  units?: number;
  maxPrice?: number;
  finishRef?: QueueRef;
  /** The order's own fields: the ledger fingerprints them with the seat and the hours, and
   *  the core action carries them with the hours and the price. */
  terms: Record<string, unknown>;
  /** The action id's prefix in the room's receipts. */
  prefix: string;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Well past any real queue; the core refuses more than the queue has left anyway. */
const MAX_HOURS = MAX_QUEUE_SPEEDUP_HOURS;
/** The room's answers that leave unknown whether the order was applied. */
const UNKNOWN = new Set(['E_UNAVAILABLE', 'E_INTERNAL']);

const id = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

/** The body is the order and nothing else: `{ requestId, kind, seq | technology, hours }`. */
export function readSpeedupOrder(body: unknown, paid = true): SpeedupOrder | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const { requestId, kind, hours } = b;
  if (!id(requestId)) return null;
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS)
    return null;
  const options: Pick<SpeedupOrder, 'maxPrice' | 'finish'> = {};
  if (paid && 'maxPrice' in b) {
    if (typeof b.maxPrice !== 'number' || !Number.isSafeInteger(b.maxPrice) || b.maxPrice < 0) return null;
    options.maxPrice = b.maxPrice;
    if ('finish' in b) {
      if (b.finish !== true) return null;
      options.finish = true;
    }
  }
  const keys = Object.keys(b).filter((k) => !Object.hasOwn(options, k)).sort().join(',');
  if (kind === 'construction' && keys === 'hours,kind,requestId,seq') {
    const seq = b.seq;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
    return { requestId, ref: { kind, seq }, hours, ...options };
  }
  if (kind === 'research' && keys === 'hours,kind,requestId,technology' && id(b.technology))
    return { requestId, ref: { kind, technology: b.technology }, hours, ...options };
  return null;
}

/** The body of a resource purchase (TEC-4): `{ requestId, resource, hours }`. */
export function readResourceOrder(body: unknown): { requestId: string; resource: string; hours: number } | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const { requestId, resource, hours } = b;
  if (Object.keys(b).sort().join(',') !== 'hours,requestId,resource') return null;
  if (!id(requestId) || !id(resource)) return null;
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS)
    return null;
  return { requestId, resource, hours };
}

/** Deadline of the seat's order. Older saves may still carry the original single research slot. */
function deadline(state: GameState, seat: string, ref: QueueRef): number | undefined {
  if (ref.kind === 'construction') return state.scheduled.find((e) => e.seq === ref.seq &&
    e.type === 'construction.complete' && (e.payload as { playerId?: string } | null)?.playerId === seat)?.at;
  const active = state.players[seat]?.technologies?.active;
  const slots = Array.isArray(active) ? active : active ? [active] : [];
  return slots.find((s) => s.technology === ref.technology)?.completesAt;
}

/** The price of a fresh order, or why the room would refuse it before any ◆ move. The
 *  core checks all of this again; checking here keeps doomed orders off the ledger. */
function quote(state: GameState, seat: string, order: PaidOrder, ctx: Context): MatchQuote {
  const def = ctx.data.timeValue;
  let hours = order.hours;
  if (state.match.status === 'ended') return { ok: false, code: 'E_MATCH_ENDED' };
  if (!hasTimeValue(def)) return { ok: false, code: 'E_NOT_AVAILABLE' };
  if (order.type === 'resources.buy') {
    const resource = String(order.terms.resource);
    if (!Object.hasOwn(def.referenceHour, resource) || resourceForHours(resource, hours, def) < 1)
      return { ok: false, code: 'E_BAD_REQUEST' };
  }
  if (state.match.goldActions === false) return { ok: false, code: 'E_GOLD_OFF' };
  if (order.finishRef) {
    const at = deadline(state, seat, order.finishRef);
    const remaining = at === undefined ? 0 : (at - Math.max(ctx.now, state.time)) / hoursToMs(ctx, 1);
    if (!(remaining > 0)) return { ok: false, code: 'E_NOT_ACTIVE' };
    hours = Math.max(0, remaining - def.freeFinishMinutes / 60);
    if (hours > order.hours + 1e-9) return { ok: false, code: 'E_PRICE_CHANGED' };
  }
  if (hours > speedupLeftHours(state, seat, def, ctx) + 1e-9)
    return { ok: false, code: 'E_SPEEDUP_BUDGET' };
  const amount = speedupPrice(state, seat, hours, def, ctx);
  if (order.maxPrice !== undefined && amount > order.maxPrice) return { ok: false, code: 'E_PRICE_CHANGED' };
  return order.finishRef ? { ok: true, amount, paidHours: hours } : { ok: true, amount };
}

const refuse = (status: number, code: string): Answer => ({ status, body: { error: code } });

function answerOf(outcome: MatchReplay): Answer {
  const card = 'card' in outcome && outcome.card ? { card: outcome.card } : {};
  if (outcome.ok) return { status: 200, body: { ok: true, sovereigns: outcome.amount, ...card } };
  if (!('refunded' in outcome)) return refuse(409, outcome.code);
  return {
    status: outcome.code === 'E_RATE_LIMIT' ? 429 : 409,
    body: { error: outcome.code, refunded: outcome.refunded, ...card },
  };
}

/** Why a card cannot be used here before it leaves the account: the core checks it again
 *  (and the queue's remaining time, which only it knows). */
function cardCheck(state: GameState, seat: string, order: PaidOrder, ctx: Context): string | null {
  const def = ctx.data.timeValue;
  if (state.match.status === 'ended') return 'E_MATCH_ENDED';
  if (!hasTimeValue(def)) return 'E_NOT_AVAILABLE';
  if (state.match.goldActions === false) return 'E_GOLD_OFF';
  const left = speedupLeftHours(state, seat, def, ctx);
  if (order.type === 'card.resources') {
    const resource = String(order.terms.resource);
    if (!Object.hasOwn(def.referenceHour, resource) || (order.units ?? resourceForHours(resource, order.hours, def)) < 1)
      return 'E_BAD_REQUEST';
    if (order.hours > left + 1e-9) return 'E_SPEEDUP_BUDGET';
  } else if (!(left > 0)) return 'E_SPEEDUP_BUDGET';
  return null;
}

async function pay(
  deps: MatchSpeedupApiDeps,
  who: Identity,
  matchId: string,
  order: PaidOrder,
): Promise<Answer> {
  if (isPrivateMatch(matchId)) return refuse(403, 'E_FORBIDDEN');
  const seat = await deps.seatOf(matchId, who.login);
  if (!seat) return refuse(403, 'E_FORBIDDEN');
  const request = {
    matchId,
    requestId: order.requestId,
    order: { seat, ...order.terms, hours: order.hours, ...(order.card ? { card: order.card } : {}),
      ...(order.maxPrice !== undefined ? { maxPrice: order.maxPrice } : {}), ...(order.finishRef ? { finish: true } : {}) },
  };
  const settled = await deps.ledger.replay(who.accountId, request);
  if (settled) return answerOf(settled);
  const enabled = deps.purchasesEnabled ?? MATCH_PURCHASES_ENABLED;
  const room = deps.rooms.get(matchId) ?? (await deps.rooms.resolve?.(matchId));
  if (!room) return refuse(404, 'E_NO_MATCH');
  try {
    // The fingerprint above stays tied to the inventory item across deployments.
    if (order.type === 'card.resources') {
      const fixed = !room.rulesCatalog || room.rulesCatalog.view?.fixedResourceCards === true;
      order = { ...order, hours: resourceCardHours(String(order.terms.resource), order.hours, order.units, room.liveContext().data.timeValue, fixed) };
    }
    const spent = order.card
      ? await deps.ledger.spendCard(who.accountId, {
          ...request,
          cardId: order.card,
          // A paid request can still reconcile through the ledger. Gate every new debit,
          // including in rooms whose original rules allow cards.
          check: () => (deps.cardsEnabled ?? CONSUMABLE_CARDS_ENABLED)
            ? cardCheck(room.state, seat, order, room.liveContext())
            : 'E_NOT_AVAILABLE',
        })
      : await deps.ledger.spend(who.accountId, {
          ...request,
          quote: () => enabled ? quote(room.state, seat, order, room.liveContext()) : { ok: false, code: 'E_GOLD_OFF' },
        });
    if (!spent.ok) return refuse(spent.code === 'E_BAD_REQUEST' ? 400 : 409, spent.code);
    const hash = metaEconomyFingerprint([who.accountId, matchId, order.requestId]).slice(0, 32);
    const hours = spent.paidHours ?? order.hours;
    const finish = () => room.submitServerAction(seat, {
      id: `finish:${hash}`, type: 'queue.finish', playerId: seat, payload: order.terms, issuedAt: room.liveContext().now,
    });
    const verdict = hours === 0 ? await finish() : await room.submitServerAction(seat, {
      id: `${order.prefix}:${hash}`, type: order.type, playerId: seat,
      payload: { ...order.terms, hours, ...(order.units !== undefined ? { units: order.units } : {}), ...(order.card ? {} : { price: spent.amount }) },
      issuedAt: room.liveContext().now,
    });
    const code = verdict.ok ? undefined : (verdict.code ?? 'E_INTERNAL');
    if (code !== undefined && UNKNOWN.has(code)) return refuse(503, 'E_UNAVAILABLE');
    if (verdict.ok && order.finishRef && hours > 0) {
      // Both actions are receipted. A lost free-finish reply can be retried without a second debit.
      // If the order is already gone or was extended out of the free window, the paid part still stands.
      const tail = await finish();
      if (!tail.ok && (UNKNOWN.has(tail.code ?? 'E_INTERNAL') || tail.code === 'E_RATE_LIMIT')) return refuse(503, 'E_UNAVAILABLE');
    }
    const outcome = await deps.ledger.settle(
      who.accountId,
      matchId,
      order.requestId,
      code === undefined ? { ok: true } : { ok: false, code },
    );
    return answerOf(outcome);
  } finally {
    deps.rooms.release?.(matchId);
  }
}

export function registerMatchSpeedupApi(app: FastifyInstance, deps: MatchSpeedupApiDeps): void {
  const limited = slidingWindowIpLimiter({
    now: deps.now ?? Date.now,
    max: deps.rateMax ?? 30,
    windowMs: 60_000,
    maxIps: 10_000,
  });
  const tails = new Map<string, Promise<unknown>>();
  const serial = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(work);
    const forget = (): void => {
      if (tails.get(key) === tail) tails.delete(key);
    };
    const tail: Promise<void> = run.then(forget, forget);
    tails.set(key, tail);
    return run;
  };
  const route = (path: string, read: (body: unknown) => PaidOrder | null): void => {
    app.post(`/matches/:id/${path}`, { bodyLimit: 1024 }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
      try {
        const who = await deps.identify(request);
        if (!who) return reply.code(401).send({ error: 'E_AUTH' });
        const matchId = (request.params as { id?: unknown }).id;
        const order = read(request.body);
        if (!id(matchId) || !order) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
        const answer = await serial(who.accountId, async () => {
          const result = await pay(deps, who, matchId, order);
          if (!order.card && (result.status === 200 || 'refunded' in result.body || result.body.error === 'E_SOVEREIGNS')) {
            // Read the current balance even for a replay of an old receipt.
            result.body.balance = await deps.ledger.sovereignBalance(who.accountId);
          }
          return result;
        });
        return reply.code(answer.status).send(answer.body);
      } catch {
        app.log.error({ code: 'E_UNAVAILABLE', requestId: request.id }, `match ${path} failed`);
        return reply.code(503).send({ error: 'E_UNAVAILABLE' });
      }
    });
  };
  route('speedup', (body) => {
    const o = readSpeedupOrder(body);
    return o && { requestId: o.requestId, hours: o.hours, type: 'queue.speedup', terms: { ...o.ref }, prefix: 'speedup',
      ...(o.maxPrice !== undefined ? { maxPrice: o.maxPrice } : {}), ...(o.finish ? { finishRef: o.ref } : {}) };
  });
  route('resources', (body) => {
    const o = readResourceOrder(body);
    return o && { requestId: o.requestId, hours: o.hours, type: 'resources.buy', terms: { resource: o.resource }, prefix: 'resources' };
  });
  const card = deps.card;
  if (card)
    route('card', (body) => {
      // `{ requestId, cardId, kind, seq | technology }` or `{ requestId, cardId, resource }`.
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
      const { cardId, ...rest } = body as Record<string, unknown>;
      const def = id(cardId) ? card(cardId) : null;
      if (!def || typeof cardId !== 'string') return null;
      if (def.kind === 'speedup') {
        const o = readSpeedupOrder({ ...rest, hours: def.hours }, false);
        return o && { requestId: o.requestId, hours: def.hours, type: 'card.speedup', card: cardId, terms: { ...o.ref }, prefix: 'card' };
      }
      const o = readResourceOrder({ ...rest, hours: def.hours });
      if (def.resource && o?.resource !== def.resource) return null;
      return o && { requestId: o.requestId, hours: def.hours, units: def.units, type: 'card.resources', card: cardId, terms: { resource: o.resource }, prefix: 'card' };
    });
}
