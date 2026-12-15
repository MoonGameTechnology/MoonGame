#!/usr/bin/env node
/* global window, document, location, localStorage, CanvasRenderingContext2D, Event -- browser probes */
/** Startup/resize regression on both shipped HTML profiles, with real touch input.
 * Run after pnpm run build:game: node game-client/startuptest.mjs
 * CPU slowdown makes hidden canvas work visible in the report; timings are diagnostic,
 * not a hardware-dependent pass threshold. This is Chromium, not a physical WebView.
 */
import assert from 'node:assert/strict';
import { withApkSplash } from './startupScreens.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolveChromium } from '../scripts/chromium.mjs';

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve('@playwright/mcp/package.json'))(
  'playwright-core',
);
const pages = {
  '/alpha': readFileSync('game-client/dist/void-dominion.html'),
  '/player': readFileSync('game-client/dist/void-dominion-player.html'),
};
for (const path of ['served/dev.html', 'served/player.html', 'void-dominion.html', 'void-dominion-player.html']) {
  const html = readFileSync('game-client/dist/' + path, 'utf8');
  assert.doesNotMatch(html, /<dialog id="startup-splash"|startup-planet-|data:video\/webm/, path);
  assert.match(html, /id="startup-error"/);
  assert.match(html, /id="server-wait"/);
}
assert(!readdirSync('game-client/dist/served/assets').some(name => name.startsWith('startup-planet-')));
for (const profile of ['/alpha', '/player']) pages['/apk' + profile] = withApkSplash(pages[profile].toString());
const server = createServer((req, res) => {
  if (req.url === '/auth/status') {
    res.setHeader('content-type', 'application/json');
    return res.end('{"enabled":false}');
  }
  res.setHeader('content-type', 'text/html');
  res.end(pages[req.url] ?? pages['/player']);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({
  headless: true,
  ...(resolveChromium() ? { executablePath: resolveChromium() } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
});
const failures = [];
const verify = (label, fn) => {
  try {
    fn();
  } catch (error) {
    failures.push(`${label}: ${error.message}`);
  }
};
try {
  for (const profile of ['/alpha', '/player']) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && /frame fail/.test(message.text()))
        errors.push(message.text());
    });
    await page.addInitScript(() => {
      localStorage.setItem('vd.locale', 'ru');
      window.__startupProbe = {
        strokes: 0,
        costs: [],
        raf: window.requestAnimationFrame.bind(window),
      };
      const stroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function (...args) {
        if (this.canvas.id === 'map') window.__startupProbe.strokes++;
        return stroke.apply(this, args);
      };
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) =>
        raf((time) => {
          const start = performance.now();
          try {
            callback(time);
          } finally {
            window.__startupProbe.costs.push(performance.now() - start);
          }
        });
    });
    const cdp = await context.newCDPSession(page);
    async function sample(label, visible) {
      const result = await page.evaluate(async () => {
        // Let layout and the previous interaction settle before sampling.
        const probe = window.__startupProbe;
        await new Promise((resolve) => probe.raf(() => probe.raf(resolve)));
        probe.strokes = 0;
        probe.costs = [];
        for (let i = 0; i < 20; i++) await new Promise(probe.raf);
        const costs = [...probe.costs].sort((a, b) => a - b);
        return {
          strokes: probe.strokes,
          medianMs: costs[Math.floor(costs.length / 2)],
          p95Ms: costs[Math.floor(costs.length * 0.95)],
        };
      });
      console.log(profile, label, JSON.stringify(result));
      verify(`${profile} ${label}`, () =>
        visible
          ? assert(result.strokes > 0, 'visible map paints')
          : assert.equal(result.strokes, 0, 'opaque entry screen does not paint the covered map'),
      );
    }
    // Exercise APK playback and the fallback if the WebView refuses audible autoplay.
    if (profile === '/player') await page.addInitScript(() => {
      const proto = window.HTMLVideoElement.prototype;
      const play = proto.play;
      proto.play = function () {
        if (!this.muted) return Promise.reject(new window.DOMException('Blocked', 'NotAllowedError'));
        return play.call(this);
      };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/apk${profile}`, { waitUntil: 'domcontentloaded' });
    const splash = page.locator('#startup-splash');
    await page.waitForFunction(() => {
      const movie = document.querySelector('#startup-splash:modal video');
      return movie?.videoWidth > 0 && movie.currentTime > 0 && !movie.paused;
    }, null, { timeout: 10_000 });
    const movie = splash.locator('video');
    if (profile === '/player') {
      const time = await movie.evaluate((v) => v.currentTime);
      assert(await movie.evaluate((v) => v.muted));
      await splash.locator('button').tap();
      assert(await movie.evaluate((v, t) => !v.paused && v.currentTime >= t, time));
    }
    assert(await movie.evaluate((v) => !v.muted && v.volume > 0 && Math.abs(v.duration - 5.28) < 0.04));
    assert.equal(
      await splash.evaluate((dialog) => window.getComputedStyle(dialog).outlineStyle),
      'none',
      'the focused splash has no visible outline',
    );
    // A tap skips the intro (UI audit 2026-12-09, finding 8).
    await page.touchscreen.tap(195, 422);
    await splash.waitFor({ state: 'hidden', timeout: 2_000 });
    await page.waitForFunction(() => {
      const v = document.querySelector('#startup-splash video');
      return v.paused && !v.hasAttribute('src');
    }, null, { timeout: 2_000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.locator('#cnew').waitFor({ state: 'visible' });
    await sample('welcome', false);
    if (!(await page.locator('#cwnick').isVisible())) await page.locator('#clogin').tap();
    await page.locator('#cwnick').fill('Startup probe');
    await page.locator('#cwgo').tap();
    await page.locator('.hub-nav [data-hub="games"]').waitFor({ state: 'visible' });
    await sample('hub', false);
    // A remembered commander follows a different boot path after an APK update.
    await page.reload();
    await page.locator('#cnew').waitFor({ state: 'visible' });
    assert.equal(await splash.isVisible(), false, 'reload does not replay the intro');
    await sample('remembered startup', false);
    if (!(await page.locator('#cwnick').isVisible())) await page.locator('#clogin').tap();
    assert.equal(await page.locator('#cwnick').inputValue(), 'Startup probe');
    await page.locator('#cwgo').tap();
    await page.locator('.hub-nav [data-hub="games"]').waitFor({ state: 'visible' });
    // Одиночная схватка — только в тестовых сборках (заказ 2026-11-25): партию с её настройкой
    // проверяет профиль /alpha, боевой /player доходит до хаба.
    if (profile === '/alpha') {
    await page.locator('#hub-solo').tap();
    await page.locator('#setupgo').waitFor({ state: 'visible' });
    // Окно настройки во весь экран закрывает карту, и та под ним не рисуется (`mapCovered()`
    // в main.ts); окно меньше экрана оставляет её видимой — тогда она обязана рисоваться.
    const setupCovers = await page.evaluate(() => {
      const setup = document.getElementById('setup');
      const box = setup.firstElementChild;
      return box.offsetWidth >= setup.offsetWidth && box.offsetHeight >= setup.offsetHeight;
    });
    await sample(setupCovers ? 'full-screen setup' : 'transparent setup', !setupCovers);
    await page.locator('#setupgo').tap();
    await sample('match', true);
    const resize = await page.evaluate(() => {
      const canvas = document.getElementById('map');
      const before = canvas.toDataURL();
      for (let i = 0; i < 12; i++) window.dispatchEvent(new Event('resize'));
      return {
        preserved: before === canvas.toDataURL(),
        width: canvas.width,
        height: canvas.height,
      };
    });
    verify(`${profile} duplicate resize`, () => {
      assert(resize.preserved, 'identical resize notifications must not erase the displayed frame');
      assert.equal(resize.width, 780, 'DPR is capped at 2');
      assert.equal(resize.height, 1688);
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await sample('rotated match', true);
    assert.deepEqual(
      await page.locator('#map').evaluate((el) => [el.width, el.height]),
      [1688, 780],
    );
    await page.setViewportSize({ width: 390, height: 844 });
    // Выход путём игрока: на телефоне — «Выход в меню» в листе «Ещё» нижней панели.
    await page.locator('#phone-nav [data-phone-tab="more"]').tap();
    await page.locator('#phone-more [data-phone-more="exit"]').tap();
    await page.locator('.hub-nav [data-hub="games"]').waitFor({ state: 'visible' });
    await sample('returned to hub', false);
    }
    verify(`${profile} errors`, () => assert.deepEqual(errors, []));
    await context.close();
  }
  // APK with a baked server: initial outage, automatic retry, then ordinary sign-in
  // in the same document. Authentication must not run against the unavailable host.
  const offline = await browser.newContext({ locale: 'ru' });
  try {
    await offline.addInitScript(() => { window.__BUILD__ = { server: location.origin }; });
    const page = await offline.newPage();
    let probes = 0;
    let signInRequests = 0;
    let navigations = 0;
    await page.route('**/ready', (route) => {
      probes++;
      return route.fulfill({ status: probes === 1 ? 503 : 200, json: { ready: probes > 1 } });
    });
    page.on('request', (request) => {
      if (request.isNavigationRequest()) navigations++;
      if (new URL(request.url()).pathname === '/auth/status') signInRequests++;
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/player`);
    const waiting = page.locator('#server-wait');
    await waiting.locator('p').waitFor({ state: 'visible' });
    assert.equal(signInRequests, 0);
    assert.equal(await page.locator('#cnew').isVisible(), false);
    await waiting.waitFor({ state: 'hidden' });
    await page.locator('#cnew').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#startup-splash').count(), 0, 'browser goes directly to welcome');
    assert.equal(probes, 2);
    assert.equal(navigations, 1);
    assert(signInRequests > 0);
  } finally {
    await offline.close();
  }
  // An obsolete saved server must not trap returning players. Switching back
  // is explicit and retains the original launch URL and the player's settings.
  const saved = await browser.newContext({
    reducedMotion: 'reduce', locale: 'ru', viewport: { width: 360, height: 718 }, isMobile: true, hasTouch: true,
  });
  try {
    await saved.addInitScript(() => {
      window.__BUILD__ = { server: location.origin, versionCode: 1, versionName: 'player-12345678' };
      localStorage.setItem('vd.locale', 'ru');
      localStorage.setItem('void.server', 'wss://old.example.invalid');
      localStorage.setItem('void.nick', 'Orion');
    });
    const page = await saved.newPage();
    let oldProbes = 0;
    let primaryProbes = 0;
    const requestUrl = 'http://127.0.0.1:' + server.address().port + '/player';
    await page.route('**/latest.json*', (route) => route.fulfill({ status: 404 }));
    await page.route('**/auth/status', (route) => route.fulfill({ json: { enabled: true, discord: true } }));
    await page.route('**/ready', (route) => {
      if (new URL(route.request().url()).hostname === 'old.example.invalid') {
        oldProbes++;
        return route.abort('connectionrefused');
      }
      primaryProbes++;
      return route.fulfill({ json: { ready: true } });
    });
    await page.goto(requestUrl);
    await page.locator('#server-wait button').waitFor({ state: 'visible' });
    assert.equal(primaryProbes, 0);
    await page.locator('#server-wait button').click();
    await page.locator('#cnew').waitFor({ state: 'visible' });
    assert(oldProbes > 0);
    assert.equal(primaryProbes, 1);
    assert.equal(page.url(), requestUrl);
    assert.equal(await page.locator('#csrv').inputValue(), requestUrl.replace('http:', 'ws:').replace('/player', ''));
    assert.equal(await page.evaluate(() => localStorage.getItem('void.nick')), 'Orion');
    // The APK welcome has more rows than the web version. Include the account recovery
    // action, a nonempty status, the updater and the legal links in the actual scrollport.
    await page.locator('#cwrecover').waitFor();
    await page.locator('#cupd').waitFor();
    await page.evaluate(() => { document.getElementById('cstatus').textContent = 'status line'; });
    assert(await page.locator('#cstatus').innerText());
    const entry = page.locator('#connect');
    for (const viewport of [{ width: 360, height: 718 }, { width: 320, height: 640 }]) {
      await page.setViewportSize(viewport);
      const overflow = await entry.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
      assert.deepEqual(overflow, [0, 0], `APK welcome at ${viewport.width}×${viewport.height}`);
    }
    // A short viewport (e.g. the keyboard) must still let the player reach both ends of registration.
    await page.locator('#cnew').tap();
    await page.setViewportSize({ width: 320, height: 360 });
    await page.locator('#crgo').scrollIntoViewIfNeeded();
    assert(await entry.evaluate((el) => el.scrollTop > 0 && el.scrollWidth === el.clientWidth));
    await page.locator('#crback').tap();
    await page.locator('#clogin').waitFor();
  } finally {
    await saved.close();
  }
  assert.deepEqual(failures, []);
  console.log(
    'PASS startup: fresh/remembered entry, match, duplicate resize, rotation, return; alpha + player',
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
