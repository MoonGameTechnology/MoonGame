import { eraseAccountDatabase, requireOfflineDatabase } from './accountErasure';
import { PostgresMetaMarket } from './metaMarket';
import { MatchSovereignLedger } from './matchSovereigns';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { flagshipHullThresholds } from './flagshipHulls';
import { savedMatch, testMatches } from './originMatches.contract';
import { testProfile } from './originProfile.contract';
import { seedCorporations, testCorporations } from './originCorporations.contract';
import type { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import { expect, vi } from 'vitest';
import { prepareRuntimeDatabase } from './databaseSecurity';
import { hashEntitlementCommand } from './commerceTransport';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { PostgresMetaEconomyStore } from './metaEconomyStore';
import { loadDropTables, loadShippedData } from './scenario';

const departing = 'bcba3a83-bdd4-4ad9-8103-e6da57ef0197';
export async function testOrigins(
  admin: Pool,
  runtime: Pool,
  publish: () => Promise<void>,
  pools: Pool[],
) {
  const data = loadShippedData(),
    catalog = loadMetaEconomyCatalog(data);
  const store = new PostgresMetaEconomyStore(runtime);
  const now = Date.now();
  const service = new MetaEconomy({
    store,
    catalog,
    dropTables: loadDropTables(data),
    now: () => now,
  });
  await seedCorporations(runtime);
  await store.transaction([departing], async (tx) => {
    tx.account(departing).materials = [
      {
        materialId: 'technical_composites',
        quantity: 10,
        source: 'match',
        lotId: 'old:retired',
        soulbound: false,
        acquiredAt: now,
        sourceId: 'opening-match',
      },
    ];
  });
  // Only one hull is incomplete. The final fills it, so a simultaneous season
  // collection must use the updated stock and give no further hull shards.
  const veteran = 'origin-veteran';
  const season = catalog.seasons[0]!;
  const hulls = flagshipHullThresholds(data);
  const last = Object.keys(hulls)[0]!;
  await store.transaction([veteran], async (tx) => {
    const a = tx.account(veteran);
    a.hullShards = { ...hulls, [last]: hulls[last]! - 1 };
    a.activeSeasonId = season.id;
    a.season[season.id] = {
      xp: 28 * season.xpPerLevel,
      startedAt: season.startsAt,
      premium: false,
      choices: {},
      contracts: {},
      claimed: season.milestones.filter((m) => m.level < 30).map((m) => 'free:' + m.level),
    };
  });
  await store.transaction(['origin-seller'], async (tx) => {
    tx.account('origin-seller').materials = Object.entries({
      technical_composites: 22,
      control_circuits: 20,
      energy_cells: 12,
      card_speed_1h: 1,
    }).map(([materialId, quantity]) => ({
      materialId,
      quantity,
      source: 'match' as const,
      lotId: 'old:' + materialId,
      soulbound: false,
      acquiredAt: now,
      sourceId: 'opening-match',
    }));
  });
  await publish();
  for (const [name, file] of Object.entries({
    economy: 'metaEconomy',
    hulls: 'units',
    progression: 'metaModuleProgression',
    corp_buildings: 'corpBuildings',
    corp_recipes: 'corpArsenalRecipes',
    ava_formats: 'avaFormats',
  })) {
    await admin.query('SELECT set_config($1,$2,false)', [
      'averion.' + name,
      readFileSync('data/' + file + '.json', 'utf8'),
    ]);
  }
  const ddl = execFileSync('bash', ['deploy/guard/origins/assemble.sh'], { encoding: 'utf8' });
  try {
    await admin.query(ddl);
  } catch (e) {
    await admin.query('ROLLBACK');
    throw e;
  }
  await expect(runtime.query('SELECT * FROM vd_origins.heads')).rejects.toMatchObject({
    code: '42501',
  });
  await expect(runtime.query('SELECT * FROM vd_origins.decisions')).rejects.toMatchObject({
    code: '42501',
  });
  await publish();
  await prepareRuntimeDatabase(runtime, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' });
  const who = 'test_origin';
  await store.transaction([who], async () => {});
  for (const change of [
    { premiumUntil: now + 100000 },
    { premiumAddons: { founder: now + 100000 } },
    { moduleBlueprints: { mythic: 1 } },
    { hullShards: { hull: 30 } },
    { materials: [{ lotId: 'test', materialId: 'ferroalloys', quantity: 3, soulbound: false }] },
  ]) {
    await expect(
      runtime.query('UPDATE meta_economy_accounts SET state=state||$2::jsonb WHERE account_id=$1', [
        who,
        JSON.stringify(change),
      ]),
    ).rejects.toThrow('E_ORIGIN');
  }
  // The simulator only writes to an isolated database under the fixture owner.
  const order = {
    version: 1 as const,
    commandId: 'test-source',
    kind: 'grant' as const,
    source: 'payment' as const,
    orderId: 'sim-order',
    provider: 'fixture',
    providerTransactionId: 'sim-tx',
    accountId: who,
    productId: 'sovereigns_100',
    catalogVersion: catalog.version,
    at: now,
  };
  const grant = { ...order, payloadHash: hashEntitlementCommand(order) };
  const confirm = async (command: object) =>
    admin.query(
      'INSERT INTO vd_origins.decisions(proof) VALUES(vd_guard.digest($1::jsonb::text))',
      [command],
    );
  await expect(service.applyEntitlement(grant)).rejects.toThrow('E_ORIGIN_PROVIDER');
  expect((await store.read(who)).sovereigns ?? 0).toBe(0);
  await confirm(grant);
  const changed = { ...order, accountId: 'another-pilot' };
  await expect(
    service.applyEntitlement({ ...changed, payloadHash: hashEntitlementCommand(changed) }),
  ).rejects.toThrow('E_ORIGIN_PROVIDER');
  const results = await Promise.all([
    service.applyEntitlement(grant),
    service.applyEntitlement(grant),
  ]);
  expect(results[0]).toMatchObject({ ok: true });
  expect(results[1]).toEqual(results[0]);
  expect((await store.read(who)).sovereigns).toBe(250);
  await publish();
  expect(
    await service.buyOffer(who, { requestId: 'buy-premium', offerId: 'premium_7' }),
  ).toMatchObject({ ok: true });
  expect(await service.isPremium(who)).toBe(false);
  await publish();
  expect(await service.isPremium(who)).toBe(true);
  expect(
    await service.buyOffer(who, { requestId: 'buy-materials', offerId: 'materials_personal' }),
  ).toMatchObject({ ok: true });
  const lots = (await store.read(who)).materials;
  expect(lots.length).toBe(4);
  const spend = () =>
    store.transaction([who], async (tx) => {
      tx.account(who).materials[0]!.quantity--;
    });
  await expect(spend()).rejects.toThrow('E_ORIGIN_UNVERIFIED');
  await publish();
  await expect(
    runtime.query(
      "UPDATE meta_economy_accounts SET state=jsonb_set(state,'{materials,0,soulbound}','false') WHERE account_id=$1",
      [who],
    ),
  ).rejects.toThrow('E_ORIGIN_STOCK');
  const refund = {
    ...order,
    kind: 'revoke' as const,
    commandId: 'refund-sim',
    originalCommandId: order.commandId,
  };
  const revoke = { ...refund, payloadHash: hashEntitlementCommand(refund) };
  await expect(service.applyEntitlement(revoke)).rejects.toThrow('E_ORIGIN_PROVIDER');
  await confirm(revoke);
  expect(await service.applyEntitlement(revoke)).toMatchObject({
    ok: true,
    receipt: { status: 'review-required' },
  });
  expect((await store.read(who)).sovereigns).toBe(41);
  await publish();
  const at = season.startsAt + 86_400_000;
  const final = await savedMatch(admin, veteran, 'origin-milestone', at);
  const seasonService = new MetaEconomy({
    store,
    catalog,
    dropTables: loadDropTables(data),
    now: () => at,
  });
  expect(await seasonService.settle(final)).toMatchObject({ ok: true });
  await publish();
  const after = await store.read(veteran);
  expect(after.hullShards).toEqual(hulls);
  expect(after.season[season.id]!.claimed).toContain('free:30');
  await testMatches(admin, runtime, publish);
  await testStock(runtime, service, store, publish);
  await testCorporations(admin, runtime, publish);
  await testProfile(admin, runtime, publish);
  const market = new PostgresMetaMarket(runtime, Date.now, 0);
  market.setEconomy(store);
  for (const id of ['erase-lot-one', 'erase-lot-two']) {
    const listed = await market.listMaterials(
      departing,
      'FormerSeller',
      'technical_composites',
      3,
      10,
      id,
    );
    expect(listed.ok).toBe(true);
  }
  await publish();
  await expect(
    admin.query(
      'DELETE FROM meta_material_listings WHERE id=(SELECT id FROM meta_material_listings WHERE seller_id=$1 LIMIT 1)',
      [departing],
    ),
  ).rejects.toThrow('E_ORIGIN_RESERVATION');
  expect(
    (await admin.query('SELECT id FROM meta_material_listings WHERE seller_id=$1', [departing]))
      .rowCount,
  ).toBe(2);
  // Close the other fixture clients. Exercise the real offline replay, including
  // several lots in one transaction and no fresh signature after a restore.
  expect(pools[0]).toBe(admin);
  await Promise.all(pools.splice(1).map((pool) => pool.end()));
  // Closing a pool can finish before PostgreSQL retires its last backend.
  // Wait for the worker's actual precondition without retrying any mutation.
  const maintenance = await admin.connect();
  try {
    await vi.waitFor(() => requireOfflineDatabase(maintenance), { timeout: 5000 });
  } finally {
    maintenance.release();
  }
  await admin.query('DELETE FROM vd_assets.checkpoint');
  const subject = {
    accountId: departing,
    login: 'FormerSeller',
    replacement: 'deleted:55555555-5555-4444-8888-222222222222',
  };
  await eraseAccountDatabase(admin, subject);
  await eraseAccountDatabase(admin, subject);
  expect(
    (await admin.query('SELECT id FROM meta_material_listings WHERE seller_id=$1', [departing]))
      .rowCount,
  ).toBe(0);
  expect(
    (
      await admin.query('SELECT account_id FROM meta_economy_accounts WHERE account_id=$1', [
        departing,
      ])
    ).rowCount,
  ).toBe(0);
  expect((await admin.query('SELECT * FROM vd_origins.handoffs')).rowCount).toBe(0);
  await publish();
}

export async function testRestoredOrigins(admin: Pool, runtime: Pool) {
  const store = new PostgresMetaEconomyStore(runtime);
  expect((await store.read('test_origin')).premiumUntil).toBeUndefined();
  await expect(runtime.query('SELECT * FROM vd_origins.decisions')).rejects.toMatchObject({
    code: '42501',
  });
  const row = (await admin.query('SELECT policy,events FROM vd_guard.witness')).rows[0];
  const digest = createHash('sha256').update(row.events.join(',')).digest('hex');
  await admin.query('BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE vd_attestor');
  try {
    await admin.query('SELECT vd_assets.publish($1,$2,$3)', [digest, row.policy, Date.now()]);
    await admin.query('COMMIT');
  } finally {
    await admin.query('ROLLBACK');
  }
  expect((await store.read('test_origin')).premiumUntil).toBeGreaterThan(0);
}

async function testStock(
  runtime: Pool,
  service: MetaEconomy,
  store: PostgresMetaEconomyStore,
  publish: () => Promise<void>,
) {
  const who = 'origin-seller';
  const market = new PostgresMetaMarket(runtime, Date.now, 0);
  market.setEconomy(store);
  const list = (request: string) =>
    market.listMaterials(who, 'Seller', 'technical_composites', 3, 10, request);
  const first = await list('origin-list');
  if (!first.ok) throw Error(first.code);
  await expect(market.cancelMaterial(who, first.listing.id)).rejects.toThrow('E_ORIGIN_UNVERIFIED');
  await publish();
  expect(await market.cancelMaterial(who, first.listing.id)).toMatchObject({ ok: true });
  const second = await list('origin-relist');
  if (!second.ok) throw Error(second.code);
  await publish();
  const buyer = 'origin-match-pilot';
  expect(await market.buyMaterial(buyer, second.listing.id, 'origin-buy')).toMatchObject({
    ok: true,
  });
  expect((await store.read(buyer)).materials).toContainEqual(
    expect.objectContaining({
      lotId: second.listing.id + ':0',
      quantity: 3,
      sourceId: 'opening-match',
    }),
  );
  const craft = await service.craft(who, {
    requestId: 'origin-made',
    recipeId: 'shield_booster',
    allowSoulbound: false,
  });
  if (!craft.ok) throw Error(craft.code);
  await publish();
  expect(
    await service.salvage(who, { requestId: 'origin-break', itemId: craft.receipt.itemIds![0]! }),
  ).toMatchObject({ ok: true });
  const ledger = new MatchSovereignLedger(store);
  const order = {
    matchId: 'room',
    requestId: 'origin-card',
    order: {},
    cardId: 'card_speed_1h',
    check: () => null,
  };
  expect(await ledger.spendCard(who, order)).toMatchObject({ ok: true });
  const decline = () =>
    ledger.settle(who, order.matchId, order.requestId, { ok: false, code: 'E_ORDER' });
  await decline();
  await decline();
  expect(
    (await store.read(who)).materials.filter((l) => l.materialId === order.cardId),
  ).toHaveLength(1);
  await publish();
}
