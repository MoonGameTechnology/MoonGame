import { beforeAll, describe, expect, it } from 'vitest';
import type { GameData } from '@void/shared-core';
import type { MetaEconomyAccount } from '@void/protocol';
import { loadShippedData } from './scenario';
import { MemoryArsenalStore } from './store';
import { arsenalSnapshotOf } from './arsenal';
import {
  assembledHulls,
  flagshipHullThresholds,
  grantAssembledHulls,
  grantHullShards,
  hullShardsNeeded,
} from './flagshipHulls';

let data: GameData;
beforeAll(() => {
  data = loadShippedData();
});
const fresh = (): MetaEconomyAccount => ({ materials: [], season: {}, cosmetics: [], counters: {}, operations: {}, itemSources: {} });

describe('HPR-1.7.3 — сборка флагманского корпуса из осколков', () => {
  it('пороги корпусов — в данных: 100/200/300', () => {
    expect(flagshipHullThresholds(data)).toEqual({ hero_assault: 100, hero_bastion: 200, hero_raider: 300 });
  });

  it('порог открывает корпус навсегда, перебор не начисляется', () => {
    const account = fresh();
    expect(grantHullShards(account, 'hero_assault', 60, data)).toBe(60);
    expect(assembledHulls(account, data)).toEqual([]);
    expect(hullShardsNeeded(account, 'hero_assault', data)).toBe(40);
    expect(grantHullShards(account, 'hero_assault', 70, data)).toBe(40);
    expect(account.hullShards).toEqual({ hero_assault: 100 });
    expect(assembledHulls(account, data)).toEqual(['hero_assault']);
    expect(hullShardsNeeded(account, 'hero_assault', data)).toBe(0);
    expect(grantHullShards(account, 'hero_assault', 10, data)).toBe(0);
    expect(account.hullShards).toEqual({ hero_assault: 100 });
  });

  it('обычный корпус осколками не собирается', () => {
    expect(() => grantHullShards(fresh(), 'frigate', 10, data)).toThrow('E_NOT_FLAGSHIP');
    expect(hullShardsNeeded(fresh(), 'frigate', data)).toBe(0);
  });

  it('собранный корпус попадает в снимок арсенала один раз, повтор ничего не меняет', async () => {
    const store = new MemoryArsenalStore();
    const account = fresh();
    grantHullShards(account, 'hero_bastion', 200, data);
    expect(await grantAssembledHulls(store, 'acc1', account, data, 5)).toEqual(['hero_bastion']);
    await grantAssembledHulls(store, 'acc1', account, data, 9);
    const items = await store.listOf('acc1');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'hull', defId: 'hero_bastion', soulbound: true, acquiredAt: 5 });
    expect(arsenalSnapshotOf(items).hulls).toEqual(['hero_bastion']);
  });
});

describe('HPR-1.7.4 — осколки корпуса в награде коллекции (сезон, события, бой)', () => {
  it('награда несёт осколки несобранного корпуса и не выдаёт осколки собранного', async () => {
    const { grantCollectionReward } = await import('./commanderCollection');
    const account = fresh();
    grantHullShards(account, 'hero_assault', 100, data);
    grantHullShards(account, 'hero_bastion', 200, data);
    const reward = grantCollectionReward(account, 0, 50);
    expect(reward).toMatchObject({ hull: 'hero_raider', hullShards: 50 });
    expect(account.hullShards).toEqual({ hero_assault: 100, hero_bastion: 200, hero_raider: 50 });
    grantHullShards(account, 'hero_raider', 250, data);
    const done = grantCollectionReward(account, 0, 50);
    expect(done.hull).toBeUndefined();
    expect(account.hullShards?.hero_raider).toBe(300);
  });
});
