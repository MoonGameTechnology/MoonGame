import { afterEach, expect, it, vi } from 'vitest';
import { beginVkSignIn, vkClientAvailable, watchVkReturn } from './vkSignIn';

const origin = 'https://playaverion.com';
const server = 'wss://playaverion.com';
const url = 'https://id.vk.ru/authorize';
const state = 'state-for-this-device';
const query = 'state=' + state + '&code=vk-code&device_id=vk-device';
const calls = () => ({ register: vi.fn(), login: vi.fn(), failed: vi.fn() });
function storage() {
  const values = new Map<string, string>();
  return { setItem: (k: string, v: string) => values.set(k, v),
    getItem: (k: string) => values.get(k) ?? null, removeItem: (k: string) => values.delete(k) };
}
afterEach(() => vi.unstubAllGlobals());

it('shows only on the canonical website and consumes its own redirect before registration', async () => {
  const location = { origin, hash: '', pathname: '/', search: '', assign: vi.fn() };
  vi.stubGlobal('location', location);
  vi.stubGlobal('sessionStorage', storage());
  const replaceState = vi.fn();
  vi.stubGlobal('history', { replaceState });
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ url, state }))
    .mockResolvedValueOnce(Response.json({ ticket: 'register' }));
  vi.stubGlobal('fetch', fetcher);
  expect(vkClientAvailable('wss://example.test')).toBe(false);
  await beginVkSignIn(server);
  expect(location.assign).toHaveBeenCalledWith(url);
  const challenge = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)).challenge;
  const cb = calls();
  location.hash = '#vk=return&' + query;
  watchVkReturn(cb);
  await vi.waitFor(() => expect(cb.register).toHaveBeenCalledWith('register', server));
  expect(replaceState).toHaveBeenCalledWith(null, '', '/');
  const body = JSON.parse(String(fetcher.mock.calls[1]![1]!.body));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.verifier)));
  expect(Buffer.from(hash).toString('base64url')).toBe(challenge);
  expect(body).toMatchObject({ state, code: 'vk-code', device_id: 'vk-device' });
  watchVkReturn(cb);
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('returns from the system browser to the signed-in commander even after a new Android view starts', async () => {
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
  const bridge = vi.fn(async (_plugin, method) => {
    if (method === 'identity') return { app: 'com.playaverion.galacticwar' };
    if (method === 'takeReturn') return { query };
    return {};
  });
  vi.stubGlobal('Capacitor', { getPlatform: () => 'android', isPluginAvailable: () => true, nativePromise: bridge });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ url, state }))
    .mockResolvedValueOnce(Response.json({ token: 'game-token', login: 'OrbitPilot' }));
  vi.stubGlobal('fetch', fetcher);
  await beginVkSignIn(server);
  expect(bridge).toHaveBeenCalledWith('AverionVkLogin', 'open', { url });
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body)).app).toBe('com.playaverion.galacticwar');
  const cb = calls();
  watchVkReturn(cb);
  await vi.waitFor(() => expect(cb.login).toHaveBeenCalledWith('game-token', 'OrbitPilot', server));
});

it.each([['denied', 0], ['unavailable', 1]] as const)(
  'handles the provider return %s without contacting the token endpoint', async (error, failures) => {
  const location = { origin, hash: '', pathname: '/', search: '', assign: vi.fn() };
  vi.stubGlobal('location', location);
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('history', { replaceState: vi.fn() });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ state, url }));
  vi.stubGlobal('fetch', fetcher);
  await beginVkSignIn(server);
  const cb = calls();
  location.hash = '#vk=return&state=' + state + '&error=' + error;
  watchVkReturn(cb);
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(cb.login).not.toHaveBeenCalled();
  expect(cb.register).not.toHaveBeenCalled();
  expect(cb.failed).toHaveBeenCalledTimes(failures);
});
