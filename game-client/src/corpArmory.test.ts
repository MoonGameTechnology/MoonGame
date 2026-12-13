import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale, t } from '../../localization/runtime';
import type { CorpMembership } from './corp';
import { createCorpArmory, parseRecipes } from './corpArmory';

const manager: CorpMembership = {
  corpId: 'company',
  accountId: 'officer',
  login: 'Officer',
  role: 'officer',
};
const recipe = {
  quote: 'a'.repeat(64),
  defId: 'targeting_array',
  warehouseLevel: 1,
  materials: { engineering_kits: 12 },
};
const catalog = {
  warehouseLevel: 1,
  canCraft: true,
  available: { engineering_kits: 12 },
  recipes: [recipe],
};
const item = {
  itemId: 'first',
  defId: recipe.defId,
  kind: 'module',
  durability: null,
  busy: false,
  borrower: null,
};
const common = { capacity: 2, used: 0, canLend: false, fighters: [], items: [item] };
const battle = { ...common, canLend: true, fighters: [{ accountId: 'ally', login: 'Ally' }] };

function fixtures() {
  const state = { member: manager as CorpMembership | null, capacity: 2, catalog, common, battle };
  const host = {
    session: async () => ({ base: 'https://server.example', token: 'test' }),
    member: () => state.member,
    capacity: () => state.capacity,
    battles: () => [{ id: 'm', name: 'Rivals' }],
    get: vi.fn(async (path: string): Promise<unknown> =>
      path.endsWith('/recipes') ? state.catalog : path.includes('?') ? state.battle : state.common,
    ),
    notice: vi.fn(),
    paint: vi.fn(),
    error: (code: string) => code,
    refresh: vi.fn(async () => {}),
  };
  return { host, state, armory: createCorpArmory(host) };
}

beforeEach(() => {
  setLocale('en');
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('opens common stock once, reads only the roster on selection and rechecks eligibility after refresh', async () => {
  const { host, state, armory } = fixtures();
  const opening = armory.load();
  expect(armory.html(false)).toContain(t('arsenal.loading'));
  expect(armory.html(false)).not.toContain(t('corp.warehouse.unavailable'));
  await opening;
  expect(host.get.mock.calls.flat()).toEqual([
    '/corp-arsenal/company',
    '/corp-arsenal/company/recipes',
  ]);
  expect(armory.html(false)).toContain(t('yard.slot.weapon'));
  expect(armory.html(false)).not.toContain('data-warehouse-fighter');
  expect(armory.rent('first')).toBeNull();
  await armory.selectMatch('foreign');
  expect(host.get).toHaveBeenCalledTimes(2);
  await armory.selectMatch('m');
  expect(host.get.mock.calls.at(-1)).toEqual(['/corp-arsenal/company?matchupId=m']);
  armory.selectFighter('stranger');
  expect(armory.rent('first')).toBeNull();
  armory.selectFighter('ally');
  expect(armory.rent('first')).toEqual({
    corpId: 'company',
    itemId: 'first',
    matchupId: 'm',
    accountId: 'ally',
  });
  state.battle = { ...battle, fighters: [] };
  await armory.load();
  expect(armory.rent('first')).toBeNull();
  expect(armory.html(false)).toMatch(/data-corpact="rent-item"[^>]* disabled/);
  await armory.selectMatch('');
  expect(armory.html(false)).not.toContain('data-warehouse-fighter');
});

it('zero durability, busy stock, missing capacity and ordinary members cannot issue a loan', async () => {
  const { host, state, armory } = fixtures();
  await armory.load();
  await armory.selectMatch('m');
  armory.selectFighter('ally');
  for (const patch of [
    { items: [{ ...item, durability: 0 }] },
    { items: [{ ...item, busy: true }] },
    { used: 2 },
    { canLend: false },
  ]) {
    const get = host.get.getMockImplementation()!;
    host.get.mockImplementation(async (path) =>
      path.includes('?') ? { ...battle, ...patch } : get(path),
    );
    await armory.load();
    expect(armory.rent('first')).toBeNull();
    if ('items' in patch && patch.items?.[0]?.durability === 0)
      expect(armory.html(false)).toContain(t('err.corp-item-worn'));
  }
  for (const member of [null, { ...manager, role: 'recruit' as const }, manager]) {
    state.member = member;
    if (member === manager) state.capacity = 0;
    host.get.mockClear();
    await armory.load();
    expect(host.get).not.toHaveBeenCalled();
    expect(armory.html(false)).not.toContain('data-corpact="craft-item"');
  }
});

it('recovers a lost reply after reload using the same order even after spending the last materials', async () => {
  const { host, state, armory } = fixtures();
  let resolve!: (r: Response) => void;
  const post = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, itemId: 'one' }))
    .mockResolvedValueOnce(Response.json({ ok: true, itemId: 'two' }));
  vi.stubGlobal('fetch', post);
  await armory.load();
  const first = armory.craft(recipe.defId, recipe.quote);
  await armory.craft(recipe.defId, recipe.quote);
  expect(post).toHaveBeenCalledTimes(1);
  resolve(new Response('lost response', { status: 503 }));
  await first;
  expect(host.refresh).toHaveBeenCalledTimes(1);
  expect(armory.html(false)).toContain('data-craft-retry');
  state.catalog = { ...catalog, available: { engineering_kits: 0 } };
  const reopened = createCorpArmory(host);
  await reopened.load();
  expect(reopened.html(false)).toContain('data-craft-retry');
  expect(JSON.parse(post.mock.calls[0]?.[1].body).quote).toBe(recipe.quote);
  await reopened.craft(recipe.defId, recipe.quote);
  expect(post.mock.calls[0]?.[1].body).toBe(post.mock.calls[1]?.[1].body);
  expect(reopened.html(false)).not.toContain('data-craft-retry');
  expect(host.notice).toHaveBeenLastCalledWith(t('arsenal.craft.done'));
  await reopened.craft(recipe.defId, recipe.quote);
  expect(post).toHaveBeenCalledTimes(2);
  state.catalog = catalog;
  await reopened.load();
  await reopened.craft(recipe.defId, recipe.quote);
  expect(post.mock.calls[2]?.[1].body).not.toBe(post.mock.calls[1]?.[1].body);
});

it('requires a valid server catalog, adequate stock and role before creating an order', async () => {
  const { host, state, armory } = fixtures();
  const post = vi.fn();
  vi.stubGlobal('fetch', post);
  expect(
    parseRecipes({ ...catalog, recipes: [{ ...recipe, materials: { engineering_kits: 0 } }] }),
  ).toBeNull();
  expect(parseRecipes({ ...catalog, recipes: [recipe, recipe] })).toBeNull();
  for (const patch of [
    { canCraft: false },
    { warehouseLevel: 0 },
    { available: { engineering_kits: 11 } },
  ]) {
    state.catalog = { ...catalog, ...patch };
    await armory.load();
    armory.navigate('craft', recipe.defId);
    expect(armory.html(false)).toMatch(/data-corpact="craft-item"[^>]* disabled/);
    await armory.craft(recipe.defId, recipe.quote);
  }
  state.catalog = catalog;
  await armory.load();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  await armory.craft(recipe.defId, recipe.quote);
  expect(host.notice).toHaveBeenLastCalledWith(t('corp.armory.storage'));
  expect(post).not.toHaveBeenCalled();
});

it('refreshes a stale quote after rejection and requires a new click at the new price', async () => {
  const { host, state, armory } = fixtures();
  const repriced = { ...recipe, quote: 'b'.repeat(64), materials: { engineering_kits: 11 } };
  const post = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'E_CORP_PRICE' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ok: true, itemId: 'new-price' }));
  vi.stubGlobal('fetch', post);
  await armory.load();
  armory.navigate('craft', recipe.defId);
  host.refresh.mockImplementation(async () => {
    state.catalog = { ...catalog, recipes: [repriced] };
    await armory.load();
  });
  await armory.craft(recipe.defId, recipe.quote);
  expect(host.notice).toHaveBeenLastCalledWith('E_CORP_PRICE');
  expect(armory.html(false)).toContain('data-craft-quote="' + repriced.quote + '"');
  expect(armory.html(false)).not.toContain('data-craft-retry');
  await armory.craft(recipe.defId, recipe.quote);
  expect(post).toHaveBeenCalledTimes(1);
  await armory.craft(recipe.defId, repriced.quote);
  expect(JSON.parse(post.mock.calls[1]?.[1].body)).toMatchObject({
    recipeId: recipe.defId,
    quote: repriced.quote,
  });
});

it('retries the same timed batch and reveals it only on a server receipt', async () => {
  const { host, armory } = fixtures();
  const extended = ([5, 7] as const).map((battles) => ({
    battles,
    quote: String(battles).repeat(64),
    materials: { engineering_kits: battles + 2 },
  }));
  host.get.mockImplementation(async (path) =>
    path.endsWith('/recipes')
      ? {
          ...catalog,
          engineeringLevel: 2,
          available: { engineering_kits: 14 },
          recipes: [{ ...recipe, defId: 'corp_barrier', extended }],
        }
      : common,
  );
  const post = vi
    .fn()
    .mockResolvedValueOnce(new Response('lost', { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true, itemId: 'a', itemIds: ['a', 'b'] }));
  vi.stubGlobal('fetch', post);
  await armory.load();
  armory.navigate('craft', 'corp_barrier');
  armory.navigate('count', '+');
  armory.navigate('term', '5');
  expect(armory.html(false)).toContain('data-craft-quote="' + extended[0]!.quote + '"');
  await armory.craft('corp_barrier', extended[1]!.quote);
  expect(post).not.toHaveBeenCalled();
  await armory.craft('corp_barrier', extended[0]!.quote);
  expect(armory.html(false)).not.toContain('cw-reactor');
  const reopened = createCorpArmory(host);
  await reopened.load();
  await reopened.craft('corp_barrier', extended[0]!.quote);
  expect(post.mock.calls[0]![1].body).toBe(post.mock.calls[1]![1].body);
  expect(JSON.parse(post.mock.calls[1]![1].body)).toMatchObject({
    quantity: 2,
    quote: extended[0]!.quote,
  });
  expect(reopened.html(false)).toContain('cw-reactor');
  expect(reopened.html(false)).toContain('Barrier ×2');
});
