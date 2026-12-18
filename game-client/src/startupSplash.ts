import { prefStore, readChoice } from './prefs';
import { MASTER_TRIM, readSoundPrefs } from './soundPrefs';

// Only the original silent WebP needs a playback timer. The movie ends on its own clock.
const PLAYBACK_MS = 5280;
const LOAD_TIMEOUT_MS = 6000;

export async function showStartupSplash(): Promise<void> {
  const dialog = document.querySelector<HTMLDialogElement>('dialog#startup-splash');
  if (typeof dialog?.showModal !== 'function') return;
  const image = dialog.querySelector('img');
  if (
    !image ||
    document.hidden ||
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

  const video = dialog.querySelector('video');
  const unmute = dialog.querySelector('button');
  const dismiss = () => {
    video?.pause();
    dialog.close();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.target === unmute && event.key !== 'Escape') return;
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') dismiss();
  };
  const onVisibility = () => {
    if (document.hidden) dismiss();
  };
  const events = new AbortController();
  const options = { signal: events.signal };
  dialog.addEventListener('click', dismiss, options);
  document.addEventListener('keydown', onKey, options);
  document.addEventListener('visibilitychange', onVisibility, options);
  window.addEventListener('pagehide', dismiss, options);
  dialog.showModal();
  const closed = new Promise<void>((resolve) =>
    dialog.addEventListener('close', () => resolve(), { once: true }),
  );
  let timer = window.setTimeout(dismiss, LOAD_TIMEOUT_MS);
  const watchdog = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(dismiss, ms);
  };
  const silentAnimation = () => {
    if (!dialog.open) return;
    if (video) {
      video.pause();
      video.hidden = true;
    }
    if (unmute) unmute.hidden = true;
    image.hidden = false;
    image.onload = () => watchdog(PLAYBACK_MS);
    image.onerror = dismiss;
    image.src = image.dataset.src ?? '';
  };

  const { on, effectsOn, vol } = readSoundPrefs(prefStore());
  if (video && unmute && video.dataset.src && on && effectsOn && vol > 0) {
    // Cipher A3 and all 132 frames share one timeline, including after a buffering pause.
    video.volume = vol * MASTER_TRIM;
    // Android WebView can paint its media placeholder before decoding the first frame.
    video.style.visibility = 'hidden';
    video.hidden = false;
    const reveal = () => {
      if (!dialog.open || video.hidden) return;
      video.style.visibility = 'visible';
      if (video.muted) unmute.hidden = false;
    };
    if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(reveal);
    else video.addEventListener('playing', reveal, { ...options, once: true });
    video.addEventListener('playing', () => watchdog(PLAYBACK_MS + 1500), { ...options, once: true });
    video.addEventListener('ended', dismiss, options);
    video.addEventListener('error', () => video.currentTime > 0 ? dismiss() : silentAnimation(), options);
    video.src = video.dataset.src;
    void video.play().catch(async (error) => {
      if (!dialog.open || video.hidden) return;
      if (error.name !== 'NotAllowedError') return silentAnimation();
      // Browsers can require a gesture for sound. Join the movie at its current frame.
      video.muted = true;
      if (video.style.visibility === 'visible') unmute.hidden = false;
      unmute.addEventListener('click', (event) => {
        event.stopPropagation();
        video.muted = false;
        unmute.hidden = true;
      }, options);
      await video.play().catch(silentAnimation);
    });
  } else {
    silentAnimation();
  }

  await closed;
  events.abort();
  window.clearTimeout(timer);
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  image.onload = null;
  image.onerror = null;
  image.removeAttribute('src');
}
