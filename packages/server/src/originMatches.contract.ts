import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { expect } from 'vitest';
import { createInitialState } from '@void/shared-core';
import { officialRewardPolicy } from './matchRewardPolicy';
import { MetaEconomy, type MatchRewardFacts } from './metaEconomy';
import { createMetaRewardDelivery } from './metaEconomyDelivery';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { PostgresMetaEconomyStore } from './metaEconomyStore';
import { loadDropTables, loadShippedData } from './scenario';
import { PostgresMatchStore } from './store/postgres';
import type { MatchSnapshot } from './store/types';

const data = loadShippedData();
const catalog = loadMetaEconomyCatalog(data);
const policy = officialRewardPolicy(catalog.finalMatch!, 1)!;

function match(accountId: string, matchId: string, occurredAt: number): MatchSnapshot {
  const state = createInitialState({ seed: matchId, version: { data: 'test', manifest: 'test' } });
  state.time = 100;
  state.players.p1 = {
    id: 'p1',
    name: 'Pilot',
    faction: 'f',
    status: 'active',
    resources: {},
    claimedAt: 1,
    seated: true,
  };
  state.match = {
    ...state.match,
    status: 'ended',
    winner: 'p1',
    endedAt: 100,
    rewards: { p1: { place: 1, xp: 100 } },
  };
  return {
    matchId,
    dataVersion: 'test',
    seq: 10,
    state,
    status: 'ended',
    endedAt: occurredAt,
    career: { since: 0, players: {}, owners: { p1: { accountId, claimedAt: 1 } } },
    matchRewardProgress: {
      policy,
      players: {
        '["p1",1]': {
          accountId,
          claimedAt: 1,
          startedAt: 1,
          orders: 2,
          previousOrderAt: 80,
          lastOrderAt: 95,
          peakScore: 601,
          kills: 37,
          battles: ['first'],
          veteranPoints: 0,
          endedAt: 100,
        },
      },
    },
    economyObservations: {
      '["p1",1]': { known: [], buildings: [], evacuated: 0, rescued: 0, battles: 0 },
    },
  };
}

function facts(accountId: string, matchId: string, occurredAt: number): MatchRewardFacts {
  return {
    accountId,
    matchId,
    kind: 'final',
    place: 1,
    participation: true,
    occurredAt,
    treasury: null,
    seasonFacts: { recon: 0, defense: 0, logistics: 0, objectives: 0 },
    finalReward: {
      policy,
      reason: 'active',
      score: 601,
      kills: 37,
      veteranPoints: 0,
      formatFactor: 10000,
      seed: 'f'.padStart(64, '0'),
    },
  };
}

async function seal(pool: Pool, f: MatchRewardFacts) {
  const key = 'reward-facts:' + JSON.stringify([f.matchId, f.accountId]) + ':final';
  const fingerprint = createHash('sha256').update(JSON.stringify(f)).digest('hex');
  await new PostgresMetaEconomyStore(pool).transaction([f.accountId], (tx) =>
    tx.saveReceipt(key, fingerprint, f),
  );
}

export async function savedMatch(
  admin: Pool,
  accountId: string,
  matchId: string,
  occurredAt: number,
  treasury?: MatchRewardFacts['treasury'],
  seed?: string,
) {
  const f = facts(accountId, matchId, occurredAt);
  if (treasury) f.treasury = treasury;
  if (seed || treasury) f.finalReward!.seed = (seed ?? '12').padStart(64, '0');
  await new PostgresMatchStore(admin).save(match(accountId, matchId, occurredAt));
  await seal(admin, f);
  return f;
}

export async function testMatches(admin: Pool, runtime: Pool, publish: () => Promise<void>) {
  const accountId = 'origin-match-pilot';
  const now = catalog.seasons[0]!.startsAt + 86_400_000;
  const store = new PostgresMetaEconomyStore(runtime);
  const matches = new PostgresMatchStore(runtime);
  const service = new MetaEconomy({
    store,
    catalog,
    dropTables: loadDropTables(data),
    now: () => now,
  });
  const result = facts(accountId, 'origin-final', now);
  const save = (f: MatchRewardFacts) => seal(runtime, f);
  await expect(save(result)).rejects.toThrow('E_ORIGIN_MATCH');
  await expect(service.settle(result)).rejects.toThrow('E_ORIGIN_MATCH');
  const snapshot = match(accountId, result.matchId, now);
  await matches.save({ ...snapshot, status: 'ongoing' });
  await expect(save(result)).rejects.toThrow('E_ORIGIN_MATCH');
  const wrongTenure = structuredClone(snapshot);
  wrongTenure.state.players.p1!.claimedAt = 2;
  await matches.save(wrongTenure);
  await expect(save(result)).rejects.toThrow('E_ORIGIN_MATCH');
  await matches.save(snapshot);
  const reward = result.finalReward!;
  for (const change of [
    { accountId: 'other' },
    { place: 2 },
    { occurredAt: now + 1 },
    { seasonFacts: { defense: 8 } },
    { finalReward: { ...reward, kills: 40 } },
    { finalReward: { ...reward, score: 610 } },
    { finalReward: { ...reward, formatFactor: 13000 } },
    { finalReward: { ...reward, policy: { ...policy, scoreDivisor: 1 } } },
  ])
    await expect(save({ ...result, ...change })).rejects.toThrow('E_ORIGIN_MATCH');
  await save(result);
  await expect(
    service.settle({ ...result, finalReward: { ...reward, score: 603 } }),
  ).rejects.toThrow('E_ORIGIN_MATCH');
  expect((await store.read(accountId)).operations).toEqual({});
  const response = await service.settle(result);
  expect(response).toMatchObject({
    ok: true,
    receipt: {
      warrants: 57,
      sovereignsGranted: 100,
      itemIds: ['drop:origin-final:origin-match-pilot'],
    },
  });
  await publish();
  expect(await service.settle(result)).toEqual(response);
  expect((await store.read(accountId, 'match')).sovereigns).toBe(100);

  // The actual hosts load a committed snapshot, freeze facts, then call settlement.
  // Stop after saving the facts once and let a new delivery worker retry.
  const delivery = (fail: boolean) =>
    createMetaRewardDelivery({
      store,
      matches,
      seats: () => async () => ({ p1: accountId }),
      settle: (f) => (fail ? Promise.resolve({ ok: false, code: 'E_PAUSE' }) : service.settle(f)),
      activeDay: (who, utcDay, id) => service.settleActiveDay(who, utcDay, id),
      rewardCorpAt: async () => ({ corpId: 'proof', name: 'Alpha, Beta', login: 'Pilot' }),
      stageCount: catalog.rewards.stageFractions.length,
      participation: catalog.rewards.participation,
      onError: (error) => {
        throw error;
      },
      now: () => now,
    });
  const deliver = async (id: string, fail = false) =>
    delivery(fail).deliver((await matches.load(id))!);
  const next = match(accountId, 'origin-retry', now);
  next.state.players.p2 = { ...next.state.players.p1!, id: 'p2' };
  next.state.match.rewards!.p2 = { place: 2, xp: 50 };
  next.career!.owners.p2 = { accountId: 'second', claimedAt: 1 };
  const rows = next.matchRewardProgress!.players;
  rows['["p2",1]'] = { ...rows['["p1",1]']!, accountId: 'second' };
  const day = Math.floor(now / 86400000);
  next.economyActivity = { '["p1",1,"ordersUtc"]': [String(day)] };
  await matches.save(next);
  await expect(service.settleActiveDay(accountId, day + 1, next.matchId)).rejects.toThrow(
    'E_ORIGIN_DAY',
  );
  expect(await service.settleActiveDay(accountId, day, next.matchId)).toMatchObject({ ok: true });
  await expect(deliver(next.matchId, true)).rejects.toThrow('E_PAUSE');
  await deliver(next.matchId);
  await deliver(next.matchId);
  const view = await service.matchRewards(accountId, next.matchId);
  expect(view.receipts).toHaveLength(1);
  expect(view.receipts[0]).toMatchObject({ warrants: 77 });

  const absent = match(accountId, 'origin-inactive', now);
  absent.matchRewardProgress!.players['["p1",1]']!.orders = 1;
  await matches.save(absent);
  await deliver(absent.matchId);
  const closed = await service.matchRewards(accountId, absent.matchId);
  expect(closed.receipts[0]).toMatchObject({
    warrants: 0,
    sovereignsGranted: 0,
    matchReward: { reason: 'no-contribution' },
  });

  // The new owner has an order day, but the saved score belongs to the old owner.
  // A replay must close the seat and deliver the active day exactly once.
  const reclaimed = match(accountId, 'origin-reclaimed', (day + 1) * 86_400_000);
  reclaimed.matchRewardProgress!.players['["p1",1]']!.accountId = 'previous-owner';
  reclaimed.economyActivity = { '["p1",1,"ordersUtc"]': [String(day + 1)] };
  await matches.save(reclaimed);
  const season = catalog.seasons[0]!;
  const xp = async () => (await store.read(accountId)).season[season.id]!.xp;
  const before = await xp();
  await deliver(reclaimed.matchId);
  await deliver(reclaimed.matchId);
  const receipts = (await service.matchRewards(accountId, reclaimed.matchId)).receipts;
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({
    warrants: 0,
    sovereignsGranted: 0,
    matchReward: { reason: 'no-contribution', score: 0, kills: 0, veteranPoints: 0 },
  });
  expect(await xp()).toBe(before + season.dailyXp!);

  const legacy = match(accountId, 'origin-stage', now);
  delete legacy.matchRewardProgress;
  legacy.economyActivity = {
    '["p1",1,"orders"]': ['0', '1', '2'],
    '["p1",1,"defense"]': ['fight'],
  };
  await matches.save(legacy);
  await deliver(legacy.matchId);
  await deliver(legacy.matchId);
  expect((await service.matchRewards(accountId, legacy.matchId)).receipts).toHaveLength(2);
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM public.meta_market_ledger WHERE account_id=$1 AND reason='match_reward'",
        [accountId],
      )
    ).rows[0].n,
  ).toBe(3);
}
