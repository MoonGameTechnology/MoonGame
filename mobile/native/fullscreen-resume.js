// Restore the activity's fullscreen preference after Android hands focus back.
(() => {
  function restoreFullscreen() {
    if (document.visibilityState === 'visible' && document.hasFocus()) {
      window.Capacitor?.Plugins?.SystemBars?.hide().catch(() => {});
    }
  }
  window.addEventListener('focus', restoreFullscreen);
  document.addEventListener('visibilitychange', restoreFullscreen);
})();
