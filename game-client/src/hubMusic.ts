/** Stream an audible loop and keep its position while its screen or the page is hidden. */
export function bindAudioLoop(audio: HTMLAudioElement, volume: () => number) {
  const doc = audio.ownerDocument;
  let active = false;
  let pageHidden = false;
  let blocked = false;
  let pending: Promise<void> | undefined;

  function sync(): void {
    const level = volume();
    if (!active || pageHidden || doc.hidden || level <= 0) {
      if (pending || !audio.paused) audio.pause();
      pending = undefined;
      return;
    }
    audio.volume = level;
    if (blocked || pending || !audio.paused) return;
    const attempt = audio.play();
    pending = attempt;
    // Autoplay may be blocked until the next gesture. An older attempt can also be
    // interrupted by a pause and settle after a newer attempt started.
    const settled = () => { if (pending === attempt) pending = undefined; };
    void attempt.then(settled, () => {
      if (pending === attempt) blocked = true;
      settled();
    });
  }

  const retry = () => { blocked = false; sync(); };
  doc.addEventListener('pointerup', retry);
  doc.addEventListener('click', retry);
  doc.addEventListener('keydown', retry);
  doc.addEventListener('visibilitychange', sync);
  doc.defaultView?.addEventListener('pagehide', () => { pageHidden = true; sync(); });
  doc.defaultView?.addEventListener('pageshow', () => { pageHidden = false; sync(); });
  return {
    show(visible: boolean) { active = visible; sync(); },
    sync,
  };
}
