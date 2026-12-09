import { ACADEMY_ACTS, GALACTIC_LESSONS, PRACTICE_LESSONS } from '@void/protocol';
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { settleMedalRewards, type MedalRewardDeps } from './medalRewards';
import { MetaEconomy, medalReward } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { MemoryProfileStore } from './profileStore';
import { registerProfileApi } from './profileApi';
import { LESSON_MIN_MS } from './lessonTicket';
import {
  MemoryArsenalStore,
  MemoryCommanderStore,
  MemoryDropStore,
  MemoryUserStore,
  MemoryCorpStore,
} from './store';
import { loadDropTables, loadShippedData } from './scenario';

const data = loadShippedData();

function setup() {
  const catalog = loadMetaEconomyCatalog(data);
  const arsenal = new MemoryArsenalStore();
  const market = new MemoryMetaMarket(arsenal, () => 1_800_000_000_000);
  const store = new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), market);
  market.setEconomy(store);
  const economy = new MetaEconomy({
    store,
    catalog,
    dropTables: loadDropTables(data),
    now: () => 1_800_000_000_000,
  });
  const profiles = new MemoryProfileStore();
  const commanders = new MemoryCommanderStore();
  const deps: MedalRewardDeps = { profiles, commanders, economy, table: catalog.medals };
  return { catalog, economy, market, profiles, commanders, deps, store };
}

describe('medal rewards', () => {
  it('announces actual server-earned degrees once with the recipient identity', async () => {
    const f = setup();
    const users = new MemoryUserStore();
    const made = await users.createUser('NewsPilot', 'hash');
    if (!made.ok) throw Error('fixture');
    f.deps.news = { users, corps: new MemoryCorpStore() };
    await f.profiles.credit('medal-news-match', [{ accountId: made.userId, progress: { wins: 50 } }]);
    await settleMedalRewards(f.deps, made.userId);
    await settleMedalRewards(f.deps, made.userId);
    const news = await f.store.recentPlayerMedals(50);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ medalId: 'first', grade: 1, login: 'NewsPilot', corp: null });
    expect(JSON.stringify(news)).not.toContain(made.userId);
  });
  it('pays every reached degree, lower classes included, once; medals earned without play pay in full', async () => {
    const f = setup();
    // 10 wins reach «Первый рубеж» II, so class III pays too; registration and the
    // tutorial are the two medals earned without a match.
    await f.profiles.credit('m1', [
      { accountId: 'alice', progress: { wins: 10, registered: 1, tutorial: 1 } },
    ]);
    const warrants = await f.market.balance('alice');
    const granted = await settleMedalRewards(f.deps, 'alice');
    const { grades } = f.catalog.medals;
    expect(granted).toEqual([
      { medalId: 'first', grade: 3, ...grades[3] },
      { medalId: 'first', grade: 2, ...grades[2] },
      { medalId: 'contribution', grade: 3, xp: 200, sovereigns: 5000, warrants: 20 },
      { medalId: 'tutorial', grade: 3, ...grades[3] },
    ]);
    expect(await f.commanders.xpOf('alice')).toBe(200 + grades[3].xp * 2 + grades[2].xp);
    expect((await f.economy.readModel('alice')).sovereigns).toBe(
      5000 + grades[3].sovereigns * 2 + grades[2].sovereigns,
    );
    expect((await f.market.balance('alice')) - warrants).toBe(
      grades[3].warrants * 3 + grades[2].warrants,
    );
    // Nothing new reached — nothing paid, XP unchanged.
    expect(await settleMedalRewards(f.deps, 'alice')).toEqual([]);
    expect((await f.economy.readModel('alice')).sovereigns).toBe(5000 + grades[3].sovereigns * 2 + grades[2].sovereigns);
    expect(await f.commanders.xpOf('alice')).toBe(200 + grades[3].xp * 2 + grades[2].xp);
    // The next degree pays alone.
    await f.profiles.credit('m2', [{ accountId: 'alice', progress: { wins: 40 } }]);
    expect(await settleMedalRewards(f.deps, 'alice')).toEqual([
      { medalId: 'first', grade: 1, ...grades[1] },
    ]);
  });

  it('splits the tutorial budget over first clears and the full operation, including concurrent retries', async () => {
    const f = setup();
    const id = 'pilot';
    const warrants = await f.market.balance(id);
    const pay = (lesson?: (typeof GALACTIC_LESSONS)[number]) => settleMedalRewards(f.deps, id, lesson);
    await Promise.all([pay('navigation'), pay('navigation')]);
    expect(await f.commanders.xpOf(id)).toBe(5);
    expect((await f.economy.readModel(id)).sovereigns).toBe(1);
    expect((await f.market.balance(id)) - warrants).toBe(2);
    await f.profiles.credit('tutorial:' + id, [{ accountId: id, progress: { tutorial: 1 } }]);
    await Promise.all([pay('missile'), pay()]);
    await Promise.all(PRACTICE_LESSONS.map(pay));
    expect(await f.commanders.xpOf(id)).toBe(50);
    expect((await f.economy.readModel(id)).sovereigns).toBe(10);
    expect((await f.market.balance(id)) - warrants).toBe(20);
  });

  it('recovers a legacy XP payment interrupted before the wallet credit', async () => {
    const f = setup();
    await f.commanders.creditMatch('medal-xp:pilot:tutorial:3', [{ accountId: 'pilot', xp: 50 }]);
    await f.profiles.credit('tutorial:pilot', [{ accountId: 'pilot', progress: { tutorial: 1 } }]);
    await settleMedalRewards(f.deps, 'pilot', 'assault');
    await settleMedalRewards(f.deps, 'pilot');
    expect(await f.commanders.xpOf('pilot')).toBe(50);
    expect((await f.economy.readModel('pilot')).sovereigns).toBe(10);
  });

  it('accepts only named lessons for the authenticated account and awards the collection once', async () => {
    const f = setup();
    const app = Fastify();
    let now = 1_765_000_000_000;
    registerProfileApi(app, {
      profiles: f.profiles, users: new MemoryUserStore(), commanders: f.commanders,
      medalRewards: (id, lesson) => settleMedalRewards(f.deps, id, lesson),
      identify: async req => req.headers.authorization === 'Pilot' ? { accountId: 'pilot', login: 'pilot' } : null,
      lessonTicketSecret: 'test', now: () => now,
    });
    const start = async (id: string) => (await app.inject({ method: 'POST',
      url: `/profiles/rewards/tutorial/${id}/start`, headers: { authorization: 'Pilot' } })).json().ticket as string;
    const tickets = Object.fromEntries(await Promise.all(GALACTIC_LESSONS.map(async (id) => [id, await start(id)])));
    const claim = (id: string, auth = 'Pilot', ticket = tickets[id]) => app.inject({ method: 'POST',
      url: '/profiles/rewards/tutorial/' + id, headers: { authorization: auth }, payload: { ticket } });
    try {
      expect((await claim('navigation', '')).statusCode).toBe(401);
      expect((await claim('unknown')).statusCode).toBe(400);
      // Without the server's start, too fast, or with another lesson's ticket: nothing is paid.
      expect((await claim('hold-yard', 'Pilot', '')).json()).toEqual({ error: 'E_LESSON_TICKET' });
      expect((await claim('hold-yard', 'Pilot', tickets['trade'])).statusCode).toBe(403);
      expect((await claim('hold-yard')).json()).toEqual({ error: 'E_LESSON_TOO_SOON' });
      expect((await claim('hold-yard')).statusCode).toBe(409);
      expect(await f.commanders.xpOf('pilot')).toBe(0);
      now += LESSON_MIN_MS;
      const before = await f.market.balance('pilot');
      await Promise.all([claim('hold-yard'), claim('hold-yard')]);
      expect((await f.economy.readModel('pilot')).sovereigns).toBe(300);
      expect(await f.market.balance('pilot') - before).toBe(300);
      expect(await f.commanders.xpOf('pilot')).toBe(60);
      expect((await claim('air-operation')).statusCode).toBe(200);
      expect((await claim('air-operation')).statusCode).toBe(200);
      expect((await f.economy.readModel('pilot')).sovereigns).toBe(600);
      expect(await f.market.balance('pilot') - before).toBe(600);
      expect(await f.commanders.xpOf('pilot')).toBe(120);
      for (const id of GALACTIC_LESSONS) expect((await claim(id)).statusCode).toBe(200);
      await claim('navigation');
      expect(await f.profiles.progress('pilot')).toMatchObject({ tutorial: 1, 'lesson-navigation': 1 });
      // One payment of 300 ◆, 300 ⌖ and 60 XP per academy act (`ACADEMY_ACTS`), plus the
      // ten exercises sharing the tutorial medal's payment (50 XP, 10 ◆, 20 ⌖).
      const acts = ACADEMY_ACTS.length;
      expect(await f.commanders.xpOf('pilot')).toBe(60 * acts + 50);
      expect((await f.economy.readModel('pilot')).sovereigns).toBe(300 * acts + 10);
      expect(await f.market.balance('pilot') - before).toBe(300 * acts + 20);
    } finally { await app.close(); }
  });
  it('a medal listed in medals.sovereignsOnly pays its Sovereigns only', () => {
    const { grades } = setup().catalog.medals;
    const table = { grades, sovereignsOnly: ['tutorial'] };
    expect(medalReward(table, { medalId: 'tutorial', grade: 3 })).toEqual({
      medalId: 'tutorial',
      grade: 3,
      sovereigns: grades[3].sovereigns,
      warrants: 0,
      xp: 0,
    });
    expect(medalReward(table, { medalId: 'first', grade: 3 })).toEqual({
      medalId: 'first',
      grade: 3,
      ...grades[3],
    });
  });

  it('a failed economy step leaves the degree unpaid, and the retry does not pay XP twice', async () => {
    const f = setup();
    await f.profiles.credit('m1', [{ accountId: 'bob', progress: { wins: 1 } }]);
    const failing: MedalRewardDeps = {
      ...f.deps,
      economy: {
        claimTrainingLesson: (id, lesson) => f.economy.claimTrainingLesson(id, lesson),
        unpaidMedals: (id, earned) => f.economy.unpaidMedals(id, earned),
        claimMedals: async () => ({ ok: false, code: 'E_META_LIMIT' }),
      },
    };
    await expect(settleMedalRewards(failing, 'bob')).rejects.toThrow('E_META_LIMIT');
    const { grades } = f.catalog.medals;
    expect(await f.commanders.xpOf('bob')).toBe(grades[3].xp);
    expect(await settleMedalRewards(f.deps, 'bob')).toEqual([
      { medalId: 'first', grade: 3, ...grades[3] },
    ]);
    expect(await f.commanders.xpOf('bob')).toBe(grades[3].xp);
  });

  it('POST /profiles/rewards/medals pays the signed-in account and names the grant', async () => {
    const f = setup();
    const app = Fastify();
    const users = new MemoryUserStore();
    const alice = await users.createUser('Alice', 'private-hash');
    if (!alice.ok) throw new Error('fixture');
    registerProfileApi(app, {
      profiles: f.profiles,
      users,
      commanders: f.commanders,
      medalRewards: (accountId) => settleMedalRewards(f.deps, accountId),
      identify: async (request) =>
        request.headers.authorization === 'Alice'
          ? { accountId: alice.userId, login: 'Alice' }
          : null,
    });
    try {
      await f.profiles.credit('m1', [{ accountId: alice.userId, progress: { worlds: 1 } }]);
      const claim = (authorization?: string) =>
        app.inject({
          method: 'POST',
          url: '/profiles/rewards/medals',
          ...(authorization ? { headers: { authorization } } : {}),
        });
      expect((await claim()).statusCode).toBe(401);
      const first = await claim('Alice');
      expect(first.statusCode).toBe(200);
      expect(first.headers['cache-control']).toBe('no-store');
      expect(first.json()).toEqual({
        granted: [{ medalId: 'colony', grade: 3, ...f.catalog.medals.grades[3] }],
      });
      expect((await claim('Alice')).json()).toEqual({ granted: [] });
    } finally {
      await app.close();
    }
  });
});
