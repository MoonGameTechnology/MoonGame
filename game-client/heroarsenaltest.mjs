#!/usr/bin/env node
/* global window, document, localStorage */
/** Хаб → герой → модули, способности, звёзды → запись → перезагрузка. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { enterSkirmish, instrumentedGame, launchBrowser, serve, waitForApp, withDiagnostics } from './harnessKit.mjs';

const hooks = `
import { installCollectionArt as __installArt } from './installCollectionArt';
__installArt(document.documentElement.style);
import { presentMatchHeroRewards as __presentHeroReward } from './heroRewards';
import { skillRing as __ring, skillRingFeedback as __ringFeedback } from './arsenalSkillRing';
const __promotions = __ringFeedback();
window.__heroArsenalTest = {
  rank: (tile, rank) => {
    tile.querySelector('.ar-orbit').outerHTML = __ring('pursuit', rank);
    __promotions.watch('hero-arsenal-test', tile);
  },
  uniform: () => applyProfilePortrait({
    portrait: 10,
    slots: ['legend', 'map', 'shield', 'rescue', 'service', 'first', 'flawless', 'colony', ...Array(7).fill(null)],
  }),
  back: () => stepBack(false),
  matchReward: () => {
    heroWin.open();
    __presentHeroReward([{ kind: 'star', hero: 'commander', id: 'commander', from: 1, to: 2 }], data);
  },
};`;
const stand = await serve(await instrumentedGame(hooks));
const browser = await launchBrowser();
mkdirSync('.playwright-mcp', { recursive: true });
const results = [];
try {
  for (const [locale, width, height] of [['ru', 1366, 900], ['en', 390, 844], ['ru', 360, 800]]) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600 });
    await context.addInitScript((lang) => localStorage.setItem('vd.locale', lang), locale);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await withDiagnostics(page, `hero-arsenal-${locale}`, async () => {
      await page.goto(stand.url);
      await waitForApp(page);
      await page.locator('#cnew').click();
      await page.locator('#hub-solo').click();
      await page.locator('#setupcouncil button').click();
      const council = page.locator('#scipick');
      const geometry = () => council.evaluate(root => {
        const slots = [...root.querySelectorAll('.sp-slot')];
        const list = root.querySelector('.sp-scroll');
        const heading = root.querySelector('.sp-heading');
        return {
          sizes: slots.map(s => [s.offsetWidth, s.offsetHeight]),
          fits: slots.every(s => {
            const portrait = s.querySelector('.art-scientist');
            return s.scrollWidth <= s.clientWidth && s.scrollHeight <= s.clientHeight
              && s.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1
              && (!portrait || (portrait.offsetWidth === s.clientWidth && portrait.offsetHeight === s.clientHeight));
          })
            && list.scrollWidth <= list.clientWidth
            && list.getBoundingClientRect().bottom <= root.querySelector('#sp-go').getBoundingClientRect().top,
          offset: Math.round(heading.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop),
        };
      });
      const full = await geometry();
      assert(full.fits);
      assert(Math.abs(full.sizes[0][0] - full.sizes[1][0]) <= 1);
      await council.locator('[data-spslot="1"]').click();
      await council.locator('[data-spadd="void_admiral"]').click();
      assert.equal(await council.locator('[data-spadd="void_admiral"]').count(), 0);
      assert.equal(await council.locator('[data-spadd="polymath"]').count(), 1);
      assert.equal(await council.locator('[data-spadd="overseer"]').count(), 0);
      assert.deepEqual(await geometry(), full);
      await council.locator('.sp-more').click();
      assert(await council.locator('.sp-explain').first().isVisible());
      await council.locator('[data-sprm="0"]').click();
      assert.deepEqual(await geometry(), full);
      await council.locator('[data-sprm="0"]').click();
      assert.deepEqual(await geometry(), full);
      await council.locator('.sp-more').click();
      await council.locator('[data-spadd="industrial_architect"]').click();
      assert.deepEqual(await geometry(), full);
      await council.locator('[data-spadd="overseer"]').click();
      assert.deepEqual(await geometry(), full);
      await council.locator('#sp-go').click();
      await page.locator('#setupcancel').click();
      await page.locator('[data-hub="arsenal"]').click();
      await page.locator('#hp-arsenal .ar-grid').waitFor();
      const sections = await page.locator('#hp-arsenal [data-ar-cat]').evaluateAll(tabs => {
        const rows = new Map();
        for (const tab of tabs) {
          const top = tab.offsetTop;
          rows.set(top, (rows.get(top) ?? 0) + 1);
        }
        return { sizes: [...rows.values()], cards: tabs.some(tab => tab.dataset.arCat === 'cards') };
      });
      assert.deepEqual(sections, { sizes: width < 600 ? [4, 4] : [8], cards: false });
      // Check the actual scroll limits. A locator click would also scroll the outer panel
      // and could conceal the dock covering the bottom of the module card.
      const reachable = await page.locator('#hp-arsenal').evaluate(root => {
        const dock = root.querySelector('.ar-cats');
        const list = root.querySelector('.ar-list');
        const detail = root.querySelector('.ar-detail');
        const aboveDock = el => el.getBoundingClientRect().bottom <= dock.getBoundingClientRect().top + 1;
        if (detail) {
          detail.scrollTop = detail.scrollHeight;
          if (!aboveDock(detail) || !aboveDock(detail.lastElementChild)) return false;
        }
        list.scrollTop = list.scrollHeight;
        return aboveDock(list.querySelector('.ar-grid').lastElementChild)
          && dock.getBoundingClientRect().bottom <= root.getBoundingClientRect().bottom + 1;
      });
      assert(reachable, 'last tile and module details must be reachable above the Arsenal dock');
      await page.locator('[data-ar-cat="skills"]').click();
      const catalog = page.locator('.ar-grid [data-ar-skill-info]');
      assert.equal(await catalog.count(), 12);
      const card = catalog.filter({ hasText: locale === 'ru' ? 'Курс перехвата' : 'Interception Course' });
      await card.click();
      const popup = page.getByRole('dialog', { name: locale === 'ru' ? 'Курс перехвата' : 'Interception Course' });
      const ranks = popup.locator('dl');
      assert(await ranks.isHidden(), 'the rank table must start folded');
      assert(await popup.locator('.ar-skill-copy').evaluate(el =>
        el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1), 'compact skill must fit');
      await popup.locator('summary').click();
      assert(await ranks.isVisible());
      assert.equal(await popup.locator('dt').allTextContents().then(r => r.join(' ')), 'I II III IV');
      assert(await popup.locator('p').first().isVisible());
      assert((await popup.boundingBox()).width < width);
      await popup.locator('.btn-x').click();
      assert(await card.evaluate(el => el === document.activeElement));
      // Give the guest fixture a known account rank, then exercise the actual
      // feedback observer and CSS on the visible tile under both motion settings.
      await page.emulateMedia({ reducedMotion: locale === 'en' ? 'reduce' : 'no-preference' });
      await card.evaluate(el => window.__heroArsenalTest.rank(el, 3));
      await page.waitForFunction(() => localStorage.getItem('hero-arsenal-test.seen-rank.pursuit') === '3');
      assert(await card.locator('.ar-rank-sign').isVisible());
      await card.evaluate(el => {
        el.addEventListener('animationstart', ev => {
          if (ev.animationName === 'ar-unfold') el.dataset.unfolded = 'yes';
        });
        window.__heroArsenalTest.rank(el, 4);
      });
      await page.waitForFunction(() => localStorage.getItem('hero-arsenal-test.seen-rank.pursuit') === '4');
      await card.locator('.ar-promoted').waitFor({ state: 'detached' });
      assert.equal(await card.getAttribute('data-unfolded'), locale === 'en' ? null : 'yes');
      assert.equal(await card.locator('.ar-rank-sign').count(), 0);
      assert.equal(await card.locator('.ar-rank-arcs').evaluate(el => window.getComputedStyle(el).opacity), '0');
      assert(await card.locator('.ar-wings').isVisible());
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.locator('[data-ar-cat="hulls"]').click();
      await page.waitForFunction(() => {
        const ships = document.querySelectorAll('.ar-grid [data-ar-hull] img');
        return ships.length === 4 && [...ships].every(img => img.naturalWidth && img.clientWidth);
      });
      await page.evaluate(() => window.__heroArsenalTest.uniform());
      await page.locator('[data-ar-cat="heroes"]').click();
      const heroes = page.locator('.ar-grid');
      const hiddenGrade = await heroes.locator('[data-ar-scientist]').first().evaluate(tile =>
        tile.querySelector('.ar-rarity').getBoundingClientRect().height <= 1);
      assert(hiddenGrade, 'the rarity caption must not take up space in the grid');
      if (width < 600) {
        // Телефон: четыре плитки в ряд, как в разделах аукциона; пятый герой — на втором.
        const tiles = await heroes.locator('button').evaluateAll((buttons) =>
          buttons.slice(0, 5).map((button) => button.getBoundingClientRect().top));
        assert.equal(tiles[0], tiles[3]);
        assert(tiles[4] > tiles[0]);
        assert(await heroes.evaluate((el) => el.scrollWidth <= el.clientWidth));
        assert.equal(await page.locator('.ar-hero-detail').count(), 0);
      }
      await page.locator('[data-ar-hero="commander"]').click();
      const uniform = page.locator('.ar-parade');
      assert.equal(await uniform.locator('.ps-pin').count(), 5);
      assert.equal(await uniform.locator('.ps-ribbon').count(), 3);
      // Fetching the preset can repaint the portrait while the previous image decodes.
      await page.waitForFunction(() => document.querySelector('.ar-parade img')?.naturalWidth > 0);
      assert(await uniform.locator('img').evaluate(img => {
        const face = img.getBoundingClientRect();
        const rack = img.nextElementSibling.getBoundingClientRect();
        return Math.abs(face.width - face.height) < 1 && rack.width > 0 &&
          rack.left >= face.left + face.width / 2 && rack.right < face.right && rack.bottom < face.bottom;
      }));
      await uniform.locator('[data-ar-medals]').click();
      await page.locator('#profile.show [data-pstab="medals"][aria-selected="true"]').waitFor();
      await page.locator('#profile .pf-close').click();
      const skill = page.locator('.ar-hero-skill').first();
      await skill.click();
      const info = page.locator('.ar-skill-dialog[open]');
      assert(await info.locator('p').first().isVisible());
      assert.equal(await info.locator('dt').count(), 4);
      await info.locator('summary').click();
      assert(await info.evaluate(dialog => {
        const body = dialog.querySelector('.ar-skill-copy');
        const close = dialog.querySelector('.btn-x');
        body.scrollTop = body.scrollHeight;
        return close.getBoundingClientRect().bottom <= body.getBoundingClientRect().top &&
          body.scrollWidth <= body.clientWidth && window.getComputedStyle(body).scrollbarWidth === 'none' &&
          body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
      }));
      await page.evaluate(() => window.__heroArsenalTest.back());
      assert.equal(await info.count(), 0);
      assert(await skill.evaluate(el => el === document.activeElement));
      const sizes = await page.locator('.ar-hero-skills > *').evaluateAll(nodes =>
        nodes.map(el => Math.round(el.getBoundingClientRect().height)));
      assert.equal(new Set(sizes).size, 1);
      assert(await page.locator('.ar-hero-skills').isVisible());
      assert((await page.locator('.ar-hero .hero-portrait').first().boundingBox()).width >= 40);
      assert.equal(await page.locator('[data-ar-hero-sector]').count(), 0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      const tabBox = await page.locator('[data-ar-cat="heroes"]').boundingBox();
      assert(tabBox.x + tabBox.width <= width);
      await page.screenshot({ path: `.playwright-mcp/hero-catalog-${locale}.png`, fullPage: true });
      if (width < 600) {
        await page.locator('.ar-sheet [data-ar-close]').click();
        assert.equal(await page.locator('.ar-sheet').count(), 0);
        assert(await page.locator('[data-ar-hero="commander"]').evaluate((el) => el === document.activeElement));
      }
      await page.reload();
      await waitForApp(page);
      if (await page.locator('#cnew').isVisible()) await page.locator('#cnew').click();
      await enterSkirmish(page, { fromWelcome: false });
      await page.evaluate(() => window.__heroArsenalTest.matchReward());
      await page.locator('#match-hero-reward[open]').waitFor();
      assert(!(await page.locator('#tech').isVisible()));
      await page.keyboard.press('KeyT');
      assert(!(await page.locator('#tech').isVisible()));
      assert(await page.locator('#match-hero-reward[open]').isVisible());
      await page.evaluate(() => window.__heroArsenalTest.back());
      assert.equal(await page.locator('#match-hero-reward[open]').count(), 0);
      assert(await page.locator('#herobody').isVisible());
      assert.deepEqual(errors, []);
      results.push({ locale, viewport: `${width}x${height}`, fit: true, skills: true, reload: true, matchRewardBack: true });
    });
    await context.close();
  }
  writeFileSync('.playwright-mcp/hero-arsenal-results.json', JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
  await stand.close();
}
