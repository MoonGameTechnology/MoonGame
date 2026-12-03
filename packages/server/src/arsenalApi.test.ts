import { describe, expect, it } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';
import { loadShippedData } from './scenario';
import { MemoryProfileStore } from './profileStore';
import { registerArsenalApi } from './arsenalApi';
import { MemoryArsenalStore, MemoryDropStore } from './store';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import type { Identity } from './matchApi';

// The arsenal HTTP contract (ARS-5): session gate, and a caller only ever sees
// their OWN items — never another account's, even by guessing an accountId.

function identifyByHeader(request: FastifyRequest): Promise<Identity | null> {
  const login = request.headers['x-test-user'];
  if (typeof login !== 'string' || login === '') return Promise.resolve(null);
  return Promise.resolve({ accountId: `acc-${login}`, login });
}
const as = (login: string): Record<string, string> => ({ 'x-test-user': login });

async function harness(): Promise<{ app: ReturnType<typeof Fastify>; store: MemoryArsenalStore }> {
  const store = new MemoryArsenalStore();
  const app = Fastify();
  registerArsenalApi(app, { store, identify: identifyByHeader });
  return { app, store };
}

describe('arsenal HTTP API', () => {
  it('is session-gated: anonymous → 401', async () => {
    const { app } = await harness();
    expect((await app.inject({ method: 'GET', url: '/arsenal/me' })).statusCode).toBe(401);
    await app.close();
  });

  it("returns the caller's own items and never a stranger's", async () => {
    const { app, store } = await harness();
    await store.grant({
      itemId: 'starter:acc-alice:hull:cruiser',
      accountId: 'acc-alice',
      kind: 'hull',
      form: 'blueprint',
      defId: 'cruiser',
      soulbound: true,
      origin: 'starter',
      acquiredAt: 0,
    });
    await store.grant({
      itemId: 'starter:acc-bob:hull:cruiser',
      accountId: 'acc-bob',
      kind: 'hull',
      form: 'blueprint',
      defId: 'cruiser',
      soulbound: true,
      origin: 'starter',
      acquiredAt: 0,
    });
    const mine = await app.inject({ method: 'GET', url: '/arsenal/me', headers: as('alice') });
    expect(mine.statusCode).toBe(200);
    const body = mine.json() as { items: Array<{ itemId: string }> };
    expect(body.items.map((i) => i.itemId)).toEqual(['starter:acc-alice:hull:cruiser']);
    await app.close();
  });
});

it('keeps each loadout with its account and rejects fixed, duplicate or over-budget skills', async () => {
  const app = Fastify();
  registerArsenalApi(app, {
    store: new MemoryArsenalStore(), identify: identifyByHeader,
    presets: { store: new MemoryProfileStore(), data: loadShippedData() },
  });
  const url = '/arsenal/hero-skills/commander';
  for (const payload of [['rally_beacon'], ['scan', 'scan'], ['rally', 'scan', 'bulwark', null], ['hive_call']]) {
    expect((await app.inject({ method: 'POST', url, headers: as('alice'), payload })).statusCode).toBe(400);
  }
  expect((await app.inject({ method: 'POST', url, headers: as('alice'), payload: [null, 'scan'] })).statusCode).toBe(200);
  expect((await app.inject({ url: '/arsenal/hero-skills', headers: as('alice') })).json()).toEqual({ commander: [null, 'scan'] });
  expect((await app.inject({ url: '/arsenal/hero-skills', headers: as('bob') })).json()).toEqual({});
  expect((await app.inject({ url: '/arsenal/hero-skills' })).statusCode).toBe(401);
  await app.close();
});

it('merges named copies once per star, with a rarity cap and account isolation', async () => {
  const app = Fastify();
  const store = new MemoryArsenalStore();
  const economy = new MemoryMetaEconomyStore(store, new MemoryDropStore(), new MemoryMetaMarket(store));
  registerArsenalApi(app, { store, economy, identify: identifyByHeader,
    presets: { store: new MemoryProfileStore(), data: loadShippedData() } });
  await economy.transaction(['acc-alice'], async tx => {
    tx.account('acc-alice').heroCollection = { commander: { stars: 1, shards: 0, copies: { 1: 59 } } };
  });
  const raise = (from: number, hero = 'commander', user = 'alice') =>
    app.inject({ method: 'POST', url: '/arsenal/hero-stars/' + hero, headers: as(user), payload: { from } });
  expect((await Promise.all([raise(1), raise(1)])).map(r => r.statusCode).sort()).toEqual([200, 409]);
  expect((await raise(2)).json().commander).toEqual({ stars: 3, shards: 0, copies: { 1: 48, 2: 0 }, skillRanks: {} });
  expect((await raise(3)).json().commander).toEqual({ stars: 4, shards: 0, copies: { 1: 0, 2: 0, 3: 0 }, skillRanks: {} });
  expect((await raise(4)).statusCode).toBe(409);
  expect((await raise(1, 'commander', 'bob')).statusCode).toBe(409);
  expect((await raise(1, 'warden')).statusCode).toBe(409);
  expect((await app.inject({ url: '/arsenal/hero-stars' })).statusCode).toBe(401);
  await app.close();
});

it('allows an earned legendary skill in an open slot regardless of hero grade', async () => {
  const app = Fastify();
  const store = new MemoryArsenalStore();
  const economy = new MemoryMetaEconomyStore(store, new MemoryDropStore(), new MemoryMetaMarket(store));
  registerArsenalApi(app, { store, economy, identify: identifyByHeader,
    presets: { store: new MemoryProfileStore(), data: loadShippedData() } });
  const equip = (hero: string, payload: (string | null)[]) => app.inject({
    method: 'POST', url: '/arsenal/hero-skills/' + hero, headers: as('alice'), payload,
  });
  await economy.transaction(['acc-alice'], async tx => {
    tx.account('acc-alice').heroCollection = { vanguard: { stars: 2, shards: 0, copies: {} } };
  });
  expect((await equip('vanguard', ['rally'])).statusCode).toBe(200); // existing native access
  expect((await equip('vanguard', ['scan'])).statusCode).toBe(403);
  expect((await equip('ravager', ['annihilate'])).statusCode).toBe(400); // innate
  await economy.transaction(['acc-alice'], async tx => { tx.account('acc-alice').skillRanks = { scan: 3, recall: 2 }; });
  expect((await equip('vanguard', ['scan'])).statusCode).toBe(200);
  expect((await equip('commander', ['recall'])).statusCode).toBe(403); // slot still locked
  const progress = (await app.inject({url:'/arsenal/hero-stars',headers:as('alice')})).json();
  expect(progress.vanguard.skillRanks).toEqual(progress.commander.skillRanks);
  expect(progress.vanguard.skillRanks.scan).toBe(3);
  expect((await equip('vanguard', ['pursuit'])).statusCode).toBe(403);
  await economy.transaction(['acc-alice'], async tx => { tx.account('acc-alice').pursuitRank = 4; });
  expect((await equip('vanguard', ['pursuit'])).statusCode).toBe(200);
  expect((await equip('commander', ['pursuit'])).statusCode).toBe(403);
  expect((await equip('vanguard', [null])).statusCode).toBe(200);
  expect((await economy.read('acc-alice')).pursuitRank).toBe(4);
  await app.close();
});
