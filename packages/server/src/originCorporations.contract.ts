import type { Pool } from 'pg';
import { expect } from 'vitest';
import { avaMatchId } from '@void/protocol';
import { createInitialState } from '@void/shared-core';
import { createAvaSweeps } from './avaSweeps';
import { avaBattleReport } from './avaBattleView';
import { grantCollectionReward } from './commanderCollection';
import { metaEconomyFingerprint } from './metaEconomyIdentity';
import { CorpArsenalProduction } from './corpArsenalProduction';
import { corpArsenalRecipes } from './corpArsenalRecipes';
import { corpBuildPrice } from './corpConstruction';
import { CorpMaterials } from './corpMaterials';
import { createCorporateServices } from './corporateTransactions';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { PostgresMetaEconomyStore } from './metaEconomyStore';
import { savedMatch } from './originMatches.contract';
import { loadDropTables, loadShippedData } from './scenario';
import { MemoryAvaResultStore } from './store/memory';
import {
  PostgresAvaChallengeStore,
  PostgresAvaSessionStore,
  PostgresCorpStore,
  PostgresMatchStore,
} from './store/postgres';

const corpId = 'opening-corporation';
const account = 'corp:' + corpId;
const head = 'opening-head';
const stamp = Date.now() - 86_400_000;

export async function seedCorporations(runtime: Pool) {
  await runtime.query('INSERT INTO corps(id,name,influence,infrastructure) VALUES($1,$2,160,$3)', [
    corpId,
    'Opening corporation',
    {
      levels: { headquarters: 2, warehouse: 1 },
      construction: null,
      accruedAt: stamp - 86_400_000,
      remainder: 0,
    },
  ]);
  await runtime.query(
    "INSERT INTO corp_members(account_id,corp_id,role,login) VALUES($1,$2,'head','Head')",
    [head, corpId],
  );
  await new PostgresMetaEconomyStore(runtime).transaction([account, head], async (tx) => {
    tx.account(account).corpMaterials = {
      available: { construction_blocks: 23, engineering_kits: 9 },
      history: [],
    };
    tx.account(head).materials.push({
      materialId: 'construction_blocks',
      quantity: 1,
      lotId: 'opening-contribution',
      acquiredAt: stamp,
      soulbound: false,
      source: 'match',
      sourceId: 'opening',
    });
  });
}

async function award(runtime: Pool, matchupId: string, player: string) {
  return new PostgresMetaEconomyStore(runtime).transaction([player], async (tx) => {
    const key = 'ava-collection:' + metaEconomyFingerprint([matchupId, player]);
    if (await tx.receipt(key)) return;
    const pick = Number.parseInt(key.slice(-8), 16) / 0x100000000;
    await tx.saveReceipt(key, 'v1', grantCollectionReward(tx.account(player), pick, 30));
  });
}

async function battleFixture(runtime: Pool, matchupId: string, player: string) {
  const sessionStore = new PostgresAvaSessionStore(runtime);
  const matches = new PostgresMatchStore(runtime);
  const matchId = avaMatchId(matchupId);
  const seats = { [player]: 'slot_a' };
  const mapId = 'team-2v2';
  const state = createInitialState({ seed: matchId, version: { data: 'test', manifest: 'test' } });
  state.mapId = mapId;
  state.players.slot_a = {
    id: 'slot_a',
    name: 'Pilot',
    faction: 'f',
    status: 'active',
    team: 'a',
    resources: {},
  };
  state.players['bot:slot_b'] = {
    id: 'bot:slot_b',
    name: 'Bot',
    faction: 'f',
    status: 'active',
    team: 'b',
    resources: {},
    ai: true,
  };
  await matches.save({ matchId, dataVersion: 'test', seq: 1, state, status: 'ongoing' });
  expect(await sessionStore.create({ matchId, matchupId, mapId, seats, at: stamp })).toEqual({
    ok: true,
  });
  await expect(award(runtime, matchupId, player)).rejects.toThrow('E_ORIGIN_AVA');
  state.match = { ...state.match, status: 'ended', winner: 'slot_a', endedAt: 100 };
  await matches.save({
    matchId,
    dataVersion: 'test',
    seq: 2,
    state,
    status: 'ended',
    endedAt: stamp + 100,
  });
  return { matchId, sessionStore, seats, state };
}

async function remoteResult(runtime: Pool, publish: () => Promise<void>) {
  const player = 'remote-pilot';
  const matchupId = 'remote-corporate';
  const { matchId, sessionStore, seats, state } = await battleFixture(runtime, matchupId, player);
  const report = avaBattleReport(state, loadShippedData(), seats, {});
  if (!report) throw Error('E_CORP_FIXTURE');
  // The result store belongs to Corporate. Only Game has this world and roster.
  const resultStore = new MemoryAvaResultStore();
  await resultStore.record({
    matchupId,
    challengerCorp: 'a',
    targetCorp: 'b',
    winnerCorp: 'a',
    at: stamp + 100,
    report,
  });
  await expect(award(runtime, matchupId, 'absent')).rejects.toThrow('E_ORIGIN_AVA');
  await expect(award(runtime, 'other-battle', player)).rejects.toThrow('E_ORIGIN_AVA');
  const collectionStore = new PostgresMetaEconomyStore(runtime);
  const logs: string[] = [];
  const sweeps = createAvaSweeps({
    sessionStore,
    resultStore,
    collectionStore,
    ava: createCorporateServices(runtime).ava,
    corpArsenal: { returnWar: async () => 0, returnCancelled: async () => 0 },
    orchestrator: {
      usedBattleCopies: async () => new Set<string>(),
      sweep: async () => ({ raised: 0, cancelled: 0 }),
      sweepWar: async () => ({ declared: 0 }),
      onMatchEnded: async () => undefined,
    },
    maintenance: () => false,
    log: (message) => logs.push(message),
  });
  await sweeps.deliverResults();
  await sweeps.deliverResults();
  expect(logs).toEqual([]);
  expect(
    (await runtime.query('SELECT delivered FROM ava_result_delivery WHERE match_id=$1', [matchId]))
      .rows,
  ).toEqual([{ delivered: true }]);
  await publish();
  expect(Object.values((await collectionStore.read(player, 'match')).hullShards ?? {})).toEqual([
    30,
  ]);
}

async function influence(admin: Pool, runtime: Pool, publish: () => Promise<void>) {
  const { corp, ava } = createCorporateServices(runtime);
  const a = { accountId: 'origin-challenger', login: 'Challenger' };
  const b = { accountId: 'origin-target', login: 'Target' };
  const left = await corp.create(a);
  const right = await corp.create(b);
  if (!left.ok || !right.ok) throw Error('E_CORP_FIXTURE');
  const store = new PostgresCorpStore(runtime);
  const funds = async () => (await store.getCorp(left.corpId))?.influence;
  expect(await funds()).toBe(100);
  await expect(store.addInfluence(left.corpId, 100)).rejects.toThrow('E_CORP_SOURCE');
  await expect(store.spendInfluence(left.corpId, 1)).rejects.toThrow('E_CORP_SOURCE');
  await expect(
    store.appendAudit({
      corpId: left.corpId,
      actor: 'system',
      at: stamp,
      action: 'influence',
      detail: JSON.stringify({ n: 100, kind: 'start' }),
    }),
  ).rejects.toThrow('E_CORP_SEED');
  expect(await ava.setCorpReady(a)).toEqual({ ok: true });
  expect(await ava.setCorpReady(b)).toEqual({ ok: true });
  const challenge = () => ava.challenge(a, right.corpId, 2);
  await expect(challenge()).rejects.toThrow('E_CORP_UNVERIFIED');
  expect(await funds()).toBe(100);
  await publish();
  const battle = await challenge();
  if (!battle.ok) throw Error(battle.code);
  await expect(
    runtime.query('UPDATE ava_challenges SET cost=200 WHERE id=$1', [battle.id]),
  ).rejects.toThrow('E_CORP_STAKE');
  // Independent connections race the same refund. Only one can close the stake.
  const close = await Promise.all([
    ava.withdraw(a, battle.id),
    createCorporateServices(admin).ava.decline(b, battle.id),
  ]);
  expect(close.filter((r) => r.ok)).toHaveLength(1);
  expect(await funds()).toBe(100);
  await expect(challenge()).rejects.toThrow('E_CORP_UNVERIFIED');
  await publish();
  const second = await challenge();
  if (!second.ok) throw Error(second.code);
  expect(await ava.accept(b, second.id)).toEqual({ ok: true });
  expect(await new PostgresAvaChallengeStore(runtime).closeMatchup(second.id, 'locked')).toBe(true);
  await expect(new PostgresAvaChallengeStore(runtime).endMatchup(second.id)).rejects.toThrow(
    'E_CORP_RESULT',
  );
  const score = { provinces: 1, score: 1 };
  const report = {
    reason: null,
    provinces: 2,
    sides: { challenger: score, target: score },
    seats: [{ ...a, ...score, side: 'challenger' as const, out: false }],
  };
  expect((await ava.settleMatch(second.id, 'challenger', report)).ok).toBe(true);
  const collection = new PostgresMetaEconomyStore(runtime);
  // A local result takes precedence over a contradictory session roster.
  const local = await battleFixture(runtime, second.id, 'absent');
  await expect(award(runtime, second.id, 'absent')).rejects.toThrow('E_ORIGIN_AVA');
  await local.sessionStore.markResultDelivered(local.matchId);
  await award(runtime, second.id, a.accountId);
  await award(runtime, second.id, a.accountId);
  await publish();
  expect(Object.values((await collection.read(a.accountId, 'match')).hullShards ?? {})).toEqual([
    30,
  ]);
  expect(await funds()).toBe(200);
  expect((await ava.settleMatch(second.id, 'challenger')).ok).toBe(false);
  await publish();
  const third = await challenge();
  if (!third.ok) throw Error(third.code);
  // A losing insert compensates the attempted spend inside the same transaction.
  expect(await challenge()).toMatchObject({ ok: false, code: 'E_ALREADY_CHALLENGED' });
  expect(await funds()).toBe(100);
  expect((await ava.withdraw(a, third.id)).ok).toBe(true);
}

export async function testCorporations(admin: Pool, runtime: Pool, publish: () => Promise<void>) {
  await expect(runtime.query('SELECT * FROM vd_origins.corp_budget')).rejects.toMatchObject({
    code: '42501',
  });
  await remoteResult(runtime, publish);
  await influence(admin, runtime, publish);
  const store = new PostgresMetaEconomyStore(runtime);
  const corps = new PostgresCorpStore(runtime);
  const data = loadShippedData();
  const catalog = loadMetaEconomyCatalog(data);
  const now = catalog.seasons[0]!.startsAt + 86_400_000;
  const service = new MetaEconomy({
    store,
    catalog,
    dropTables: loadDropTables(data),
    now: () => now,
  });
  const materials = new CorpMaterials({ store, catalog, corps, now: () => stamp });
  const bank = async () => (await store.read(account)).corpMaterials!;
  await expect(
    store.transaction([account], async (tx) => {
      tx.account(account).corpMaterials!.available.command_cores = 1;
    }),
  ).rejects.toThrow('E_CORP_SOURCE');
  await expect(
    store.transaction([head, account], async (tx) => {
      tx.account(account).corpMaterials!.available.construction_blocks = 24;
      await tx.saveReceipt('corp-contribute:missing', 'invalid', { ok: true });
    }),
  ).rejects.toThrow('E_CORP_SOURCE');
  const facts = await savedMatch(admin, head, 'origin-treasury', now, {
    corpId,
    name: 'Opening corporation',
    login: 'Head',
  });
  const award = await service.settle(facts);
  expect(award).toMatchObject({
    ok: true,
    receipt: { treasury: { amounts: { construction_blocks: 1 } } },
  });
  expect(await service.settle(facts)).toEqual(award);
  expect((await materials.contribute(head, 'donate', 'construction_blocks', 1)).ok).toBe(true);
  expect((await bank()).available.construction_blocks).toBe(25);
  const production = new CorpArsenalProduction({ store, corps });
  const recipe = corpArsenalRecipes.find((r) => r.defId === 'corp_impulse')!;
  const craft = () => production.craft(head, corpId, 'batch', recipe.defId, recipe.quote, 2);
  await expect(
    store.transaction([account], async (tx) => {
      const itemId = 'corp-craft:3:unpaid';
      await tx.arsenal.grant({
        itemId,
        accountId: corpId,
        kind: 'module',
        form: 'instance',
        defId: recipe.defId,
        soulbound: true,
        origin: 'craft',
        durability: 3,
        acquiredAt: stamp,
      });
      await tx.saveReceipt('corp-arsenal:unpaid', 'invalid', {
        ok: true,
        itemId,
        itemIds: [itemId],
      });
    }),
  ).rejects.toThrow('E_CORP_SOURCE');
  // The pending credits do not block spending the verified opening stock.
  const batch = await craft();
  expect(batch).toMatchObject({ ok: true });
  expect(await craft()).toEqual(batch);
  expect((await bank()).available).toEqual({ construction_blocks: 9, engineering_kits: 3 });
  const order = { buildingId: 'supply_center', expectedLevel: 0 };
  const price = corpBuildPrice(corpId, order);
  const build = (requestId: string) => materials.build(head, { ...order, price, requestId });
  await expect(build('retry')).rejects.toThrow('E_CORP_UNVERIFIED');
  expect((await bank()).pending).toBeUndefined();
  expect((await corps.getCorp(corpId))?.influence).toBe(208);
  await expect(
    runtime.query(
      "UPDATE corps SET infrastructure=jsonb_set(infrastructure,'{remainder}','80000000') WHERE id=$1",
      [corpId],
    ),
  ).rejects.toThrow('E_CORP_ACCRUAL');
  await publish();
  class Unavailable extends PostgresCorpStore {
    override async commitBuild() {
      return { state: 'unknown' as const };
    }
  }
  const offline = new CorpMaterials({
    store,
    catalog,
    corps: new Unavailable(runtime),
    now: () => stamp,
  });
  expect(await offline.build(head, { ...order, price, requestId: 'retry' })).toMatchObject({
    code: 'E_CORP_PAYMENT_PENDING',
  });
  expect((await bank()).available).toEqual({ construction_blocks: 1, engineering_kits: 0 });
  await expect(
    store.transaction([account], async (tx) => {
      delete tx.account(account).corpMaterials!.pending;
    }),
  ).rejects.toThrow('E_CORP_PAYMENT');
  await runtime.query("UPDATE corp_members SET role='officer' WHERE account_id=$1", [head]);
  expect(await materials.reconcile(corpId)).toMatchObject({ ok: false, code: 'E_FORBIDDEN' });
  await materials.reconcile(corpId);
  expect((await bank()).available.construction_blocks).toBe(9);
  await runtime.query("UPDATE corp_members SET role='head' WHERE account_id=$1", [head]);
  await expect(build('paid')).rejects.toThrow('E_CORP_UNVERIFIED');
  await publish();
  expect(await build('paid')).toEqual({ ok: true });
  expect(await build('paid')).toEqual({ ok: true });
  expect((await bank()).pending).toBeUndefined();
  expect((await corps.getCorp(corpId))?.influence).toBe(148);
  expect((await admin.query('SELECT * FROM vd_origins.corp_changes')).rowCount).toBe(0);
}
