import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerAndroidPush, ruStorePushFromEnv, sendAndroidPush } from './androidPush';
import { createPushDispatcher } from './pushDispatch';
import { MemoryPushStore } from './store';
import type { AndroidPushSubscription } from './store';
import type { PushNoticePayload } from './pushRule';

const cfg = ruStorePushFromEnv({ RUSTORE_PUSH_PROJECT_ID: 'site', RUSTORE_PUSH_SERVICE_TOKEN: 'site-secret',
  RUSTORE_STORE_PUSH_PROJECT_ID: 'store', RUSTORE_STORE_PUSH_SERVICE_TOKEN: 'store-secret' })!;
const sub: AndroidPushSubscription = { installation: randomUUID(), binding: randomUUID(),
  projectId: 'site', token: 'token:device', kinds: ['attacked'] };
const address = { installation: sub.installation, binding: sub.binding };

describe('Android push delivery', () => {
  it('allows an unconfigured APK to discover that registration is unavailable', async () => {
    const app = Fastify();
    registerAndroidPush(app, new MemoryPushStore(), undefined, async () => null);
    try {
      expect((await app.inject('/push/android/config')).json()).toEqual({ projectIds: [], playerProjectId: '' });
      expect((await app.inject({ method: 'POST', url: '/push/android/subscribe', payload: sub })).statusCode).toBe(404);
    } finally { await app.close(); }
  });

  it('binds each device to its authenticated account and project; old bindings cannot update it', async () => {
    const app = Fastify(), store = new MemoryPushStore();
    registerAndroidPush(app, store, cfg, async req => {
      const id = req.headers.authorization;
      return id ? { accountId: id, login: id } : null;
    });
    const post = (path: string, payload: object, account = 'alice') => app.inject({
      method: 'POST', url: '/push/android/' + path, payload, headers: account ? { authorization: account } : {},
    });
    try {
      expect((await app.inject('/push/android/config')).json()).toEqual({ projectIds: ['site', 'store'], playerProjectId: 'site' });
      expect((await post('subscribe', sub, '')).statusCode).toBe(401);
      expect((await post('subscribe', { ...sub, projectId: 'other' })).statusCode).toBe(400);
      expect((await post('subscribe', { ...sub, kinds: ['other'] })).statusCode).toBe(400);
      expect((await post('subscribe', sub)).statusCode).toBe(200);
      expect((await post('status', address)).json()).toEqual({ kinds: ['attacked'] });
      expect((await post('status', address, 'bob')).json()).toEqual({ kinds: null });
      await post('unsubscribe', address, 'bob');
      await post('rotate', { ...address, token: 'replacement' }, '');
      expect((await store.androidFor('alice'))[0]?.token).toBe('replacement');
      const newBinding = randomUUID();
      await post('subscribe', { ...sub, binding: newBinding }, 'bob');
      await post('rotate', { ...address, token: 'stale' }, '');
      await post('unsubscribe', address);
      expect(await store.androidFor('alice')).toEqual([]);
      expect((await store.androidFor('bob'))[0]?.token).toBe(sub.token);
      await post('unsubscribe', { ...address, binding: newBinding }, 'bob');
      expect(await store.androidFor('bob')).toEqual([]);
    } finally { await app.close(); }
  });

  it('sends only opted-in events while the player is away, independently of Web Push', async () => {
    const store = new MemoryPushStore();
    await store.saveAndroid('a', sub);
    await store.saveAndroid('a', { ...sub, installation: randomUUID(), kinds: [] });
    const send = vi.fn(async () => ({ ok: true as const }));
    const web = vi.fn();
    const observe = createPushDispatcher({ store, send: web, webEnabled: false, android: { store, send } });
    const battle = { kind: 'events' as const, seq: 1, events: [
      { type: 'battle.started', payload: { location: 'w1', attacker: 'p2', defender: 'p1' } },
    ] };
    observe('m', { kind: 'join', playerId: 'p1', accountId: 'a' });
    observe('m', battle);
    // On Android the OS may keep the connection alive after the Activity is backgrounded.
    observe('m', { kind: 'push-visibility', playerId: 'p1', foregroundPeers: 0 });
    observe('m', battle);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith(sub, expect.objectContaining({ key: 'push.attacked', matchId: 'm' }));
    expect(web).not.toHaveBeenCalled();
  });

  it('routes each subscription through its own project and retains it on transient errors', async () => {
    const payload: PushNoticePayload = { key: 'push.attacked', matchId: 'm', more: 1, params: {} };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 }));
    expect(await sendAndroidPush(cfg, { ...sub, projectId: 'store' }, payload, request)).toEqual({ ok: true });
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe('https://vkpns.rustore.ru/v1/projects/store/messages:send');
    expect(options?.headers).toMatchObject({ authorization: 'Bearer store-secret' });
    expect(JSON.parse(String(options?.body)).message.data).toEqual({
      key: 'push.attacked', matchId: 'm', binding: sub.binding, more: '1',
    });
    expect(await sendAndroidPush(cfg, sub, payload, request)).toEqual({ ok: false, gone: false });
    expect(await sendAndroidPush(cfg, sub, payload, request)).toEqual({ ok: false, gone: true });
    expect(ruStorePushFromEnv({ RUSTORE_PUSH_PROJECT_ID: 'site' })).toBeUndefined();
  });
});
