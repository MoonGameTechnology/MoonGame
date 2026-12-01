/* global document, window, localStorage */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { builtPage, instrumentedGame, launchBrowser, serve, waitForApp } from './harnessKit.mjs';

const operations = process.argv.includes('--acts');
const worker =
  operations &&
  readdirSync('game-client/dist').find((file) => /^sim-worker-[a-f0-9]+\.js$/.test(file));
const host = await serve(
  operations
    ? {
        '/': builtPage('void-dominion-player.html'),
        ...(worker ? { ['/' + worker]: { type: 'text/javascript', body: builtPage(worker) } } : {}),
      }
    : await instrumentedGame(
        'window.advanceLessonHour = () => apply(advance(s, s.time + 3 * 3600000));',
      ),
);

// Players can inspect the destination while their ship is on its way. The next
// order must lead from that planet's card back to the ship that carries the troops.
async function inspectLandingWorld(page, point) {
  await page.touchscreen.tap(point.x, point.y);
  const choice = page.locator('.mobile-choices [data-mobile="choose"]').filter({ hasText: '◎' });
  if (await choice.isVisible()) await choice.tap();
  const waitForMark = (selector) =>
    page.waitForFunction(
      (selector) => {
        const ring = document.querySelector('.sl-ring').getBoundingClientRect();
        return document
          .elementFromPoint(ring.x + ring.width / 2, ring.y + ring.height / 2)
          ?.closest(selector);
      },
      selector,
      { timeout: 5000 },
    );
  const details = '#mobile-sheet:not(.expanded) [data-mobile="details"]';
  await waitForMark(details);
  await page.locator(details).first().tap();
  await waitForMark('#mobile-sheet [data-act="selfleet"]');
}

// Read the destination from the same canvas label the player sees. The playable
// build exposes no test-only orders; every transfer, move and assault is a UI click.
async function namedWorldPoint(page, name) {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const ctx = document.querySelector('#map').getContext('2d');
        const draw = ctx.fillText;
        const timeout = setTimeout(() => {
          ctx.fillText = draw;
          reject(new Error('World label is not on the map: ' + name));
        }, 5000);
        ctx.fillText = function (text, x, y, ...rest) {
          draw.call(this, text, x, y, ...rest);
          if (text !== name) return;
          clearTimeout(timeout);
          this.fillText = draw;
          // The label starts just to the right of the planet marker.
          resolve({ x: x - 22, y: y + 1 });
        };
      }),
    name,
  );
}

async function playIndependentLanding(page) {
  const cmd = (name) => page.locator(`[data-cmd="${name}"]:visible:not(:disabled)`).first();
  const target = (await page.locator('.sl-copy').innerText()).match(/[A-Z]+-\d+/)?.[0];
  assert.ok(target, 'the objective names the second planet');
  assert.equal(await page.locator('.sl-ring').isVisible(), false);
  if (process.argv.includes('--fast')) await page.locator('.sl-hurry').click();
  await page.locator('.sl-reveal').click();
  await page.locator('.sl-fold').click();
  assert.ok((await page.locator('#spotlight-chip').innerText()).includes(target));
  if (!(await cmd('troops').isVisible())) await cmd('more').click();
  await cmd('troops').click();
  // Healthy and wounded survivors can appear in separate rows.
  const groups = await page
    .locator('[data-cmd="tmax"][data-dir="1"]:visible:not(:disabled)')
    .evaluateAll((buttons) => buttons.map((button) => button.dataset.group));
  for (const group of groups)
    await page.locator(`[data-cmd="tmax"][data-group="${group}"][data-dir="1"]:visible`).click();
  await cmd('tok').click();
  if (await cmd('tfirst').isVisible()) await cmd('tfirst').click();
  await cmd('troops').click();
  await page
    .locator('#troops-tab-unload span')
    .filter({ hasText: /^[1-9]/ })
    .waitFor({ timeout: 60000 });
  await cmd('tcancel').click();
  await cmd('move').click();
  const point = await namedWorldPoint(page, target);
  await page.mouse.click(point.x, point.y);
  if (page.viewportSize().width < 500) await cmd('mobile-send').click();
  // Away from the target the same button arms a map order. Wait for the local assault.
  await page
    .locator('[data-cmd="attack"].ctx:visible:not(:disabled)')
    .first()
    .click({ timeout: 60000 });
}

async function playAct(page, id) {
  const overlay = page.locator('#spotlight');
  const guide = page.locator('.sl-ring');
  const tile = page.locator(`[data-lesson="${id}"]`);
  await tile.click();
  await overlay.waitFor();
  const start = Date.now();
  const inspect = id === 'first-landing' && page.viewportSize().width < 500;
  let destination;
  let inspected = false;
  let previous;
  let lastProgress = start;
  while (!(await tile.isVisible())) {
    const step = await overlay.getAttribute('data-step');
    if (previous !== step) {
      previous = step;
      lastProgress = Date.now();
      if (process.argv.includes('--trace')) console.log(id, step);
    }
    if (Date.now() - lastProgress > 150000) {
      console.error(await page.locator('#mobile-sheet').innerText());
      throw new Error(`No progress at ${step}`);
    }
    if (step === 'first-landing.capture') {
      if (process.argv.includes('--fast')) await overlay.locator('.sl-hurry').click();
      await overlay.locator('.sl-fold').click();
      await page
        .locator('#spotlight[data-step="first-landing.second-landing"]')
        .waitFor({ timeout: 150000 });
      continue;
    }
    if (step === 'first-landing.second-landing') {
      await playIndependentLanding(page);
      await tile.waitFor({ timeout: 120000 });
      break;
    }
    if (inspect && !inspected && step === 'first-landing.arrival') {
      const hurry = overlay.locator('.sl-hurry:visible');
      if (process.argv.includes('--fast') && (await hurry.count())) await hurry.click();
      await page.locator('#spotlight[data-step="first-landing.land"]').waitFor({ timeout: 150000 });
      continue;
    }
    if (inspect && !inspected && step === 'first-landing.land') {
      assert.ok(destination, 'map location used to issue the course');
      await inspectLandingWorld(page, destination);
      inspected = true;
    }
    if (await page.locator('.sl-next').isVisible()) {
      await page.locator('.sl-next').click();
    } else if (process.argv.includes('--fast') && (await page.locator('.sl-hurry').isVisible())) {
      await page.locator('.sl-hurry').click();
    } else if (await guide.isVisible()) {
      const box = await guide.boundingBox();
      if (box) {
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        if (
          inspect &&
          (step === 'first-landing.destination' || step === 'first-landing.move') &&
          (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id === 'map', point))
        )
          destination = point;
        await page.mouse.click(point.x, point.y);
      }
    } else {
      // The guide can switch from a wait to the next control between frames.
      await overlay.locator('.sl-reveal').evaluate((button) => {
        if (button.checkVisibility()) button.click();
      });
    }
    await page.waitForTimeout(600);
  }
  if (inspect) assert.ok(inspected, 'recovered the loaded ship from the planet card');
  assert.match(await tile.innerText(), /✓/);
  assert.ok((await page.locator('.gw-result').innerText()).trim());
  console.log(id, page.viewportSize().width, Math.round((Date.now() - start) / 1000) + 's');
}
const browser = await launchBrowser();
try {
  for (const width of process.argv.includes('--phone')
    ? [390]
    : process.argv.includes('--desktop')
      ? [1280]
      : [1280, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      isMobile: width < 500,
      hasTouch: width < 500,
    });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('vd.locale', 'ru'));
    await page.goto(host.url);
    await waitForApp(page, { timeout: 30000 });
    await page.locator('#cnew').click();
    await page.locator('#ob-start').click();
    assert.equal(await page.locator('.gw-lessons [data-lesson]').count(), 14);
    assert.equal(await page.locator('.gw-acts button:visible').count(), 3);
    if (operations) {
      for (const id of ['first-landing', 'hold-yard', 'flagship-support']) await playAct(page, id);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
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
    await page.locator('.gw-practice > summary').click();
    await page.locator('[data-lesson="navigation"]').click();
    const overlay = page.locator('#spotlight');
    const ring = page.locator('.sl-ring');
    for (let i = 0; i < 55 && !(await page.locator('.gw-lessons[open]').count()); i++) {
      await overlay.waitFor();
      const step = await overlay.getAttribute('data-step');
      console.log(width, step);
      if (step === 'navigation.arrive') {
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
    assert.match(
      await page.locator('.gw-lessons[open] [data-lesson="navigation"]').innerText(),
      /✓/,
    );
    const industry = page.locator('.gw-grid details').nth(1);
    await industry.locator('summary').click();
    await industry.locator('[data-lesson="science"]').click();
    await overlay.waitFor();
    assert.ok(
      ['tech', 'tech-menu', 'research-tab'].includes(await overlay.getAttribute('data-step')),
    );
    await page.close();
  }
} finally {
  await browser.close();
  await host.close();
}
