import Fastify from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MATCH_LIKES } from '@void/protocol';
import { registerMatchLikesApi, likeSeats } from './matchLikes';
import {
  MemoryMatchLikeStore,
  PostgresMatchLikeStore,
  type MatchLikeStore,
} from './matchLikeStore';
import { migrate } from './store';
import { MemoryProfileStore } from './profileStore';
import type { MatchSnapshot } from './store';

const H = 60 * 60 * 1000;
const D = 24 * H;
const ENDED = 1_000 * D;

/** Seats p1..p6 played (p1..p5 humans with orders); p6 an AI substitute, p7 a human who
 *  never gave an order, p8 a pirate NPC. Account of seat pN is `acc-N`. */
function snapshot(
  id: string,
  status: 'ended' | 'ongoing' = 'ended',
  order: string[] = [],
): MatchSnapshot {
  const seats = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', ...order];
  const players: Record<string, unknown> = {};
  const rows: Record<string, unknown> = {};
  for (const seat of seats) {
    players[seat] = {
      id: seat,
      ...(seat === 'p6' ? { ai: true } : {}),
      ...(seat === 'p8' ? { npc: 'pirate' } : {}),
    };
    rows[JSON.stringify([seat, 1])] = {
      accountId: `acc-${seat.slice(1)}`,
      claimedAt: 1,
      startedAt: 1,
      orders: seat === 'p7' ? 0 : 5,
      peakScore: 0,
      kills: 0,
      battles: [],
      veteranPoints: 0,
    };
  }
  return {
    matchId: id,
    dataVersion: 'x',
    seq: 1,
    status,
    ...(status === 'ended' ? { endedAt: ENDED } : {}),
    state: { players } as unknown as MatchSnapshot['state'],
    matchRewardProgress: { policy: {} as never, players: rows as never },
  };
}

async function fixture(eligible = true) {
  const app = Fastify();
  const likes = new MemoryMatchLikeStore();
  const profiles = new MemoryProfileStore();
  const matches = new Map<string, MatchSnapshot>([
    ['m1', snapshot('m1')],
    ['m2', snapshot('m2')],
    ['live', snapshot('live', 'ongoing')],
  ]);
  const clock = { now: ENDED + H };
  const rewards: string[] = [];
  registerMatchLikesApi(app, {
    likes,
    profiles,
    canRewardLike: async () => eligible,
    rewardSovereigns: 50,
    reward: async (account, key) => {
      rewards.push(`${account} ${key}`);
    },
    load: async (id) => matches.get(id) ?? null,
    identify: async (request) => {
      const n = String(request.headers.authorization ?? '');
      return n ? { accountId: `acc-${n}`, login: `L${n}` } : null;
    },
    now: () => clock.now,
  });
  const like = (who: string, match: string, player: string) =>
    app.inject({
      method: 'POST',
      url: `/matches/${match}/likes`,
      headers: { authorization: who },
      payload: { player },
    });
  const read = async (who: string, match: string) =>
    (await app.inject({ url: `/matches/${match}/likes`, headers: { authorization: who } })).json();
  return { app, profiles, clock, matches, rewards, like, read };
}

describe('likes after a network match (owner 2026-12-02)', () => {
  it('players who gave orders are the only givers and receivers; AI, NPC and idle seats are not', () => {
    expect([...likeSeats(snapshot('m'))].map(([seat]) => seat).sort()).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
    ]);
  });

  it('allows social likes without advertising or paying a reward for uncredited participation', async () => {
    const { app, profiles, rewards, like, read } = await fixture(false);
    try {
      expect((await read('1', 'm1')).reward).toBeUndefined();
      expect((await like('1', 'm1', 'p2')).statusCode).toBe(200);
      expect((await profiles.progress('acc-2')).likes).toBe(1);
      expect(rewards).toEqual([]);
    } finally { await app.close(); }
  });

  it('up to three likes per match, each credits the receiver once; a retry credits nothing more', async () => {
    const { app, profiles, rewards, like, read } = await fixture();
    try {
      expect((await like('1', 'm1', 'p2')).statusCode).toBe(200);
      expect((await like('1', 'm1', 'p2')).statusCode).toBe(200); // retry
      // The giver's reward is asked per like, retry included; the economy pays each key once.
      expect(rewards).toEqual(['acc-1 like:m1:acc-2', 'acc-1 like:m1:acc-2']);
      expect((await profiles.progress('acc-2')).likes).toBe(1);
      expect((await like('1', 'm1', 'p3')).statusCode).toBe(200);
      const third = (await like('1', 'm1', 'p4')).json();
      expect(third).toMatchObject({
        open: false,
        remaining: 0,
        given: ['p2', 'p3', 'p4'],
        targets: [],
      });
      expect((await like('1', 'm1', 'p5')).json()).toEqual({ error: 'E_LIMIT' });
      expect(rewards).toHaveLength(4); // a refusal pays nothing
      expect((await read('2', 'm1')).reward).toBe(50); // shown before the press
      expect((await read('2', 'm1')).received).toBe(1);
      expect((await read('2', 'm1')).targets).toEqual(['p1', 'p3', 'p4', 'p5']);
    } finally {
      await app.close();
    }
  });

  it('refuses self, bots, NPCs, idle seats and outsiders; nothing before the end', async () => {
    const { app, like } = await fixture();
    try {
      for (const player of ['p1', 'p6', 'p7', 'p8', 'nobody'])
        expect((await like('1', 'm1', player)).json()).toEqual({ error: 'E_TARGET' });
      expect((await like('7', 'm1', 'p1')).json()).toEqual({ error: 'E_NOT_PARTICIPANT' });
      expect((await like('9', 'm1', 'p1')).json()).toEqual({ error: 'E_NOT_PARTICIPANT' });
      expect((await like('1', 'live', 'p2')).json()).toEqual({ error: 'E_NOT_ENDED' });
      expect((await like('1', 'gone', 'p2')).statusCode).toBe(404);
      expect(
        (await app.inject({ method: 'POST', url: '/matches/m1/likes', payload: { player: 'p2' } }))
          .statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('the window closes 72 hours after the end', async () => {
    const { app, clock, like, read } = await fixture();
    try {
      clock.now = ENDED + MATCH_LIKES.windowMs + 1;
      expect((await like('1', 'm1', 'p2')).json()).toEqual({ error: 'E_CLOSED' });
      expect((await read('1', 'm1')).open).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('the same player again only after 14 days, whatever the match', async () => {
    const { app, profiles, clock, matches, like, read } = await fixture();
    try {
      const likedAt = clock.now;
      expect((await like('1', 'm1', 'p2')).statusCode).toBe(200);
      const m2 = await read('1', 'm2');
      expect(m2.targets).not.toContain('p2');
      // The panel says when: «again in N d», from the latest like of the pair.
      expect(m2.cooldown).toEqual({ p2: likedAt + MATCH_LIKES.pairCooldownMs });
      expect((await read('1', 'm1')).cooldown).toBeUndefined(); // liked here: «Liked», not a cooldown
      expect((await like('1', 'm2', 'p2')).json()).toEqual({ error: 'E_COOLDOWN' });
      expect((await like('1', 'm2', 'p3')).statusCode).toBe(200);
      // 14 days later, in a match still inside its window, p2 can be liked again.
      clock.now = ENDED + H + MATCH_LIKES.pairCooldownMs;
      const later = snapshot('m3');
      later.endedAt = clock.now - H;
      matches.set('m3', later);
      expect((await like('1', 'm3', 'p2')).statusCode).toBe(200);
      expect((await profiles.progress('acc-2')).likes).toBe(2);
    } finally {
      await app.close();
    }
  });
});

function storeContract(name: string, make: () => MatchLikeStore, tag = '') {
  describe(`${name} like store`, () => {
    it('limit per match, retry, pair cooldown and counts', async () => {
      const s = make();
      const m = `m${tag}`;
      const a = `a${tag}`;
      const like = (to: string, at: number, match = m) =>
        s.give({ matchId: match, from: a, to: `${to}${tag}`, at }, 2, at - 100);
      expect(await like('b', 1000)).toBe('ok');
      expect(await like('b', 1001)).toBe('E_EXISTS');
      expect(await like('c', 1002)).toBe('ok');
      expect(await like('d', 1003)).toBe('E_LIMIT');
      expect(await like('b', 1050, `${m}x`)).toBe('E_COOLDOWN');
      expect(await like('b', 1100, `${m}x`)).toBe('ok');
      expect((await s.given(m, a)).sort()).toEqual([`b${tag}`, `c${tag}`]);
      expect((await s.recent(a, 1001)).sort((x, y) => x.to.localeCompare(y.to))).toEqual([
        { to: `b${tag}`, at: 1100 },
        { to: `c${tag}`, at: 1002 },
      ]);
      expect(await s.received(m, `b${tag}`)).toBe(1);
    });
  });
}
storeContract('memory', () => new MemoryMatchLikeStore());
describe.skipIf(!process.env.DATABASE_URL)('durable like store', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    await migrate(pool);
  });
  afterAll(async () => {
    await pool.end();
  });
  storeContract(
    'postgres',
    () => new PostgresMatchLikeStore(pool),
    `-${process.pid}-${Date.now()}`,
  );
});
