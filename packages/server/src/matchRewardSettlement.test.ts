import { describe, expect, it, vi } from 'vitest';
import { MetaEconomy, type MatchRewardFacts } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { MemoryArsenalStore, MemoryDropStore } from './store';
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
  const service = new MetaEconomy({
    store,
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
  return { catalog, arsenal, drops, market, store, service, facts };
}

describe('final match rewards', () => {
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
    tx.account('alice').heroProgress = { commander: { stars: 4, tokens: 0 }, vanguard: { stars: 1, tokens: 10 } };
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
