import distribution from '../../mobile/distribution.json';
import { httpBase } from '../../decisions/matchQuery';

const origin = distribution.origin;
const key = 'averion.vkid.pending';

function native() {
  const cap = (globalThis as typeof globalThis & { Capacitor?: {
    getPlatform?(): string;
    isPluginAvailable?(name: string): boolean;
    nativePromise?(name: string, method: string, args: object): Promise<unknown>;
  } }).Capacitor;
  if (cap?.getPlatform?.() !== 'android' || !cap.isPluginAvailable?.('AverionVkLogin') || !cap.nativePromise) return;
  return <T>(method: string, args: object = {}) => cap.nativePromise!('AverionVkLogin', method, args) as Promise<T>;
}
export function vkClientAvailable(base: string): boolean {
  return httpBase(base).replace(/\/$/, '') === origin && (!!native() || location.origin === origin);
}
function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
async function post(path: string, body: object) {
  const res = await fetch(origin + '/auth/vk/' + path, { method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw Error('E_VK_AUTH');
  return res.json();
}
export async function beginVkSignIn(base: string) {
  if (!vkClientAvailable(base)) throw Error('E_VK_AUTH');
  const bridge = native();
  const storage = bridge ? localStorage : sessionStorage;
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const app = bridge ? (await bridge<{ app: string }>('identity')).app : undefined;
  const { url, state } = await post('begin', { challenge, app });
  if (typeof url !== 'string' || typeof state !== 'string' || new URL(url).origin !== 'https://id.vk.ru') throw Error('E_VK_AUTH');
  storage.setItem(key, JSON.stringify({ state, verifier, base, expires: Date.now() + 600_000 }));
  if (bridge) await bridge('open', { url });
  else location.assign(url);
}

interface Callbacks {
  register(ticket: string, base: string): void;
  login(token: string, login: string, base: string): void;
  failed(): void;
}
export function watchVkReturn(callbacks: Callbacks): void {
  const bridge = native();
  if (!bridge && !globalThis.location?.hash?.startsWith('#vk=return&')) return;
  async function finish() {
    let query: string | undefined;
    if (bridge) query = (await bridge<{ query?: string }>('takeReturn')).query;
    else if (location.hash.startsWith('#vk=return&')) {
      query = location.hash.slice(1);
      history.replaceState(null, '', location.pathname + location.search);
    }
    const storage = bridge ? localStorage : sessionStorage;
    const raw = storage.getItem(key);
    if (!raw) return;
    const pending = JSON.parse(raw);
    if (Date.now() >= pending.expires) {
      storage.removeItem(key);
      if (query) callbacks.failed();
      return;
    }
    if (!query) return;
    const params = new URLSearchParams(query);
    if (params.get('state') !== pending.state) return;
    storage.removeItem(key);
    if (params.has('error')) {
      if (params.get('error') !== 'denied') callbacks.failed();
      return;
    }
    if (!vkClientAvailable(pending.base)) throw Error('E_VK_AUTH');
    const data = await post('exchange', { state: pending.state, verifier: pending.verifier,
      code: params.get('code'), device_id: params.get('device_id') });
    if (typeof data.ticket === 'string') callbacks.register(data.ticket, pending.base);
    else if (typeof data.token === 'string' && typeof data.login === 'string') callbacks.login(data.token, data.login, pending.base);
    else throw Error('E_VK_AUTH');
  }
  const check = () => { void finish().catch(() => callbacks.failed()); };
  if (bridge) {
    window.addEventListener('averion-vk-return', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }
  // Start after the synchronous initialization of the welcome and registration forms.
  queueMicrotask(check);
}
