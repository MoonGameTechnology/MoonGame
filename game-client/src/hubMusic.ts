/** Stream the menu loop and retain its position while a match, platform ad or background tab has the floor. */
export function bindHubMusic(audio: HTMLAudioElement, volume: () => number) {
  const doc = audio.ownerDocument;
  let inHub = false;
  let pageHidden = false;
  let pending: Promise<void> | undefined;

  function sync(): void {
    const level = volume();
    if (!inHub || pageHidden || doc.hidden || level <= 0) {
      if (pending || !audio.paused) audio.pause();
      pending = undefined;
      return;
    }
    audio.volume = level;
    if (pending || !audio.paused) return;
    const attempt = audio.play();
    pending = attempt;
    // Autoplay may be blocked until the next gesture. An older attempt can also be
    // interrupted by a pause and settle after a newer attempt started.
    const settled = () => { if (pending === attempt) pending = undefined; };
    void attempt.then(settled, settled);
  }

  doc.addEventListener('click', sync);
  doc.addEventListener('keydown', sync);
  doc.addEventListener('visibilitychange', sync);
  doc.defaultView?.addEventListener('pagehide', () => { pageHidden = true; sync(); });
  doc.defaultView?.addEventListener('pageshow', () => { pageHidden = false; sync(); });
  return {
    show(visible: boolean) { inHub = visible; sync(); },
    sync,
  };
}
