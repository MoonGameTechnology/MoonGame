import { careerOwners, emptyCareer } from './playerCareer';
import Fastify from 'fastify';
import { registerMetaEconomyApi } from './metaEconomyApi';
import { officialRewardPolicy } from './matchRewardPolicy';
import { describe, expect, it, vi } from 'vitest';
import { createInitialState } from '@void/shared-core';
import { MemoryArsenalStore, MemoryDropStore, MemoryMatchStore, type MatchSnapshot } from './store';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { createMetaRewardDelivery } from './metaEconomyDelivery';
import { MetaEconomy, type MatchRewardFacts } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { loadDropTables, loadShippedData } from './scenario';
import { rewardPlayerKey } from './matchRewardProgress';

const data = loadShippedData();
function fixture(seats: Record<string, string> = { p1: 'alice' }) {
  const catalog = loadMetaEconomyCatalog(data);
  const state = createInitialState({
    seed: 'delivery-final',
    version: { data: data.version, manifest: 'test' },
  });
  state.players.p1 = {
    id: 'p1',
    name: 'A',
    faction: 'vanguard',
    resources: {},
    claimedAt: 0,
    seated: true,
    status: 'active',
  };
  const hour = 3_600_000;
  const snapshot: MatchSnapshot = {
    matchId: 'match',
    seq: 1,
    status: 'ongoing',
    state,
    dataVersion: data.version,
    matchRewardProgress: {
      policy: structuredClone(catalog.finalMatch!),
      players: {
        [rewardPlayerKey('p1', 0)]: {
          accountId: 'alice',
          claimedAt: 0,
          startedAt: 0,
          orders: 2,
          lastOrderAt: 9 * hour,
          peakScore: 601,
          kills: 37,
          veteranPoints: 0,
          battles: ['defense'],
        },
      },
    },
  };
  const arsenal = new MemoryArsenalStore();
  const market = new MemoryMetaMarket(arsenal);
  const store = new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), market);
  const matches = new MemoryMatchStore();
  const service = new MetaEconomy({ store, catalog, dropTables: loadDropTables(data) });
  const settle = vi.fn((facts: MatchRewardFacts) => service.settle(facts));
  const delivery = () =>
    createMetaRewardDelivery({
      store,
      matches,
      seats: () => async () => seats,
      settle,
      stageCount: 2,
      participation: catalog.rewards.participation,
      onError: (error) => {
        throw error;
      },
    });
  const finish = (): void => {
    snapshot.status = 'ended';
    snapshot.endedAt = catalog.seasons[0]!.startsAt + 1000;
    state.time = 100 * hour;
    state.match.status = 'ended';
    state.match.endedAt = state.time;
    state.match.rewards = { p1: { place: 4, xp: 40 } };
  };
  return { snapshot, finish, store, market, matches, service, settle, delivery, hour, catalog };
}

describe('deferred rewards for active eliminated players', () => {
  it.each([[1, 99, false], [2, 1, false], [2, 99, true]] as const)(
    'matches like payouts to the final ruling before and after settlement (%i orders, hour %i)',
    async (orders, lastHour, eligible) => {
      const f = fixture();
      const delivery = f.delivery();
      f.finish();
      const row = f.snapshot.matchRewardProgress!.players[rewardPlayerKey('p1', 0)]!;
      row.orders = orders;
      row.lastOrderAt = lastHour * f.hour;
      const check = () => delivery.canRewardLike(f.snapshot, 'p1', 'alice');
      expect(await check()).toBe(eligible);
      expect(await delivery.canRewardLike(f.snapshot, 'p1', 'bob')).toBe(false);
      await delivery.deliver(f.snapshot);
      expect(f.settle.mock.calls[0]![0].participation).toBe(eligible);
      expect(await check()).toBe(eligible);
    },
  );

  it('pays nothing at intermediate stages or personal defeat, then automatically pays after the full match', async () => {
    const f = fixture();
    const delivery = f.delivery();
    await delivery.deliver(f.snapshot);
    f.snapshot.state.players.p1!.status = 'defeated';
    const row = f.snapshot.matchRewardProgress!.players[rewardPlayerKey('p1', 0)]!;
    row.eliminated = true;
    row.endedAt = 10 * f.hour;
    await delivery.deliver(f.snapshot);
    expect(f.settle).not.toHaveBeenCalled();
    f.finish();
    await delivery.deliver(f.snapshot);
    expect(f.settle).toHaveBeenCalledOnce();
    expect(f.settle.mock.calls[0]![0]).toMatchObject({
      kind: 'final',
      participation: true,
      finalReward: { reason: 'eliminated', score: 601, kills: 37 },
    });
    expect(await f.market.balance('alice')).toBe(62); // 12 for the match + 50 ⌖ of the season track's level 2
  });

  it('reuses the committed seed/facts across a failed settlement, restart, delayed sweep and repeated read', async () => {
    const f = fixture();
    f.finish();
    f.snapshot.matchRewardProgress!.players[rewardPlayerKey('p1', 0)]!.lastOrderAt = 99 * f.hour;
    await f.matches.save(f.snapshot);
    f.settle.mockRejectedValueOnce(new Error('temporary failure'));
    await expect(f.delivery().deliver(f.snapshot)).rejects.toThrow('temporary failure');
    const before = structuredClone(f.settle.mock.calls[0]![0]);
    await f.delivery().sweep();
    expect(f.settle.mock.calls[1]![0]).toEqual(before);
    const view = await f.service.matchRewards('alice', 'match');
    expect(view.finalReady).toBe(true);
    await f.delivery().sweep();
    expect(await f.service.matchRewards('alice', 'match')).toEqual(view);
    expect(await f.market.balance('alice')).toBe(62); // 12 for the match + 50 ⌖ of the season track's level 2
  });

  it('stores a reason for an abandoned player and never pays for a previous account tenure', async () => {
    const f = fixture();
    f.finish();
    await f.delivery().deliver(f.snapshot);
    expect((await f.service.matchRewards('alice', 'match')).receipts[0]?.matchReward?.reason).toBe(
      'inactive',
    );
    expect(await f.market.balance('alice')).toBe(0);
    const other = fixture();
    other.finish();
    const row = other.snapshot.matchRewardProgress!.players[rewardPlayerKey('p1', 0)]!;
    row.accountId = 'previous-account';
    row.lastOrderAt = 100 * other.hour;
    await other.delivery().deliver(other.snapshot);
    expect(other.settle.mock.calls[0]![0].finalReward?.reason).toBe('no-contribution');
    expect(await other.market.balance('alice')).toBe(0);
  });

  it('keeps the match-pinned policy after a deployment changes future match rates', async () => {
    const f = fixture();
    f.finish();
    const ledger = f.snapshot.matchRewardProgress!;
    f.catalog.finalMatch!.baseWarrants = 200;
    ledger.players[rewardPlayerKey('p1', 0)]!.lastOrderAt = 99 * f.hour;
    await f.delivery().deliver(f.snapshot);
    expect(await f.market.balance('alice')).toBe(62); // 12 for the match + 50 ⌖ of the season track's level 2
  });
});

it.each([
  { winners: ['p2'], count: 1 },
  { winners: ['p1'], count: 3 },
  { winners: ['p2', 'p1'], count: 3 },
])('grants the correct named token award for winners $winners', async ({ winners, count }) => {
  const f = fixture();
  f.finish();
  const state = f.snapshot.state;
  state.heroes = { h: { id: 'h', archetype: 'commander', owner: 'p1', stars: 1, location: 'home', cooldowns: {} } };
  state.match.winner = winners[0]!;
  state.match.winners = winners;
  f.snapshot.matchRewardProgress!.players[rewardPlayerKey('p1', 0)]!.lastOrderAt = 99 * f.hour;
  await f.delivery().deliver(f.snapshot);
  const view = await f.service.matchRewards('alice', 'match');
  expect(view.receipts[0]?.matchReward?.heroTokens).toMatchObject({ count });
});

it.each([
  [24, 2, 50, 3], [12, 3, 60, 3], [4, 5, 60, 4], [8, 6, 70, 4],
  [1, 9, 80, 5], [2, 10, 90, 5], [1, 11, 90, 5], [1, 1, 50, 3],
])('settles speed %i with %i overlapping humans and replays the receipt', async (speed, humans, warrants, materials) => {
  const seats: Record<string, string> = { p1: 'alice' };
  const f = fixture(seats);
  f.finish();
  const ledger = f.snapshot.matchRewardProgress!;
  ledger.policy = officialRewardPolicy(ledger.policy, speed)!;
  const first = ledger.players[rewardPlayerKey('p1', 0)]!;
  first.previousOrderAt = 98 * f.hour;
  first.lastOrderAt = 99 * f.hour;
  for (let i = 2; i <= humans; i++) {
    const id = 'p' + i;
    seats[id] = 'user' + i;
    f.snapshot.state.players[id] = { ...f.snapshot.state.players.p1!, id };
    f.snapshot.state.match.rewards![id] = { place: i, xp: 10 };
    ledger.players[rewardPlayerKey(id, 0)] = { ...first, accountId: seats[id]! };
  }
  f.snapshot.career = { ...emptyCareer(0), owners: careerOwners(f.snapshot.state, seats) };
  await f.matches.save(f.snapshot);
  await f.delivery().sweep();
  const view = await f.service.matchRewards('alice', 'match');
  expect(view.receipts[0]).toMatchObject({ warrants: warrants + 7,
    matchReward: { baseWarrants: warrants, killWarrants: 7, baseMaterials: materials } });
  await f.delivery().sweep();
  const app = Fastify();
  try {
    registerMetaEconomyApi(app, { economy: f.service, identify: async () => ({ accountId: 'alice', login: 'Alice' }) });
    const response = await app.inject('/meta-economy/matches/match/rewards');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(view);
  } finally {
    await app.close();
  }
});

it('counts unique accounts only during positive common activity, including eliminated fighters', async () => {
  const seats: Record<string, string> = { p1: 'alice' };
  const f = fixture(seats);
  f.finish();
  const ledger = f.snapshot.matchRewardProgress!;
  ledger.policy = officialRewardPolicy(ledger.policy, 1)!;
  const first = ledger.players[rewardPlayerKey('p1', 0)]!;
  Object.assign(first, { previousOrderAt: 94*f.hour, lastOrderAt: 96*f.hour });
  for (const [id, account, start, end] of [
    ['duplicate', 'alice', 94, 95], ['eliminated', 'bob', 93, 95], ['replacement', 'carol', 96, 97],
    ['afk', 'dan', 10, 11], ['ai', 'robot', 94, 95], ['npc', 'npc', 94, 95],
    ['empty', 'empty', 94, 95], ['unowned', 'new', 94, 95],
  ] as const) {
    seats[id] = account;
    f.snapshot.state.players[id] = { ...f.snapshot.state.players.p1!, id, seated: id === 'empty' ? undefined : true,
      ai: id === 'ai' ? true : undefined, npc: id === 'npc' ? 'neutral' : undefined };
    f.snapshot.state.match.rewards![id] = { place: 2, xp: 10 };
    ledger.players[rewardPlayerKey(id, 0)] = { ...first, accountId: id === 'unowned' ? 'old' : account,
      previousOrderAt: start*f.hour, lastOrderAt: end*f.hour,
      ...(id === 'eliminated' ? { eliminated: true, endedAt: end*f.hour } : {}) };
  }
  f.snapshot.career = { ...emptyCareer(0), owners: careerOwners(f.snapshot.state, seats) };
  await f.delivery().deliver(f.snapshot);
  expect(f.settle.mock.calls[0]![0].finalReward?.formatFactor).toBe(13000);
  for (const account of ['alice', 'bob']) {
    expect((await f.service.matchRewards(account, 'match')).receipts[0]?.matchReward)
      .toMatchObject({ baseWarrants: 70, baseMaterials: 4 });
  }
});

it('pins the actual server PvP presets and leaves other creation paths on their existing terms', () => {
  const policy = fixture().catalog.finalMatch!;
  expect([1, 2, 4, 8, 12, 24, 100].map(speed => officialRewardPolicy(policy, speed)?.formatTempo))
    .toEqual([130, 130, 115, 115, 100, 100, 100]);
  for (const mode of ['standard', 'duel', 'capital_duel', 'capital_2v2', 'team_10v10'])
    expect(officialRewardPolicy(policy, 1, true, mode)?.formatTempo).toBe(130);
  for (const mode of ['pve_waves', 'training', 'sector-zero', 'unknown'])
    expect(officialRewardPolicy(policy, 1, true, mode)).toBe(policy);
  expect(officialRewardPolicy(policy, 1, false)).toBe(policy);
});
