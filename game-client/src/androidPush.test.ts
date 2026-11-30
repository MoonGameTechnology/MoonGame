import { afterEach, expect, it, vi } from 'vitest';
import { initAndroidPush } from './androidPush';
import type { PushPermission } from '../../decisions/pushNotice';

afterEach(() => vi.unstubAllGlobals());

it('enables Android push only by consent, syncs its four switches, and drops queued notices on an offline opt-out', async () => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const replace = vi.fn();
  vi.stubGlobal('location', { href: 'https://localhost/index.html', replace });
  let openedMatch = 'cold-match';
  const device = { installation: crypto.randomUUID(), binding: '', pendingRemoval: '',
    projectId: '', permission: 'default' as PushPermission };
  let serverKinds: string[] | null = null;
  let offline = false;
  const api = vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    if (url.endsWith('/config')) return Response.json({ projectIds: ['site'] });
    if (offline) throw Error('offline');
    if (url.endsWith('/status')) return Response.json({ kinds: serverKinds });
    if (url.endsWith('/subscribe')) serverKinds = body.kinds;
    if (url.endsWith('/unsubscribe')) serverKinds = null;
    return Response.json({ ok: true });
  });
  vi.stubGlobal('fetch', api);
  const bridge = { state: async () => ({ ...device }), token: vi.fn(async () => {
    device.permission = 'granted'; return { token: 'device' };
  }), activate: async (options: { binding: string }) => { device.binding = options.binding; },
  disable: async () => { device.pendingRemoval = device.binding; device.binding = ''; },
  removed: async () => { device.pendingRemoval = ''; }, openedMatch: async () => ({ matchId: openedMatch }) };
  let base = 'https://other.test';
  const push = initAndroidPush({ authorizedBase: async () => ({ base, token: 'session' }),
    changed: () => {}, askRoot: () => { throw Error('native consent lives in settings'); } }, bridge);
  await push.refresh();
  expect(replace).toHaveBeenCalledWith('https://localhost/index.html?join=cold-match');
  location.href = 'https://localhost/game/old-match';
  openedMatch = 'warm-match';
  window.dispatchEvent(new Event('averion-push-open'));
  await Promise.resolve();
  expect(replace).toHaveBeenLastCalledWith('https://localhost/index.html?join=warm-match');
  expect(push.view().state).toBe('unsupported');
  device.projectId = 'site';
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(push.view().state).toBe('guest'));
  base = 'https://playaverion.com';
  await push.refresh();
  expect(push.view().state).toBe('off');
  expect(bridge.token).not.toHaveBeenCalled();
  await push.setEnabled(true);
  expect(push.view().state).toBe('on');
  expect(serverKinds).toEqual(['attacked', 'battle', 'built', 'researched']);
  await push.setKind('battle', false);
  expect(serverKinds).toEqual(['attacked', 'built', 'researched']);
  offline = true;
  await push.setEnabled(false);
  expect(device.binding).toBe('');
  expect(device.pendingRemoval).not.toBe('');
  expect(push.view().state).toBe('off');
  offline = false;
  await push.refresh();
  expect(device.pendingRemoval).toBe('');
  expect(serverKinds).toBeNull();
});
