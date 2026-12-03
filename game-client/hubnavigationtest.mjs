#!/usr/bin/env node
/* global localStorage, location, getComputedStyle */
/** Real built clients: matches share the hub's navigation and retain their live controls. */
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { builtPage, enterHubByCallsign, launchBrowser, serve, waitForApp, withDiagnostics } from './harnessKit.mjs';

const match = (matchId) => ({
  matchId, mapId: 'ffa-20', days: 5, status: 'running',
  players: { seated: 3, capacity: 20 }, entryOpen: true,
  rules: { timeScale: 12, victory: { scoreLimit: 3800, dominationPercent: 0.6 } },
});
const teamMatch = {
  ...match('84596298'), mapId: 'team-2v2', modeId: 'capital_2v2', days: 45,
  players: { seated: 4, capacity: 4 }, rules: { victory: { capitalCapture: true } },
};
const lists = { available: [match('12345678')], active: [match('87654321'), teamMatch], archived: [] };
const routes = {
  '/dev.html': builtPage(),
  '/player.html': builtPage('void-dominion-player.html'),
};
for (const name of readdirSync('game-client/dist')) {
  if (/^sim-worker-[a-f0-9]+\.js$/.test(name))
    routes['/' + name] = { type: 'application/javascript', body: readFileSync('game-client/dist/' + name) };
}
const site = await serve(routes);
const artifacts = process.env.HUB_NAV_ARTIFACTS ?? '.playwright-mcp';
mkdirSync(artifacts, { recursive: true });
try {
  for (const [profile, width, height, lang] of [
    ['dev', 360, 800, 'ru'],
    ['player', 320, 740, 'ru'],
    ['player', 390, 844, 'en'],
    ['player', 844, 390, 'en'],
    ['dev', 1360, 900, 'ru'],
    ['player', 1920, 1080, 'en'],
  ]) {
    // One browser at a time, including on the live VPS used for local verification.
    const browser = await launchBrowser();
    try {
      const mobile = width < 900;
      const context = await browser.newContext({
        viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      if (profile === 'player' && width === 320) {
        // The sideloaded Android app exposes a rewarded-ad bridge to the player bundle.
        await page.addInitScript(() => {
          globalThis.__BUILD__ = { versionCode: 1 };
          globalThis.VoidRewardedAds = { show: () => { throw new Error('Unexpected ad in hub'); } };
        });
        await page.route('**/player/latest.json', route => route.abort());
      }
      await page.addInitScript(({ lang }) => {
        localStorage.setItem('void.nick', 'Navigator');
        localStorage.setItem('void.server', location.origin.replace(/^http/, 'ws'));
        localStorage.setItem('vd.locale', lang);
      }, { lang });
      await page.route('**/matches?**', route => route.fulfill({ json: lists }));
      await withDiagnostics(page, `hub-nav-${profile}-${width}`, async () => {
        await page.goto(`${site.url}/${profile}.html`);
        await waitForApp(page);
        await enterHubByCallsign(page, 'Navigator', mobile);
        await page.locator('#hub').waitFor({ state: 'visible' });
        for (const selector of ['.hub-body', '#hp-home'])
          assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el).scrollbarWidth), 'none', selector);
        assert.equal(await page.locator('#hub .hub-banner').count(), 0);
        assert.equal(await page.locator('#hub-ad-preview').count(), 0, 'ad diagnostics in the main hub');
        const games = page.locator('.hub-tab[data-hub="games"]');
        const nav = page.locator('.hub-nav');
        // The profile and wallet header belongs to «Домой» only (owner, 2026-11-05).
        const header = page.locator('#hub .hub-id');
        assert.equal(await header.isVisible(), true, 'the header stands on «Домой»');
        await page.locator('#hub-mine .mdescription').first().click({ timeout: 10000 });
        const description = page.locator('#match-description[open]');
        const map = description.locator('svg.mcd-map');
        assert.ok(await map.isVisible());
        assert.equal(await description.evaluate(el => el.scrollTop), 0, 'the map opens at the top of the card');
        assert.ok(await map.locator('.node').count() > 0 && await map.locator('.lane').count() > 0);
        assert.ok(await description.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        if (profile === 'player' && width === 320)
          await page.screenshot({ path: `${artifacts}/hub-match-map-320.png` });
        await description.locator('[data-description-close]').click();
        await games.click();
        await page.locator('#mlist .mrow').first().waitFor();
        assert.equal(await header.isVisible(), false, 'no header on «Игры»');
        assert.equal(await page.locator('#hp-games > #connect').count(), 1);
        assert.equal(await page.locator('#cback').count(), 0);
        assert.equal(await games.evaluate(el => el.classList.contains('active')), true);
        assert.equal(await nav.isVisible(), true);
        const bounds = await nav.boundingBox();
        assert.ok(bounds.y + bounds.height <= height + 1, 'navigation extends below the viewport');
        const body = await page.locator('#connect .mbody').boundingBox();
        assert.equal(await page.locator('#connect .mbody').evaluate(el => getComputedStyle(el).scrollbarWidth), 'none');
        assert.ok(body.height > 30 && body.y + body.height <= bounds.y + 1, 'list overlaps navigation');
        assert.ok(await page.locator('#connect').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'browser overflows');
        if (!mobile)
          assert.equal(await page.locator('#connect').evaluate(el => getComputedStyle(el).zoom), '1');

        await page.locator('.mtab[data-tab="active"]').click();
        if (width < 700) {
          const card = page.locator('#mlist [data-match="84596298"]');
          await card.locator('.mtag').waitFor();
          const [name, tag, day, info] = await Promise.all(
            ['.mname b', '.mtag', '.mmeta > span', '.mdescription'].map(s => card.locator(s).boundingBox()),
          );
          assert.ok(Math.max(tag.y, day.y) < Math.min(tag.y + tag.height, day.y + day.height),
            'the capital-capture badge and day should share a line on a phone');
          assert.ok(name.y + name.height <= tag.y + 1 && name.x + name.width <= info.x + 1,
            'the full map title should fit beside the info button');
          if (profile === 'dev' && lang === 'ru')
            await card.screenshot({ path: `${artifacts}/team-match-${width}.png` });
        }
        await page.locator('#mnum-in').fill('87654321');
        for (const tab of ['arsenal', 'corp', 'more', 'home']) {
          await page.locator(`.hub-tab[data-hub="${tab}"]`).click();
          // First visit to a cabinet offers its normal contextual hint.
          const intro = page.locator('#intro.show button');
          if (await intro.isVisible()) await intro.click();
          assert.equal(await nav.isVisible(), true);
          assert.equal(await page.locator(`#hp-${tab}`).isVisible(), true);
          assert.equal(await header.isVisible(), tab === 'home', `header on «${tab}»`);
          assert.equal(await page.locator('#connect').isVisible(), false);
          if (tab === 'more') {
            assert.equal(await page.locator('#hp-more [data-i18n="hub.tile.notifications"], #hub-notifications').count(), 0);
            await page.locator('#hub-settings').click();
            const settings = page.locator('#settings.show');
            await settings.locator('[data-settab="push"]').click();
            assert.equal(await settings.getByRole('tab', { selected: true }).getAttribute('id'), 'set-tab-push');
            const panel = settings.getByRole('tabpanel');
            if (profile === 'player' && width === 320) {
              assert.match(await panel.innerText(), /playaverion\.com/);
              assert.equal(await panel.getByRole('checkbox').count(), 0);
            } else {
              assert.ok((await panel.innerText()).trim().length > 0);
            }
            await settings.locator('#set-close').click();
            // A page opened from «Ещё» keeps «Ещё» lit and has no header either.
            await page.locator('#hub-rank').click();
            assert.equal(await page.locator('#hub').getAttribute('data-panel'), 'rank');
            assert.equal(await header.isVisible(), false, 'no header on a page from «Ещё»');
            assert.equal(await nav.locator('.hub-tab.active').getAttribute('data-hub'), 'more');
          }
          await games.click();
          await page.locator('.mtab[data-tab="active"].active').waitFor();
          assert.equal(await page.locator('#mnum-in').inputValue(), '87654321');
          assert.equal(await page.locator('#hp-games > #connect').count(), 1);
        }
        assert.equal(await page.locator('#connect').count(), 1, 'the browser must never be cloned');
        if (profile === 'player' && (width === 390 || width === 1920))
          await page.screenshot({ path: `${artifacts}/hub-matches-${width}.png` });
        assert.deepEqual(errors, []);
      });
      await context.close();
      console.log(`✓ hub navigation: ${profile}, ${width}×${height}, ${lang}`);
    } finally {
      await browser.close();
    }
  }
} finally {
  await site.close();
}
