/**
 * REFM-22 — самообновление APK: проводка кнопок и два решения под ней.
 *
 * Живёт только в упакованном APK: он несёт вшитый `window.__BUILD__`, поэтому в
 * браузере и dev-сборке `currentBuild()` возвращает `null` и весь модуль — no-op.
 * Само сравнение версий и разбор релиза давно лежат в `updater.ts`; здесь остаётся
 * DOM-проводка плюс ровно два решения, которые стоит проверять тестом, а не глазами:
 *
 *  · **что сказать игроку про исход проверки** — «ты на свежей версии» и «до сайта не
 *    достучались» обязаны читаться по-разному, иначе ручная проверка бесполезна: она
 *    молчит одинаково и когда всё хорошо, и когда сеть отвалилась;
 *  · **когда вообще проверять** — приложение дёргает проверку на запуске, при каждом
 *    возврате в ПЕРЕДНИЙ план и раз в 4 часа. Возврат в передний план на телефоне
 *    случается десятки раз в час, поэтому без порога это стало бы стуком по API.
 */
import { t } from '../../localization/runtime';
import { buildLabel, checkForUpdateDetailed, currentBuild, isRuStoreBuild, isTrustedApkUrl } from './updater';
import type { UpdateCheck } from './updater';
import { detach } from './detach';

/** Минимальный зазор между молчаливыми проверками. */
export const CHECK_GAP_MS = 15 * 60_000;

/**
 * Читаемая строка на КАЖДЫЙ исход проверки — чтобы ручную проверку можно было
 * ПРОСЛЕДИТЬ. Свитч без `default`: новый вид исхода уронит сборку здесь, а не выйдет
 * к игроку пустой строкой.
 */
export function updateMessage(r: UpdateCheck): string {
  switch (r.kind) {
    case 'update':
      return t('upd.available');
    case 'current':
      return t('upd.current', { l: r.local, r: r.remote });
    case 'offline':
      return t('upd.no-network');
    case 'http':
      return t('upd.http-error', { s: r.status });
    case 'unparsable':
      return t('upd.bad-version');
    case 'unverified':
      return t('upd.unverified');
    case 'unsupported':
      return t('upd.unsupported');
    case 'dormant':
      return t('upd.apk-only');
  }
}

/**
 * Что сказать игроку на статус нативной установки (`void-apk-update`). Нативная сторона
 * шлёт только фиксированные коды; незнакомый код — отказ, а не тишина.
 */
export function installMessage(code: unknown): string {
  switch (code) {
    case 'preparing':
      return t('upd.preparing');
    case 'verifying':
      return t('upd.verifying');
    case 'downloading':
      return t('upd.downloading');
    case 'installing':
      return t('upd.installing');
    case 'E_UPDATE_TIMEOUT':
      return t('upd.err-timeout');
    case 'E_UPDATE_DNS':
      return t('upd.err-dns');
    case 'E_UPDATE_TLS':
      return t('upd.err-tls');
    case 'E_UPDATE_HTTP':
      return t('upd.err-http');
    case 'E_UPDATE_STALE':
      return t('upd.err-stale');
    case 'E_UPDATE_INSTALL':
      return t('upd.err-install');
    case 'E_UPDATE_PERMISSION':
      return t('upd.err-permission');
    case 'E_UPDATE_DIGEST':
      return t('upd.err-digest');
    case 'E_UPDATE_PACKAGE':
      return t('upd.err-package');
    default:
      return t('upd.err-download');
  }
}

/** Native byte counts, including old bridges that report only a status string.
 * Unknown lengths stay indeterminate; verification never invents a percentage. */
export function installProgress(detail: unknown): {
  message: string; value: number | null; visible: boolean; busy: boolean;
} {
  const data = detail && typeof detail === 'object' ? detail as Record<string, unknown> : null;
  const code = typeof detail === 'string' ? detail : data?.status;
  const busy = code === 'preparing' || code === 'downloading' || code === 'verifying';
  const result = { message: installMessage(code), value: null as number | null,
    visible: busy || code === 'installing', busy };
  if (code === 'installing') result.value = 1;
  if (code !== 'downloading' || !data) return result;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 128 * 1024 * 1024;
  if (!valid(data.received)) return result;
  const received = (data.received / 1048576).toFixed(1);
  if (valid(data.total) && data.total > 0 && data.total >= data.received) {
    result.value = data.received / data.total;
    result.message = t('upd.download-progress', { percent: Math.floor(result.value * 100),
      received, total: (data.total / 1048576).toFixed(1) });
  } else result.message = t('upd.download-bytes', { received });
  return result;
}

/** Re-check the signed manifest at the moment of download: banners can outlive
 * the host's bounded APK retention. Never reuse a captured, potentially removed URL. */
export async function beginVerifiedUpdate(deps: {
  check: () => Promise<UpdateCheck>;
  install: (url: string, sha256: string) => void;
  status: (text: string) => void;
}): Promise<void> {
  deps.status(t('upd.preparing'));
  try {
    const result = await deps.check();
    if (result.kind !== 'update') { deps.status(updateMessage(result)); return; }
    if (!isTrustedApkUrl(result.info.apkUrl)) { deps.status(installMessage(null)); return; }
    deps.install(result.info.apkUrl, result.info.apkSha256);
  } catch { deps.status(installMessage(null)); }
}

/**
 * Пора ли молчаливо проверить обновление. Офлайн — никогда (проверка всё равно
 * упрётся в сеть, а игрок увидит мигание диагностики на пустом месте); иначе — не чаще
 * зазора. Ручная проверка кнопкой это правило не спрашивает: её попросил игрок.
 */
export function shouldCheck(now: number, lastCheckAt: number, online: boolean): boolean {
  if (!online) return false;
  return now - lastCheckAt >= CHECK_GAP_MS;
}

const el = (id: string): HTMLElement | null => document.getElementById(id);

/**
 * Повесить всю проводку обновления. Вне APK (нет вшитой сборки) — тихо ничего не
 * делает: ни кнопок, ни таймеров, ни сетевых запросов.
 */
export async function initApkUpdater(splash = Promise.resolve()): Promise<void> {
  if (isRuStoreBuild()) return;
  const myBuild = currentBuild();
  if (!myBuild) return;

  const cver = el('cver');
  if (cver) cver.textContent = t('upd.build', { b: buildLabel(myBuild) });
  const cupd = el('cupd');
  if (cupd) cupd.style.display = '';

  let preparingDownload = false;
  let downloading = false;
  const status = (text: string): void => {
    const line = el('ub-status');
    if (line) line.textContent = text;
  };
  const renderProgress = (detail: unknown): void => {
    const view = installProgress(detail);
    downloading = view.busy;
    status(view.message);
    const progress = el('ub-progress') as HTMLProgressElement | null;
    if (progress) {
      progress.hidden = !view.visible;
      if (view.value === null) progress.removeAttribute('value');
      else progress.value = view.value;
    }
    el('ub-go')?.setAttribute('aria-disabled', String(preparingDownload || downloading));
  };
  const bar = el('updbar') as HTMLDialogElement;
  bar.addEventListener('cancel', (event) => event.preventDefault());
  const key = 'void.requiredUpdate.' + myBuild.versionCode;
  let required = false;
  try { required = localStorage.getItem(key) === '1'; } catch { /* Storage is optional. */ }
  const applyCheck = (result: UpdateCheck) => {
    if (result.kind === 'update' || result.kind === 'current') {
      required = result.kind === 'update';
      try {
        if (required) localStorage.setItem(key, '1');
        else localStorage.removeItem(key);
      } catch { /* Keep the decision in memory. */ }
    }
    if (!required) {
      if (bar.open) bar.close();
      return;
    }
    if (preparingDownload || downloading) return;
    status('');
    const progress = el('ub-progress');
    if (progress) progress.hidden = true;
    if (result.kind !== 'update') status(updateMessage(result));
    if (!bar.open) bar.showModal();
  };

  let pendingCheck: Promise<UpdateCheck> | null = null;
  const getCheck = (): Promise<UpdateCheck> => {
    if (!pendingCheck) {
      pendingCheck = checkForUpdateDetailed().finally(() => { pendingCheck = null; });
    }
    return pendingCheck;
  };
  const runCheck = async (manual: boolean, out?: HTMLElement | null): Promise<void> => {
    const previous = manual && out ? { text: out.textContent ?? '', color: out.style.color } : null;
    if (manual && out) {
      out.textContent = t('upd.preparing');
      out.style.color = 'var(--amber)';
    }
    const r = await getCheck();
    applyCheck(r);
    if (manual && out) {
      const resultText = t('upd.checking', { msg: updateMessage(r) });
      out.textContent = resultText;
      out.style.color = r.kind === 'offline' || r.kind === 'http' ? 'var(--amber)' : '';
      window.setTimeout(() => {
        if (out.textContent !== resultText) return;
        out.textContent = previous?.text ?? '';
        out.style.color = previous?.color ?? '';
      }, 8000);
    }
  };

  // «Скачать обновление» → the native side downloads the APK itself, compares its SHA-256
  // with the SIGNED manifest and only then opens the system installer. There is no
  // plain-link fallback: a browser download would fetch bytes nobody checked.
  el('ub-go')?.addEventListener('click', (e) => {
    e.preventDefault();
    const native = (globalThis as { VoidNative?: { installVerified?: (url: string, sha256: string) => void } }).VoidNative;
    if (preparingDownload || downloading) return;
    if (!native?.installVerified) {
      status(installMessage(null));
      return;
    }
    preparingDownload = true;
    let started = false;
    renderProgress('preparing');
    detach('APK download', beginVerifiedUpdate({
      check: async () => {
        const result = await getCheck();
        applyCheck(result);
        return result;
      },
      install: (url, hash) => {
        renderProgress('downloading');
        native.installVerified!(url, hash);
        started = true;
      },
      status,
    }).finally(() => {
      preparingDownload = false;
      if (!started) {
        downloading = false;
        const progress = el('ub-progress');
        if (progress) progress.hidden = true;
      }
      el('ub-go')?.setAttribute('aria-disabled', String(downloading));
    }));
  });
  window.addEventListener('void-apk-update', (e) => renderProgress((e as CustomEvent).detail));
  cupd?.addEventListener('click', () =>
    detach('обновление APK: ручная проверка', runCheck(true, cver)),
  );
  // The hub carries its own manual check (the returning-player path never shows
  // #connect); diagnostics land in the hub's note line.
  const hubUpd = el('hub-upd');
  if (hubUpd) {
    hubUpd.style.display = '';
    hubUpd.addEventListener('click', () =>
      detach('обновление APK: ручная проверка из хаба', runCheck(true, el('hub-note'))),
    );
  }

  // Silent re-checks: once at launch, whenever the app returns to the FOREGROUND
  // (the phone pattern — launch offline, open later on wifi), and every 4h for a
  // long-lived session. Throttled so foreground flapping can't hammer the API.
  const [initial] = await Promise.all([getCheck(), splash]);
  applyCheck(initial);
  let lastCheckAt = Date.now();
  const maybeCheck = (): void => {
    const now = Date.now();
    if (!shouldCheck(now, lastCheckAt, navigator.onLine !== false)) return;
    lastCheckAt = now;
    detach('обновление APK: фоновая проверка', runCheck(false));
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) maybeCheck();
  });
  window.setInterval(maybeCheck, 4 * 3_600_000);
  if (bar.open) await new Promise<void>(resolve => bar.addEventListener('close', () => resolve(), { once: true }));
}
