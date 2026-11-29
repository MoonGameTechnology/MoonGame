#!/usr/bin/env node
/* global window, document, localStorage, requestAnimationFrame -- browser regression probes */
/** Real touch zoom regression in normal and software-preferred modes. Run after pnpm run build:game.
 * Check stable anchors at zoom limits, gesture handoff and background allocations.
 * This is a browser regression, not a physical Android GPU benchmark.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { resolveChromium } from '../scripts/chromium.mjs';
import { LIFT_BOOT_VEIL } from './harnessKit.mjs';
import { withoutCampaign } from './buildStrip.mjs';
import { mapLayerBridge } from './mapLayerBridge.mjs';

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve('@playwright/mcp/package.json'))(
  'playwright-core',
);
const bridge = `
// Count the bakes that paint the whole map within one frame — the expensive paint. A bake a
// zoom needs only for sharpness goes to the background, a band a frame (rule 7 of
// decisions/mapLayerView.ts), and is not one of them.
// The bake lives in the map layer (REFM-232): mapLayerBridge appends its handles there.
// Перенос выпечки — у слоя карты (REFM-232); \`main.ts\` его больше не читает (REFM-235).
import { networkSeats as __networkSeats } from './matchSetup';
import { maxScaleForBounds } from '../../packages/client/src/camera';
import { mapView as __mapView } from './mapLayer';
// Пальцы на карте — у ввода (REFM-236); \`main.ts\` их больше не импортирует (REFM-225).
import { pointers as __pointers } from './mapInput';
// Отчёт о рендере карты — у настроек (REFM-248), \`main.ts\` его не импортирует.
import { mapRenderingReport as __mapRenderingReport } from './settingsView';
let zoomBakes = 0;
const zoomBake = globalThis.__mapLayer.bakeMapLayer;
globalThis.__mapLayer.bakeMapLayer = (...args) => { zoomBakes++; return zoomBake(...args); };
window.__zoomTest = {
  settings() { openSettings(); },
  report() { return __mapRenderingReport(); },
  playerBoard() {
    const mapId = 'ffa-50';
    showHub(false);
    startMatch({ mapId, seats: __networkSeats('ffa', mapId) }, false);
  },
  maxScale() { return maxScaleForBounds(mapBounds()); },
  scene(scale) { speed=0; clearSelection(); const b=mapBounds(); centerOn({x:(b.minX+b.maxX)/2,y:(b.minY+b.maxY)/2},scale); },
  resetBakes() { zoomBakes=0; },
  sharp() { return __mapView.k === 1 && !globalThis.__mapLayer.bakeJob; },
  read() { return { camera:{...cam}, bakes:zoomBakes, pointers:__pointers.size, pointerIds:[...__pointers.keys()],
    width:canvas.width, height:canvas.height, state:JSON.stringify(s), selected:[selPlanet,selFleet] }; },
};`;
const responses = new Map();
for (const player of [false, true]) {
  const name = player ? 'player' : 'alpha';
  const bundle = await build({
    stdin: {
      contents: LIFT_BOOT_VEIL + readFileSync('game-client/src/main.ts', 'utf8') + bridge,
      resolveDir: process.cwd() + '/game-client/src',
      loader: 'ts',
    },
    bundle: true,
    plugins: player ? [withoutCampaign, mapLayerBridge] : [mapLayerBridge],
    write: false,
    format: 'iife',
    platform: 'browser',
    loader: { '.webp': 'dataurl', '.svg': 'dataurl' },
    define: { __PLAYER_BUILD__: String(player), __SECTOR_ZERO_ONLY__: 'false' },
  });
  const built = readFileSync(`game-client/dist/void-dominion${player ? '-player' : ''}.html`, 'utf8');
  const start = built.lastIndexOf('<script>');
  const end = built.lastIndexOf('</script>');
  assert(start >= 0 && end > start);
  // Serve the existing markup without its app bundle. Playwright loads the test
  // bundle through the script API, keeping executable URLs out of HTML assembly.
  responses.set('/' + name, built.slice(0, start) + built.slice(end + 9));
  responses.set('/' + name + '.js', bundle.outputFiles[0].text);
}
const server = createServer((req, res) => {
  if (req.url === '/auth/status') {
    res.setHeader('content-type', 'application/json');
    return res.end('{"enabled":false}');
  }
  res.setHeader('content-type', req.url.endsWith('.js') ? 'text/javascript' : 'text/html');
  res.end(responses.get(req.url) ?? '');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const launch = () =>
  chromium.launch({
    headless: true,
    ...(resolveChromium() ? { executablePath: resolveChromium() } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
const browser = await launch();
const near = (actual, expected, label) =>
  assert(Math.abs(actual - expected) < 0.0001, `${label}: ${actual} vs ${expected}`);
try {
  for (const profile of ['player', 'alpha'])
    for (const compatibility of [false, true]) {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (Linux; Android 15; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/151.0.7922.199 Mobile Safari/537.36',
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' && /frame fail/.test(m.text())) errors.push(m.text());
      });
      await page.addInitScript((enabled) => {
        localStorage.setItem('vd.locale', 'ru');
        if (!enabled) localStorage.setItem('void.canvasCompatibility', '0');
        localStorage.setItem('void.frameRate', '120');
        for (const key of ['motion', 'glowFx', 'starfield', 'mapSharp']) {
          localStorage.setItem('void.' + key, '1');
        }
      }, compatibility);
      await page.goto(`http://127.0.0.1:${server.address().port}/${profile}`);
      await page.addScriptTag({ url: `/${profile}.js` });
      assert.deepEqual(errors, [], 'game initializes before map interaction');
      await page.locator('#cnew').tap();
      // The player build has no solo setup button. Use the published 50-seat board
      // locally so gesture checks do not depend on a production server or account.
      if (profile === 'player') await page.evaluate(() => window.__zoomTest.playerBoard());
      else for (const id of ['hub-solo', 'setupgo']) await page.locator('#' + id).tap();
      await page.locator('#maploading').waitFor({ state: 'hidden' });
      if (profile === 'player') {
        // Sample a small copy of the presented canvas. Reading the real context
        // would change browser heuristics on the very path under test.
        const painted = await page.evaluate(async () => {
          const lost = window.__mapLayer.activeCanvas;
          const lostContext = lost.getContext('2d');
          lostContext.save();
          lostContext.resetTransform();
          lostContext.clearRect(0, 0, lost.width, lost.height);
          lostContext.restore();
          lostContext.isContextLost = () => true;
          lost.dispatchEvent(new window.Event('contextlost'));
          for (let i = 0; i < 60 && window.__mapLayer.activeCanvas === lost; i++)
            await new Promise(requestAnimationFrame);
          let visible = window.__mapLayer.activeCanvas !== lost;
          const canvas = document.getElementById('map');
          const copy = document.createElement('canvas');
          copy.width = 48; copy.height = 64;
          const ctx = copy.getContext('2d', { willReadFrequently: true });
          for (let frame = 0; visible && frame < 12; frame++) {
            await new Promise(requestAnimationFrame);
            ctx.clearRect(0, 0, copy.width, copy.height);
            ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
            const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
            let lo = 765, hi = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (!data[i + 3]) continue;
              const rgb = data[i] + data[i + 1] + data[i + 2];
              lo = Math.min(lo, rgb); hi = Math.max(hi, rgb);
            }
            visible = hi - lo >= 30;
          }
          delete lostContext.isContextLost;
          lost.dispatchEvent(new window.Event('contextrestored'));
          return visible;
        });
        assert(painted, 'large map switches to its spare and presents detail on successive frames after loss');
      }
      // Changing the stored preference must not replace the live canvas/context or game.
      await page.evaluate(() => window.__zoomTest.settings());
      // The renderer switch and report live on the Graphics tab (UX-SET-1); the window
      // opens on the first tab.
      await page.locator('#set-tab-graphics').click();
      const originalReport = JSON.parse(await page.evaluate(() => window.__zoomTest.report()));
      assert.equal(originalReport.compatibility.active, compatibility);
      if (compatibility) {
        assert.equal(originalReport.compatibility.chosen, null);
        page.once('dialog', dialog => dialog.dismiss());
        await page.locator('#set-render-compat').click();
        assert(await page.locator('#set-render-compat').isChecked());
        page.once('dialog', dialog => dialog.accept());
      }
      await page.locator('#set-render-compat').setChecked(!compatibility);
      const pendingReport = JSON.parse(await page.evaluate(() => window.__zoomTest.report()));
      assert.equal(pendingReport.compatibility.active, compatibility);
      assert.equal(pendingReport.compatibility.requested, !compatibility);
      assert.equal(pendingReport.compatibility.restartPending, true);
      await page.locator('#set-render-report').click();
      const report = JSON.parse(await page.locator('#set-render-report-text').inputValue());
      assert.equal(report.compatibility.restartPending, true);
      assert.equal(report.canvas.attributes.willReadFrequently, compatibility);
      assert.equal(report.frameErrors, 0);
      await page.locator('#set-close').click();
      const cdp = await page.context().newCDPSession(page);
      const settle = () =>
        page.evaluate(async () => {
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        });
      const read = () => page.evaluate(() => window.__zoomTest.read());
      const touch = async (type, points) => {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
        await settle();
      };
      const maxScale = await page.evaluate(() => window.__zoomTest.maxScale());
      const startScale = maxScale / 1.5;
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 844, height: 390 },
      ]) {
        await page.setViewportSize(viewport);
        await settle();
        await page.evaluate(scale => window.__zoomTest.scene(scale), startScale);
        await settle();
        await page.waitForFunction(() => window.__zoomTest.sharp(), null, { timeout: 30000 });
        const before = await read();
        const mid = { x: viewport.width / 2, y: viewport.height / 2 };
        const pair = (distance, dx = 0, dy = 0) => [
          { id: 1, x: mid.x - distance / 2 + dx, y: mid.y + dy },
          { id: 2, x: mid.x + distance / 2 + dx, y: mid.y + dy },
        ];
        await touch('touchStart', pair(80));
        assert.equal((await read()).pointers, 2, 'both fingers belong to the map');
        await page.evaluate(() => window.__zoomTest.resetBakes());
        for (const distance of [96, 128, 160, 192, 160, 128, 96, 80]) {
          await touch('touchMove', pair(distance));
          const current = await read();
          const scale = Math.min(maxScale, (startScale * distance) / 80);
          near(current.camera.scale, scale, 'gesture scale relative to its starting distance');
          near(
            ((mid.x - before.camera.x) / startScale) * scale + current.camera.x,
            mid.x,
            'horizontal anchor',
          );
          near(
            ((mid.y - before.camera.y) / startScale) * scale + current.camera.y,
            mid.y,
            'vertical anchor',
          );
          assert.equal(current.bakes, 0, 'no intermediate map rebakes while pinching');
          assert.equal(current.width, before.width);
          assert.equal(current.height, before.height);
        }
        await touch('touchEnd', []);
        const returned = await read();
        near(returned.camera.x, before.camera.x, 'round-trip x');
        near(returned.camera.y, before.camera.y, 'round-trip y');
        near(returned.camera.scale, before.camera.scale, 'round-trip scale');
        assert(returned.bakes <= 1, 'at most one map bake after the final scale settles');
        assert.equal(returned.state, before.state, 'camera gestures preserve the game');
        assert.deepEqual(returned.selected, before.selected, 'pinch release does not select');
        // At rest the map sharpens through the background bake, not a bake within one frame.
        await page.waitForFunction(() => window.__zoomTest.sharp(), null, { timeout: 10000 });
        assert((await read()).bakes <= 1, 'the settled map sharpens in the background');

        await page.evaluate(scale => window.__zoomTest.scene(scale), maxScale);
        await settle();
        const capped = await read();
        await touch('touchStart', pair(100));
        for (let step = 1; step <= 8; step++) {
          const dx = -4 * step,
            dy = 3 * step;
          await touch('touchMove', pair(100, dx, dy));
          const next = await read();
          near(next.camera.scale, maxScale, 'two-finger pan keeps max zoom');
          near(next.camera.x, capped.camera.x + dx, 'two-finger pan x');
          near(next.camera.y, capped.camera.y + dy, 'two-finger pan y');
        }
        // Keep one finger down, then continue panning without a scale/position jump.
        const remaining = pair(100, -32, 24)[1];
        await touch('touchEnd', [pair(100, -32, 24)[0]]);
        const one = await read();
        await touch('touchMove', [{ ...remaining, x: remaining.x + 12, y: remaining.y + 10 }]);
        const dragged = await read();
        near(dragged.camera.x, one.camera.x + 12, 'pinch-to-drag x');
        near(dragged.camera.y, one.camera.y + 10, 'pinch-to-drag y');
        near(dragged.camera.scale, maxScale, 'pinch-to-drag scale');
        await touch('touchEnd', []);
        assert.equal((await read()).pointers, 0);

        // Browser/OS capture loss must not leave a ghost finger in the next pinch.
        await touch('touchStart', pair(100));
        await touch('touchMove', pair(100, 1, 0)); // process pending implicit capture
        await page.evaluate(() => {
          const map = document.getElementById('map');
          for (const id of window.__zoomTest.read().pointerIds)
            if (map.hasPointerCapture(id)) map.releasePointerCapture(id);
        });
        await touch('touchMove', pair(100, 2, 0)); // deliver native lostpointercapture
        assert.equal((await read()).pointers, 0, 'lost capture clears the active gesture');
        await touch('touchCancel', []);
        assert.equal((await read()).pointers, 0);
        await touch('touchStart', [pair(100)[0]]);
        assert.equal((await read()).pointers, 1, 'new drag starts with one real finger');
        await touch('touchCancel', []);
        assert.deepEqual(errors, []);
        console.log(
          `PASS ${profile} compatible=${compatibility} ${viewport.width}x${viewport.height}: anchored pinch, cap pan, one-finger handoff, cancel and bounded rebakes`,
        );
      }
      const finalReport = JSON.parse(await page.evaluate(() => window.__zoomTest.report()));
      assert.equal(finalReport.canvas.attributes.willReadFrequently, compatibility);
      assert.equal(finalReport.background.attributes.willReadFrequently, compatibility);
      for (const effect of ['motion', 'glow', 'starfield', 'sharp']) assert.equal(finalReport.graphics[effect], true);
      assert.equal(finalReport.canvas.contextLost, false);
      assert.equal(finalReport.background.contextLost, false);
      assert.equal(finalReport.frameErrors, 0);
      await page.close();
    }
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
