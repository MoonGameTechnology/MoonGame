#!/usr/bin/env node
/* global window, localStorage -- callbacks execute in Playwright's page. */
// After pnpm run build:game: node game-client/forkfortresstest.mjs
import assert from 'node:assert/strict';
import { enterSkirmish, instrumentedGame, launchBrowser, pressSpeed, serve } from './harnessKit.mjs';

const hooks = `import { forkSiteId as __forkSiteId, isStationable as __isStationable, STATION_COST as __stationCost } from '../../packages/shared-core/src/index';
window.__forkTest = {
  prepare: () => {
    for (const mark of roadDrawingOf(s).marks) {
      if (!__isStationable(data, s.planets[mark.province])) continue;
      const id = __forkSiteId(mark.province, mark.trail);
      if (s.planets[id]?.owner) continue;
      centerOn(mark.at, 99);
      const at = world(mark.at);
      if (document.elementFromPoint(at.x, at.y) !== canvas) continue;
      const near = (point) => point && Math.hypot(point.x - at.x, point.y - at.y) < 36;
      if (MAP.some((n) => near(world(n)))) continue;
      if (Object.values(s.fleets).some((f) => fleetSeen(f) && near(fleetAnchor(f)))) continue;
      s.planets[mark.province].owner = ME;
      s.players[ME].technologies = { completed: Object.keys(data.technologies) };
      for (const key of Object.keys(__stationCost)) s.players[ME].resources[key] = 1e6;
      return { at, id };
    }
    return null;
  },
  placed: (id) => s.planets[id]?.owner === ME,
  selected: () => selPlanet,
};`;

const site = await serve(await instrumentedGame(hooks));
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => localStorage.setItem('vd.locale', 'ru'));
  await page.goto(`http://127.0.0.1:${site.server.address().port}`);
  await enterSkirmish(page, { tap: true });
  await pressSpeed(page, '#spd-pause', { tap: true });
  const fork = await page.evaluate(() => window.__forkTest.prepare());
  assert(fork, 'the map has a clear fork in a province that allows fortresses');
  const sheet = page.locator('#mobile-sheet');
  await page.touchscreen.tap(fork.at.x, fork.at.y);
  const raise = sheet.locator('[data-act="forkfortress"]');
  await raise.waitFor({ state: 'visible' });
  await sheet.locator('[data-mobile="close"]').tap();
  await sheet.waitFor({ state: 'hidden' });
  await page.touchscreen.tap(fork.at.x, fork.at.y);
  await raise.tap();
  assert.equal(await page.evaluate((id) => window.__forkTest.placed(id), fork.id), false,
    'opening the order does not place the fortress');
  await page.locator('#fortress-order [data-fort-build]').tap();
  await page.waitForFunction((id) => window.__forkTest.placed(id), fork.id);
  assert.equal(await page.evaluate(() => window.__forkTest.selected()), fork.id);
  console.log('PASS a tap on a fork shows the build button and confirmation places the fortress');
} finally {
  await browser.close();
  await site.close();
}
