import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PilotStore } from './store';
import { initial, iso, caseId } from './model';
import { simulate } from './monetization';
import { fixture, contract, subscriptionSku } from './fixture';
import { credentials, playerApi, staffApi, prefix } from './api';

const key = randomBytes(32);
const start = Date.UTC(2027, 1, 1);
const clock = () => start;
const buy = {
  action: 'buy',
  sku: 'sovereigns_100',
  account: 'pilot_01',
  scenario: 'CONFIRMED',
} as const;
it('binds paid orders to Commerce and reverses the actual first pack once across restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-shop-'));
  const path = join(dir, 'shop.db');
  const id = randomUUID();
  let store = new PilotStore(path, key, clock);
  try {
    const [a, b] = await Promise.all([
      store.exercise('editor', id, buy),
      store.exercise('editor', id, buy),
    ]);
    expect(a).toEqual(b);
    await expect(store.exercise('editor', id, { ...buy, account: 'pilot_02' })).rejects.toThrow(
      'E_CONFLICT',
    );
    store.close();
    store = new PilotStore(path, key, clock);
    expect(await store.exercise('editor', id, buy)).toEqual(a);
    const snapshot = await store.dashboard('auditor');
    expect(snapshot.balances[0]?.amount).toBe(250);
    expect(snapshot.catalog).toHaveLength(6);
    expect(snapshot).toMatchObject({
      sales: 1,
      net: 9900,
      subscription: { state: 'paid', renew: false },
    });
    const refund = { action: 'update', orderId: a.orderId, scenario: 'REFUNDED' };
    await store.exercise('editor', randomUUID(), refund);
    await expect(store.exercise('editor', randomUUID(), refund)).rejects.toThrow('E_TRANSITION');
    await store.exercise('editor', randomUUID(), buy);
    const current = await store.dashboard('reader');
    expect(current.balances[0]?.amount).toBe(100);
    expect(current.audit).toBeUndefined();
    expect(current).toMatchObject({ sales: 1, net: 9900, refunds: 9900 });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('does not credit holds, cancelled invoices or mismatches, and freezes new grants', async () => {
  const store = new PilotStore(':memory:', key, clock);
  try {
    const send = (scenario: string) => store.exercise('editor', randomUUID(), { ...buy, scenario });
    await send('MISMATCH');
    await send('CANCELLED');
    const hold = await send('PAID');
    const view = await store.dashboard('reader');
    expect(view.history.map((r) => r.state)).toEqual(['waiting', 'cancelled', 'review']);
    expect(view.net).toBe(0);
    store.emergencyStop();
    await expect(send('CONFIRMED')).rejects.toThrow('E_UNAVAILABLE');
    const update = { action: 'update', orderId: hold.orderId, scenario: 'CONFIRMED' };
    await expect(store.exercise('editor', randomUUID(), update)).rejects.toThrow('E_STOP');
    await store.exercise('editor', randomUUID(), { ...update, scenario: 'REVERSED' });
    expect((await store.dashboard('reader')).balances[0]?.amount).toBe(0);
  } finally {
    store.close();
  }
});
it('requires sealed approval, applies a milestone once and flags reversal of its prerequisite', async () => {
  const store = new PilotStore(':memory:', key, clock);
  try {
    const operation = {
      schemaVersion: 1,
      kind: 'promotion',
      sku: buy.sku,
      extra: 50,
      segment: 'buyers',
      title: 'Порог',
      threshold: 2,
      startsAt: iso(start),
      endsAt: iso(start + 3600000),
    };
    const reason = 'Проверка';
    const draft = store.command(
      {
        id: '',
        actor: 'editor',
        action: 'create',
        key: randomUUID(),
        body: { operation, caseId, reason },
      },
      () => false,
    );
    const id = store.read().plans[0]!.id;
    const review = store.command(
      {
        id,
        actor: 'editor',
        action: 'preview',
        version: draft.version,
        key: randomUUID(),
        body: { reason },
      },
      () => false,
    );
    const preview = store.read().plans[0]!.preview!;
    const command = {
      id,
      actor: 'publisher',
      action: 'approve',
      version: review.version,
      key: randomUUID(),
      body: { reason, previewId: preview.id, digest: preview.digest },
    } as const;
    expect(() => store.command(command, () => false)).toThrow('E_FORBIDDEN');
    store.command(command, () => true);
    const a = await store.exercise('editor', randomUUID(), buy);
    await store.exercise('editor', randomUUID(), buy);
    await store.exercise('editor', randomUUID(), buy);
    const view = await store.dashboard('reader');
    expect(view.history.map((r) => r.credited)).toEqual([100, 150, 250]);
    expect(view.campaigns[0]?.sales).toBe(1);
    await store.exercise('editor', randomUUID(), {
      action: 'update',
      orderId: a.orderId,
      scenario: 'REFUNDED',
    });
    expect((await store.dashboard('reader')).history[1]?.disputed).toBe(true);
    await expect(store.exercise('editor', randomUUID(), buy)).rejects.toThrow('E_REVIEW');
  } finally {
    store.close();
  }
});
it('refreshes only once per burst, rejects repeated authorization failure and subscription mismatch', async () => {
  let time = start,
    auth = 0,
    broken = false;
  const { api, catalog: reader } = fixture(
    () => time,
    (next) => async (req) => {
      if (req.body) auth++;
      else if (broken) return { status: 401, data: 'sensitive' };
      return next(req);
    },
  );
  const calls = () => Promise.all([reader.catalog('products'), reader.catalog('subscriptions')]);
  await calls();
  expect(auth).toBe(1);
  time += 880000;
  await calls();
  expect(auth).toBe(2);
  await expect(api.subscription(subscriptionSku, contract, 'pilot_02', 19900)).rejects.toThrow(
    'E_BINDING',
  );
  broken = true;
  await expect(reader.catalog('products')).rejects.toThrow('E_PROVIDER');
  expect(auth).toBe(4);
});
it('keeps pilot accounts and staff capabilities separate', async () => {
  const world = initial(start);
  await expect(simulate(world, key, start, { ...buy, account: 'unknown' })).rejects.toThrow();
  const store = new PilotStore(':memory:', key, clock);
  const keys = credentials(),
    origin = 'http://localhost';
  const staff = staffApi(store, keys, origin, clock),
    game = playerApi(store, keys, key);
  try {
    const url = prefix + '/monetization';
    expect((await game.inject({ url })).statusCode).toBe(404);
    expect((await staff.inject({ url })).statusCode).toBe(403);
    expect((await staff.inject({ url, headers: { host: 'localhost' } })).statusCode).toBe(401);
    const [token, access] = [...keys.staff].find(([, v]) => v.role === 'reader')!;
    const headers = {
      host: 'localhost',
      authorization: 'Bearer ' + token,
      origin,
      'x-csrf-token': access.csrf,
      'idempotency-key': randomUUID(),
    };
    expect((await staff.inject({ url, headers })).statusCode).toBe(200);
    expect(
      (await staff.inject({ url: url + '/exercise', method: 'POST', headers, payload: buy }))
        .statusCode,
    ).toBe(403);
  } finally {
    await staff.close();
    await game.close();
    store.close();
  }
});
it('sends a spent refund to review without debt or duplicate purchase', async () => {
  const s = new PilotStore(':memory:', key, clock);
  try {
    const { orderId } = await s.exercise('editor', randomUUID(), buy);
    const action = (scenario: string) =>
      s.exercise('editor', randomUUID(), { action: 'update', orderId, scenario });
    await action('SPEND');
    await expect(action('SPEND')).rejects.toThrow('E_TRANSITION');
    await action('REFUNDED');
    const view = await s.dashboard('auditor');
    expect(view.history[0]).toMatchObject({ state: 'refunded', disputed: true, spent: true });
    expect(view.balances[0]?.amount).toBe(101);
    expect(view.net).toBe(0);
    await expect(s.exercise('editor', randomUUID(), buy)).rejects.toThrow('E_REVIEW');
  } finally {
    s.close();
  }
});
it('rejects altered snapshots and races with an emergency stop', async () => {
  const world = initial(start);
  world.shop = (await simulate(world, key, start, buy)).shop;
  world.shop.events[0]!.created!.extra = 800;
  await expect(simulate(world, key, start)).rejects.toThrow('E_SIGNATURE');
  const store = new PilotStore(':memory:', key, clock);
  try {
    const pending = store.exercise('editor', randomUUID(), buy);
    store.emergencyStop();
    await expect(pending).rejects.toThrow('E_CONFLICT');
    expect(store.read().shop).toBeUndefined();
  } finally {
    store.close();
  }
});
it('fails closed on duplicate catalog entries and cyclic pagination', async () => {
  const { catalog: api } = fixture(
    clock,
    (next) => (req) =>
      next(req.path.includes('?') ? { ...req, path: req.path.split('?')[0]! } : req),
  );
  await expect(api.catalog('products')).rejects.toThrow('E_CATALOG');
});
it.each([
  [0, 'pending'],
  [1, 'paid'],
  [2, 'trial'],
  [undefined, 'review'],
] as const)('checks sandbox subscription payment state %s', async (paymentState, expected) => {
  const { api } = fixture(clock, (next) => async (req) => {
    const r = await next(req);
    if (req.path.includes('/v5/'))
      Object.assign((r.data as { body: object }).body, { paymentState });
    return r;
  });
  expect((await api.subscription(subscriptionSku, contract, 'pilot_01', 19900)).state).toBe(
    expected,
  );
});
it('applies listing restrictions only in the approved UTC window', async () => {
  let time = start;
  const store = new PilotStore(':memory:', key, () => time);
  try {
    const operation = {
      schemaVersion: 1,
      kind: 'listing',
      sku: buy.sku,
      enabled: true,
      priceMinor: 10000,
      startsAt: iso(start + 10),
      endsAt: iso(start + 3600000),
    };
    const reason = 'Проверка';
    const draft = store.command(
      {
        id: '',
        actor: 'editor',
        action: 'create',
        key: randomUUID(),
        body: { operation, caseId, reason },
      },
      () => false,
    );
    const id = store.read().plans[0]!.id;
    const review = store.command(
      {
        id,
        actor: 'editor',
        action: 'preview',
        version: draft.version,
        key: randomUUID(),
        body: { reason },
      },
      () => false,
    );
    const preview = store.read().plans[0]!.preview!;
    store.command(
      {
        id,
        actor: 'publisher',
        action: 'approve',
        version: review.version,
        key: randomUUID(),
        body: { reason, previewId: preview.id, digest: preview.digest },
      },
      () => true,
    );
    const available = async () => (await store.dashboard('reader')).catalog[0]?.enabled;
    expect(await available()).toBe(true);
    time += 10;
    expect(await available()).toBe(false);
    await expect(store.exercise('editor', randomUUID(), buy)).rejects.toThrow('E_UNAVAILABLE');
    time = start + 3600000;
    expect(await available()).toBe(true);
  } finally {
    store.close();
  }
});
it('limits each test key to its purpose and accepts no real subscription', async () => {
  const { api, catalog } = fixture(clock);
  await expect(api.catalog('products')).rejects.toThrow('E_PROVIDER');
  await expect(catalog.subscription(subscriptionSku, contract, 'pilot_01', 19900)).rejects.toThrow(
    'E_PROVIDER',
  );
  const real = fixture(clock, (next) => async (req) => {
    const r = await next(req);
    if (req.path.includes('/v5/'))
      Object.assign((r.data as { body: object }).body, { purchaseType: undefined });
    return r;
  });
  await expect(
    real.api.subscription(subscriptionSku, contract, 'pilot_01', 19900),
  ).rejects.toThrow();
});
it('rolls back a late confirmation after a hold was cancelled', async () => {
  const store = new PilotStore(':memory:', key, clock);
  try {
    const { orderId } = await store.exercise('editor', randomUUID(), { ...buy, scenario: 'PAID' });
    const update = (scenario: string) =>
      store.exercise('editor', randomUUID(), { action: 'update', orderId, scenario });
    await update('REVERSED');
    await expect(update('CONFIRMED')).rejects.toThrow('E_TRANSITION');
    expect((await store.dashboard('reader')).sales).toBe(0);
  } finally {
    store.close();
  }
});
