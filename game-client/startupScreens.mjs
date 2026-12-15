export const startupScreens = intro => `<dialog id="startup-splash" data-i18n-aria="welcome.title">
  <img hidden alt="" width="432" height="432">
  ${intro ? `<video hidden playsinline disablepictureinpicture preload="none" data-src="${intro}" width="432" height="432"></video>
  <button hidden type="button" data-i18n-aria="settings.snd.ui" aria-pressed="false">
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 9h4l5-4v14l-5-4H3z"/><path d="m16 10 5 5m0-5-5 5"/>
    </svg>
  </button>` : ''}
</dialog>
<section id="startup-error" hidden role="alert" aria-labelledby="startup-title">
  <h1 id="startup-title" data-i18n="startup.failed.title"></h1>
  <p data-i18n="startup.failed.body"></p>
  <code id="startup-code"></code>
  <button id="startup-retry" type="button" data-i18n="startup.retry"></button>
</section>
<section id="server-wait" hidden role="status" aria-live="polite" aria-atomic="true">
  <h1 data-i18n="startup.server.connecting"></h1>
  <p hidden data-i18n="startup.server.retrying"></p>
  <button hidden type="button" data-i18n="startup.server.use-default"></button>
</section>`;
