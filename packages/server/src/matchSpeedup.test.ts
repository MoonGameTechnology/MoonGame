import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { Action, GameState } from '@void/shared-core';
import { MatchSovereignLedger } from './matchSovereigns';
import { readResourceOrder, readSpeedupOrder, registerMatchSpeedupApi, type SpeedupRoom } from './matchSpeedup';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { createDevMatch, loadShippedData } from './scenario';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { MemoryAccountStore, MemoryArsenalStore, MemoryDropStore } from './store';

/**
 * TEC-3.1: speeding up a queue for ◆ through the host route, against a real dev-match room
 * and the shipped value of time (10 ◆ per game hour, +10% per hour within a game day).
 * A day into the match the budget is (1.5 − 1) × 24 = 12 hours; green has just ordered a
 * factory (6 h).
 */
const data = loadShippedData();
const metaCatalog = loadMetaEconomyCatalog(data);
const HOUR = 3_600_000;
const T0 = 1_000;
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

type Submit = SpeedupRoom['submitServerAction'];

async function fixture(
  options: {
    purchasesEnabled?: boolean;
    cardsEnabled?: boolean;
    fixedResourceCards?: boolean;
    sovereigns?: number;
    goldActions?: boolean;
    /** Wraps the room's submit: lets a test lose or fail the room's answer. */
    submit?: (real: Submit) => Submit;
    rateMax?: number;
  } = {},
) {
  let wall = T0;
  const seeded = createDevMatch(data, { id: 'm1', time: T0, now: () => wall }).state;
  if (options.goldActions === false) seeded.match.goldActions = false;
  const room = createDevMatch(data, { id: 'm1', time: T0, now: () => wall, initialState: seeded });
  wall = T0 + 24 * HOUR;
  const ordered = await room.submitServerAction('green', {
    id: 'order',
    type: 'building.construct',
    playerId: 'green',
    payload: { planetId: 'home_green', building: 'factory' },
    issuedAt: wall,
  });
  expect(ordered).toEqual({ ok: true });
  const order = () => room.state.scheduled.find((e) => e.type === 'construction.complete')!;
  const { seq, at } = order();

  const accounts = new MemoryAccountStore();
  await accounts.resolveSeat('m1', 'Pilot', ['green']);
  await accounts.resolveSeat('ghost', 'Pilot', ['green']);
  const arsenal = new MemoryArsenalStore();
  const store = new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), new MemoryMetaMarket(arsenal, () => 0));
  await store.transaction(['acc'], async (tx) => {
    tx.account('acc').sovereigns = options.sovereigns ?? 500;
  });
  const real: Submit = (playerId, action) => room.submitServerAction(playerId, action);
  const wrapped: SpeedupRoom = {
    ...(options.fixedResourceCards === false ? { rulesCatalog: { view: {} } } : {}),
    get state(): GameState {
      return room.state;
    },
    liveContext: () => room.liveContext(),
    submitServerAction: options.submit ? options.submit(real) : real,
  };
  const app = Fastify();
  apps.push(app);
  registerMatchSpeedupApi(app, {
    get cardsEnabled() { return options.cardsEnabled ?? true; },
    get purchasesEnabled() { return options.purchasesEnabled ?? true; },
    ledger: new MatchSovereignLedger(store),
    identify: async (request) => {
      const login = request.headers['x-login'];
      if (login === 'Pilot') return { accountId: 'acc', login };
      if (login === 'Stranger') return { accountId: 'stranger', login };
      return null;
    },
    seatOf: (matchId, login) => accounts.seatOf(matchId, login),
    rooms: { get: (matchId) => (matchId === 'm1' ? wrapped : undefined) },
    card: (cardId) => metaCatalog.materials[cardId]?.card ?? null,
    ...(options.rateMax !== undefined ? { rateMax: options.rateMax } : {}),
  });
  const post = (body: Record<string, unknown>, login = 'Pilot', match = 'm1', path = 'speedup') =>
    app.inject({ method: 'POST', url: `/matches/${match}/${path}`, headers: { 'x-login': login }, payload: body });
  const balance = async () => (await store.read('acc')).sovereigns ?? 0;
  const giveCards = (materialId: string, quantity: number) =>
    store.transaction(['acc'], async (tx) => {
      tx.account('acc').materials.push({
        lotId: `lot-${materialId}`, materialId, quantity, soulbound: true, source: 'commerce', sourceId: 'shop', acquiredAt: 1,
      });
    });
  const cards = async (materialId: string) =>
    (await store.read('acc')).materials.filter((l) => l.materialId === materialId).reduce((n, l) => n + l.quantity, 0);
  return { room, seq, at, order, post, balance, giveCards, cards, advance: (ms: number) => { wall += ms; } };
}

const speed = (seq: number, hours: number, requestId = 'r1') => ({ requestId, kind: 'construction', seq, hours });
const buy = (resource: string, hours: number, requestId = 'b1') => ({ requestId, resource, hours });
const useCard = (cardId: string, extra: Record<string, unknown>, requestId = 'c1') => ({ requestId, cardId, ...extra });

describe('POST /matches/:id/speedup (TEC-3.1)', () => {
  it('debits the core price and moves the order earlier', async () => {
    const f = await fixture();
    const res = await f.post(speed(f.seq, 2));
    // Two hours at +10%: 10 × (2 + 0.1 × 2²/2) = 22 ◆.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, sovereigns: 22, balance: 478 });
    expect(await f.balance()).toBe(478);
    expect(f.order().at).toBe(f.at - 2 * HOUR);
    expect(f.room.state.players.green!.speedup).toMatchObject({ usedHours: 2, dayHours: 2 });
  });

  it('finishes a short order in one tap, charging only the live paid portion and replaying the receipt', async () => {
    let loseFinish = true;
    const f = await fixture({ submit: (real) => async (seat, action) => {
      const result = await real(seat, action);
      if (action.type === 'queue.finish' && loseFinish) { loseFinish = false; return { ok: false, code: 'E_INTERNAL' }; }
      return result;
    } });
    const now = f.room.liveContext().now;
    const hours = (f.at - now) / HOUR;
    const request = { ...speed(f.seq, hours), maxPrice: 999, finish: true };
    f.advance((hours - 1) * HOUR); // one hour remains, including five free minutes
    expect((await f.post(request)).statusCode).toBe(503);
    expect((await f.post(request)).json()).toEqual({ ok: true, sovereigns: 10, balance: 490 });
    expect((await f.post(request)).json()).toEqual({ ok: true, sovereigns: 10, balance: 490 });
    expect(await f.balance()).toBe(490);
    expect(f.room.state.players.green!.speedup!.usedHours).toBeCloseTo(55 / 60);
    expect(f.order()?.at ?? 0).toBeLessThanOrEqual(f.room.liveContext().now);
  });

  it('finishes for zero if the order has entered the free window in transit', async () => {
    const f = await fixture();
    f.advance(f.at - f.room.liveContext().now - 60_000);
    const request = { ...speed(f.seq, 1), maxPrice: 10, finish: true };
    expect((await f.post(request)).json()).toEqual({ ok: true, sovereigns: 0, balance: 500 });
    expect(await f.balance()).toBe(500);
    expect(f.order()?.at ?? 0).toBeLessThanOrEqual(f.room.liveContext().now);
  });

  it('refuses a price above the displayed amount or a finish beyond the approved duration', async () => {
    const f = await fixture();
    expect((await f.post({ ...speed(f.seq, 2), maxPrice: 21 })).json()).toEqual({ error: 'E_PRICE_CHANGED' });
    expect((await f.post({ ...speed(f.seq, 1), maxPrice: 500, finish: true })).json()).toEqual({ error: 'E_PRICE_CHANGED' });
    expect(await f.balance()).toBe(500);
    expect(f.order().at).toBe(f.at);
  });

  it('a retry of the same request replays the answer without a second debit', async () => {
    const f = await fixture();
    await f.post(speed(f.seq, 2));
    const again = await f.post(speed(f.seq, 2));
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ ok: true, sovereigns: 22, balance: 478 });
    expect(await f.balance()).toBe(478);
    expect(f.order().at).toBe(f.at - 2 * HOUR);
  });

  it('the same request id with another order is a conflict', async () => {
    const f = await fixture();
    await f.post(speed(f.seq, 2));
    const other = await f.post(speed(f.seq, 3));
    expect([other.statusCode, other.json()]).toEqual([409, { error: 'E_IDEMPOTENCY_CONFLICT' }]);
    expect(await f.balance()).toBe(478);
    expect(f.order().at).toBe(f.at - 2 * HOUR);
  });

  it('too few ◆ — refused, nothing moves', async () => {
    const f = await fixture({ sovereigns: 5 });
    const res = await f.post(speed(f.seq, 2));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'E_SOVEREIGNS', balance: 5 });
    expect(await f.balance()).toBe(5);
    expect(f.order().at).toBe(f.at);
  });

  it('over the K budget — refused before any ◆ move', async () => {
    const f = await fixture();
    const res = await f.post(speed(f.seq, 13));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'E_SPEEDUP_BUDGET' });
    expect(await f.balance()).toBe(500);
  });

  it('refuses purchases on an existing gold-enabled match while sales are suspended', async () => {
    const f = await fixture({ purchasesEnabled: false });
    const denied = { error: 'E_GOLD_OFF' };
    expect((await f.post(speed(f.seq, 1))).json()).toEqual(denied);
    expect((await f.post(buy('metal', 1, 'r2'), 'Pilot', 'm1', 'resources')).json()).toEqual(denied);
    await f.giveCards('card_speed_1h', 1);
    expect((await f.post(useCard('card_speed_1h', { kind: 'construction', seq: f.seq }, 'r3'), 'Pilot', 'm1', 'card')).statusCode).toBe(200);
    expect(await f.cards('card_speed_1h')).toBe(0);
    expect(await f.balance()).toBe(500);
  });

  it('a match without gold sells no speed-ups', async () => {
    const f = await fixture({ goldActions: false });
    const res = await f.post(speed(f.seq, 1));
    expect(res.json()).toEqual({ error: 'E_GOLD_OFF' });
    expect(await f.balance()).toBe(500);
  });

  it('the core refuses after the debit — the ◆ come back', async () => {
    const f = await fixture();
    const res = await f.post(speed(f.seq + 100, 1)); // no such order
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'E_NOT_ACTIVE', refunded: 11, balance: 500 });
    expect(await f.balance()).toBe(500);
    // The refusal is final for this request id.
    expect((await f.post(speed(f.seq + 100, 1))).json()).toEqual({ error: 'E_NOT_ACTIVE', refunded: 11, balance: 500 });
    expect(await f.balance()).toBe(500);
  });

  it('an unknown room answer settles nothing; the retry resolves it with one debit', async () => {
    let lost = true;
    const options = {
      purchasesEnabled: true,
      submit: (real: Submit): Submit => async (playerId, action) => {
        if (!lost) return real(playerId, action);
        lost = false;
        await real(playerId, action); // applied, but the answer is lost
        return { ok: false, code: 'E_INTERNAL' };
      },
    };
    const f = await fixture(options);
    const first = await f.post(speed(f.seq, 2));
    expect(first.statusCode).toBe(503);
    expect(first.json()).toEqual({ error: 'E_UNAVAILABLE' });
    expect(await f.balance()).toBe(478);
    options.purchasesEnabled = false;
    const retry = await f.post(speed(f.seq, 2));
    expect(retry.json()).toEqual({ ok: true, sovereigns: 22, balance: 478 });
    expect(await f.balance()).toBe(478);
    expect(f.order().at).toBe(f.at - 2 * HOUR); // applied once
  });

  it('a failed room write settles nothing; the retry applies the order', async () => {
    let failing = true;
    const f = await fixture({
      submit: (real) => async (playerId, action) => {
        if (!failing) return real(playerId, action);
        failing = false;
        return { ok: false, code: 'E_UNAVAILABLE' };
      },
    });
    expect((await f.post(speed(f.seq, 2))).statusCode).toBe(503);
    expect(f.order().at).toBe(f.at);
    expect((await f.post(speed(f.seq, 2))).json()).toEqual({ ok: true, sovereigns: 22, balance: 478 });
    expect(await f.balance()).toBe(478);
    expect(f.order().at).toBe(f.at - 2 * HOUR);
  });

  it("the player's order limit refunds and says to retry later", async () => {
    const f = await fixture({ submit: () => async () => ({ ok: false, code: 'E_RATE_LIMIT' }) });
    const res = await f.post(speed(f.seq, 1));
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'E_RATE_LIMIT', refunded: 11, balance: 500 });
    expect(await f.balance()).toBe(500);
  });

  it("one account's requests run one at a time, so each is priced on the world before it", async () => {
    // A durable room answers after its write: the first order is not applied yet while the
    // second one would be priced.
    const f = await fixture({
      submit: (real) => async (playerId, action) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return real(playerId, action);
      },
    });
    const [a, b] = await Promise.all([f.post(speed(f.seq, 1, 'a')), f.post(speed(f.seq, 1, 'b'))]);
    // 10 × 1.05 = 10.5 → 11; then 10 × (1 + 0.1 × 1.5) = 11.5 → 12.
    expect([a.json(), b.json()]).toEqual([
      { ok: true, sovereigns: 11, balance: 489 },
      { ok: true, sovereigns: 12, balance: 477 },
    ]);
    expect(await f.balance()).toBe(477);
    const replay = await f.post(speed(f.seq, 1, 'a'));
    expect(replay.json()).toEqual({ ok: true, sovereigns: 11, balance: 477 });
    expect(f.order().at).toBe(f.at - 2 * HOUR);
  });

  it('no session — 401; no seat — 403; no such match — 404', async () => {
    const f = await fixture();
    expect((await f.post(speed(f.seq, 1), 'Nobody')).statusCode).toBe(401);
    const stranger = await f.post(speed(f.seq, 1), 'Stranger');
    expect([stranger.statusCode, stranger.json()]).toEqual([403, { error: 'E_FORBIDDEN' }]);
    const ghost = await f.post(speed(f.seq, 1), 'Pilot', 'ghost');
    expect([ghost.statusCode, ghost.json()]).toEqual([404, { error: 'E_NO_MATCH' }]);
    expect(await f.balance()).toBe(500);
  });

  it('a malformed order is 400', async () => {
    const f = await fixture();
    for (const body of [
      { ...speed(f.seq, 1), extra: 1 },
      { ...speed(f.seq, 1), hours: -1 },
      { ...speed(f.seq, 1), hours: 5000 },
      { requestId: 'r1', kind: 'construction', hours: 1 },
      { ...speed(f.seq, 1), kind: 'fleet' },
      { ...speed(f.seq, 1), requestId: '../x' },
    ]) {
      expect((await f.post(body)).statusCode).toBe(400);
    }
    expect(await f.balance()).toBe(500);
  });

  it('per-IP rate limit', async () => {
    const f = await fixture({ rateMax: 2 });
    await f.post(speed(f.seq, 1, 'a'));
    await f.post(speed(f.seq, 1, 'b'));
    expect((await f.post(speed(f.seq, 1, 'c'))).statusCode).toBe(429);
  });
});

describe('POST /matches/:id/resources (TEC-4)', () => {

  it('sells the hours of a resource at the speed-up price, from the same budget', async () => {
    const f = await fixture();
    const metal = f.room.state.players.green!.resources.metal ?? 0;
    const res = await f.post(buy('metal', 1), 'Pilot', 'm1', 'resources');
    // 1 ЭЧ of metal = 22 / 0.54 = 40.7 → 40; the first hour of the day costs 11 ◆.
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true, sovereigns: 11, balance: 489 }]);
    expect(f.room.state.players.green!.resources.metal).toBe(metal + 40);
    expect(await f.balance()).toBe(489);
    // The next speed-up hour is the second one of the day.
    expect((await f.post(speed(f.seq, 1, 's1'))).json()).toEqual({ ok: true, sovereigns: 12, balance: 477 });
  });

  it('a resource outside the matrix is refused before any ◆ move', async () => {
    const f = await fixture();
    const res = await f.post(buy('biomass', 1), 'Pilot', 'm1', 'resources');
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'E_BAD_REQUEST' }]);
    expect(await f.balance()).toBe(500);
  });

  it('one request id cannot pay for a speed-up and a purchase', async () => {
    const f = await fixture();
    await f.post(speed(f.seq, 1, 'same'));
    const res = await f.post(buy('metal', 1, 'same'), 'Pilot', 'm1', 'resources');
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'E_IDEMPOTENCY_CONFLICT' }]);
    expect(await f.balance()).toBe(489);
  });

  it('reads only `{ requestId, resource, hours }`', () => {
    expect(readResourceOrder(buy('metal', 2))).toEqual({ requestId: 'b1', resource: 'metal', hours: 2 });
    expect(readResourceOrder({ ...buy('metal', 2), extra: 1 })).toBeNull();
    expect(readResourceOrder(buy('metal', 0))).toBeNull();
    expect(readResourceOrder(buy('../x', 1))).toBeNull();
  });
});

describe('POST /matches/:id/card (TEC-6)', () => {

  it('pauses both kinds in an existing match without spending stock or changing the room', async () => {
    const options = { cardsEnabled: true, goldActions: true };
    const f = await fixture(options);
    options.cardsEnabled = false;
    const before = structuredClone(f.room.state);
    for (const order of [
      useCard('card_speed_1h', { kind: 'construction', seq: f.seq }, 'paused-speed'),
      useCard('card_resources_4h', { resource: 'metal' }, 'paused-metal'),
    ]) {
      await f.giveCards(order.cardId, 2);
      const res = await f.post(order, 'Pilot', 'm1', 'card');
      expect([res.statusCode, res.json()]).toEqual([409, { error: 'E_NOT_AVAILABLE' }]);
      expect(await f.cards(order.cardId)).toBe(2);
    }
    expect(f.room.state).toEqual(before);
  });

  it('a wheel card delivers only its specified resource and replays without a second spend', async () => {
    const f = await fixture({ purchasesEnabled: false });
    const id = 'card_metal_5m';
    await f.giveCards(id, 1);
    expect((await f.post(useCard(id, {resource: 'food'}), 'Pilot', 'm1', 'card')).statusCode).toBe(400);
    expect(await f.cards(id)).toBe(1);
    const before = f.room.state.players.green!.resources.metal ?? 0;
    const order = useCard(id, {resource: 'metal'});
    const applied = await f.post(order, 'Pilot', 'm1', 'card');
    expect(applied.statusCode).toBe(200);
    expect((await f.post(order, 'Pilot', 'm1', 'card')).json()).toEqual(applied.json());
    expect(f.room.state.players.green!.resources.metal).toBe(before + 100);
    expect(await f.cards(id)).toBe(0);
    expect(await f.balance()).toBe(500);
  });

  it('pays exactly 100 of the chosen resource on an hours-only kernel and preserves the card when over budget', async () => {
    const f = await fixture({ fixedResourceCards: false, submit: real => (seat, action) => {
      const { units: _units, ...payload } = action.payload as Record<string, unknown>;
      return real(seat, { ...action, payload });
    } });
    const id = 'card_resources_5m';
    await f.giveCards(id, 5);
    for (const resource of metaCatalog.store.cardWheel!.resources) {
      const before = f.room.state.players.green!.resources[resource] ?? 0;
      const order = useCard(id, { resource }, 'universal-' + resource);
      expect((await f.post(order, 'Pilot', 'm1', 'card')).statusCode).toBe(200);
      expect((await f.post(order, 'Pilot', 'm1', 'card')).statusCode).toBe(200);
      expect(f.room.state.players.green!.resources[resource]).toBe(before + 100);
    }
    expect(await f.cards(id)).toBe(0);
    await f.giveCards('card_resources_12h', 1);
    expect((await f.post(useCard('card_resources_12h', { resource: 'metal' }, 'large'), 'Pilot', 'm1', 'card')).json()).toEqual({ error: 'E_SPEEDUP_BUDGET' });
    expect(await f.cards('card_resources_12h')).toBe(1);
  });

  it('a speed-up card hastens the order from the budget, without ◆ and without raising their price', async () => {
    const f = await fixture();
    await f.giveCards('card_speed_1h', 2);
    const res = await f.post(useCard('card_speed_1h', { kind: 'construction', seq: f.seq }), 'Pilot', 'm1', 'card');
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true, sovereigns: 0, card: 'card_speed_1h' }]);
    expect(f.order().at).toBe(f.at - HOUR);
    expect(await f.cards('card_speed_1h')).toBe(1);
    expect(await f.balance()).toBe(500);
    // The next ◆ hour is still the first one of the day.
    expect((await f.post(speed(f.seq, 1, 's1'))).json()).toEqual({ ok: true, sovereigns: 11, balance: 489 });
  });

  it('a refused card comes back; a missing card moves nothing', async () => {
    const f = await fixture();
    expect((await f.post(useCard('card_speed_1h', { kind: 'construction', seq: f.seq }), 'Pilot', 'm1', 'card')).json()).toEqual({ error: 'E_NO_CARD' });
    await f.giveCards('card_speed_1h', 1);
    const res = await f.post(useCard('card_speed_1h', { kind: 'construction', seq: f.seq + 100 }, 'c2'), 'Pilot', 'm1', 'card');
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'E_NOT_ACTIVE', refunded: 0, card: 'card_speed_1h' }]);
    expect(await f.cards('card_speed_1h')).toBe(1);
    expect(f.order().at).toBe(f.at);
  });

  it('a resource card buys its hours of the chosen resource', async () => {
    const f = await fixture();
    await f.giveCards('card_resources_4h', 1);
    const metal = f.room.state.players.green!.resources.metal ?? 0;
    const res = await f.post(useCard('card_resources_4h', { resource: 'metal' }), 'Pilot', 'm1', 'card');
    expect(res.json()).toEqual({ ok: true, sovereigns: 0, card: 'card_resources_4h' });
    // The existing four-hour card keeps its inventory ID and now grants its face value.
    expect(f.room.state.players.green!.resources.metal).toBe(metal + 1500);
  });

  it('not a card, or the wrong body for the card — 400', async () => {
    const f = await fixture();
    for (const body of [
      useCard('ferroalloys', { resource: 'metal' }),
      useCard('card_speed_1h', { resource: 'metal' }),
      useCard('card_resources_1h', { kind: 'construction', seq: f.seq }),
    ])
      expect((await f.post(body, 'Pilot', 'm1', 'card')).statusCode).toBe(400);
  });
});

describe('readSpeedupOrder', () => {
  it('reads a construction or research order and nothing else', () => {
    expect(readSpeedupOrder({ requestId: 'r', kind: 'construction', seq: 3, hours: 1.5 })).toEqual({
      requestId: 'r',
      ref: { kind: 'construction', seq: 3 },
      hours: 1.5,
    });
    expect(readSpeedupOrder({ requestId: 'r', kind: 'research', technology: 'optics', hours: 2 })).toEqual({
      requestId: 'r',
      ref: { kind: 'research', technology: 'optics' },
      hours: 2,
    });
    expect(readSpeedupOrder({ requestId: 'r', kind: 'research', seq: 3, hours: 2 })).toBeNull();
    expect(readSpeedupOrder([])).toBeNull();
    expect(readSpeedupOrder(null)).toBeNull();
  });
});

/** Keeps the narrow room contract honest: the real room satisfies it. */
const _contract: (room: ReturnType<typeof createDevMatch>) => SpeedupRoom = (room) => room;
void _contract;
void (null as unknown as Action);
