#!/usr/bin/env node
/* global window, document, localStorage, innerWidth -- callbacks execute in Playwright's page. */
/** Real touch regression for the phone selection → preview → send loop.
 * Uses the pinned Playwright dependency and a test-only read-only state bridge.
 * Run after `pnpm run build:game`: node game-client/mobiletest.mjs
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
  builtPage,
  enterSkirmish,
  instrumentedGame,
  launchBrowser,
  pressSpeed,
  serve,
  waitForApp,
} from './harnessKit.mjs';
import { checkMobileStrategy } from './mobileStrategyTest.mjs';

const hooks = `import { moveFleet as __moveFleet } from './game';
// Черновик приказа читают прицелы (REFM-233); \`main.ts\` сам его не держит.
import { mobileDraft as __mobileDraft } from './interaction';
// Прицелы и слияние читает лист (REFM-225): \`main.ts\` их больше не импортирует.
import { aiming as __aiming, assaultAim as __assaultAim, engageAim as __engageAim, merging as __merging } from './interaction';
// Малые вспышки — у владельца вспышек (REFM-234).
import { noticeFlashes as __noticeFlashes } from './mapEffects';
let __lockedTech = null;
window.__mobileTest = {
  state: () => s,
  camera: () => ({...cam}),
  ui: () => ({ mobile: MOBILE, me: ME, ids: selectedFleetIds(), planet: selPlanet, choices: mobileChoices, draft: __mobileDraft, aiming: __aiming, assaultAim: __assaultAim, engageAim: __engageAim, merging: __merging, pickMode }),
  fleets: () => Object.values(s.fleets).map(f => ({ id:f.id, owner:f.owner, loc:f.location, p:fleetAnchor(f) })),
  worlds: () => MAP.map(n => ({ id:n.id, name:placeName(n.id), p:world(n), known:known(n.id) })),
  destinations: id => MAP.filter(n => n.id !== s.fleets[id].location && canOrder(s,__moveFleet(ME,id,n.id)) === null).map(n => ({ id:n.id, p:world(n) })),
  notices: () => __noticeFlashes.length,
  // Стартовый разведчик без трюма (af394450): десант грузит фрегат — трюм на одно место.
  addHold: id => { s.fleets[id].units.push({ unit: 'frigate', count: 1 }); invalidatePanel(); },
  emit: events => handleFeed(events),
  // Каталог «Производства» прячет заказ, пока корпус не выбран, а корпуса заперты техами (×10 цен).
  unlockTech: () => { const p = s.players[ME]; __lockedTech ??= { technologies: p.technologies }; p.technologies = { completed: Object.keys(data.technologies) }; shipyard.render(); },
  relockTech: () => { if (__lockedTech) Object.assign(s.players[ME], __lockedTech); __lockedTech = null; shipyard.render(); },
};`;
// Корень — игра с хуками; `/built` и `/player` — сборки как есть, без инструментовки.
const site = await serve({
  ...(await instrumentedGame(hooks)),
  '/built': builtPage(),
  '/player': builtPage('void-dominion-player.html'),
});
const server = site.server;
const browser = await launchBrowser();
const p = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});
p.setDefaultTimeout(7000);
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
const pause = () => p.waitForTimeout(100);
const ui = () => p.evaluate(() => window.__mobileTest.ui());
const snapshot = () => p.evaluate(() => JSON.stringify(window.__mobileTest.state()));
const cdp = await p.context().newCDPSession(p);
async function drag(x, y, dx, dy) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y, id: 1 }],
  });
  for (let i = 1; i <= 6; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + (dx * i) / 6, y: y + (dy * i) / 6, id: 1 }],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await pause();
}
async function chooseFleet(f) {
  // Тап ровно между флотом на орбите и его миром спорный. Свой мир со своим единственным
  // флотом — не список «флот или провинция», а одна карточка с вкладками «Флот» и «Мир»,
  // открытая на вкладке прошлого раза; без памяти — «Флот» (`worldFleetTabs.ts`, UIX-7.1).
  const home = (await p.evaluate(() => window.__mobileTest.worlds())).find((w) => w.id === f.loc);
  assert(home, 'the fleet stands on a world');
  const between = { x: (f.p.x + home.p.x) / 2, y: (f.p.y + home.p.y) / 2 };
  await p.touchscreen.tap(between.x, between.y);
  await pause();
  assert.equal((await ui()).choices.length, 0, 'own world with its fleet opens no chooser');
  assert.deepEqual((await ui()).ids, [f.id], 'the card opens on the fleet tab by default');
  const tabs = p.locator('#mobile-sheet .mobile-tabs');
  assert(await tabs.isVisible(), 'the card carries the Fleet / World tabs');
  await tabs.locator('[data-tab="world"]').tap();
  await pause();
  assert.equal((await ui()).planet, f.loc, 'the World tab switches the card to the world');
  const row = (await tabs.locator('[data-tab="world"]').getAttribute('aria-selected')) === 'true';
  assert(row, 'the World tab is the selected one');
  const title = await p
    .locator('#side .ptitle > :first-child')
    .textContent()
    .then((x) => x.replace(/ ▸$/, '').trim());
  assert.notEqual(title, f.loc, 'the card names the province, not its node id');
  // Второй тап по выбранной провинции снимает выбор, а не открывает список заново.
  await p.touchscreen.tap(between.x, between.y);
  await pause();
  assert.equal((await ui()).planet, null, 're-tap on the selected province clears the selection');
  assert.equal((await ui()).choices.length, 0, 're-tap does not reopen the chooser');
  // Память вкладки: следующий спорный тап открывает «Мир», на котором остановились.
  await p.touchscreen.tap(between.x, between.y);
  await pause();
  assert.equal((await ui()).planet, f.loc, 'the next tap reopens the tab chosen last time');
  await p.touchscreen.tap(between.x, between.y);
  await pause();
  const current = (await p.evaluate(() => window.__mobileTest.fleets())).find((x) => x.id === f.id);
  await p.touchscreen.tap(current.p.x, current.p.y);
  await pause();
  assert.equal((await ui()).choices.length, 0, 'a tap right on the fleet needs no chooser');
  assert.deepEqual((await ui()).ids, [f.id]);
}
async function pinch() {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: 110, y: 310, id: 1 },
      { x: 230, y: 410, id: 2 },
    ],
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: 80, y: 280, id: 1 },
      { x: 255, y: 435, id: 2 },
    ],
  });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await pause();
}
try {
  await checkMobileStrategy(browser, `http://127.0.0.1:${server.address().port}`);
  await p.addInitScript(() => localStorage.setItem('vd.locale', 'ru'));
  await p.goto(`http://127.0.0.1:${server.address().port}`);
  await enterSkirmish(p, { tap: true });
  await pressSpeed(p, '#spd-pause', { tap: true });
  await pause();
  assert((await ui()).mobile);
  assert.equal(await p.locator('#purse .res').count(), 5);
  await p.screenshot({ path: 'game-client/dist/mobile-overview.png' });
  const base = await snapshot();
  const me = (await ui()).me;
  const f = (await p.evaluate(() => window.__mobileTest.fleets())).find(
    (f) => f.owner === me && f.p && f.p.x > 40 && f.p.x < 350 && f.p.y > 160 && f.p.y < 620,
  );
  assert(f, 'a starting fleet is visible');
  await chooseFleet(f);
  const sheet = p.locator('#mobile-sheet');
  assert(await sheet.isVisible());
  assert.equal(await sheet.locator('#cmdbar').count(), 1);
  assert.equal(await p.locator('#cmdbar').count(), 1);
  assert(!(await sheet.locator('#side').isVisible()));
  assert((await sheet.boundingBox()).height < 280, 'compact card leaves most of the map visible');
  await p.screenshot({ path: 'game-client/dist/mobile-fleet.png' });
  await sheet.locator('.mobile-info').tap();
  assert(await sheet.locator('#side').isVisible());
  await sheet.locator('[data-mobile="summary"]').tap();
  // Сводка встаёт РЯДОМ с карточкой (`objectPanelHtml`), а назад из неё ведёт своя
  // кнопка `summaryback`, а не повторный `fleetinfo` — так устроено с тех пор, как сводка
  // перестала подменять карточку (BRWH-2: харнес ждал старую форму).
  await sheet.locator('.object-detail').waitFor({ state: 'attached' });
  const back = sheet.locator('[data-act="summaryback"]');
  await back.scrollIntoViewIfNeeded();
  assert(await back.isVisible(), 'full statistics retain their return action');
  await p.screenshot({ path: 'game-client/dist/mobile-summary.png' });
  await p.keyboard.press('Escape');
  await pause();
  assert(!(await sheet.locator('#side').isVisible()));
  assert.deepEqual((await ui()).ids, [f.id]);
  assert.equal(await snapshot(), base);
  console.log('PASS phone selection, one compact card, details and Back');

  await sheet.locator('[data-cmd="move"]').tap();
  await pause();
  assert((await ui()).aiming);
  assert(await sheet.locator('[data-cmd="mobile-send"]').isDisabled());
  const camera = await p.evaluate(() => window.__mobileTest.camera());
  await drag(160, 360, 45, 55);
  assert.notDeepEqual(await p.evaluate(() => window.__mobileTest.camera()), camera);
  assert.equal((await ui()).draft, null);
  assert.equal(await snapshot(), base);
  const destination = (await p.evaluate((id) => window.__mobileTest.destinations(id), f.id)).find(
    (n) => n.p.x > 30 && n.p.x < 360 && n.p.y > 160 && n.p.y < 560,
  );
  assert(destination, 'a reachable destination is visible');
  await p.touchscreen.tap(destination.p.x, destination.p.y);
  await pause();
  assert.equal((await ui()).draft.target.id, destination.id);
  assert.equal(await snapshot(), base, 'target tap does not send an order');
  await p.screenshot({ path: 'game-client/dist/mobile-order.png' });
  await drag(150, 330, -35, 50);
  assert.equal((await ui()).draft.target.id, destination.id, 'pan preserves the target address');
  assert.equal(await snapshot(), base);
  const prePinch = await p.evaluate(() => window.__mobileTest.camera());
  await pinch();
  assert.notEqual((await p.evaluate(() => window.__mobileTest.camera())).scale, prePinch.scale);
  assert.equal((await ui()).draft.target.id, destination.id, 'pinch preserves the target address');
  assert.equal(await snapshot(), base, 'pinch release does not send');
  await sheet.locator('[data-cmd="mobile-cancel"]').tap();
  await pause();
  assert.equal((await ui()).draft, null);
  assert(!(await ui()).aiming);
  assert.equal(await snapshot(), base);
  console.log('PASS one-finger pan, target preview, stable address and cancel');

  await sheet.locator('[data-cmd="move"]').tap();
  await pause();
  const current = (await p.evaluate(() => window.__mobileTest.worlds())).find(
    (n) => n.id === destination.id,
  );
  await p.touchscreen.tap(current.p.x, current.p.y);
  await pause();
  await sheet.locator('[data-cmd="mobile-send"]').tap();
  await pause();
  const ordered = await p.evaluate((id) => window.__mobileTest.state().fleets[id], f.id);
  assert(ordered.movement || ordered.route?.length, 'Send reaches the real game action');
  assert.equal((await ui()).draft, null);
  if (await p.locator('#intro.show').isVisible()) await p.locator('#intro .in-ok').tap();
  const head = sheet.locator('.mobile-sheet-head');
  const grab = head.locator('.mobile-grab');
  const remaining = grab.locator('.mobile-arrives-in');
  const arrival = grab.locator('.mobile-arrives-at');
  await remaining.waitFor();
  const { at, now } = await p.evaluate(() => ({
    at: Number(document.querySelector('#side .pn-eta').dataset.arrive),
    now: window.__mobileTest.state().time,
  }));
  const minutesSeconds = new Date(Math.max(0, at - now)).toISOString().slice(14, 19);
  assert((await remaining.innerText()).endsWith(Math.floor((at - now) / 3600000) + ':' + minutesSeconds));
  assert((await arrival.innerText()).includes(new Date(at).toISOString().slice(11, 16)));
  const movingSizes = new Map();
  for (const width of [320, 390]) {
    await p.setViewportSize({ width, height: 844 });
    await pause();
    const box = await head.boundingBox();
    movingSizes.set(width, [box.width, box.height]);
    for (const line of [remaining, arrival]) {
      const lineBox = await line.boundingBox();
      const titleBox = await grab.locator('b').boundingBox();
      const infoBox = await head.locator('.mobile-info').boundingBox();
      assert(lineBox.x >= titleBox.x + titleBox.width && lineBox.x + lineBox.width <= infoBox.x);
      assert(lineBox.y >= box.y && lineBox.y + lineBox.height <= box.y + box.height);
    }
    console.log('FLEET_ARRIVAL', width, box.width, box.height, await remaining.innerText(), await arrival.innerText());
    await p.screenshot({ path: `game-client/dist/mobile-fleet-arrival-${width}.png` });
  }
  await sheet.locator('[data-cmd="stop"]').tap();
  await pause();
  assert.equal(
    (await p.evaluate((id) => window.__mobileTest.state().fleets[id], f.id)).movement,
    null,
  );
  for (const width of [320, 390]) {
    await p.setViewportSize({ width, height: 844 });
    await pause();
    assert(!(await remaining.isVisible()) && !(await arrival.isVisible()));
    const box = await head.boundingBox();
    assert.deepEqual([box.width, box.height], movingSizes.get(width), 'arrival fits the original header');
  }
  console.log('PASS confirmed Course, arrival within the original header, and Stop');

  const stopped = await snapshot();
  // Прицел, взведённый при раскрытом «Ещё». После ATK-1 «Атака» — это `engage` (цель —
  // флот); `attack` стал ШТУРМОМ и по `cmdPresence` есть только у флота с десантом,
  // которого у стартового флота нет (BRWH-2: харнес ждал старую кнопку).
  await sheet.locator('[data-cmd="more"]').tap();
  await sheet.locator('[data-cmd="engage"]').tap();
  await pause();
  assert((await ui()).engageAim);
  await p.keyboard.press('Escape');
  await pause();
  assert(!(await ui()).engageAim, 'Back cancels targeting entered through More in one step');
  assert.equal(await snapshot(), stopped);
  await sheet.locator('[data-cmd="more"]').tap();
  await sheet.locator('[data-cmd="pick"]').tap();
  await pause();
  assert((await ui()).pickMode);
  const picked = (await p.evaluate(() => window.__mobileTest.fleets())).find((x) => x.id === f.id);
  await p.touchscreen.tap(picked.p.x, picked.p.y);
  await pause();
  assert.deepEqual((await ui()).ids, []);
  assert(await sheet.locator('[data-cmd="pick"]').isVisible(), 'empty group retains Done');
  await sheet.locator('[data-cmd="pick"]').tap();
  await pause();
  assert(!(await ui()).pickMode);
  assert(!(await sheet.isVisible()));
  assert.equal(await snapshot(), stopped);
  const unknown = (await p.evaluate(() => window.__mobileTest.worlds())).find(
    (n) => !n.known && n.p.x > 35 && n.p.x < 350 && n.p.y > 160 && n.p.y < 600,
  );
  assert(unknown);
  await p.touchscreen.tap(unknown.p.x, unknown.p.y);
  await pause();
  assert.equal((await ui()).planet, unknown.id);
  const ping = sheet.locator('.mobile-sheet-head [data-mobile="ping"]');
  await sheet.locator('.mobile-info').tap();
  await pause();
  const bounds = await sheet.boundingBox();
  assert(bounds && bounds.height < 500, 'sparse world details fit the content');
  assert(await ping.isVisible(), 'pin stays in the header when expanded');
  await ping.tap();
  assert(await p.locator('#pingmenu.show').isVisible());
  // Метку ставят на мир по имени, а не по коду узла (UIX-5.2).
  const menuText = await p.locator('#pingmenu').textContent();
  assert(menuText.includes(unknown.name) && !menuText.includes(unknown.id), menuText);
  await p.keyboard.press('Escape');
  await pause();
  assert.equal(await snapshot(), stopped);
  console.log('PASS visible grouping, empty-group exit, own world + fleet Fleet/World tabs and unknown province Ping');

  await p.setViewportSize({ width: 844, height: 390 });
  await pause();
  assert((await ui()).mobile);
  const landscape = await sheet.boundingBox();
  assert(
    landscape.x >= 0 &&
      landscape.x + landscape.width <= 844 &&
      landscape.y >= 0 &&
      landscape.y + landscape.height <= 390,
  );
  const landmark = (await p.evaluate(() => window.__mobileTest.worlds())).find(
    (n) => n.id === unknown.id,
  );
  assert(
    landmark.p.x > 0 && landmark.p.x < landscape.x && landmark.p.y > 85 && landmark.p.y < 390,
    'orientation keeps the selected object in the visible map',
  );
  await p.screenshot({ path: 'game-client/dist/mobile-landscape.png' });
  await p.setViewportSize({ width: 320, height: 740 });
  await pause();
  const narrow = await sheet.boundingBox();
  assert(narrow.x >= 0 && narrow.x + narrow.width <= 320);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await p.setViewportSize({ width: 1200, height: 800 });
  await pause();
  assert(!(await ui()).mobile);
  assert.equal(await p.locator('#holo-selection-window #side').count(), 1);
  await p.setViewportSize({ width: 390, height: 844 });
  await pause();
  assert.equal(await sheet.locator('#side').count(), 1);
  assert.equal(await p.locator('#side').count(), 1);

  // ШТУРМ через «Ещё» (BRWH-4). Кнопка `attack` есть только у флота с десантом
  // (`cmdPresence`), поэтому сперва десант грузится НАСТОЯЩИМ путём игрока: ⇅ → максимум
  // → OK. Погрузка ложится в часовую очередь, так что часы идут до посадки — на ▶▶ ×100
  // это ~12 с. Свежая партия: снимки состояния шагов выше этим не задеты.
  await p.goto(`http://127.0.0.1:${server.address().port}`);
  await enterSkirmish(p, { tap: true });
  await pressSpeed(p, '#spd-pause', { tap: true });
  await pause();
  const trooper = (await p.evaluate(() => window.__mobileTest.fleets())).find(
    (x) => x.owner === me,
  );
  const selectTrooper = async () => {
    const at = (await p.evaluate(() => window.__mobileTest.fleets())).find(
      (x) => x.id === trooper.id,
    );
    await p.touchscreen.tap(at.p.x, at.p.y);
    await pause();
    const choices = (await ui()).choices;
    const index = choices.findIndex((c) => c.kind === 'fleet' && c.id === trooper.id);
    if (index >= 0) await p.locator(`[data-mobile="choose"][data-index="${index}"]`).tap();
    await pause();
    assert.deepEqual((await ui()).ids, [trooper.id]);
  };
  await p.evaluate((id) => window.__mobileTest.addHold(id), trooper.id);
  await selectTrooper();
  assert.equal(await sheet.locator('[data-cmd="attack"]').count(), 0, 'no troops, no assault');
  await sheet.locator('[data-cmd="more"]').tap();
  await sheet.locator('[data-cmd="troops"]').tap();
  // «▲» набивает трюм ЭТИМ типом доверху, поэтому после первого типа у остальных кнопка
  // законно гаснет: места нет. Жмём только живые и проверяем, что план что-то грузит.
  for (const unit of await p
    .locator('[data-cmd="tmax"][data-dir="1"]')
    .evaluateAll((els) => els.map((e) => e.dataset.unit))) {
    const up = p.locator(`[data-cmd="tmax"][data-dir="1"][data-unit="${unit}"]`);
    if (await up.isEnabled()) await up.tap();
  }
  // Окно погрузки само предлагает набор (поля `input.tdelta`), так что «▲» может уже погаснуть:
  // проверяем сам план, а не то, что его набрал робот.
  const planned = await p
    .locator('input.tdelta')
    .evaluateAll((els) => els.reduce((sum, e) => sum + (Number(e.value) || 0), 0));
  assert(planned > 0, 'the max preset plans at least one unit for the hold');
  await p.locator('[data-cmd="tok"]').tap();
  // Панель скорости на телефоне прячется под открытой карточкой.
  await p.locator('[data-mobile="close"]').tap();
  await pause();
  await pressSpeed(p, '#spd-fast', { tap: true });
  await pressSpeed(p, '.spd-mult [data-mult="100"]', { tap: true });
  await p.waitForFunction(
    (id) => (window.__mobileTest.state().fleets[id].landing ?? []).length > 0,
    trooper.id,
    { timeout: 60000, polling: 250 },
  );
  await pressSpeed(p, '#spd-pause', { tap: true });
  await pause();
  await selectTrooper();
  const loaded = await snapshot();
  if (!(await sheet.locator('[data-cmd="attack"]').isVisible()))
    await sheet.locator('[data-cmd="more"]').tap();
  await sheet.locator('[data-cmd="attack"]').tap();
  await pause();
  assert((await ui()).assaultAim, 'assault aim is armed');
  await p.keyboard.press('Escape');
  await pause();
  assert(!(await ui()).assaultAim, 'Back cancels assault targeting in one step');
  assert.equal(await snapshot(), loaded, 'arming and cancelling the assault sends nothing');
  console.log('PASS troops load through the real popover, assault via More and one-step Back');

  // UIX-4.1: свой флот дошёл, своя постройка готова — малая вспышка на месте, 200 мс. Чужой
  // приход и чужая стройка — не мои новости: их видно по самому флоту и миру.
  const own = await p.evaluate((me) => {
    const state = window.__mobileTest.state();
    const fleet = (mine) =>
      Object.values(state.fleets).find((f) => f.owner && (f.owner === me) === mine);
    const planet = (mine) =>
      Object.values(state.planets).find(
        (x) => x.owner && (x.owner === me) === mine && x.buildings.length > 0,
      );
    const news = (mine) => {
      const f = fleet(mine);
      const w = planet(mine);
      const built = { planetId: w.id, building: w.buildings[0].type, owner: w.owner };
      return [
        { type: 'fleet.arrived', payload: { fleetId: f.id, at: f.location } },
        { type: 'fleet.parked', payload: { fleetId: f.id, edge: 'probe' } },
        { type: 'building.constructed', payload: built },
        { type: 'building.upgraded', payload: { ...built, level: 2 } },
      ];
    };
    return { theirs: news(false), mine: news(true) };
  }, me);
  const ring = (events) =>
    p.evaluate((events) => {
      window.__mobileTest.emit(events);
      return window.__mobileTest.notices();
    }, events);
  await p.waitForFunction(() => window.__mobileTest.notices() === 0);
  assert.equal(await ring(own.theirs), 0, 'foreign arrivals and builds do not ring');
  assert.equal(await ring(own.mine), 4, 'my arrival, parking, build and upgrade ring once each');
  await p.waitForFunction(() => window.__mobileTest.notices() === 0, null, { timeout: 2000 });
  console.log('PASS notice rings for my own news only');

  for (const route of ['/built', '/player']) {
    await p.goto(`http://127.0.0.1:${server.address().port}${route}`);
    // Боевая сборка — только сеть (заказ 2026-11-25): на телефоне она доходит до хаба без
    // одиночной схватки; собранную партию на телефоне проверяет тестовая сборка `/built`.
    if (route === '/player') {
      await waitForApp(p);
      await p.locator('#cnew').tap();
      await p.locator('.hub-nav [data-hub="games"]').waitFor({ state: 'visible' });
      assert.equal(await p.locator('#hub-solo').isVisible(), false, 'в боевой сборке нет одиночной схватки');
      continue;
    }
    await enterSkirmish(p, { tap: true });
    // Вид телефона встаёт, когда партия уже отрисована, — кадром позже входа: ждём, а не снимаем.
    await p.locator('body.mobile-ui').waitFor({ state: 'attached' });
    await p.waitForFunction(() => document.querySelectorAll('#purse .res').length === 5);
  }
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  desktop.on('pageerror', (e) => errors.push(e.message));
  await desktop.goto(`http://127.0.0.1:${server.address().port}`);
  await enterSkirmish(desktop);
  const mine = (await desktop.evaluate(() => window.__mobileTest.fleets())).find(
    (x) => x.owner === 'p1',
  );
  // Флот кружит по орбите: под нагрузкой точка, прочитанная до щелчка, успевает уплыть, и
  // щелчок выбирает мир под ней. Тогда — перечитать точку и щёлкнуть снова.
  const move = desktop.locator('#cmdbar [data-cmd="move"]');
  for (let i = 0; i < 3 && !(await move.isVisible()); i++) {
    const at = (await desktop.evaluate(() => window.__mobileTest.fleets())).find((x) => x.id === mine.id).p;
    await desktop.mouse.click(at.x, at.y);
    await move.waitFor({ timeout: 2000 }).catch(() => {});
  }
  await move.click();
  const target = await desktop.evaluate(
    (id) =>
      window.__mobileTest
        .destinations(id)
        .find((n) => document.elementFromPoint(n.p.x, n.p.y)?.tagName === 'CANVAS'),
    mine.id,
  );
  assert(target, 'desktop has an unobstructed destination');
  await desktop.mouse.click(target.p.x, target.p.y);
  assert(
    (await desktop.evaluate((id) => window.__mobileTest.state().fleets[id], mine.id)).movement,
    'desktop Course still dispatches on click',
  );
  await desktop.close();
  assert.deepEqual(errors, []);
  console.log(
    'PASS narrow portrait, landscape, layout restoration, built dev/player, desktop Course and no browser errors',
  );
} catch (error) {
  await p.screenshot({ path: 'game-client/dist/mobile-failure.png' });
  writeFileSync(
    'game-client/dist/mobile-failure.json',
    JSON.stringify({ errors, ui: await ui().catch(() => null) }, null, 2),
  );
  throw error;
} finally {
  await browser.close();
  await site.close();
}
