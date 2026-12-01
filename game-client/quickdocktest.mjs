#!/usr/bin/env node
/* global window, document */
/**
 * Колонка быстрого доступа ПК и кнопка «↩» телефона (`quickDock.ts`, заказ владельца
 * 2026-11-21), проверенные настоящим браузером.
 *
 * Правила слотов и памяти покрыты в `decisions/quickDock.test.ts`, клавиши — в
 * `decisions/hotkeys.test.ts`. Здесь вопрос «игрок попадает куда нужно одним нажатием»:
 * на ПК колонка у правого края открывает «Авиацию» и короткий список шпионов рядом с собой,
 * 📌 в окне флота кладёт флот в слот, Alt+1 возвращает к нему выделение, A и S открывают
 * списки. На телефоне после сброса выделения у края встаёт «↩ имя», и тап возвращает флот.
 *
 *   node game-client/quickdocktest.mjs                  # или pnpm run smoke:quick-dock
 *   QD_SHOTS=каталог QD_LOCALE=ru-RU node game-client/quickdocktest.mjs   # плюс снимки
 */
import assert from 'node:assert/strict';
import { enterSkirmish, instrumentedGame, launchBrowser, serve, withDiagnostics } from './harnessKit.mjs';

const hooks = `import { mapWasEntered as __mapWasEntered } from './mapLoading';
import { hpOfLevel as __hpOfLevel } from './game';
window.__qdTest = {
  prepared: () => inMatch() && __mapWasEntered && !mapPreparation.active,
  // Свой мир с портом и двумя эскадрами; свой флот у причала.
  prepare: () => {
    s.match.startingSpies = 3;
    speed = 0;
    s = structuredClone(s);
    const home = Object.values(s.planets).find((p) => p.owner === ME);
    home.buildings = home.buildings.filter((b) => b.type !== 'spaceport');
    home.buildings.push({ type: 'spaceport', level: 1, hp: __hpOfLevel('spaceport', 1) });
    home.hangar = [
      { id: 'sq:' + ME + ':a', units: [{ unit: 'interceptor', count: 2 }] },
      { id: 'sq:' + ME + ':b', units: [{ unit: 'interceptor', count: 1 }] },
    ];
    delete home.sortie;
    s.spies ??= {};
    s.spies[ME] = [{ id: 1, gen: 1, state: 'rest', location: home.id, lines: { recon: 6, theft: 1 } }];
    const f = Object.values(s.fleets).find((x) => x.owner === ME && x.location);
    f.location = home.id;
    f.movement = null;
    f.battleId = null;
    clearSelection();
    invalidatePanel();
    renderPanel();
    centerOn(home.position, Math.max(cam.scale, 2.2));
    return { fleet: f.id };
  },
  select: (id) => {
    setFleetSelection([id]);
    renderPanel();
  },
  clear: () => {
    clearSelection();
    invalidatePanel();
    renderPanel();
  },
  removeWings: () => {
    s = structuredClone(s);
    for (const world of Object.values(s.planets)) world.hangar = [];
    invalidatePanel();
    renderPanel();
  },
  selected: () => selFleet,
};`;

const shots = process.env.QD_SHOTS;
const site = await serve(await instrumentedGame(hooks));
const browser = await launchBrowser();
try {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    const phone = viewport.width < 600;
    const tag = phone ? 'phone' : 'pc';
    const context = await browser.newContext({
      viewport,
      isMobile: phone,
      hasTouch: phone,
      deviceScaleFactor: shots ? 2 : 1,
      ...(process.env.QD_LOCALE ? { locale: process.env.QD_LOCALE } : {}),
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const frame = () =>
      page.evaluate(
        () => new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))),
      );
    const shot = async (name) => {
      if (!shots) return;
      await frame();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${shots}/${tag}-${name}.png` });
    };
    const visible = (sel) => page.locator(sel).isVisible();
    await withDiagnostics(page, `quick-dock-${tag}`, async () => {
      await page.goto(site.url + '/');
      await enterSkirmish(page, { tap: phone });
      await page.waitForFunction(() => window.__qdTest.prepared());
      const { fleet } = await page.evaluate(() => window.__qdTest.prepare());
      await frame();

      if (!phone) {
        // Колонка на месте: «Авиация» с числом эскадр, «Шпионы».
        await page.locator('#qdock').waitFor({ state: 'visible' });
        assert.match(await page.locator('#qd-avia .qd-badge').innerText(), /^2$/, 'на «Авиации» число эскадр');
        assert.ok(await visible('#qd-spy'), 'кнопка шпионов есть');
        const dock = await page.locator('#qdock').boundingBox();
        assert.ok(dock.x + dock.width > viewport.width - 30, 'колонка у правого края');
        await shot('1-kolonka');

        // «Авиация» открывает список рядом с колонкой, не под ней.
        await page.locator('#qd-avia').click();
        await page.locator('#aviapanel').waitFor({ state: 'visible' });
        const avia = await page.locator('#aviapanel').boundingBox();
        assert.ok(avia.x + avia.width <= dock.x + 1, `список левее колонки (${avia.x + avia.width} > ${dock.x})`);
        await shot('2-aviaciya');

        // «Шпионы» закрывают авиацию и открывают короткий список; «Все шпионы» ведёт в окно.
        await page.locator('#qd-spy').click();
        await page.locator('#qd-spies').waitFor({ state: 'visible' });
        assert.equal(await visible('#aviapanel'), false, 'авиация закрылась');
        assert.ok((await page.locator('#qd-spies .sp-row').count()) > 0, 'в списке есть шпионы');
        await shot('3-shpiony');
        const badge = page.locator('#qd-spies .sp-ph .sp-rk').first();
        assert.equal(await badge.innerText(), '4');
        assert.ok(await badge.evaluate(el => {
          const rank = el.getBoundingClientRect();
          const photo = el.parentElement.getBoundingClientRect();
          return rank.width > 0 && rank.height > 0 && rank.left >= photo.left && rank.top >= photo.top
            && rank.right <= photo.right && rank.bottom <= photo.bottom;
        }), 'сумма рангов целиком помещается на портрете');
        const info = page.locator('#qd-spies button[data-spy-info]').first();
        const iconSize = await info.locator('svg').boundingBox();
        assert.ok(iconSize && iconSize.width <= 21 && iconSize.height <= 21, 'значок досье помещается рядом с именем');
        await info.click();
        await page.locator('#spywin .sp-dossier').waitFor();
        assert.equal(await page.locator('#spywin [data-spy-line]').count(), 4);
        await page.locator('#spywin [data-spy-close]').click();
        await page.locator('#qd-spy').click();
        await page.locator('#qd-spies [data-qd-spies-all]').click();
        await page.locator('#spywin.show').waitFor();
        assert.equal(await visible('#qd-spies'), false, 'короткий список закрылся');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#spywin.show'));

        // Клавиши A и S — те же кнопки.
        await page.mouse.click(5, viewport.height / 2);
        await page.keyboard.press('KeyA');
        await page.locator('#aviapanel').waitFor({ state: 'visible' });
        await page.keyboard.press('KeyS');
        await page.locator('#qd-spies').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#qd-spies.show'));

        // 📌 в шапке окна флота кладёт флот в первый слот.
        await page.evaluate((id) => window.__qdTest.select(id), fleet);
        const pin = page.locator(`#cmdbar [data-qd-pin="${fleet}"]`);
        await pin.waitFor({ state: 'visible' });
        await shot('4-knopka-zakrepa');
        await pin.click();
        await page.locator(`#qdock [data-qd-fleet="${fleet}"]`).waitFor();
        assert.equal(await pin.getAttribute('aria-pressed'), 'true', '📌 нажата');
        await page.evaluate(() => window.__qdTest.clear());
        await frame();
        assert.equal(await page.evaluate(() => window.__qdTest.selected()), null);
        // Под курсором колонка раскрывается подписями.
        await page.locator('#qd-avia').hover();
        await page.locator('#qdock .qd-fleet .qd-lbl').waitFor({ state: 'visible' });
        await shot('5-podpisi');
        // Alt+1 — выделить закреплённый флот.
        await page.mouse.move(viewport.width / 2, viewport.height / 2);
        await page.keyboard.press('Alt+Digit1');
        await frame();
        assert.equal(await page.evaluate(() => window.__qdTest.selected()), fleet, 'Alt+1 выделил флот');
        // Щелчок по слоту — то же самое.
        await page.evaluate(() => window.__qdTest.clear());
        await page.locator(`#qdock [data-qd-fleet="${fleet}"]`).click();
        await frame();
        assert.equal(await page.evaluate(() => window.__qdTest.selected()), fleet, 'слот выделил флот');
      } else {
        assert.equal(await visible('#qdock'), false, 'колонки на телефоне нет');
        assert.equal(await visible('#pick-back'), false, 'без выделения в прошлом кнопки нет');
        await page.evaluate((id) => window.__qdTest.select(id), fleet);
        await frame();
        assert.equal(await visible('#pick-back'), false, 'при выделенном кнопки нет');
        await page.evaluate(() => window.__qdTest.clear());
        const back = page.locator('#pick-back');
        await back.waitFor({ state: 'visible' });
        assert.match(await back.innerText(), /^↩ /, 'на кнопке имя флота');
        const speed = page.locator('#phone-speed');
        const air = page.locator('#avia-fab');
        const gapAbove = async (control) => {
          const [upper, lower] = await Promise.all([back.boundingBox(), control.boundingBox()]);
          return lower.y - (upper.y + upper.height);
        };
        assert.equal(await gapAbove(air), 8, 'возврат над авиацией');
        await page.evaluate(() => window.__qdTest.removeWings());
        await air.waitFor({state:'hidden'});
        assert.equal(await gapAbove(speed), 8, 'без авиации возврат сразу над скоростью');
        await shot('1-vozvrat');
        await back.tap();
        await frame();
        assert.equal(await page.evaluate(() => window.__qdTest.selected()), fleet, 'тап вернул выделение');
        assert.equal(await visible('#pick-back'), false, 'кнопка уступила выделению');
        await shot('2-vernulsya');
      }
    });
    console.log(`Quick dock ${tag} passed.`);
    await context.close();
  }
  console.log(
    'Quick dock smoke passed: dock column, aviation and spy lists beside it, pin from the fleet window, A/S/Alt+1, phone back-to-selection.',
  );
} finally {
  await browser.close();
  await site.close();
}
