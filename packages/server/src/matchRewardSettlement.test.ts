import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { activeHeroCardIds, heroCardIds, heroCardDropChance, type HeroCardRanks } from '@void/shared-core';
import { officialRewardPolicy } from './matchRewardPolicy';
import { describe, expect, it, vi } from 'vitest';
import { MetaEconomy, type MatchRewardFacts } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { MemoryMetaEconomyStore, PostgresMetaEconomyStore, type MetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { MemoryArsenalStore, MemoryDropStore, migrate } from './store';
import { loadDropTables, loadShippedData } from './scenario';

const data = loadShippedData();
function fixture() {
  const catalog = loadMetaEconomyCatalog(data);
  const arsenal = new MemoryArsenalStore();
  const drops = new MemoryDropStore();
  const market = new MemoryMetaMarket(arsenal);
  const store = new MemoryMetaEconomyStore(arsenal, drops, market);
  market.setEconomy(store);
  const now = catalog.seasons[0]!.startsAt + 1000;
  const startService = (backend: MetaEconomyStore = store) => new MetaEconomy({
    store: backend,
    catalog,
    dropTables: loadDropTables(data),
    now: () => now,
  });
  const facts = (matchId = 'reward_match'): MatchRewardFacts => ({
    matchId,
    accountId: 'alice',
    kind: 'final',
    place: 4,
    participation: true,
    occurredAt: now,
    finalReward: {
      policy: structuredClone(catalog.finalMatch!),
      reason: 'eliminated',
      score: 601,
      kills: 37,
      veteranPoints: 0,
      seed: '1'.repeat(64),
    },
  });
  return { catalog, arsenal, drops, market, store, service: startService(), startService, facts };
}

describe('final match rewards', () => {
  it('routes official PvP rolls without changing the saved pool or creating a personal copy', async () => {
    for (const member of [true, false]) {
      const f = fixture();
      const facts = f.facts();
      facts.finalReward!.policy.materialPool = [{ materialId: 'command_cores', weight: 1 }];
      facts.treasury = member ? { corpId: 'c', name: 'C', login: 'Alice' } : null;
      const result = await f.service.settle(facts);
      expect(result).toMatchObject({ ok: true, receipt: member
        ? { treasury: { name: 'C', amounts: { command_cores: facts.finalReward!.policy.baseMaterialCount } } }
        : { corpUnassigned: true } });
      const account = await f.store.read('alice');
      expect(account.materials.some(l => l.materialId === 'command_cores')).toBe(false);
      expect(account.mailbox?.find(letter => letter.source === 'match')?.materials).toEqual({});
      expect(await f.service.settle(facts)).toEqual(result);
      expect((await f.store.read('corp:c')).corpMaterials?.history.length ?? 0).toBe(member ? 1 : 0);
    }
  });

  it('pays an eliminated fighter half-score gold, base materials and base plus rounded kill currency', async () => {
    const f = fixture();
    const facts = f.facts();
    facts.finalReward!.policy.moduleChance = 0;
    facts.finalReward!.policy.maxSovereigns = 1000;
    const result = await f.service.settle(facts);
    expect(result).toMatchObject({
      ok: true,
      receipt: {
        sovereignsGranted: 300,
        warrants: 12,
        matchReward: {
          reason: 'eliminated',
          score: 601,
          kills: 37,
          baseWarrants: 5,
          killWarrants: 7,
          baseMaterials: 3,
          veteranMaterials: 0,
        },
      },
    });
    expect((await f.store.read('alice')).sovereigns).toBe(300);
    expect(await f.market.balance('alice')).toBe(62); // 12 for the match + 50 ⌖ of the season track's level 2
    expect(
      (await f.store.read('alice')).materials
        .filter((m) => m.source === 'match')
        .reduce((sum, m) => sum + m.quantity, 0),
    ).toBe(3);
    expect((await f.service.matchRewards('alice', facts.matchId)).finalReady).toBe(true);
  });

  it.each([
    [0, 0],
    [199, 99],
    [200, 100],
    [601, 100],
    [100_000, 100],
  ])('caps score %i at the shipped per-match ceiling: %i Sovereigns', async (score, expected) => {
    const f = fixture();
    const facts = f.facts();
    facts.finalReward!.score = score;
    expect(await f.service.settle(facts)).toMatchObject({
      ok: true,
      receipt: { sovereignsGranted: expected, matchReward: { maxSovereigns: 100 } },
    });
    expect((await f.store.read('alice')).sovereigns ?? 0).toBe(expected);
  });

  it.each([
    [0, 5],
    [4, 5],
    [5, 6],
    [37, 12],
    [1000, 205],
  ])('rounds %i destroyed units once, to %i total warrants', async (kills, expected) => {
    const f = fixture();
    const facts = f.facts();
    facts.finalReward!.kills = kills;
    expect(await f.service.settle(facts)).toMatchObject({
      ok: true,
      receipt: { warrants: expected },
    });
  });

  it('caps a small veteran bonus and grants at most one module, using the persisted seed', async () => {
    const f = fixture();
    const facts = f.facts();
    facts.finalReward!.reason = 'active';
    facts.finalReward!.veteranPoints = 1000;
    facts.finalReward!.policy.moduleChance = 1;
    const results = await Promise.all(Array.from({ length: 4 }, () => f.service.settle(facts)));
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toMatchObject({
      ok: true,
      receipt: { matchReward: { veteranMaterials: 3 }, drop: { kind: 'module', forced: false } },
    });
    expect(
      (await f.store.read('alice')).materials
        .filter((m) => m.source === 'match')
        .reduce((sum, m) => sum + m.quantity, 0),
    ).toBe(6);
    expect((await f.arsenal.listOf('alice')).filter((item) => item.origin === 'drop')).toHaveLength(
      1,
    );
    expect(await f.market.balance('alice')).toBe(62); // 12 for the match + 50 ⌖ of the season track's level 2
    expect(
      await f.service.settle({ ...facts, finalReward: { ...facts.finalReward!, kills: 100 } }),
    ).toEqual({ ok: false, code: 'E_IDEMPOTENCY_CONFLICT' });
  });

  it.each(['inactive', 'no-contribution'] as const)(
    'stores a final zero receipt for %s rather than waiting forever',
    async (reason) => {
      const f = fixture();
      const facts = f.facts();
      facts.participation = false;
      facts.finalReward!.reason = reason;
      facts.finalReward!.policy.moduleChance = 1;
      const first = await f.service.settle(facts);
      expect(first).toMatchObject({
        ok: true,
        receipt: { sovereignsGranted: 0, warrants: 0, matchReward: { reason } },
      });
      expect(await f.service.settle(facts)).toEqual(first);
      expect(await f.market.balance('alice')).toBe(0);
      expect((await f.store.read('alice')).materials).toEqual([]);
      expect(await f.arsenal.listOf('alice')).toEqual([]);
      expect((await f.service.matchRewards('alice', facts.matchId)).finalReady).toBe(true);
    },
  );

  it('rolls back the entire grant if inventory storage fails and safely retries after recovery', async () => {
    const f = fixture();
    const facts = f.facts();
    facts.finalReward!.policy.moduleChance = 1;
    vi.spyOn(f.arsenal, 'grant').mockRejectedValueOnce(new Error('storage failure'));
    await expect(f.service.settle(facts)).rejects.toThrow('storage failure');
    expect((await f.store.read('alice')).sovereigns ?? 0).toBe(0);
    expect(await f.market.balance('alice')).toBe(0);
    expect((await f.service.matchRewards('alice', facts.matchId)).finalReady).toBe(false);
    expect(await f.service.settle(facts)).toMatchObject({
      ok: true,
      receipt: { sovereignsGranted: 100, warrants: 12 },
    });
    expect(await f.arsenal.listOf('alice')).toHaveLength(1);
  });

  it('has the same module chance for winners and eliminated players and no inherited four-match guarantee', async () => {
    const f = fixture();
    for (const place of [1, 4, 20]) {
      const facts = f.facts(`place_${place}`);
      facts.place = place;
      facts.finalReward!.policy.moduleChance = 0;
      for (let i = 0; i < 5; i++) {
        const result = await f.service.settle({ ...facts, matchId: `place_${place}_${i}` });
        expect(result).toMatchObject({
          ok: true,
          receipt: { drop: null, dropOdds: { chance: 0, forced: false } },
        });
      }
    }
    expect((await f.arsenal.listOf('alice')).filter((item) => item.origin === 'drop')).toEqual([]);
    const odds = (await f.service.readModel('alice')).drops!;
    expect(odds).toMatchObject({ pityAfter: 0, byPlace: [{ maxPlace: 999, chance: 0.05 }] });
  });

  it('rejects invalid or contradictory evidence without reserving the reward identity', async () => {
    const f = fixture();
    const facts = f.facts();
    const invalid = [
      { ...facts, kind: 'stage' as const, stage: 1 },
      { ...facts, participation: false },
      { ...facts, finalReward: { ...facts.finalReward!, kills: -1 } },
      { ...facts, finalReward: { ...facts.finalReward!, seed: 'client' } },
    ];
    for (const candidate of invalid)
      expect(await f.service.settle(candidate)).toEqual({ ok: false, code: 'E_META_FACTS' });
    expect(await f.service.settle(facts)).toMatchObject({ ok: true });
  });
});

it.each([1, 3] as const)('pays %i named tokens once to a hero with stars left to earn', async count => {
  const f = fixture();
  await f.store.transaction(['alice'], async tx => {
    tx.account('alice').heroProgress = { commander: { stars: 4, tokens: 0 }, vanguard: { stars: 1, tokens: 10 }, scientist: { stars: 2, tokens: 0 } };
  });
  const facts = f.facts();
  facts.finalReward!.heroTokenCount = count;
  const [first, retry] = await Promise.all([f.service.settle(facts), f.service.settle(facts)]);
  expect(retry).toEqual(first);
  expect(first).toMatchObject({ receipt: { matchReward: { heroTokens: { hero: 'ravager', count } } } });
  expect((await f.store.read('alice')).heroProgress!.ravager).toEqual({ stars: 1, tokens: count });
});

it('settles named collection rewards once and leaves the private match outside the account economy', async () => {
  const f = fixture();
  const facts = f.facts();
  facts.finalReward!.policy.commanderCollection = 1;
  facts.finalReward!.formatFactor = 15000;
  expect(await f.service.settle({ ...facts, matchId: 'private-test' })).toMatchObject({ ok: false });
  expect((await f.store.read('alice')).mailbox).toBeUndefined();
  const [a, b] = await Promise.all([f.service.settle(facts), f.service.settle(facts)]);
  expect(b).toEqual(a);
  if (!a.ok) throw Error(a.code);
  const grant = a.receipt.matchReward!.collectionReward!;
  expect(grant.hero).toBeTruthy();
  expect(grant.copies === 1 || grant.shards === 40).toBe(true);
  const account = await f.store.read('alice');
  expect(account.mailbox?.filter(letter => letter.source === 'match')).toHaveLength(1);
  expect(account.mailbox![0]?.claimedAt).toBeDefined();
  expect(account.scientistShards?.[grant.scientist!]).toBe(grant.scientistShards);
});

it('credits a pursuit card once per eligible final, up to account level IV', async () => {
  const f = fixture();
  for (let copy = 1; copy <= 5; copy++) {
    const facts = f.facts('reward_skill_' + copy);
    facts.finalReward!.policy.commanderCollection = 1;
    facts.finalReward!.seed = '0000000000000000000000000000000000000000000000000000000000000033';
    const [first, retry] = await Promise.all([f.service.settle(facts), f.service.settle(facts)]);
    expect(retry).toEqual(first);
    if (!first.ok) throw Error(first.code);
    expect(first.receipt.matchReward!.collectionReward?.pursuitRank).toBe(copy <= 4 ? copy : undefined);
    expect((await f.store.read('alice')).pursuitRank).toBe(Math.min(4, copy));
  }
});

/** Fixed seeds exercise real SHA-256 reward streams, including simultaneous hits. */
function cardMatch(f: ReturnType<typeof fixture>, seed: string, matchId?: string) {
  const facts = f.facts(matchId);
  facts.finalReward!.policy = officialRewardPolicy(facts.finalReward!.policy, 1)!;
  facts.finalReward!.seed = seed.padStart(64, '0');
  return facts;
}

// Real seeds with a successful second roll, one in each of the sixteen equal V2
// ticket intervals. The same seeds cover all eight equal V1 intervals.
const weightedCases = [
  ['bcf', 'rally', 'rally'], ['1b3', 'rally', 'scan'],
  ['31f', 'scan', 'bulwark'], ['389', 'scan', 'bulwark'],
  ['fc', 'bulwark', 'annihilate'], ['67a', 'bulwark', 'annihilate'],
  ['c88', 'annihilate', 'recall'], ['f2', 'annihilate', 'corridor'],
  ['34', 'recall', 'warp_jump'], ['169', 'recall', 'decoy_signal'],
  ['19f', 'corridor', 'rally_beacon'], ['13', 'corridor', 'rally_beacon'],
  ['a37', 'warp_jump', 'vanguard_impulse'], ['5a', 'warp_jump', 'vanguard_impulse'],
  ['19a', 'decoy_signal', 'field_lab'], ['1a7', 'decoy_signal', 'field_lab'],
] as const;

it.each(weightedCases)('maps seed %s to V1 %s or V2 %s according to the creation policy', async (seed, oldCard, newCard) => {
  const f = fixture();
  for (const [version, expected] of [[1, oldCard], [2, newCard]] as const) {
    const facts = cardMatch(f, seed, 'version_' + version);
    expect(facts.finalReward!.policy.heroSkillCards).toBe(2);
    facts.finalReward!.policy.heroSkillCards = version;
    const result = await f.service.settle(facts);
    if (!result.ok) throw Error(result.code);
    expect(result.receipt.matchReward!.collectionReward?.skillCard?.id).toBe(expected);
  }
});

it('records a card in the account, final and mailbox exactly once, even when delivered again after restart', async () => {
  const f = fixture();
  const facts = cardMatch(f, '13');
  const first = await f.service.settle(facts);
  if (!first.ok) throw Error(first.code);
  const card = first.receipt.matchReward!.collectionReward!.skillCard!;
  expect(card.id).toBe('rally_beacon');
  expect(card.rank).toBe(1);
  expect(first.receipt.matchReward!.collectionReward!.pursuitRank).toBeUndefined();
  const restarted = f.startService();
  expect(await restarted.settle(facts)).toEqual(first);
  expect((await restarted.matchRewards('alice', facts.matchId)).receipts).toEqual([first.receipt]);
  const account = await f.store.read('alice');
  expect(account.skillRanks).toEqual({ [card.id]: 1 });
  expect(account.mailbox?.filter(letter => letter.collection?.skillCard)).toHaveLength(1);
  expect(account.mailbox?.find(letter => letter.source === 'match')?.collection?.skillCard).toEqual(card);
});

it('keeps the original pursuit hit when both streams hit, then awards from the remaining pool at pursuit IV', async () => {
  const f = fixture();
  await f.store.transaction(['alice'], async tx => { tx.account('alice').pursuitRank = 3; });
  const first = await f.service.settle(cardMatch(f, '165b', 'overlap'));
  if (!first.ok) throw Error(first.code);
  expect(first.receipt.matchReward!.collectionReward!.pursuitRank).toBe(4);
  expect(first.receipt.matchReward!.collectionReward!.skillCard).toBeUndefined();
  expect((await f.store.read('alice')).skillRanks).toBeUndefined();
  const next = await f.service.settle(cardMatch(f, '165b', 'after_cap'));
  if (!next.ok) throw Error(next.code);
  expect(next.receipt.matchReward!.collectionReward!.pursuitRank).toBeUndefined();
  expect(next.receipt.matchReward!.collectionReward!.skillCard?.rank).toBe(1);
});

it('selects only ranks below IV, then stops when the pool is exhausted', async () => {
  const f = fixture();
  const remaining = 'field_lab';
  await f.store.transaction(['alice'], async tx => {
    tx.account('alice').skillRanks = Object.fromEntries(heroCardIds.map(id => [id, id === remaining ? 2 : 4]));
  });
  for (const expected of [3, 4, undefined]) {
    const paid = await f.service.settle(cardMatch(f, '13', 'pool_' + String(expected)));
    if (!paid.ok) throw Error(paid.code);
    const grant = paid.receipt.matchReward!.collectionReward!;
    expect(grant.skillCard).toEqual(expected ? { id: remaining, rank: expected } : undefined);
    expect((await f.store.read('alice')).skillRanks?.[remaining]).toBe(expected ?? 4);
  }
});

it('keeps a completed V1 pool empty when only passive cards are missing', async () => {
  const f = fixture();
  await f.store.transaction(['alice'], async tx => {
    tx.account('alice').skillRanks = Object.fromEntries(activeHeroCardIds.map(id => [id, 4]));
  });
  const facts = cardMatch(f, '13');
  facts.finalReward!.policy.heroSkillCards = 1;
  const result = await f.service.settle(facts);
  if (!result.ok) throw Error(result.code);
  expect(result.receipt.matchReward?.collectionReward?.skillCard).toBeUndefined();
});

it('grants no new card for a private world, ineligible participant, missed roll, or old policy', async () => {
  const f = fixture();
  const privateMatch = cardMatch(f, '13', 'private-world');
  expect(await f.service.settle(privateMatch)).toEqual({ ok: false, code: 'E_NOT_PARTICIPATING' });
  const old = cardMatch(f, '13', 'old_collection');
  delete old.finalReward!.policy.heroSkillCards;
  const custom = f.facts('custom');
  custom.finalReward!.policy = officialRewardPolicy(custom.finalReward!.policy, 1, false)!;
  custom.finalReward!.seed = old.finalReward!.seed;
  const inactive = cardMatch(f, '13', 'inactive');
  inactive.finalReward!.reason = 'inactive';
  inactive.participation = false;
  for (const facts of [old, custom, inactive, cardMatch(f, '0', 'missed')]) {
    const result = await f.service.settle(facts);
    if (!result.ok) throw Error(result.code);
    expect(result.receipt.matchReward?.collectionReward?.skillCard).toBeUndefined();
  }
  expect((await f.store.read('alice')).skillRanks).toBeUndefined();
});


it.skipIf(!process.env.DATABASE_URL)('recovers the same paid skill card and mail on a fresh PostgreSQL connection', async () => {
  const f = fixture();
  const facts = cardMatch(f, '13');
  facts.accountId = 'card-' + randomUUID();
  async function settle(restart: boolean) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      if (!restart) await migrate(pool);
      const store = new PostgresMetaEconomyStore(pool);
      const result = await f.startService(store).settle(facts);
      if (!result.ok) throw Error(result.code);
      const card = result.receipt.matchReward?.collectionReward?.skillCard;
      expect(card?.rank).toBe(1);
      const account = await store.read(facts.accountId);
      expect(account.skillRanks).toEqual({ [card!.id]: 1 });
      expect(account.mailbox?.filter(mail => mail.collection?.skillCard)).toHaveLength(1);
      return result.receipt;
    } finally {
      await pool.end();
    }
  }
  const first = await settle(false);
  expect(await settle(true)).toEqual(first);
});


it('reports per-final odds after the pursuit roll and removes completed cards from the denominator', () => {
  expect(heroCardDropChance('pursuit', {})).toBe(0.01);
  expect(heroCardDropChance('vanguard_impulse', {})).toBeCloseTo(0.0012375, 12);
  expect(heroCardDropChance('scan', {})).toBeCloseTo(0.00061875, 12);
  const ranks: HeroCardRanks = Object.fromEntries(heroCardIds.map(id => [id, 4]));
  ranks.field_lab = 2;
  ranks.scan = 3;
  expect(heroCardDropChance('field_lab', ranks, 4)).toBeCloseTo(0.01 * 2 / 3, 12);
  expect(heroCardDropChance('scan', ranks, 4)).toBeCloseTo(0.01 / 3, 12);
  expect(heroCardDropChance('pursuit', ranks, 4)).toBe(0);
  expect(heroCardDropChance('annihilate', ranks, 4)).toBe(0);
  ranks.field_lab = ranks.scan = 4;
  expect(heroCardDropChance('scan', ranks, 4)).toBe(0);
});
