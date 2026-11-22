import { httpBase } from '../../decisions/matchQuery';
import { matchIdFrom } from '../../decisions/matchAddress';
import { defaultServerField, resolveBase } from '../../decisions/serverAddress';
import { t } from '../../localization/runtime';
import { readLocal } from './localStore';
import { bakedServer } from './updater';

async function serverReady(base: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${httpBase(base)}/ready`, {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });
    return response.ok && (await response.json())?.ready === true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

// One pending retry. Returning to the app or regaining connectivity wakes it early.
function waitToRetry(delay: number): Promise<void> {
  return new Promise((resolve) => {
    function wake() {
      if (document.hidden) return;
      window.clearTimeout(timer);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      resolve();
    }
    const timer = window.setTimeout(wake, delay);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
  });
}

export async function waitForStartupServer(): Promise<void> {
  const baked = bakedServer();
  // The APK/site names its server. A page actually served by the game host is
  // marked even on a first visit. Standalone file exports can still run locally.
  if (!baked && !document.querySelector('meta[name="void-game-server"]')) return;
  if (document.body.dataset.entry === 'sector-zero') {
    const params = new URLSearchParams(location.search);
    if (!params.get('reset')?.trim() && !matchIdFrom(location.pathname, params)) return;
  }
  const field = defaultServerField(readLocal('void.server'), baked, location);
  const server = resolveBase(field, location.protocol === 'https:');
  if (server.kind !== 'ok') return; // leave editable address validation to the entry UI

  const panel = document.getElementById('server-wait')!;
  const title = panel.querySelector('h1')!;
  const hint = panel.querySelector('p')!;
  panel.hidden = false;
  document.body.classList.add('server-pending');
  try {
    let delay = 2000;
    while (!(await serverReady(server.base))) {
      title.textContent = t('startup.server.unavailable');
      hint.hidden = false;
      await waitToRetry(delay);
      delay = Math.min(delay * 2, 30_000);
    }
  } finally {
    panel.hidden = true;
    document.body.classList.remove('server-pending');
  }
}
