/* global document, window, localStorage */
import assert from 'node:assert/strict';
import { instrumentedGame, launchBrowser, serve, waitForApp } from './harnessKit.mjs';

const host = await serve(
  await instrumentedGame(
    'window.advanceLessonHour = () => apply(advance(s, s.time + 3 * 3600000));',
  ),
);
const browser = await launchBrowser();
try {
  for (const width of process.argv.includes('--phone') ? [390] : [1280, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      isMobile: width < 500,
      hasTouch: width < 500,
    });
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => localStorage.setItem('vd.locale', 'ru'));
    await page.goto(host.url);
    await waitForApp(page, { timeout: 30000 });
    await page.locator('#cnew').click();
    await page.locator('#ob-start').click();
    assert.equal(await page.locator('.gw-lessons [data-lesson]').count(), 6);
    if (process.argv.includes('--mockups')) {
      await page
        .locator('.gw-lessons img')
        .evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
      await page.screenshot({
        path: 'docs/mockups/galactic-training-' + (width < 500 ? 'phone' : 'desktop') + '.png',
      });
      await page.close();
      continue;
    }
    await page.locator('[data-lesson="outpost"]').click();
    const overlay = page.locator('#spotlight');
    const ring = page.locator('.sl-ring');
    for (let i = 0; i < 55 && !(await page.locator('.gw-lessons[open]').count()); i++) {
      await overlay.waitFor();
      const step = await overlay.getAttribute('data-step');
      console.log(width, step);
      if (
        step === 'outpost.arrive' ||
        step === 'outpost.station-wait' ||
        step === 'outpost.metal'
      ) {
        await page.evaluate(() => window.advanceLessonHour());
      } else {
        if (!(await ring.isVisible()) && (await page.locator('.sl-reveal').isVisible()))
          await page.locator('.sl-reveal').click();
        await ring.waitFor();
        await page.waitForTimeout(420);
        const rect = await ring.boundingBox();
        if (rect) {
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          if (process.argv.includes('--trace'))
            console.log(
              await page.evaluate(
                ([x, y]) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 200),
                [x, y],
              ),
            );
          await page.mouse.click(x, y);
        }
      }
      await page.waitForTimeout(180);
    }
    assert.match(await page.locator('.gw-lessons[open] [data-lesson="outpost"]').innerText(), /✓/);
    await page.locator('[data-lesson="research"]').click();
    await overlay.waitFor();
    for (let i = 0; i < 24; i++) {
      const step = await overlay.getAttribute('data-step');
      if (step === 'yard' || step === 'research.home') break;
      if (step === 'research-wait') await page.evaluate(() => window.advanceLessonHour());
      else {
        if (!(await ring.isVisible()) && (await page.locator('.sl-reveal').isVisible()))
          await page.locator('.sl-reveal').click();
        await ring.waitFor();
        await page.waitForTimeout(420);
        const rect = await ring.boundingBox();
        if (rect) {
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          if (process.argv.includes('--trace'))
            console.log(
              await page.evaluate(
                ([x, y]) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 200),
                [x, y],
              ),
            );
          await page.mouse.click(x, y);
        }
      }
      await page.waitForTimeout(180);
    }
    assert.ok(['yard', 'research.home'].includes(await overlay.getAttribute('data-step')));
    await page.close();
  }
} finally {
  await browser.close();
  await host.close();
}
