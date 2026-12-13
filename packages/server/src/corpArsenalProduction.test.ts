import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Fastify from 'fastify';
import { describe, it, expect, vi } from 'vitest';
import { avaMatchId } from '@void/protocol';
import { createInitialState } from '@void/shared-core';
import { CorpMaterials } from './corpMaterials';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { createMetaRewardDelivery } from './metaEconomyDelivery';
import { officialRewardPolicy } from './matchRewardPolicy';
import { loadDropTables, loadShippedData } from './scenario';
import { CorpArsenalProduction } from './corpArsenalProduction';
import { registerCorpArsenalProductionApi } from './corpArsenalProductionApi';
import { buildFixtureFacility } from './corpFacilityFixture';
import { corpArsenalRecipes } from './corpArsenalRecipes';
import { createCorporationServer } from './corporationServer';
import { corporateRemote } from './corporateRemote';
import {
  MemoryMetaEconomyStore,
  PostgresMetaEconomyStore,
  type MetaEconomyStore,
} from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import {
  MemoryArsenalStore,
  MemoryCorpStore,
  MemoryDropStore,
  MemoryMatchStore,
  type MatchSnapshot,
  PostgresArsenalStore,
  PostgresCorpStore,
  migrate,
  type CorpStore,
} from './store';

const recipe = corpArsenalRecipes.find((r) => r.defId === 'corp_impulse')!;
async function fund(store: MetaEconomyStore, corpId: string, quantity = 1) {
  await store.transaction(['corp:' + corpId], async (tx) => {
    tx.account('corp:' + corpId).corpMaterials = {
      available: Object.fromEntries(
        Object.entries(recipe.materials).map(([id, n]) => [id, n * quantity]),
      ),
      history: [],
      pending: {
        id: 'ongoing',
        corpId,
        order: { buildingId: 'warehouse', expectedLevel: 1 },
        materials: { ...recipe.materials },
      },
    };
  });
}
async function fixture(warrants = 0) {
  const corps = new MemoryCorpStore(),
    arsenal = new MemoryArsenalStore();
  const market = new MemoryMetaMarket(arsenal, Date.now, warrants);
  const store = new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), market);
  market.setEconomy(store);
  const created = await corps.createCorp('Workshop', 'head', 'Head');
  if (!created.ok) throw Error(created.code);
  await corps.addMember(created.corpId, 'officer', 'Officer', 'officer');
  await corps.addMember(created.corpId, 'member', 'Member', 'member');
  await corps.addMember(created.corpId, 'recruit', 'Recruit', 'recruit');
  return {
    corps,
    arsenal,
    market,
    store,
    corpId: created.corpId,
    service: new CorpArsenalProduction({ corps, store }),
  };
}

describe('corporation arsenal production', () => {
  it('turns personal public-match and AvA earnings into corporate equipment only after sale, contribution and production', async () => {
    const { market, store, service, corps, arsenal, corpId } = await fixture(50);
    const data = loadShippedData(),
      catalog = loadMetaEconomyCatalog(data);
    const economy = new MetaEconomy({ store, catalog, dropTables: loadDropTables(data) });
    const materials = new CorpMaterials({ store, catalog, corps });
    await buildFixtureFacility(corps, corpId, 'head', 'warehouse');
    expect(await corps.membershipOf('independent')).toBeNull();
    // In the shipped final pool these three actual draws select construction blocks.
    const standardFinal = {
      matchId: 'official-duel',
      accountId: 'independent',
      kind: 'final' as const,
      place: 2,
      participation: true,
      occurredAt: 1,
      finalReward: {
        policy: officialRewardPolicy(catalog.finalMatch, 24)!,
        reason: 'active' as const,
        formatFactor: 10000,
        seed: '204'.padStart(64, '0'),
        score: 0,
        kills: 0,
        veteranPoints: 0,
      },
    };
    const paid = await economy.settle(standardFinal);
    expect(paid.ok).toBe(true);
    expect(await economy.settle(standardFinal)).toEqual(paid);
    const blockLots = (await store.read('independent')).materials.filter(
      (l) => l.materialId === 'construction_blocks',
    );
    expect(blockLots).toMatchObject([{ quantity: 3, soulbound: false, source: 'match' }]);
    const listing = await market.listMaterials(
      'independent',
      'Independent',
      'construction_blocks',
      3,
      20,
      randomUUID(),
    );
    if (!listing.ok) throw Error(listing.code);
    expect((await market.buyMaterial('officer', listing.listing.id, randomUUID())).ok).toBe(true);
    expect(await materials.contribute('officer', randomUUID(), 'construction_blocks', 3)).toEqual({
      ok: true,
    });

    // AvA uses the rostered seat map and the existing verified objectives/closing orders.
    const state = createInitialState({
      seed: 'war',
      version: { data: data.version, manifest: 'test' },
    });
    const snap: MatchSnapshot = {
      state,
      matchId: avaMatchId('fixture'),
      seq: 4,
      status: 'ended',
      dataVersion: data.version,
      economyActivity: {},
    };
    state.match.status = 'ended';
    state.match.endedAt = 86400000;
    state.match.rewards = {};
    const seats = { p1: 'head', p2: 'opponent', p3: 'idle' };
    for (const [index, player] of Object.keys(seats).entries()) {
      state.players[player] = {
        id: player,
        name: player,
        faction: 'vanguard',
        resources: {},
        status: 'active',
        claimedAt: 1,
        seated: true,
      };
      state.match.rewards[player] = { place: index + 1, xp: 10 };
      if (player === 'p3') continue;
      snap.economyActivity![JSON.stringify([player, 1, 'orders'])] = ['0'];
      snap.economyActivity![JSON.stringify([player, 1, 'objectives'])] = ['capture'];
    }
    const delivery = createMetaRewardDelivery({
      matches: new MemoryMatchStore(),
      store,
      seats: () => async () => seats,
      settle: (facts) => economy.settle(facts),
      stageCount: catalog.rewards.stageFractions.length,
      participation: catalog.rewards.participation,
      onError: (e) => {
        throw e;
      },
    });
    const balances = async () =>
      Promise.all(['head', 'opponent', 'idle', 'corp:' + corpId].map((id) => store.read(id)));
    await delivery.deliver(snap);
    const after = await balances();
    await delivery.deliver(snap);
    expect(await balances()).toEqual(after);
    for (const participant of after.slice(0, 2)) {
      for (const id of Object.keys(catalog.rewards.corporationMaterials)) {
        expect(participant.materials.find((l) => l.materialId === id)).toMatchObject({
          source: 'match',
          soulbound: false,
          quantity: expect.any(Number),
        });
      }
    }
    expect(after[2]!.materials).toEqual([]);
    expect(after[3]!.corpMaterials!.available).toEqual({ construction_blocks: 3 });
    expect(await arsenal.listOf(corpId)).toEqual([]);
    for (const [id, quantity] of Object.entries(recipe.materials)) {
      expect(
        await materials.contribute(
          'head',
          randomUUID(),
          id,
          quantity - (id === 'construction_blocks' ? 3 : 0),
        ),
      ).toEqual({ ok: true });
    }
    expect(
      await service.craft('officer', corpId, randomUUID(), recipe.defId, recipe.quote),
    ).toMatchObject({ ok: true });
    expect(await arsenal.listOf(corpId)).toMatchObject([
      { form: 'instance', origin: 'craft', defId: recipe.defId },
    ]);
  });

  it('only accepted members read their own recipes and only an eligible warehouse officer or head may spend', async () => {
    const { corps, store, corpId } = await fixture();
    const app = Fastify();
    registerCorpArsenalProductionApi(app, { corps, store }, async (req) => {
      const accountId = req.headers['x-test-user'];
      return typeof accountId === 'string' ? { accountId, login: accountId } : null;
    });
    try {
      const path = '/corp-arsenal/' + corpId;
      const get = (actor: string, url = path + '/recipes') =>
        app.inject({ url, headers: { 'x-test-user': actor } });
      const craft = (actor: string, payload: Record<string, unknown>, url = path + '/craft') =>
        app.inject({ method: 'POST', url, headers: { 'x-test-user': actor }, payload });
      const order = { recipeId: recipe.defId, requestId: randomUUID(), quote: recipe.quote };
      expect((await app.inject({ url: path + '/recipes' })).statusCode).toBe(401);
      expect((await get('head', '/corp-arsenal/another/recipes')).statusCode).toBe(403);
      expect((await get('recruit')).statusCode).toBe(403);
      expect((await get('member')).json()).toMatchObject({ warehouseLevel: 0, canCraft: false });
      expect((await craft('head', order)).json()).toEqual({ error: 'E_CORP_WAREHOUSE_REQUIRED' });
      await buildFixtureFacility(corps, corpId, 'head', 'warehouse');
      await fund(store, corpId);
      expect((await get('officer')).json()).toMatchObject({
        warehouseLevel: 1,
        canCraft: true,
        available: recipe.materials,
        recipes: corpArsenalRecipes,
      });
      for (const actor of ['recruit', 'member', 'stranger'])
        expect((await craft(actor, order)).statusCode).toBe(403);
      expect((await craft('head', order, '/corp-arsenal/another/craft')).statusCode).toBe(403);
      for (const extra of [
        { corpId },
        { accountId: 'head' },
        { materials: {} },
        { quantity: 0 },
        { quantity: 7 },
        { quantity: 1.5 },
      ])
        expect((await craft('head', { ...order, ...extra })).statusCode).toBe(400);
      expect((await craft('head', { ...order, recipeId: 'made_up' })).json()).toEqual({
        error: 'E_CORP_RECIPE',
      });
      expect(
        (
          await craft('head', {
            ...order,
            recipeId: corpArsenalRecipes.find((r) => r.warehouseLevel === 2)!.defId,
            quote: corpArsenalRecipes.find((r) => r.warehouseLevel === 2)!.quote,
          })
        ).json(),
      ).toEqual({ error: 'E_CORP_WAREHOUSE_REQUIRED' });
      expect(
        (await craft('officer', { recipeId: order.recipeId, requestId: order.requestId }))
          .statusCode,
      ).toBe(400);
      expect((await craft('officer', { ...order, quote: '0'.repeat(64) })).json()).toEqual({
        error: 'E_CORP_PRICE',
      });
      expect((await store.read('corp:' + corpId)).corpMaterials?.history).toHaveLength(0);
      const grant = (await craft('officer', order)).json();
      expect(grant).toMatchObject({ ok: true, itemId: expect.any(String) });
      expect((await craft('officer', order)).json()).toEqual(grant);
      await corps.setRole(corpId, 'officer', 'member');
      expect((await craft('officer', order)).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('replays the accepted price after a catalog change, rejects a changed replay and refuses stale new orders', async () => {
    const { corps, store, arsenal, corpId, service } = await fixture();
    await buildFixtureFacility(corps, corpId, 'head', 'warehouse');
    await fund(store, corpId);
    const order = randomUUID();
    const first = await service.craft('head', corpId, order, recipe.defId, recipe.quote);
    expect(first).toMatchObject({ ok: true });
    const updated = { ...recipe, materials: { construction_blocks: 99 }, quote: 'e'.repeat(64) };
    const catalog = vi.spyOn(corpArsenalRecipes, 'find').mockReturnValue(updated);
    try {
      expect(await service.craft('head', corpId, order, recipe.defId, recipe.quote)).toEqual(first);
      expect(await service.craft('head', corpId, order, recipe.defId, updated.quote)).toEqual({
        ok: false,
        code: 'E_IDEMPOTENCY_CONFLICT',
      });
      expect(catalog).not.toHaveBeenCalled();
      expect(await service.craft('head', corpId, randomUUID(), recipe.defId, recipe.quote)).toEqual(
        { ok: false, code: 'E_CORP_PRICE' },
      );
      expect(await arsenal.listOf(corpId)).toHaveLength(1);
      expect((await store.read('corp:' + corpId)).corpMaterials?.history).toHaveLength(1);
    } finally {
      catalog.mockRestore();
    }
  });

  it('revokes an admitted order if the officer loses their role while waiting for the treasury lock', async () => {
    const { corps, store, arsenal, corpId, service } = await fixture();
    await buildFixtureFacility(corps, corpId, 'head', 'warehouse');
    await fund(store, corpId);
    let release!: () => void, admitted!: () => void;
    const stop = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstCheck = new Promise<void>((resolve) => {
      admitted = resolve;
    });
    const held = store.transaction(['corp:' + corpId], async () => stop);
    const readMember = corps.membershipOf.bind(corps);
    vi.spyOn(corps, 'membershipOf').mockImplementationOnce(async (id) => {
      const row = await readMember(id);
      admitted();
      return row;
    });
    const result = service.craft('officer', corpId, randomUUID(), recipe.defId, recipe.quote);
    await firstCheck;
    await corps.setRole(corpId, 'officer', 'member');
    release();
    await held;
    expect(await result).toEqual({ ok: false, code: 'E_FORBIDDEN' });
    expect(await arsenal.listOf(corpId)).toEqual([]);
    expect((await store.read('corp:' + corpId)).corpMaterials?.available).toEqual(recipe.materials);
  });

  it('rolls back a storage failure, serializes distinct competing orders and leaves personal stock and pending funds untouched', async () => {
    const { corps, store, arsenal, corpId, service } = await fixture();
    await buildFixtureFacility(corps, corpId, 'head', 'warehouse');
    await fund(store, corpId);
    const before = await store.read('corp:' + corpId);
    const order = randomUUID();
    vi.spyOn(arsenal, 'grant').mockRejectedValueOnce(Error('storage failure'));
    await expect(service.craft('head', corpId, order, recipe.defId, recipe.quote)).rejects.toThrow(
      'storage failure',
    );
    expect(await store.read('corp:' + corpId)).toEqual(before);
    const [a, b] = await Promise.all([
      service.craft('head', corpId, order, recipe.defId, recipe.quote),
      service.craft('officer', corpId, order, recipe.defId, recipe.quote),
    ]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expect([a, b]).toContainEqual({ ok: false, code: 'E_CORP_MATERIALS' });
    const owner = a.ok ? 'head' : 'officer';
    const conflict = await service.craft(owner, corpId, order, 'different_recipe', recipe.quote);
    expect(conflict).toEqual({ ok: false, code: 'E_IDEMPOTENCY_CONFLICT' });
    const bank = (await store.read('corp:' + corpId)).corpMaterials!;
    expect(bank.available).toEqual(
      Object.fromEntries(Object.keys(recipe.materials).map((id) => [id, 0])),
    );
    expect(bank.pending).toEqual(before.corpMaterials!.pending);
    expect(bank.history).toEqual([
      {
        id: expect.any(String),
        at: expect.any(Number),
        kind: 'arsenal',
        status: 'spent',
        amounts: Object.fromEntries(Object.entries(recipe.materials).map(([id, n]) => [id, -n])),
      },
    ]);
    expect(await arsenal.listOf(corpId)).toMatchObject([
      { kind: 'module', form: 'instance', defId: recipe.defId, origin: 'craft', soulbound: true },
    ]);
    for (const id of ['corp:' + corpId, 'head', 'officer'])
      expect(await arsenal.listOf(id)).toEqual([]);
  });

  it.skipIf(!process.env.DATABASE_URL)(
    'commits once in the game database with a separate corporate database and recovers the item and receipt',
    async () => {
      const game = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = 'corp_craft_peer_' + randomUUID().replaceAll('-', '');
      const peerUrl = new URL(process.env.DATABASE_URL!);
      peerUrl.pathname = '/' + db;
      let peer: Pool | undefined, app: ReturnType<typeof createCorporationServer> | undefined;
      try {
        await migrate(game);
        await game.query(`CREATE DATABASE "${db}"`);
        peer = new Pool({ connectionString: peerUrl.toString() });
        await migrate(peer);
        const local = new PostgresCorpStore(peer),
          head = randomUUID();
        const created = await local.createCorp('Arsenal', head, 'Head');
        if (!created.ok) throw Error(created.code);
        const { corpId } = created;
        await buildFixtureFacility(local, corpId, head, 'warehouse');
        const key = randomUUID() + randomUUID();
        app = createCorporationServer(peer, key);
        const remote = corporateRemote<CorpStore>(
          { key, url: await app.listen({ host: '127.0.0.1', port: 0 }) },
          'corpStore',
        );
        const store = new PostgresMetaEconomyStore(game);
        await fund(store, corpId, 2);
        const service = new CorpArsenalProduction({ store, corps: remote }),
          nonce = randomUUID();
        const [a, b] = await Promise.all(
          Array.from({ length: 2 }, () =>
            service.craft(head, corpId, nonce, recipe.defId, recipe.quote, 2),
          ),
        );
        expect(a).toMatchObject({ ok: true });
        expect(b).toEqual(a);
        const fresh = new Pool({ connectionString: process.env.DATABASE_URL });
        try {
          const restart = new CorpArsenalProduction({
            store: new PostgresMetaEconomyStore(fresh),
            corps: remote,
          });
          expect(await restart.craft(head, corpId, nonce, recipe.defId, recipe.quote, 2)).toEqual(
            a,
          );
          const copies = await new PostgresArsenalStore(fresh).listOf(corpId);
          expect(copies).toHaveLength(2);
          expect(new Set(copies.map((item) => item.itemId)).size).toBe(2);
          for (const item of copies)
            expect(item).toMatchObject({ durability: 3, defId: recipe.defId });
          expect((await store.read('corp:' + corpId)).corpMaterials?.history).toHaveLength(1);
          expect(await new PostgresArsenalStore(peer).listOf(corpId)).toEqual([]);
        } finally {
          await fresh.end();
        }
        // A monolithic host must not borrow a second connection while holding
        // the treasury transaction. Exercise the smallest possible shared pool.
        const single = new Pool({
          connectionString: peerUrl.toString(),
          max: 1,
          connectionTimeoutMillis: 1000,
        });
        try {
          const sameStore = new PostgresMetaEconomyStore(single);
          await fund(sameStore, corpId);
          const shared = new CorpArsenalProduction({
            store: sameStore,
            corps: new PostgresCorpStore(single),
          });
          expect(
            await shared.craft(head, corpId, randomUUID(), recipe.defId, recipe.quote),
          ).toMatchObject({
            ok: true,
          });
        } finally {
          await single.end();
        }
      } finally {
        await app?.close();
        await peer?.end();
        await game.query(`DROP DATABASE IF EXISTS "${db}"`);
        await game.end();
      }
    },
  );
});

it('quotes the 12 exclusive modules, checks facilities and charges the entire batch just once', async () => {
  const { corps, store, arsenal, corpId, service } = await fixture();
  await buildFixtureFacility(corps, corpId, 'head', 'warehouse');
  const data = loadShippedData();
  expect(corpArsenalRecipes).toHaveLength(12);
  for (const r of corpArsenalRecipes) {
    expect(data.modules[r.defId]).toBeUndefined();
    expect(data.corporateModules?.[r.defId]).toBeDefined();
    expect(r.extended?.map((o) => o.battles)).toEqual([5, 7]);
    expect(new Set([r.quote, ...r.extended!.map((o) => o.quote)]).size).toBe(3);
  }
  const r = corpArsenalRecipes.find((r) => r.defId === 'corp_barrier')!;
  expect([r, ...r.extended!].map((o) => Object.values(o.materials))).toEqual([
    [12, 5, 1],
    [16, 7, 1],
    [20, 9, 1],
  ]);
  await store.transaction(['corp:' + corpId], async (tx) => {
    tx.account('corp:' + corpId).corpMaterials = {
      available: { construction_blocks: 32, engineering_kits: 14, command_cores: 2 },
      history: [],
    };
  });
  const craft = (n: number) =>
    service.craft('head', corpId, 'batch-123', r.defId, r.extended![0]!.quote, n);
  expect(await craft(2)).toEqual({ ok: false, code: 'E_CORP_WAREHOUSE_REQUIRED' });
  const get = corps.getCorp.bind(corps);
  vi.spyOn(corps, 'getCorp').mockImplementation(async (id) => ({
    ...(await get(id))!,
    engineeringLevel: 2,
  }));
  expect(await craft(3)).toEqual({ ok: false, code: 'E_CORP_MATERIALS' });
  expect(await arsenal.listOf(corpId)).toEqual([]);
  const [first, retry] = await Promise.all([craft(2), craft(2)]);
  expect(first).toMatchObject({ ok: true });
  expect(retry).toEqual(first);
  expect(await craft(1)).toEqual({ ok: false, code: 'E_IDEMPOTENCY_CONFLICT' });
  const copies = await arsenal.listOf(corpId);
  expect(new Set(copies.map((c) => c.itemId)).size).toBe(2);
  expect(copies.map((c) => c.durability)).toEqual([5, 5]);
  expect((await store.read('corp:' + corpId)).corpMaterials).toMatchObject({
    available: { construction_blocks: 0, engineering_kits: 0, command_cores: 0 },
    history: [{ amounts: { construction_blocks: -32, engineering_kits: -14, command_cores: -2 } }],
  });
});
