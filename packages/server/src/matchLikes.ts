import { isPrivateMatch } from '@void/protocol';
/** Likes after a network match (owner 2026-12-02, `docs/economy-roadmap.md`).
 *
 * Who: an account that gave orders in the ended match (`matchRewardProgress`, the same record
 * the match rewards read), to another such account in the same match. Bots and AI seats give
 * and take none. How many: `MATCH_LIKES.perMatch` per giver per match; the same receiver
 * again only after `pairCooldownMs`. When: `windowMs` after the match ended.
 *
 * Each accepted like credits the receiver's profile counter `likes` once (key per match and
 * giver), so the `respect` medal and its degree payouts follow the usual medal path. The
 * receiver sees only how many likes arrived, never from whom. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { MATCH_LIKES, type MatchLikeError, type MatchLikesView } from '@void/protocol';
import type { Identity } from './matchApi';
import type { MatchSnapshot } from './store';
import type { ProfileStore } from './profileStore';
import type { MatchLikeStore } from './matchLikeStore';
import { slidingWindowIpLimiter } from './rateLimit';

/** Seat → account of everyone who gave orders, the latest such tenure per seat. Bots, AI
 *  substitutes and NPCs are not players for likes. */
export function likeSeats(snapshot: MatchSnapshot): Map<string, string> {
  const best = new Map<string, { account: string; claimedAt: number }>();
  for (const [key, row] of Object.entries(snapshot.matchRewardProgress?.players ?? {})) {
    let seat: unknown;
    try {
      seat = (JSON.parse(key) as unknown[])[0];
    } catch {
      continue;
    }
    const player = typeof seat === 'string' ? snapshot.state.players[seat] : undefined;
    if (!player || player.ai || player.npc || row.orders < 1) continue;
    const prior = best.get(seat as string);
    if (!prior || row.claimedAt > prior.claimedAt)
      best.set(seat as string, { account: row.accountId, claimedAt: row.claimedAt });
  }
  return new Map([...best].map(([seat, v]) => [seat, v.account]));
}

export interface MatchLikesDeps {
  likes: MatchLikeStore;
  profiles: Pick<ProfileStore, 'credit'>;
  load(matchId: string): Promise<MatchSnapshot | null>;
  /** Pays the giver of an accepted like (`MetaEconomy.claimLikeReward`); idempotent per key.
   *  Absent = no giver reward. */
  reward?(accountId: string, like: string): Promise<unknown>;
  canRewardLike(snapshot: MatchSnapshot, player: string, accountId: string): Promise<boolean>;
  /** What `reward` pays per like, shown before the press; absent = not shown. */
  rewardSovereigns?: number;
  identify(request: FastifyRequest): Promise<Identity | null>;
  now?(): number;
}

type Context =
  | { ok: false; code: MatchLikeError | 'E_NO_MATCH' }
  | { ok: true; me: string; seats: Map<string, string>; until: number; open: boolean; paid: boolean };

const MATCH_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function registerMatchLikesApi(app: FastifyInstance, deps: MatchLikesDeps): void {
  const now = deps.now ?? Date.now;
  const limited = slidingWindowIpLimiter({ now, max: 60, windowMs: 60_000 });

  const context = async (matchId: string, accountId: string): Promise<Context> => {
    if (isPrivateMatch(matchId)) return { ok: false, code: 'E_CLOSED' };
    const snapshot = await deps.load(matchId);
    if (!snapshot) return { ok: false, code: 'E_NO_MATCH' };
    if (snapshot.status !== 'ended' || snapshot.endedAt === undefined)
      return { ok: false, code: 'E_NOT_ENDED' };
    const seats = likeSeats(snapshot);
    const me = [...seats].find(([, account]) => account === accountId)?.[0];
    if (!me) return { ok: false, code: 'E_NOT_PARTICIPANT' };
    const until = snapshot.endedAt + MATCH_LIKES.windowMs;
    const open = now() <= until;
    const paid = open && !!deps.reward && await deps.canRewardLike(snapshot, me, accountId);
    return { ok: true, me, seats, until, open, paid };
  };

  const view = async (
    matchId: string,
    accountId: string,
    c: Extract<Context, { ok: true }>,
  ): Promise<MatchLikesView> => {
    const [given, recent, received] = await Promise.all([
      deps.likes.given(matchId, accountId),
      deps.likes.recent(accountId, now() - MATCH_LIKES.pairCooldownMs),
      deps.likes.received(matchId, accountId),
    ]);
    const seatOf = (account: string) => [...c.seats].find(([, a]) => a === account)?.[0];
    const givenSeats = given.map(seatOf).filter((s): s is string => !!s);
    const remaining = Math.max(0, MATCH_LIKES.perMatch - given.length);
    const open = c.open && remaining > 0;
    const likedAt = new Map(recent.map((r) => [r.to, r.at]));
    const others = [...c.seats].filter(
      ([seat, account]) => seat !== c.me && account !== accountId && !givenSeats.includes(seat),
    );
    const targets = open
      ? others.filter(([, account]) => !likedAt.has(account)).map(([seat]) => seat)
      : [];
    // When each seat on the pair cooldown may be liked again: the panel says «again in N d».
    const cooldown = open
      ? Object.fromEntries(
          others
            .filter(([, account]) => likedAt.has(account))
            .map(([seat, account]) => [seat, likedAt.get(account)! + MATCH_LIKES.pairCooldownMs]),
        )
      : {};
    return {
      open,
      until: c.until,
      remaining,
      given: givenSeats,
      targets,
      ...(Object.keys(cooldown).length ? { cooldown } : {}),
      received,
      ...(c.paid && deps.rewardSovereigns ? { reward: deps.rewardSovereigns } : {}),
    };
  };

  const authorized = async (
    request: FastifyRequest<{ Params: { id: string } }>,
  ): Promise<{ status: number; code: string } | { status: 0; who: Identity }> => {
    if (limited(request.ip)) return { status: 429, code: 'E_RATE_LIMIT' };
    const who = await deps.identify(request);
    if (!who) return { status: 401, code: 'E_AUTH' };
    if (!MATCH_ID.test(request.params.id)) return { status: 400, code: 'E_BAD_REQUEST' };
    return { status: 0, who };
  };

  app.get<{ Params: { id: string } }>('/matches/:id/likes', async (request, reply) => {
    const auth = await authorized(request);
    if (!('who' in auth)) return reply.code(auth.status).send({ error: auth.code });
    reply.header('cache-control', 'no-store');
    const c = await context(request.params.id, auth.who.accountId);
    if (!c.ok) {
      const closed: MatchLikesView = {
        open: false,
        remaining: 0,
        given: [],
        targets: [],
        received: 0,
      };
      return c.code === 'E_NO_MATCH' ? reply.code(404).send({ error: c.code }) : closed;
    }
    return view(request.params.id, auth.who.accountId, c);
  });

  app.post<{ Params: { id: string }; Body: { player?: unknown } }>(
    '/matches/:id/likes',
    { bodyLimit: 256 },
    async (request, reply) => {
      const auth = await authorized(request);
      if (!('who' in auth)) return reply.code(auth.status).send({ error: auth.code });
      const matchId = request.params.id;
      const target = request.body?.player;
      if (typeof target !== 'string' || target.length > 64)
        return reply.code(400).send({ error: 'E_BAD_REQUEST' });
      const c = await context(matchId, auth.who.accountId);
      if (!c.ok) return reply.code(c.code === 'E_NO_MATCH' ? 404 : 403).send({ error: c.code });
      if (!c.open) return reply.code(403).send({ error: 'E_CLOSED' });
      const to = c.seats.get(target);
      if (!to || target === c.me || to === auth.who.accountId)
        return reply.code(403).send({ error: 'E_TARGET' });
      const at = now();
      const outcome = await deps.likes.give(
        { matchId, from: auth.who.accountId, to, at },
        MATCH_LIKES.perMatch,
        at - MATCH_LIKES.pairCooldownMs,
      );
      if (outcome === 'E_LIMIT' || outcome === 'E_COOLDOWN')
        return reply.code(409).send({ error: outcome });
      // `E_EXISTS` is a retry: the credit and the giver's reward are keyed per like, so each
      // lands once.
      await deps.profiles.credit(`like:${matchId}:${auth.who.accountId}`, [
        { accountId: to, progress: { likes: 1 } },
      ]);
      if (c.paid) await deps.reward?.(auth.who.accountId, `like:${matchId}:${to}`);
      return view(matchId, auth.who.accountId, c);
    },
  );
}
