import distribution from '../../mobile/distribution.json';
import { t } from '../../localization/runtime';
import { kindsFrom, pushSettingsState, pushTexts, toggleKind, type PushKind, type PushPermission } from '../../decisions/pushNotice';
import type { PushControl, PushHost } from './pushSetup';

interface Device {
  installation: string;
  binding: string;
  pendingRemoval: string;
  permission: PushPermission;
  projectId: string;
}
interface Bridge {
  state(): Promise<Device>;
  token(): Promise<{ token: string }>;
  activate(options: { binding: string; texts: Record<string, string> }): Promise<void>;
  disable(): Promise<void>;
  removed(options: { binding: string }): Promise<void>;
  openedMatch(): Promise<{ matchId: string }>;
}
type Session = { base: string; token: string };
const origin = distribution.origin;
const url = (path: string) => origin + '/push/android/' + path;

export function androidPushBridge(): Bridge | undefined {
  const cap = (globalThis as typeof globalThis & { Capacitor?: {
    getPlatform?(): string;
    isPluginAvailable?(name: string): boolean;
    nativePromise?(name: string, method: string, args: object): Promise<unknown>;
  } }).Capacitor;
  if (cap?.getPlatform?.() !== 'android' || !cap.isPluginAvailable?.('AverionPush') || !cap.nativePromise) return;
  const call = <T>(method: string, args: object = {}) => cap.nativePromise!('AverionPush', method, args) as Promise<T>;
  return { state: () => call('state'), token: () => call('token'), disable: () => call('disable'),
    removed: options => call('removed', options), activate: options => call('activate', options), openedMatch: () => call('openedMatch') };
}

async function post(auth: Session, path: string, body: object): Promise<Response> {
  const response = await fetch(url(path), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + auth.token },
    body: JSON.stringify(body) });
  if (!response.ok) throw Error('E_PUSH_' + response.status);
  return response;
}

// Serialize permission dialogs, refresh and preference writes: a delayed refresh must never undo "off".
export function initAndroidPush(host: PushHost, bridge: Bridge): PushControl {
  let supported = false, signedIn = false, subscribed = false, failed = false;
  let permission: PushPermission = 'default';
  let kinds = kindsFrom(null);
  let pending = Promise.resolve();
  function enqueue(work: () => Promise<void>): Promise<void> {
    pending = pending.then(work).catch(() => { failed = true; }).finally(host.changed);
    return pending;
  }
  async function session(): Promise<Session | null> {
    const auth = await host.authorizedBase();
    return auth?.base === origin ? auth : null;
  }
  async function register(auth: Session, device: Device, binding: string, selected: PushKind[]): Promise<void> {
    const { token } = await bridge.token();
    await post(auth, 'subscribe', { installation: device.installation, binding, token,
      projectId: device.projectId, kinds: selected });
    await bridge.activate({ binding, texts: pushTexts(t) });
  }
  async function unsubscribe(auth: Session, device: Device, binding: string): Promise<void> {
    await post(auth, 'unsubscribe', { installation: device.installation, binding });
    await bridge.removed({ binding });
  }
  async function refresh(): Promise<void> {
    const device = await bridge.state();
    permission = device.permission;
    if (!supported) {
      const result = await fetch(url('config'), { redirect: 'error', signal: AbortSignal.timeout(8000) });
      const config = result.ok ? await result.json() : null;
      supported = Array.isArray(config?.projectIds) && config.projectIds.includes(device.projectId);
    }
    if (!supported) return;
    const auth = await session();
    signedIn = !!auth;
    subscribed = false;
    if (auth && device.pendingRemoval) await unsubscribe(auth, device, device.pendingRemoval);
    if (!auth || !device.binding) return;
    const address = { installation: device.installation, binding: device.binding };
    const response = await post(auth, 'status', address);
    const state = await response.json() as { kinds: PushKind[] | null };
    if (!Array.isArray(state.kinds)) { await bridge.disable(); return; }
    kinds = kindsFrom(state.kinds);
    subscribed = permission === 'granted';
    if (subscribed) {
      // Refresh the display language and repair a token rotation missed while Android was offline.
      const { token } = await bridge.token();
      await post(auth, 'rotate', { ...address, token });
      await bridge.activate({ binding: device.binding, texts: pushTexts(t) });
    }
  }
  async function setEnabled(on: boolean): Promise<void> {
    failed = false;
    const device = await bridge.state();
    try {
      if (on) {
        const auth = await session();
        if (!auth || !supported) { signedIn = !!auth; return; }
        const binding = crypto.randomUUID();
        await register(auth, device, binding, kinds);
        subscribed = true;
      } else {
        // Suppress queued messages immediately, including when the network is down.
        await bridge.disable();
        subscribed = false;
        const auth = await session();
        if (auth && device.binding) await unsubscribe(auth, device, device.binding);
      }
    } finally {
      permission = (await bridge.state()).permission;
    }
  }
  async function opened(): Promise<void> {
    const { matchId } = await bridge.openedMatch();
    if (/^[A-Za-z0-9_-]{1,64}$/.test(matchId)) {
      const target = new URL('/index.html', location.href);
      target.searchParams.set('join', matchId);
      location.replace(target.href);
    }
  }
  window.addEventListener('online', () => { enqueue(refresh).catch(() => undefined); });
  window.addEventListener('averion-push-open', () => { void opened().catch(() => undefined); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') enqueue(refresh).catch(() => undefined);
  });
  void opened().catch(() => undefined);
  enqueue(refresh).catch(() => undefined);
  return {
    view: () => ({ state: pushSettingsState({ supported, signedIn, subscribed, permission }),
      android: true, failed, kinds }),
    refresh: () => enqueue(refresh),
    setEnabled: on => enqueue(() => setEnabled(on)),
    setKind: (kind, on) => enqueue(async () => {
      const auth = await session();
      const device = await bridge.state();
      if (!auth || !subscribed || !device.binding) return;
      const selected = toggleKind(kinds, kind, on);
      await register(auth, device, device.binding, selected);
      kinds = selected;
      failed = false;
    }),
    onEvents: () => {}, asking: () => false, dismiss: () => {},
  };
}
