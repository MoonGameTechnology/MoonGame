import planetAnimation from '../art/startup-planet.webp';
import { readChoice } from './prefs';

// The supplied animation runs once. Animated WebP has no playback-ended event.
const PLAYBACK_MS = 5280;
const LOAD_TIMEOUT_MS = 6000;

export async function showStartupSplash(): Promise<void> {
  const dialog = document.querySelector<HTMLDialogElement>('dialog#startup-splash');
  if (typeof dialog?.showModal !== 'function') return;
  const image = dialog.querySelector('img');
  if (
    !image ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
    readChoice('void.motion') === false
  )
    return;

  // Reloads (including language changes) and re-entry in this tab go straight to the game.
  try {
    if (sessionStorage.getItem('void.startupSplash')) return;
    sessionStorage.setItem('void.startupSplash', '1');
  } catch {
    // Storage can be unavailable in an embedded or private browser.
  }

  const dismiss = () => dialog.close();
  let timer = window.setTimeout(dismiss, LOAD_TIMEOUT_MS);
  image.onload = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(dismiss, PLAYBACK_MS);
  };
  image.onerror = dismiss;
  // A tap, a click or a key skips the intro: 5.3 s of animation on every cold start
  // with no way past it read as a slow game (UI audit 2026-12-09, finding 8). Escape
  // can also arrive as the dialog's own `cancel`, which closes it by itself.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') dismiss();
  };
  dialog.addEventListener('click', dismiss);
  document.addEventListener('keydown', onKey);
  dialog.showModal();
  const closed = new Promise<void>((resolve) =>
    dialog.addEventListener('close', () => resolve(), { once: true }),
  );
  image.src = planetAnimation;
  await closed;
  window.clearTimeout(timer);
  dialog.removeEventListener('click', dismiss);
  document.removeEventListener('keydown', onKey);
  image.onload = null;
  image.onerror = null;
  image.removeAttribute('src');
}
