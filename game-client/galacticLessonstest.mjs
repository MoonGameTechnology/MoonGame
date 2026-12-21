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
  // The planet capture can drop the selection. Return to the transport just like a player.
  if (await page.locator('#pick-back').isVisible()) await page.locator('#pick-back').click();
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
  if (!(await cmd('attack').isVisible())) await cmd('more').click();
  await cmd('attack').click();
  const phone = page.viewportSize().width < 500;
  if (phone) await page.locator('#mobile-sheet.order-mode').waitFor();
  // Read the label again after a pan. The order sheet may have covered it on the first frame.
  const exposed = async ({ x, y }) => page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.id === 'map', { x, y },
  );
  let point = await namedWorldPoint(page, target);
  const deadline = Date.now() + 5000;
  while (!(await exposed(point)) && Date.now() < deadline) point = await namedWorldPoint(page, target);
  if (process.argv.includes('--shots') && process.env.SHOT_DIR)
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${page.viewportSize().width}-second-target.png` });
  assert.ok(await exposed(point), 'the second planet is clear of the order sheet');
  await page.mouse.click(point.x, point.y);
  if (phone) await cmd('mobile-send').click();
}

const passed = new Set();
async function playAct(page, id, replay = false) {
  const overlay = page.locator('#spotlight');
  const guide = page.locator('.sl-ring');
  const tile = page.locator(`[data-lesson="${id}"]`);
  const result = page.locator('dialog.gw-completed[open]');
  const actName = await tile.locator('strong').innerText();
  const observed = [];
  await tile.click();
  await overlay.waitFor();
  const start = Date.now();
  const inspect = id === 'first-landing' && page.viewportSize().width < 500;
  let destination;
  let attackForecast;
  let inspected = false;
  let previous;
  let lastProgress = start;
  while (!(await result.isVisible())) {
    const step = await overlay.getAttribute('data-step');
    if (previous !== step) {
      if (step === 'hold-yard.survey.hold-yard' && page.viewportSize().width < 500) {
        const more = page.locator('#phone-more');
        await guide.waitFor();
        await page.locator('[data-phone-tab="more"]').tap();
        await more.waitFor();
        await overlay.waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#spotlight-chip').isVisible(), false);
        await more.locator('[data-phone-close]').tap();
        await guide.waitFor();
        assert.equal(await overlay.getAttribute('data-step'), step);
      }
      if (step === 'space-battle.space.merge') {
        const forecast = await overlay.locator('.sl-copy').textContent();
        attackForecast = forecast.match(/уцелеет (\d+)/)?.[1];
        assert.ok(attackForecast, 'the merge explains expected survivors');
      }
      previous = step;
      lastProgress = Date.now();
      if (process.argv.includes('--trace')) console.log(id, step);
      // `--shots`: a picture of every new step, to review the hints by eye (phone first).
      if (process.argv.includes('--shots') && process.env.SHOT_DIR)
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${page.viewportSize().width}-${step}.png` });
    }
    if (Date.now() - lastProgress > 150000) {
      console.error(await page.locator('#mobile-sheet').innerText());
      if (process.env.SHOT_DIR)
        await page.screenshot({ path: `${process.env.SHOT_DIR}/stuck-${step}.png` });
      throw new Error(`No progress at ${step}`);
    }
    if (step === 'hold-yard.raid' && !observed.includes(step)) {
      await page.locator('#spotlight-chip').waitFor({ timeout: 8000 });
      assert.equal(await overlay.locator('.sl-bubble').isVisible(), false);
      await page.locator('#spotlight-chip').click();
      assert.ok(await overlay.locator('.sl-fold').isVisible(), 'can fold the air raid hint');
      observed.push(step);
    }
    if (step === 'hold-yard.battery' && !observed.includes(step)) {
      if (!(await page.locator('#spotlight-chip').isVisible()))
        await page.locator('#spotlight-chip').waitFor({ timeout: 8000 });
      await page.locator('#spotlight-chip').click();
      assert.ok(await overlay.locator('.sl-fold').isVisible());
      await overlay.locator('.sl-fold').click();
      assert.ok(await guide.isVisible(), 'folding preserves the construction guide');
      await page
        .locator(
          '[data-phone-tab="production"]:visible, #holo-constructor:visible, #rail-constructor:visible',
        )
        .first()
        .click();
      const picker = page.locator('#constructor.show #cn-planet');
      await picker.selectOption('relay');
      const marked = async (target) => {
        await page.waitForFunction((selector) => {
          const r = document.querySelector('.sl-ring').getBoundingClientRect();
          const control = document.querySelector(selector)?.getBoundingClientRect();
          return (
            control &&
            control.width > 0 &&
            Math.abs(r.x + r.width / 2 - control.x - control.width / 2) < 2 &&
            Math.abs(r.y + r.height / 2 - control.y - control.height / 2) < 2
          );
        }, target);
        const box = await guide.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      };
      await marked('#cn-planet');
      await marked('.gsel-pop [data-value="home_1"]');
      await marked('#constructor [data-pw-lane="buildings"]');
      observed.push(step);
    }
    if (step === 'first-landing.province-taken') {
      assert.match(await overlay.locator('.sl-copy').innerText(), /трюм/i);
      observed.push(step);
    }
    if (step === 'hold-yard.contact' || step === 'hold-yard.intercepted') {
      assert.ok(await overlay.locator('.sl-next').isVisible());
      if (step === 'hold-yard.contact') {
        assert.ok(await guide.isVisible());
        assert.equal(await guide.getAttribute('data-label'), '▲ S');
      }
      await page.waitForTimeout(900);
      assert.equal(await overlay.getAttribute('data-step'), step);
      observed.push(step);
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
      await result.waitFor({ timeout: 120000 });
      break;
    }
    if (step === 'first-landing.arrival') {
      assert.ok(await guide.isVisible(), 'destination stays marked while the transport flies');
      const name = (await overlay.locator('.sl-copy').innerText()).match(/[A-Z]+-\d+/)?.[0];
      assert.ok(name, 'flight instruction names the destination');
      assert.ok((await guide.getAttribute('data-label')).includes(name));
      await overlay.locator('.sl-reveal').click();
      const planet = await namedWorldPoint(page, name);
      const ring = await guide.boundingBox();
      assert.ok(
        ring &&
          Math.hypot(ring.x + ring.width / 2 - planet.x, ring.y + ring.height / 2 - planet.y) < 18,
        'the marker surrounds the named planet after refocusing the map',
      );
      destination = name;
      const hurry = overlay.locator('.sl-hurry:visible');
      if (process.argv.includes('--fast') && (await hurry.count())) await hurry.click();
      await page.locator('#spotlight[data-step="first-landing.land"]').waitFor({ timeout: 150000 });
      continue;
    }
    if (inspect && !inspected && step === 'first-landing.land') {
      assert.ok(destination, 'the player was shown the destination during flight');
      await inspectLandingWorld(page, await namedWorldPoint(page, destination));
      inspected = true;
    }
    const next = page.locator(`#spotlight[data-step="${step}"] .sl-next`);
    if (await next.isVisible()) {
      await next.click();
    } else if (process.argv.includes('--fast') && (await page.locator('.sl-hurry').isVisible())) {
      await page.locator('.sl-hurry').click();
    } else if (await guide.isVisible()) {
      const box = await guide.boundingBox();
      if (box) {
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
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
  if (id === 'first-landing') assert.deepEqual(observed, ['first-landing.province-taken']);
  if (id === 'hold-yard')
    assert.deepEqual(observed, [
      'hold-yard.contact',
      'hold-yard.raid',
      'hold-yard.intercepted',
      'hold-yard.battery',
    ]);
  if (process.argv.includes('--shots') && process.env.SHOT_DIR)
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${page.viewportSize().width}-${id}.result.png` });
  assert.ok(await result.locator('.gw-menu').isVisible(), 'can leave the completed act for the hub');
  assert.equal(await result.locator('header small').innerText(), actName);
  assert.match(await result.locator('h2').innerText(), /Поздравляем/);
  assert.ok((await result.locator('#gw-conclusion').innerText()).trim());
  if (id === 'space-battle') {
    const report = await result.innerText();
    assert.match(report, /Оборона · 13 \/ 13/);
    assert.ok(report.includes(`Атака · ${attackForecast} / `), 'the original forecast is preserved');
    assert.match(report, /Атака · \d+ \/ [1-9]\d*/);
  }
  assert.deepEqual(
    await result.locator('dd').allTextContents(),
    replay ? [] : ['+300', '+300', '+60'],
  );
  assert.equal(await result.locator('.gw-repeat').isVisible(), replay);
  // ONB-19: the main button leads on to the next act of the course; the acts come second.
  const order = ['first-landing', 'space-battle', 'hold-yard', 'flagship-support', 'air-operation', 'third-side', 'spies', 'trade', 'empire', 'graduation'];
  // `nextAct`: the first act of the course not yet passed, whichever was just played.
  passed.add(id);
  const next = order.find((act) => !passed.has(act));
  if (next && !replay) assert.match(await result.locator('.gw-next').innerText(), /^Дальше: /);
  else assert.equal(await result.locator('.gw-next').count(), 0);
  await result.locator('.gw-back').click();
  assert.match(await tile.innerText(), /✓/);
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
    passed.clear();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('vd.locale', 'ru'));
    await page.goto(host.url);
    await waitForApp(page, { timeout: 30000 });
    await page.locator('#cnew').click();
    await page.locator('#ob-start').click();
    await page.locator('.gw-acts [data-lesson="first-landing"]').click();
    await page.locator('#spotlight[data-step="first-landing.brief"]').waitFor({ timeout: 30000 });
    assert.equal(await page.locator('.gw-lessons').count(), 0);
    await page.evaluate(() => document.getElementById('tomenu').click());
    await page.locator('[data-hub="more"]').click();
    await page.locator('#hub-tutorial').click();
    assert.equal(await page.locator('.gw-lessons [data-lesson]').count(), 21);
    assert.match(await page.locator('[data-lesson="first-landing"]').innerText(), /Следующий/);
    assert.equal(await page.locator('.gw-acts button:visible').count(), 10);
    assert.match(
      await page.locator('.gw-progress').innerText(),
      /300 суверенов, 300 варрантов и 60 опыта/,
    );
    if (operations) {
      const selectedAct = process.argv.find((arg) => arg.startsWith('--act='))?.slice(6);
      for (const id of selectedAct
        ? [selectedAct]
        : ['first-landing', 'space-battle', 'hold-yard', 'flagship-support', 'air-operation', 'third-side', 'spies', 'trade', 'empire'])
        await playAct(page, id);
      if (!selectedAct) await playAct(page, 'hold-yard', true);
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
