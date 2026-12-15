/* global document */
import assert from 'node:assert/strict';
import { builtPage, launchBrowser, serve, waitForApp } from './harnessKit.mjs';

const player = builtPage('void-dominion-player.html');
const worker = player.toString().match(/sim-worker-[a-f0-9]+\.js/)?.[0];
const host = await serve({
  '/': player,
  ...(worker ? { ['/' + worker]: { type: 'text/javascript', body: builtPage(worker) } } : {}),
});
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15000);
  await page.goto(host.url);
  await waitForApp(page);
  await page.locator('#cnew').click();
  await page.locator('#ob-start').click();
  await page.locator('[data-lesson="first-landing"]').click();
  const tour = page.locator('#spotlight');
  const chip = page.locator('#spotlight-chip');
  const brief = 'first-landing.brief';
  await page.locator(`#spotlight[data-step="${brief}"] .sl-next`).waitFor();

  // Playwright provides user activation for the real document fullscreen API.
  await page.evaluate(() => document.documentElement.requestFullscreen());
  assert(await page.evaluate(() => !!document.fullscreenElement));
  await page.keyboard.press('Escape');
  assert(await tour.locator('.sl-bubble').isVisible());
  assert.equal(await tour.getAttribute('data-step'), brief);
  // Chromium's automation backend can forward the key without leaving fullscreen.
  await page.evaluate(async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
  });

  await page.keyboard.press('Escape');
  await chip.waitFor();
  assert.equal(await tour.locator('.sl-bubble').isVisible(), false);
  await page.keyboard.press('Escape');
  await chip.click();
  assert.equal(await tour.getAttribute('data-step'), brief);
  await tour.locator('.sl-next').click();
  await page.waitForFunction(
    (step) => document.querySelector('#spotlight').dataset.step !== step,
    brief,
  );

  const step = await tour.getAttribute('data-step');
  // A compact objective can already show a chip. Expand it before exercising Back.
  if (await chip.isVisible()) await chip.click();
  await tour.locator('.sl-bubble').waitFor();
  await page.goBack();
  await chip.click();
  assert.equal(await tour.getAttribute('data-step'), step);
  assert(await tour.locator('.sl-ring').isVisible());
  await tour.locator('.sl-skip').click();
  await tour.waitFor({ state: 'hidden' });
  assert.equal(await chip.isVisible(), false);
  console.log(
    'PASS: fullscreen Escape preserves the lesson; windowed Escape/Back fold and reopen the same step; highlighted target and explicit skip work.',
  );
} finally {
  await browser.close();
  await host.close();
}
