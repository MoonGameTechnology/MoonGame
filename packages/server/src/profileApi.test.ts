import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { Pool } from 'pg';
import { PRACTICE_LESSONS, PROFILE_MEDALS, defaultAppearance, medalGrade } from '@void/protocol';
import { registerProfileApi, type ProfileApiDeps } from './profileApi';
import { botStartingCareer } from './botStartingCareer';
import { MemoryProfileStore, PostgresProfileStore, type ProfileStore } from './profileStore';
import { MemoryCommanderStore, MemoryUserStore, MemoryCorpStore, MemoryFriendStore, migrate } from './store';
import { creditProfileMatch } from './profileCredit';
import { createInitialState } from '@void/shared-core';

function contract(name: string, store: () => ProfileStore, unique = name): void {
  it(`${name}: preserves slots while III → II → I replaces the grade, and credits once`, async () => {
    const profiles = store();
    const accountId = `${unique}-a`;
    const look = defaultAppearance();
    look.portrait = 40;
    look.slots[14] = 'first';
    expect(await profiles.appearance(accountId)).toEqual(defaultAppearance());
    await profiles.credit(`${unique}-m1`, [{ accountId, progress: { wins: 1 } }]);
    await profiles.save(accountId, look);
    look.slots[14] = null; // input mutation cannot change persistence
    expect(medalGrade('first', await profiles.progress(accountId))).toBe(3);
    await Promise.all(
      Array.from({ length: 3 }, () =>
        profiles.credit(`${unique}-m2`, [{ accountId, progress: { wins: 9 } }]),
      ),
    );
    expect(medalGrade('first', await profiles.progress(accountId))).toBe(2);
    await profiles.credit(`${unique}-m3`, [{ accountId, progress: { wins: 40 } }]);
    expect(medalGrade('first', await profiles.progress(accountId))).toBe(1);
    expect((await profiles.appearance(accountId)).slots[14]).toBe('first');
    expect((await profiles.progress(accountId)).wins).toBe(50);
    expect(await profiles.progress(`${unique}-other`)).toEqual({});
    // A second account can be resolved later, without duplicating the first one.
    await profiles.credit(`${unique}-m3`, [
      { accountId: `${unique}-other`, progress: { wins: 1 } },
    ]);
    expect((await profiles.progress(`${unique}-other`)).wins).toBe(1);
  });
}
contract('memory', () => new MemoryProfileStore());
describe.skipIf(!process.env.DATABASE_URL)('durable profile store', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    await migrate(pool);
  });
  afterAll(async () => {
    await pool.end();
  });
  contract(
    'postgres',
    () => new PostgresProfileStore(pool),
    `profile-${process.pid}-${Date.now()}`,
  );
});

async function fixture(
  option?: ProfileApiDeps['bots'] | ProfileApiDeps['activePremiumUntil'],
  corporations?: ProfileApiDeps['corporations'],
  friends?: ProfileApiDeps['friends'],
  cosmetics?: ProfileApiDeps['cosmetics'],
) {
  const premium = typeof option === 'function' ? option : undefined;
  const bots = typeof option === 'object' ? option : undefined;
  const app = Fastify();
  const profiles = new MemoryProfileStore();
  const users = new MemoryUserStore();
  const commanders = new MemoryCommanderStore();
  const alice = await users.createUser('Alice', 'private-hash', 'private@example.test');
  const bob = await users.createUser('Bob', 'private-hash-b');
  if (!alice.ok || !bob.ok) throw new Error('fixture');
  registerProfileApi(app, {
    profiles,
    friends,
    corporations,
    users,
    commanders,
    ...(premium ? { activePremiumUntil: premium } : {}),
    ...(cosmetics ? { cosmetics } : {}),
    ...(bots ? { bots } : {}),
    identify: async (request) => {
      const id =
        request.headers.authorization === 'Alice'
          ? alice.userId
          : request.headers.authorization === 'Bob'
            ? bob.userId
            : null;
      return id ? { accountId: id, login: id === alice.userId ? 'Alice' : 'Bob' } : null;
    },
  });
  return { app, profiles, commanders, alice: alice.userId, bob: bob.userId };
}

it('reports only the relation between the viewer and the player on the card', async () => {
  const friends = new MemoryFriendStore();
  const { app, alice, bob } = await fixture(undefined, undefined, friends);
  const relation = async (viewer: string, login: string) =>
    (await app.inject({ url: `/profiles?login=${login}`, headers: { authorization: viewer } })).json().friendship;
  try {
    expect(await relation('Alice', 'Alice')).toBeUndefined();
    expect(await relation('Alice', 'Bob')).toEqual({ kind: 'none' });
    await friends.request({ accountId: alice, login: 'Alice' }, { accountId: bob, login: 'Bob' }, 1);
    expect(await relation('Alice', 'Bob')).toEqual({ kind: 'outgoing' });
    expect(await relation('Bob', 'Alice')).toEqual({ kind: 'incoming', accountId: alice });
    await friends.accept(bob, alice, 2);
    expect(await relation('Alice', 'Bob')).toEqual({ kind: 'friend' });
    expect(await relation('Bob', 'Alice')).toEqual({ kind: 'friend' });
  } finally {
    await app.close();
  }
});

describe('persistent bot public profiles', () => {
  const bot = { id: 'bot-001', login: 'babkavtspkax', portrait: 19, seed: 71, xp: 245 };
  const result = {
    botId: bot.id,
    playerId: 'p3',
    matchId: 'm-finished',
    mapId: 'nexus',
    endedAt: 1_800_000_000_000,
    outcome: 'win' as const,
    xp: 245,
    place: 1,
  };
  function roster() {
    return {
      findByLogin: vi.fn(async (login: string) =>
        login.toLowerCase() === 'babkavtspkax' ? bot : null,
      ),
      recentMatches: vi.fn(async () => [result]),
    };
  }
  it('shows real accumulated bot progress and a bounded explicit history without auth identity', async () => {
    const bots = roster();
    const { app, profiles, commanders } = await fixture(bots, undefined, new MemoryFriendStore());
    try {
      await profiles.credit('m-real', [
        {
          accountId: bot.id,
          progress: { matches: 24, wins: 12, explored: 72 },
        },
      ]);
      const view = await app.inject({
        url: '/profiles?login=BABKAVTSPKAX',
        headers: { authorization: 'Alice' },
      });
      expect(view.statusCode).toBe(200);
      const opening = botStartingCareer(bot.seed);
      const progress = {
        ...opening.progress,
        matches: opening.progress.matches + 24,
        wins: opening.progress.wins + 12,
        explored: opening.progress.explored + 72,
      };
      const medals = PROFILE_MEDALS.filter(({ id }) => medalGrade(id, progress));
      expect(view.json()).toEqual({
        corporation: null, friendship: { kind: 'none' },
        login: bot.login,
        portrait: bot.portrait,
        xp: opening.xp + bot.xp,
        economyTotals: { explored: progress.explored, worlds: progress.worlds, buildings: progress.buildings },
        statistics: { matches: progress.matches, wins: progress.wins },
        progress,
        slots: defaultAppearance().slots.map((_, i) => medals[i]?.id ?? null),
        matchHistory: [
          {
            matchId: result.matchId,
            mapId: result.mapId,
            endedAt: result.endedAt,
            outcome: 'win',
            xp: 245,
            place: 1,
          },
        ],
      });
      expect(view.body).not.toMatch(/botId|playerId|accountId|seed|passHash|email|startingMatches|"bot"/);
      expect(bots.recentMatches).toHaveBeenCalledWith(bot.id, 10);
      expect(await commanders.xpOf(bot.id)).toBe(0);
      bots.recentMatches.mockResolvedValue(
        Array.from({ length: 11 }, (_, i) => ({ ...result, matchId: `m-${i}` })),
      );
      const bounded = (
        await app.inject({
          url: '/profiles?login=babkavtspkax',
          headers: { authorization: 'Alice' },
        })
      ).json();
      expect(bounded.matchHistory).toHaveLength(10);
      expect((await app.inject({ url: '/profiles?login=babkavtspkax' })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            url: '/profiles?login=missing-natural-handle',
            headers: { authorization: 'Alice' },
          })
        ).statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });
  it('keeps opening medals out of human accounts and never redirects user reads or writes to a bot', async () => {
    const bots = roster();
    // Even a resolver that returns the bot for a real login cannot take over that profile.
    bots.findByLogin.mockImplementation(async () => ({ ...bot, xp: 0 }));
    bots.recentMatches.mockResolvedValue([]);
    const { app, profiles, alice } = await fixture(bots);
    try {
      const fresh = (
        await app.inject({
          url: '/profiles?login=babkavtspkax',
          headers: { authorization: 'Alice' },
        })
      ).json();
      expect(fresh.progress).toEqual(botStartingCareer(bot.seed).progress);
      expect(fresh.slots.filter(Boolean)).toEqual(
        PROFILE_MEDALS.filter(({ id }) => medalGrade(id, fresh.progress)).map(({ id }) => id),
      );
      expect(fresh).not.toHaveProperty('matchHistory');
      bots.findByLogin.mockClear();
      await profiles.credit('human', [{ accountId: alice, progress: { matches: 15, wins: 7 } }]);
      const human = (
        await app.inject({ url: '/profiles?login=Alice', headers: { authorization: 'Bob' } })
      ).json();
      expect(human.progress).toEqual({});
      expect(human).not.toHaveProperty('kind');
      expect(human).not.toHaveProperty('recentMatches');
      expect(bots.findByLogin).not.toHaveBeenCalled();
      const look = { ...defaultAppearance(), portrait: 11 };
      const saved = await app.inject({
        method: 'POST',
        url: '/profiles/me?login=babkavtspkax',
        headers: { authorization: 'Alice' },
        payload: look,
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().login).toBe('Alice');
      expect(await profiles.appearance(alice)).toEqual(look);
      expect(await profiles.appearance(bot.id)).toEqual(defaultAppearance());
      for (const payload of [
        { ...look, kind: 'bot' },
        { ...look, botId: bot.id },
        { ...look, recentMatches: [result] },
      ]) {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: '/profiles/me',
              headers: { authorization: 'Alice' },
              payload,
            })
          ).statusCode,
        ).toBe(400);
      }
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/profiles/me',
            headers: { authorization: 'babkavtspkax' },
            payload: look,
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });
});

describe('season looks and medals on the profile (owner 2026-11-26)', () => {
  const owned = new Map<string, string[]>();
  const save = (app: Awaited<ReturnType<typeof fixture>>['app'], who: string, look: unknown) =>
    app.inject({
      method: 'POST',
      url: '/profiles/me',
      headers: { authorization: who },
      payload: { portrait: 3, slots: Array(15).fill(null), look },
    });
  const read = async (app: Awaited<ReturnType<typeof fixture>>['app'], who: string, login: string) =>
    (await app.inject({ url: `/profiles?login=${login}`, headers: { authorization: who } })).json();

  it('wears only owned looks, shows them to everyone and lists season medals', async () => {
    const { app, alice } = await fixture(undefined, undefined, undefined, async (id) => owned.get(id) ?? []);
    owned.set(alice, [
      'frontier_officer_portrait',
      'frontier_portrait_frame',
      'medal:frontier_fleet_2026:3',
      'medal:frontier_fleet_2026:1',
      'frontier_guardian_report',
    ]);
    try {
      expect((await save(app, 'Alice', { banner: 'frontier_profile_banner' })).json()).toEqual({ error: 'E_LOOK_LOCKED' });
      expect((await save(app, 'Bob', { frame: 'frontier_portrait_frame' })).statusCode).toBe(403);
      expect((await save(app, 'Alice', { frame: 'frontier_profile_banner' })).statusCode).toBe(400);
      const look = { portrait: 'frontier_officer_portrait', frame: 'frontier_portrait_frame' };
      expect((await save(app, 'Alice', look)).statusCode).toBe(200);
      const mine = await read(app, 'Alice', 'Alice');
      expect(mine.look).toEqual(look);
      expect(mine.ownedLooks).toEqual(['frontier_officer_portrait', 'frontier_portrait_frame']);
      const theirs = await read(app, 'Bob', 'Alice');
      expect(theirs.look).toEqual(look);
      expect(theirs.seasonMedals).toEqual([{ seasonId: 'frontier_fleet_2026', grade: 1 }]);
      expect(theirs).not.toHaveProperty('ownedLooks');
      // A look the account no longer holds is not worn, even if it stays stored.
      owned.set(alice, ['frontier_portrait_frame']);
      expect((await read(app, 'Bob', 'Alice')).look).toEqual({ frame: 'frontier_portrait_frame' });
    } finally {
      await app.close();
    }
  });

  it('without the cosmetics source nothing is owned: a look is refused, the card has none', async () => {
    const { app } = await fixture();
    try {
      expect((await save(app, 'Alice', { frame: 'frontier_portrait_frame' })).statusCode).toBe(403);
      const card = await read(app, 'Bob', 'Alice');
      expect(card).not.toHaveProperty('look');
      expect(card).not.toHaveProperty('seasonMedals');
    } finally {
      await app.close();
    }
  });
});

describe('profile API authority and public projection', () => {
  it('rejects a NUL in a lookup before reaching storage', async () => {
    const { app } = await fixture();
    try {
      const result = await app.inject({
        url: '/profiles?login=Alice%00',
        headers: { authorization: 'Bob' },
      });
      expect(result.statusCode).toBe(400);
      expect(result.json()).toEqual({ error: 'E_BAD_REQUEST' });
    } finally {
      await app.close();
    }
  });

  it('shows a running premium as a frame to everyone, and a failed premium read leaves it off', async () => {
    let failing = false;
    const expiry = Date.now() + 60_000;
    const holders = new Set<string>();
    const { app, alice } = await fixture(async (id) => {
      if (failing) throw Error('meta down');
      return holders.has(id) ? expiry : null;
    });
    holders.add(alice);
    try {
      const read = async (who: string, login: string) =>
        (
          await app.inject({ url: `/profiles?login=${login}`, headers: { authorization: who } })
        ).json();
      expect((await read('Bob', 'Alice')).premium).toBe(true);
      expect(await read('Bob', 'Alice')).not.toHaveProperty('premiumUntil');
      expect(await read('Alice', 'Alice')).toMatchObject({ premium: true, premiumUntil: expiry });
      expect(await read('Alice', 'Bob')).not.toHaveProperty('premium');
      failing = true;
      const fallback = await read('Bob', 'Alice');
      expect(fallback.login).toBe('Alice');
      expect(fallback).not.toHaveProperty('premium');
    } finally {
      await app.close();
    }
  });

  it('only the session owner can save, and a different player sees the saved card', async () => {
    const { app, profiles, alice, bob } = await fixture();
    try {
      const look = defaultAppearance();
      look.portrait = 17;
      look.slots[6] = 'first';
      expect(
        (await app.inject({ method: 'POST', url: '/profiles/me', payload: look })).statusCode,
      ).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/profiles?login=Alice' })).statusCode).toBe(
        401,
      );
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/profiles/me',
            headers: { authorization: 'Alice' },
            payload: look,
          })
        ).statusCode,
      ).toBe(403);
      await profiles.credit('won', [{ accountId: alice, progress: { wins: 1, matches: 1 } }]);
      const saved = await app.inject({
        method: 'POST',
        url: '/profiles/me',
        headers: { authorization: 'Alice' },
        payload: look,
      });
      expect(saved.statusCode).toBe(200);
      const seen = await app.inject({
        method: 'GET',
        url: '/profiles?login=alice',
        headers: { authorization: 'Bob' },
      });
      // `ownedLooks` is the owner's wardrobe, never on someone else's card.
      expect(seen.json()).toEqual({ ...saved.json(), progress: { wins: 1 }, ownedLooks: undefined });
      expect(saved.json().progress).toEqual({ wins: 1, matches: 1 });
      expect(seen.body).not.toMatch(/private|email|passHash|accountId|sovereigns/);
      expect(await profiles.appearance(bob)).toEqual(defaultAppearance());
      await profiles.credit('promotion', [
        { accountId: alice, progress: { wins: 13, explored: 999 } },
      ]);
      const updated = (
        await app.inject({
          method: 'GET',
          url: '/profiles?login=Alice',
          headers: { authorization: 'Bob' },
        })
      ).json();
      expect(updated.slots[6]).toBe('first');
      expect(medalGrade('first', updated.progress)).toBe(2);
      expect(updated.progress).toEqual({ wins: 10 });
      expect((await profiles.progress(alice)).wins).toBe(14);
    } finally {
      await app.close();
    }
  });
  it('rejects forged counters/grades, target IDs, duplicate medals, URLs and oversized grids', async () => {
    const { app, profiles, alice } = await fixture();
    try {
      const look = defaultAppearance();
      for (const payload of [
        { ...look, progress: { wins: 999 } },
        { ...look, grade: 1 },
        { ...look, accountId: 'other' },
        { ...look, portrait: 'https://evil.test/p.png' },
        { ...look, portrait: 41 },
        { ...look, slots: Array(16).fill(null) },
        { ...look, slots: Array(15).fill('first') },
        { ...look, slots: ['__proto__', ...Array(14).fill(null)] },
      ]) {
        const r = await app.inject({
          method: 'POST',
          url: '/profiles/me',
          headers: { authorization: 'Alice' },
          payload,
        });
        expect(r.statusCode).toBe(400);
      }
      expect(await profiles.appearance(alice)).toEqual(look);
      expect(
        (await app.inject({ url: '/profiles?login=missing', headers: { authorization: 'Bob' } }))
          .statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });
});

it('counts only completed, seated accounts and handles coalition winners once', async () => {
  const profiles = new MemoryProfileStore();
  const state = createInitialState({ seed: 'profile', version: { data: '1', manifest: '1' } });
  for (const id of ['p1', 'p2', 'bot'])
    state.players[id] = {
      id,
      name: id,
      faction: '',
      resources: {},
      status: 'active',
      ...(id === 'bot' ? {} : { seated: true as const }),
    };
  state.match.winner = 'p1';
  state.match.winners = ['p1', 'p2'];
  state.match.rewards = {
    p1: { xp: 1, place: 1 },
    p2: { xp: 1, place: 1 },
    bot: { xp: 1, place: 3 },
  };
  const seats = async () => ({ p1: 'a', p2: 'b', bot: 'c' });
  await creditProfileMatch(profiles, seats, 'match', state);
  expect(await profiles.progress('a')).toEqual({});
  state.match.status = 'ended';
  await creditProfileMatch(profiles, seats, 'match', state);
  await creditProfileMatch(profiles, seats, 'match', state);
  expect(await profiles.progress('a')).toMatchObject({ matches: 1, wins: 1, teamWins: 1 });
  expect(await profiles.progress('b')).toMatchObject({ matches: 1, wins: 1, teamWins: 1 });
  expect(await profiles.progress('c')).toEqual({});
});

describe('tutorial medal claim', () => {
  it('credits a signed-in account exactly once, without XP, and the medal can be worn', async () => {
    const { app, profiles, commanders, alice, bob } = await fixture();
    try {
      const claim = (authorization?: string) =>
        app.inject({
          method: 'POST',
          url: '/profiles/rewards/tutorial',
          ...(authorization ? { headers: { authorization } } : {}),
        });
      expect((await claim()).statusCode).toBe(401);
      // The client's word is not enough: the server's own lesson record earns the medal.
      const refused = await claim('Alice');
      expect([refused.statusCode, refused.json()]).toEqual([403, { error: 'E_TUTORIAL_INCOMPLETE' }]);
      expect(await profiles.progress(alice)).toEqual({});
      const lessons = Object.fromEntries(PRACTICE_LESSONS.map((id) => [`lesson-${id}`, 1]));
      await profiles.credit('lessons', [{ accountId: alice, progress: lessons }]);
      const results = await Promise.all([claim('Alice'), claim('Alice'), claim('Alice')]);
      expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200]);
      expect(results[0]!.json()).toEqual({ medalId: 'tutorial' });
      expect(results[0]!.headers['cache-control']).toBe('no-store');
      expect(await profiles.progress(alice)).toEqual({ ...lessons, tutorial: 1 });
      expect(medalGrade('tutorial', await profiles.progress(alice))).toBe(3);
      expect(await commanders.xpOf(alice)).toBe(0);
      expect(await profiles.progress(bob)).toEqual({});
      const look = defaultAppearance();
      look.slots[0] = 'tutorial';
      const wear = (authorization: string) =>
        app.inject({
          method: 'POST',
          url: '/profiles/me',
          headers: { authorization },
          payload: look,
        });
      expect((await wear('Bob')).statusCode).toBe(403);
      expect((await wear('Alice')).statusCode).toBe(200);
      expect((await profiles.appearance(alice)).slots[0]).toBe('tutorial');
    } finally {
      await app.close();
    }
  });
});

it('public career exposes exact match counters and live accepted corporation membership only', async () => {
  const corporations = new MemoryCorpStore();
  const { app, profiles, alice } = await fixture(undefined, corporations);
  try {
    await profiles.credit('public-career', [
      { accountId: alice, progress: { matches: 7, wins: 3, explored: 999 } },
    ]);
    const created = await corporations.createCorp('Live Corp', alice, 'Alice');
    if (!created.ok) throw Error('fixture');
    const read = () =>
      app.inject({ url: '/profiles?login=Alice', headers: { authorization: 'Bob' } });
    const response = await read();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      statistics: { matches: 7, wins: 3 },
      career: null,
      corporation: { id: created.corpId, name: 'Live Corp' },
      progress: {},
    });
    expect(response.body).not.toMatch(/explored|:999|accountId|private@example/);
    await corporations.setRole(created.corpId, alice, 'recruit');
    expect((await read()).json().corporation).toBeNull();
    await corporations.removeCorp(created.corpId);
    expect((await read()).json().corporation).toBeNull();
  } finally {
    await app.close();
  }
});
it('corporation service failure leaves the profile readable with membership unknown', async () => {
  const { app } = await fixture(undefined, {
    membershipOf: async () => {
      throw Error('private');
    },
    getCorp: async () => null,
  });
  try {
    const response = await app.inject({
      url: '/profiles?login=Alice',
      headers: { authorization: 'Bob' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().corporation).toBeUndefined();
    expect(response.body).not.toContain('private');
  } finally {
    await app.close();
  }
});
