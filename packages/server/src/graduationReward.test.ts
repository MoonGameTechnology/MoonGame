import { describe, expect, it } from 'vitest';
import type { MetaEconomyAccount } from '@void/protocol';
import { graduationRefusal, graduationView, shardsToUnlock } from './graduationReward';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { MemoryArsenalStore, MemoryDropStore } from './store';
import { loadDropTables, loadShippedData } from './scenario';

const data = loadShippedData();
const catalog = loadMetaEconomyCatalog(data);
const offer = catalog.graduation;
const account = (counters: Record<string, number> = {}, shards: Record<string, number> = {}) =>
  ({ counters, scientistShards: shards, itemSources: {} }) as unknown as MetaEconomyAccount;
const pick = { requestId: 'r1', module: 'shield_booster', scientist: 'wing_commodore' };

function setup() {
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
  return { economy };
}

describe('ONB-28 · act X reward choice', () => {
  it('offers the owner-picked blueprints and the two scientists', () => {
    expect(offer).toEqual({
      modules: ['targeting_array', 'shield_booster', 'intercept_turret'],
      scientists: ['bastion_marshal', 'wing_commodore'],
    });
  });

  it('gives exactly the shards that unlock the scientist', () => {
    expect(shardsToUnlock(account(), 'bastion_marshal')).toBe(100);
    expect(shardsToUnlock(account(), 'wing_commodore')).toBe(200);
    expect(shardsToUnlock(account({}, { wing_commodore: 150 }), 'wing_commodore')).toBe(50);
    expect(shardsToUnlock(account({}, { bastion_marshal: 100 }), 'bastion_marshal')).toBe(0);
  });

  it('refuses before the act, twice, off the offer, and for an unlocked scientist', () => {
    const done = { 'training:graduation': 1 };
    expect(graduationRefusal(account(), offer, pick)).toBe('E_GRADUATION_LOCKED');
    expect(graduationRefusal(account(done), offer, pick)).toBeNull();
    expect(graduationRefusal(account({ ...done, 'graduation:reward': 1 }), offer, pick)).toBe(
      'E_GRADUATION_CLAIMED',
    );
    expect(graduationRefusal(account(done), offer, { ...pick, module: 'cloak_field' })).toBe(
      'E_GRADUATION_CHOICE',
    );
    expect(graduationRefusal(account(done), offer, { ...pick, scientist: 'polymath' })).toBe(
      'E_GRADUATION_CHOICE',
    );
    expect(graduationRefusal(account(done, { wing_commodore: 200 }), offer, pick)).toBe(
      'E_GRADUATION_CHOICE',
    );
    expect(graduationRefusal(account(done), undefined, pick)).toBe('E_UNAVAILABLE');
  });

  it('shows the choice only while it is open, without unlocked scientists', () => {
    expect(graduationView(account(), offer)).toEqual({});
    expect(
      graduationView(account({ 'training:graduation': 1 }, { bastion_marshal: 100 }), offer),
    ).toEqual({
      graduation: { modules: offer!.modules, scientists: [{ id: 'wing_commodore', shards: 200 }] },
    });
    expect(
      graduationView(account({ 'training:graduation': 1, 'graduation:reward': 1 }), offer),
    ).toEqual({});
  });

  it('grants the blueprint and unlocks the scientist once, through the economy', async () => {
    const { economy } = setup();
    expect(await economy.claimGraduationReward('alice', pick)).toEqual({
      ok: false,
      code: 'E_GRADUATION_LOCKED',
    });
    expect((await economy.claimTrainingLesson('alice', 'graduation')).ok).toBe(true);
    const before = await economy.readModel('alice');
    expect(before.graduation?.scientists).toEqual([
      { id: 'bastion_marshal', shards: 100 },
      { id: 'wing_commodore', shards: 200 },
    ]);
    const result = await economy.claimGraduationReward('alice', pick);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.receipt.graduation).toEqual({
      module: 'shield_booster',
      scientist: 'wing_commodore',
      scientistShards: 200,
    });
    const after = await economy.readModel('alice');
    expect(after.graduation).toBeUndefined();
    const item = after.items.find((i) => i.itemId === result.receipt.itemIds![0]);
    expect(item).toMatchObject({
      defId: 'shield_booster',
      form: 'blueprint',
      soulbound: true,
      origin: 'academy',
    });
    // The same request replays its receipt; a new one is refused.
    expect(await economy.claimGraduationReward('alice', pick)).toEqual(result);
    expect(await economy.claimGraduationReward('alice', { ...pick, requestId: 'r2' })).toEqual({
      ok: false,
      code: 'E_GRADUATION_CLAIMED',
    });
  });
});
