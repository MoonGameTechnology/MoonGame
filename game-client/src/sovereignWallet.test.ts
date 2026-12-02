import { afterEach, expect, it, vi } from 'vitest';
import { createSovereignWallet, type WalletSession } from './sovereignWallet';

afterEach(() => vi.unstubAllGlobals());

it('restores a confirmed zero offline, retries a failed first read and isolates account switches', async () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const a = { base: 'https://averion.test', login: 'Alpha', token: 'a' };
  const b = { ...a, login: 'Beta', token: 'b' };
  let auth: WalletSession | null = a;
  const wallet = () => createSovereignWallet(() => auth, () => {});
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ balance: 0 }));
  vi.stubGlobal('fetch', fetch);
  const first = wallet();
  await first.refresh();
  expect(first.value()).toBeNull();
  await first.refresh();
  expect(first.value()).toBe(0);
  const restored = wallet();
  let resolve!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
  const pending = restored.refresh();
  expect(restored.value()).toBe(0);
  auth = b;
  fetch.mockResolvedValueOnce(Response.json({ balance: 78 }));
  await restored.refresh();
  resolve(Response.json({ balance: 999 }));
  await pending;
  restored.settled(a, 555);
  expect(restored.value()).toBe(78);
  auth = null;
  await restored.refresh();
  expect(restored.value()).toBeNull();
});

it('accepts a renewed session immediately and reads the balance from older servers', async () => {
  let auth = { base: 'https://averion.test', login: 'Alpha', token: 'old' };
  const wallet = createSovereignWallet(() => auth, () => {});
  let finish!: (response: Response) => void;
  const fetch = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ sovereigns: 23 }));
  vi.stubGlobal('fetch', fetch);
  const old = wallet.refresh();
  auth = { ...auth, token: 'renewed' };
  await wallet.refresh();
  expect(fetch.mock.calls[2]?.[0]).toBe(auth.base + '/meta-economy/me');
  finish(Response.json({ balance: 99 }));
  await old;
  expect(wallet.value()).toBe(23);
});
