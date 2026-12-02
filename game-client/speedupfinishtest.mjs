#!/usr/bin/env node
/* global window, document -- имена живут внутри page.evaluate, то есть в браузере */
/**
 * Проверка очереди на ПК и телефоне: таймер не открывает ускорение даже в последние
 * минуты. Постройка появляется, когда истекает обычный срок заказа.
 *   node game-client/speedupfinishtest.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { enterSkirmish, instrumentedGame, launchBrowser, serve, withDiagnostics } from './harnessKit.mjs';

const hooks = `import { mapWasEntered as __mapWasEntered } from './mapLoading';
import { canOrder as __canOrder, kernel as __kernel } from './protoKernel';
import { pickWorld as __pickWorld } from './interaction';
import { buildBuilding as __build } from '../../decisions/actions';
window.__speedTest = {
  prepared: () => inMatch() && __mapWasEntered && !mapPreparation.active,
  order: () => {
    const home = Object.values(s.planets).find((p) => p.owner === ME && p.buildings.some((b) => b.type === 'shipyard'));
    s.players[ME].resources = { ...s.players[ME].resources, metal: 5000, credits: 5000 };
    const why = {};
    let order = null;
    for (const b of ['fabricator', 'fort', 'power_plant', 'tax_office', 'radar', 'farm']) {
      const a = __build(ME, home.id, b);
      why[b] = __canOrder(s, a);
      if (why[b] === null || why[b] === undefined || why[b] === true) { order = a; window.__speedBuilt = b; break; }
    }
    if (order) playerOrder(order);
    __pickWorld(home.id);
    invalidatePanel();
    renderPanel();
    const e = s.scheduled.find((x) => x.type === 'construction.complete' && x.payload.playerId === ME);
    return { home: home.id, why: JSON.stringify(why), buildings: home.buildings.map((b) => b.type), left: e ? (e.at - s.time) / 3600000 : null };
  },
  runTo: (minutesLeft) => {
    const e = s.scheduled.find((x) => x.type === 'construction.complete' && x.payload.playerId === ME);
    const r = __kernel.advanceTo(s, { now: e.at - minutesLeft * 60000, data });
    if (r.ok) s = r.state;
    invalidatePanel();
    renderPanel();
    return r.ok;
  },
  built: (id) => s.planets[id].buildings.some((b) => b.type === window.__speedBuilt),
};`;

mkdirSync('.playwright-mcp', { recursive: true });
const site = await serve(await instrumentedGame(hooks));
const browser = await launchBrowser();
try {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    const phone = viewport.width < 600;
    const tag = phone ? 'phone' : 'pc';
    const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const t = (fn, arg) => page.evaluate(([f, a]) => window.__speedTest[f](a), [fn, arg]);
    await withDiagnostics(page, `speedup-${tag}`, async () => {
      await page.goto(site.url + '/');
      await enterSkirmish(page, { tap: phone });
      await page.waitForFunction(() => window.__speedTest.prepared());
      assert.equal(await page.locator('#devline [data-donate], #tbwallet .tw-sovereigns').count(), 0);
      await page.locator('#purse [data-res="metal"]').click();
      await page.locator('#rescard [data-rc-market="metal"]').waitFor();
      assert.equal(await page.locator('#rescard [data-rc-buyres], #rescard [data-rc-supply], #rescard [data-rc-cards]').count(), 0);
      await page.locator('#rescard .rc-close').click();
      const { home, left, why, buildings } = await t('order');
      assert.ok(left > 1, `стройка идёт дольше часа: ${left} ${why} ${buildings}`);
      // Стройкой управляют в окне «Производство»: линия зданий, строка идущего заказа.
      await page.evaluate(() => document.getElementById('spd-pause').click());
      await page.evaluate(() => document.getElementById('rail-constructor').click());
      await page.locator('#constructor.show').waitFor();
      const back = page.locator('#constructor .pw-lane-back');
      if ((await back.count()) && (await back.isVisible())) await back.click();
      await page.locator('#constructor [data-pw-lane="buildings"]').click();
      await page.locator('#constructor .pw-job.run').first().waitFor();
      assert.equal(await page.locator('#constructor .pw-speed').count(), 0, 'в схватке без кошелька и до последних минут кнопки нет');
      const cancel = page.locator('#constructor .pw-job.run > .btn-x').first();
      assert.equal(await cancel.evaluate(el => window.getComputedStyle(el).color), 'rgb(255, 90, 77)');
      const clock = await page.locator('#constructor .pw-job.run .pn-timer').first().boundingBox();
      await page.mouse.click(clock.x + clock.width / 2, clock.y + clock.height / 2);
      const controls = '#constructor [data-pw-open-speed], .pw-speed-dialog[open], #constructor [data-pw-speed]';
      assert.equal(await page.locator(controls).count(), 0);
      assert.equal(await t('runTo', 4), true);
      await page.locator('#constructor .pw-job.run').first().waitFor();
      assert.equal(await page.locator(controls).count(), 0);
      assert.equal(await t('built', home), false);
      assert.equal(await t('runTo', 0), true);
      await page.waitForFunction((id) => window.__speedTest.built(id), home);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
        false,
        'нет горизонтальной прокрутки',
      );
      assert.deepEqual(errors, []);
      console.log(`PASS speedup ${tag}: no speed controls; building completed on schedule`);
    });
    await context.close();
  }
} finally {
  await browser.close();
  await site.close();
}
