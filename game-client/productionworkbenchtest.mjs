/* global document, localStorage, innerWidth, window, getComputedStyle */
/** Real bundled-client smoke: run after pnpm run build:game. No production server mutations. */
import assert from 'node:assert/strict';
import {
  instrumentedGame,
  enterSkirmish,
  launchBrowser,
  serve,
  waitForApp,
} from './harnessKit.mjs';
const site = await serve(await instrumentedGame(`
window.__productionBroke = () => { s.players[ME].resources = Object.fromEntries(data.resources.map(id => [id, 0])); shipyard.render(); };
window.__productionPickerScene = () => {
  const second = Object.values(s.planets).find(p => p.owner !== ME && p.kind === 'planet');
  second.owner = ME;
  shipyard.render();
};
window.__productionResourceTick = (add = 123) => {
  const player = s.players[ME];
  s = {...s, players: {...s.players, [ME]: {...player,
    resources: {...player.resources, credits: (player.resources.credits ?? 0) + add}}}};
  shipyard.refreshHeroes(); shipyard.refreshQueue();
};
window.__productionSpaceportScene = (unfunded) => {
  window.__spaceportBackup = structuredClone(s);
  s.players[ME].resources = Object.fromEntries(data.resources.map(id => [id, unfunded ? 0 : 90000]));
  s.players[ME].technologies = { completed: Object.keys(data.technologies) };
  const world = Object.values(s.planets).find(p => p.owner === ME);
  world.buildings = world.buildings.filter(b => b.type !== 'spaceport');
  world.buildQueue = [];
  window.__spaceportWorld = world.id;
  s = { ...s }; // the probe memo is keyed by the state object
  shipyard.render();
};
window.__productionSpaceportReset = () => { s = window.__spaceportBackup; shipyard.render(); };
window.__productionReserve = (withPassive) => {
  const hero = Object.values(s.heroes).find(h => h.owner === ME && h.grade === 'main');
  const abilities = ['rally', 'scan', 'bulwark', 'decoy_signal'];
  hero.abilities = [...new Set([...hero.abilities, ...abilities])];
  hero.equipped = ['rally'];
  if (withPassive) hero.passives = [...new Set([...(hero.passives ?? []), 'ballistic_model'])];
  shipyard.render();
};
window.__spaceportWaiting = () => (s.planets[window.__spaceportWorld].buildQueue ?? []).some(q => q.building === 'spaceport');
window.__spaceportOrdered = () => (s.planets[window.__spaceportWorld].buildQueue ?? []).some(q => q.building === 'spaceport') ||
  s.scheduled.some(e => e.type === 'construction.complete' && e.payload.building === 'spaceport' && e.payload.planetId === window.__spaceportWorld);
window.__productionFixture = (ready = true) => {
  s.players[ME].resources = Object.fromEntries(data.resources.map(id => [id, 90000]));
  s.players[ME].technologies = { completed: Object.keys(data.technologies) };
  const world = Object.values(s.planets).find(p => p.owner === ME);
  for (const type of ['shipyard', 'spaceport', 'barracks', 'factory']) {
    const level = 1 + (data.buildings[type]?.upgrades?.length ?? 0);
    world.buildings = world.buildings.filter(b => b.type !== type);
    if (ready || type !== 'shipyard') world.buildings.push({type,level});
  }
  shipyard.render();
};
`));
/** Открыть линию окна: на телефоне каталог другой линии закрывает список — сначала «←». */
async function openLane(page, lane) {
  if (await page.locator(`#constructor .pw-catalog[data-lane="${lane}"]`).count()) return;
  const back = page.locator('#constructor .pw-lane-back');
  if (await back.count() && await back.isVisible()) await back.click();
  await page.locator(`#constructor [data-pw-lane="${lane}"]`).click();
  await page.locator(`#constructor .pw-catalog[data-lane="${lane}"]`).waitFor();
}
const browser = await launchBrowser();
const errors = [];
const results = [];
try {
  for (const [width, height, locale] of [
    [390, 844, 'ru'],
    [320, 740, 'en'],
    [1440, 960, 'en'],
    [844, 390, 'ru'],
  ]) {
    console.log(JSON.stringify({ checking: { width, height, locale } }));
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: width < 600,
      hasTouch: width < 600,
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript((locale) => localStorage.setItem('vd.locale', locale), locale);
    await page.goto(site.url + '/');
    await waitForApp(page);
    await enterSkirmish(page, { tap: width < 600 });
    // The constructor is under test; pause through the existing speed control.
    await page.evaluate(() => document.getElementById('spd-pause').click());
    await page.evaluate(() => document.getElementById('rail-constructor').click());
    await page.locator('#constructor.show').waitFor();
    await page.evaluate(() => document.getElementById('intro')?.classList.remove('show'));
    assert.equal(await page.locator('#buildwin').count(), 0);
    await page.evaluate(() => window.__productionBroke());
    // The window opens on the lane list; a lane opens its catalog.
    assert.equal(await page.locator('#constructor .pw-catalog').count(), 0);
    await openLane(page, 'buildings');
    // The buildings catalog repaints every refresh; scroll in-page so a repaint can't detach
    // the card between Playwright's stability checks.
    await page.locator('#constructor [data-pw-info="building:barracks"]').waitFor();
    await page.evaluate(() => document.querySelector('#constructor [data-pw-info="building:barracks"]').scrollIntoView({ block: 'center' }));
    const scrollBefore = await page.locator('#constructorbody').evaluate(el => el.scrollTop);
    await page.evaluate(() => window.__productionBroke());
    const scrollAfter = await page.locator('#constructorbody').evaluate(el => el.scrollTop);
    assert.ok(Math.abs(scrollAfter - scrollBefore) <= 2, `building scroll reset: ${scrollBefore} -> ${scrollAfter}`);
    // Телефон, 2026-11-16: «Построить» космопорт срабатывало с третьего касания — каталог
    // пересобирался каждую секунду. Начисление не трогает кнопку, а запас — без десятых.
    const unfunded = width === 390 || width === 1440;
    await page.evaluate(poor => window.__productionSpaceportScene(poor), unfunded);
    const go = page.locator('#constructor [data-bw-go="spaceport"]');
    await go.waitFor();
    await page.waitForTimeout(250); // past the scroll idle guard: ticks really refresh
    await page.evaluate(() => {
      window.__spaceportButton = document.querySelector('#constructor [data-bw-go="spaceport"]');
      for (let i = 0; i < 3; i++) window.__productionResourceTick(0.37);
    });
    assert.equal(await page.evaluate(() => window.__spaceportButton.isConnected), true, 'income tick replaced the build button');
    assert.doesNotMatch(await page.locator('#constructor .pw-stock').innerText(), /\d[.,]\d/, 'stock shows tenths');
    if (width < 600) await go.tap(); else await go.click();
    assert.equal(await page.evaluate(() => window.__spaceportOrdered()), true, 'first tap did not order the spaceport');
    assert.equal(await page.evaluate(() => window.__spaceportWaiting()), unfunded, 'spaceport waits for funding only when needed');
    if (unfunded) assert.match(await page.locator('#constructor .pw-job.waiting').first().innerText(), /ждёт ресурсов|waiting for resources/i);
    assert.equal(await go.count(), 0, 'ordered spaceport still offers «Build»');
    await page.evaluate(() => window.__productionSpaceportReset());
    await openLane(page, 'ships');
    // Separate info action and research -> return to the same card.
    await page.locator('#constructor [data-pw-info="unit:heavy_cruiser"]').click();
    await page.locator('#codex.show').waitFor();
    assert.equal(await page.locator('#codex .pw-dossier-title .cx-close').count(), 1);
    assert.ok(await page.locator('#codex .pw-dossier-title .cx-close svg').isVisible());
    const signature = page.locator('#codex [data-term="signature"]');
    await signature.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100); // Scroll dismisses term popovers; let the card settle first.
    if (width < 600) await signature.tap(); else await signature.click();
    await page.locator('.termtip').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#codex details > summary').first().click();
    const sectionsBefore = await page.locator('#codex details').evaluateAll(es => es.map(e => e.open));
    await page.locator('#codex [data-pw-income]').click();
    await page.locator('#codex .pw-income-table').waitFor();
    assert.equal(await page.locator('#codex .pw-income-table tbody tr').count(), 5);
    await page.locator('#codex .cx-close').click();
    assert.deepEqual(await page.locator('#codex details').evaluateAll(es => es.map(e => e.open)), sectionsBefore);
    await page.locator('#codex [data-bw-tech]').first().click();
    await page.locator('#tech.show').waitFor();
    if (await page.locator('#intro.show button').isVisible()) await page.locator('#intro.show button').click();
    if (await page.locator('#tech .tt-mx').isVisible()) await page.locator('#tech .tt-mx').click();
    await page.locator('#tech .tw-close').click();
    await page.locator('#codex.show').waitFor();
    await page.locator('#codex [data-pw-building="shipyard"]').click();
    await page.locator('#codex .cx-lvls button:not(:disabled)').last().click();
    assert.ok(await page.locator('#codex .pw-better,#codex .pw-worse').count());
    await page.locator('#codex .cx-close').click();
    assert.ok(await page.locator('#codex [data-pw-building="shipyard"]').count());
    await page.locator('#codex .cx-close').click();
    await page.evaluate(() => window.__productionFixture());
    // Save an unmodified hull and load it from the empty ship lane, with a real price.
    await page.locator('#constructor [data-cnhull="frigate"]').click();
    await page.locator('#constructor .pw-fitting-tools [data-cntpl]').click();
    await page.locator('#constructor .cn-tpl [data-cntplsave]').click();
    await page.locator('.pw-template-editor [data-pw-template-submit]').click();
    assert.ok(await page.locator('.pw-template-editor [role="alert"]').innerText());
    await page.locator('.pw-template-editor [data-pw-template-name]').fill('Playtest build');
    await page.evaluate(() => window.__productionFixture());
    assert.equal(await page.locator('.pw-template-editor [data-pw-template-name]').inputValue(), 'Playtest build');
    await page.locator('.pw-template-editor [data-pw-template-submit]').click();
    assert.equal(await page.locator('.pw-template-editor').count(), 0);
    assert.ok(await page.locator('#constructor .cn-tpn').filter({ hasText: 'Playtest build' }).count());
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.pw-template-picker').count(), 0);
    assert.ok(await page.locator('#constructor.pw-fitting-open.show').count());
    await page.locator('#constructor [data-pw-fit-close]').click();
    await page.locator('#constructor .pw-catalog-heading [data-cntpl]').click();
    assert.ok(await page.locator('#constructor .cn-tplrow .rcost').count());
    await page.locator('#constructor [data-cntpldel]').first().click();
    await page.locator('.pw-template-editor [data-pw-template-close]').last().click();
    assert.ok(await page.locator('#constructor [data-cntpluse]').count());
    await page.locator('#constructor [data-cntpluse]').first().click();
    assert.ok(await page.locator('#constructor [data-cnhull="frigate"].on').count());
    // Slot tiles install/remove fittings, including the cross inside a selected tile.
    await page.locator('#constructor [data-cnmod]').first().click();
    await page.locator('#constructor :is(.cn-tile,.cn-bay).filled').first().click();
    await page.locator('#constructor [data-cnrm]').click();
    assert.equal(await page.locator('#constructor :is(.cn-tile,.cn-bay).filled').count(), 0);
    await page.locator('#constructor [data-pw-fit-close]').click();
    // A destroyed facility becomes a visible requirement with a working anchor.
    await page.evaluate(() => window.__productionFixture(false));
    await page.locator('#constructor [data-pw-building="shipyard"]').first().click();
    assert.ok(await page.locator('#constructor [data-bw="shipyard"].pw-anchor').count());
    await page.evaluate(withPassive => window.__productionReserve(withPassive), width === 320);
    await openLane(page, 'shuttles');
    const portHeader = page.locator('#constructor .pw-cat-head');
    for (const section of ['missiles', 'squads']) {
      const tab = portHeader.locator(`[data-ctab="${section}"]`);
      await tab.click();
      assert.equal(await tab.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator(`#constructorbody [data-ctab="${section}"]`).count(), 0);
    }
    await openLane(page, 'mobilization');
    await page.locator('#constructor [data-ctab="infantry"]').click();
    const autoLoad = page.locator('#constructor [data-ground-auto]');
    const receiver = page.locator('#constructor [data-ground-fleet]');
    assert.ok(await receiver.inputValue(), 'a home fleet can receive the troops');
    await autoLoad.click();
    assert.equal(await autoLoad.getAttribute('aria-pressed'), 'true');
    await page.locator('#constructor [data-ctab="vehicles"]').click();
    assert.equal(await autoLoad.getAttribute('aria-pressed'), 'true');
    await autoLoad.click();
    assert.equal(await autoLoad.getAttribute('aria-pressed'), 'false');
    const tabsFit = await page.locator('#constructor .pw-cat-head').evaluate(head => {
      const tabs = head.querySelector('.pw-subtabs');
      const bounds = head.getBoundingClientRect();
      return tabs.scrollWidth <= tabs.clientWidth + 1 && [...tabs.children].every(tab => {
        const rect = tab.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      });
    });
    assert.ok(tabsFit, `mobilization tabs overflow at ${width}px (${locale})`);
    await page.locator('#constructor [data-ctab="heroes"]').click();
    const slots = page.locator('#constructor .pw-hero-summary > .ha-ability-grid > .hx-bay');
    const square = await slots.evaluateAll(tiles => tiles.length > 0 && tiles.every(tile => {
      const { width, height } = tile.getBoundingClientRect();
      return width > 0 && Math.abs(width - height) <= 1;
    }));
    assert.ok(square, `ability slots are not square at ${width}px (${locale})`);
    const description = slots.locator('.pw-skill-description').first();
    await description.locator('summary svg').click();
    assert.equal(await description.getAttribute('open'), '');
    await page.keyboard.press('Escape');
    assert.equal(await description.getAttribute('open'), null);
    await page.locator('#constructor .hx-bay.off[data-htab="abilities"]').first().click();
    assert.ok(await page.locator('#constructor .pw-hero-pool[open]').count());
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#constructor .pw-hero-pool[open]').count(), 0);
    assert.ok(await page.locator('#constructor.show').count());
    await page.locator('#constructor .hx-bay.off[data-htab="abilities"]').first().click();
    assert.ok(await page.locator('#constructor .pw-hero-pool[open]').count());
    await page.keyboard.press('Escape');
    const equipped = slots.locator('[data-hunequip]');
    const count = await equipped.count();
    await equipped.first().click();
    assert.equal(await equipped.count(), count - 1);
    await page.locator('#constructor .hx-bay.off[data-htab="abilities"]').first().click();
    const reserve = page.locator('#constructor .pw-hero-pool[open]');
    const tiles = reserve.locator('.ha-ability-grid > .hx-row');
    const aligned = await tiles.evaluateAll(cards => cards.length >= 4 && cards.every(card => {
      const tile = card.getBoundingClientRect();
      const info = card.querySelector('summary').getBoundingClientRect();
      const action = card.querySelector('[data-hequip]').getBoundingClientRect();
      return Math.abs(tile.width - tile.height) <= 1
        && Math.abs(tile.width - cards[0].getBoundingClientRect().width) <= 1
        && info.top >= tile.top && info.left >= tile.left && info.right <= tile.right
        && info.bottom <= action.top && action.bottom <= tile.bottom && action.height >= 44;
    }));
    assert.ok(aligned, `reserve tiles or their tap targets overflow at ${width}px (${locale})`);
    const scan = tiles.filter({ has: page.locator('[data-ab="scan"]') });
    await scan.locator('summary svg').click();
    await scan.locator('.pw-skill-description[open]').waitFor();
    await page.keyboard.press('Escape');
    await scan.locator('[data-hequip]').click();
    await slots.locator('[data-hunequip][data-ab="scan"]').waitFor();
    assert.equal(await reserve.count(), 0);
    await page.locator('#constructor [data-htab="ship"]').click();
    await page.locator('#constructor .pw-hero-equipment > summary').click();
    await page.locator('#constructor .pw-hardware-slot.off').first().click();
    await page.locator('#constructor .pw-hardware-option:not([hidden]) [data-hinstall]').first().click();
    assert.equal(await page.locator('#constructor [data-pw-installed-hero]').count(), 1);
    await page.locator('#constructor [data-huninstall]').click();
    assert.equal(await page.locator('#constructor [data-pw-installed-hero]').count(), 0);
    await page.locator('#constructor [data-pw-hardware-hull]').click();
    assert.equal(await page.locator('#constructor .pw-flagship-picker[open]').count(), 1);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#constructor .pw-hero-equipment[open]').count(), 1);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#constructor .pw-hero-equipment[open]').count(), 0);
    assert.ok(await page.locator('#constructor.show').count());
    await page.locator('#constructor .pw-flagship-picker > summary').click();
    assert.ok(await page.locator('#constructor .pw-flagship-picker[open]').count());
    await page.locator('#constructor [data-hflagship="scout"]').click();
    assert.ok(await page.locator('#constructor .pw-flagship-picker[open]').count());
    assert.ok(await page.locator('#constructor [data-hflagship="scout"].on').count());
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#constructor .pw-flagship-picker[open]').count(), 0);
    assert.ok(await page.locator('#constructor.show').count());
    await page.locator('#constructor .pw-flagship-picker > summary').click();
    await page.mouse.click(2, 2);
    assert.equal(await page.locator('#constructor .pw-flagship-picker[open]').count(), 0);
    assert.ok(await page.locator('#constructor.show').count());
    await page.locator('#constructor .pw-flagship-picker > summary').click();
    await page.locator('#constructor [data-hflagapply]').click();
    assert.equal(await page.locator('#constructor .pw-flagship-picker[open]').count(), 0);
    assert.ok(await page.locator('#constructor [data-hflagapply]').isDisabled());
    // An order shows up at once in the lane's own queue above its catalog.
    await page.evaluate(() => window.__productionFixture());
    await openLane(page, 'ships');
    await page.locator('#constructor [data-cnhull="frigate"]').click();
    await page.locator('#constructor [data-cnbuild]').click();
    assert.ok(await page.locator('#constructor .pw-lane-strip .pw-job').count());
    // Repeating an equipped order after switching tabs must reopen its exact draft.
    await page.locator('#constructor [data-cnhull="frigate"]').click();
    const repeatedModule = await page.locator('#constructor [data-cnmod]').first().getAttribute('data-cnmod');
    await page.locator('#constructor [data-cnmod]').first().click();
    await page.locator('#constructor [data-cnbuild]').click();
    await openLane(page, 'mobilization');
    await page.locator('#constructor [data-ctab="infantry"]').click();
    await page.locator('#constructor [data-cnagain]').click();
    assert.ok(await page.locator('#constructor.pw-fitting-open').count());
    // The remove cross sits on the open tile only: open the filled one to read what it holds.
    await page.locator('#constructor :is(.cn-tile,.cn-bay).filled').first().click();
    assert.equal(await page.locator('#constructor :is(.cn-slots,.cn-bay.filled) [data-cnrm]').getAttribute('data-cnrm'), repeatedModule);
    assert.ok(await page.locator('#constructor [data-cnbuild]').isVisible());
    await page.locator('#constructor [data-cnbuild]').click();
    assert.equal(await page.locator('#constructor.pw-fitting-open').count(), 0);
    await openLane(page, 'mobilization');
    await page.locator('#constructor [data-ctab="infantry"]').click();
    if (width === 320) {
      // The IFV's fractional attack/defence pairs are the widest values in the ground roster.
      await page.locator('#constructor [data-ctab="vehicles"]').click();
      await page.locator('#constructor [data-cnhull="airborne_ifv"]').click();
      const cells = page.locator('.pw-fitting-dialog .udmg-c');
      assert.ok(await cells.count() > 0);
      assert.ok(await cells.evaluateAll(rows => rows.every(cell => cell.scrollWidth <= cell.clientWidth + 1)));
      await page.locator('#constructor [data-pw-fit-close]').click();
      await page.locator('#constructor [data-ctab="infantry"]').click();
    }
    await page.locator('#constructor [data-cnhull="militia"]').click();
    const groundDialog = page.getByRole('dialog', { name: /Мобилизация|Mobiliz|Mobilis/i });
    const hp = groundDialog.locator('[data-stat="hp"] b');
    assert.ok(await hp.isVisible(), 'ground stats must be visible as soon as the sheet opens');
    assert.equal(await hp.innerText(), '14');
    assert.ok(await groundDialog.locator('.udmg-g').isVisible());
    const body = groundDialog.locator('.pw-fitting-body');
    assert.ok(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (height >= 700) {
      assert.ok(await body.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'ground stats require scrolling');
      assert.ok((await groundDialog.boundingBox()).height < 400, 'ground sheet reserves unused ship-fitting space');
    }
    for (let n = 1; n < 4; n++) await page.locator('#constructor [data-cncount="+"]').click();
    assert.equal(await page.locator('#constructor .cn-sv').innerText(), '4');
    assert.equal(await hp.innerText(), '14', 'stats are per unit at any order size');
    await page.locator('#constructor [data-cnbuild]').click();
    assert.equal(await page.locator('#constructor.pw-fitting-open').count(), 0);
    assert.equal(await page.locator('#constructor .pw-lane-strip .pw-job').count(), 4);
    const overflow = await page
      .locator('#constructorbody')
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 2, `horizontal overflow at ${width}: ${overflow}`);
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    if (process.env.VOID_PRODUCTION_SHOTS)
      await page.screenshot({
        path: `${process.env.VOID_PRODUCTION_SHOTS}/production-${width}-${locale}.png`,
      });
    // Keep the picker fixture isolated from the catalog/fitting regression above.
    await page.evaluate(() => window.__productionPickerScene());
    for (const tab of ['ships', 'buildings', 'heroes']) {
      await openLane(page, tab === 'heroes' ? 'mobilization' : tab);
      if (tab === 'heroes') await page.locator('#constructor [data-ctab="heroes"]').click();
      const picker = page.locator('#constructor #cn-planet');
      const selected = await picker.inputValue();
      const before = await page.locator('#constructor .pw-stock').innerText();
      await picker.focus();
      await page.evaluate(() => {
        window.__productionPicker = document.querySelector('#constructor #cn-planet');
        for (let i = 0; i < 3; i++) window.__productionResourceTick();
      });
      assert.equal(await page.evaluate(() => window.__productionPicker.isConnected &&
        document.activeElement === window.__productionPicker), true, `${tab}: resource tick dismissed the picker`);
      assert.equal(await picker.inputValue(), selected);
      assert.notEqual(await page.locator('#constructor .pw-stock').innerText(), before);
      await page.locator('#constructor .cn-close').focus();
      // Только сменившаяся разметка пересобирает окно: долг по цене меняет ценники.
      await page.evaluate(() => window.__productionResourceTick(-1e9));
      if (tab !== 'heroes') assert.equal(await page.evaluate(() => window.__productionPicker.isConnected), false,
        `${tab}: deferred repaint did not resume after blur`);
      // A deliberate change repaints immediately and keeps the chosen world on later ticks.
      await picker.selectOption({ index: 1 });
      const chosen = await picker.inputValue();
      await page.evaluate(() => window.__productionResourceTick());
      assert.equal(await picker.inputValue(), chosen);
      await picker.selectOption({ index: 0 });
      await page.evaluate(() => window.__productionResourceTick(1e9));
    }
    results.push({ width, height, locale });
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: results, pageErrors: errors.length }));
} catch (error) {
  const page = browser.contexts().flatMap(context => context.pages()).at(-1);
  if (page) {
    await page.screenshot({ path: '/mnt/data/production-fidelity/browser-failure.png' });
    console.log(JSON.stringify(await page.evaluate(() => ['tech', 'codex', 'constructor'].map(id => {
      const el = document.getElementById(id);
      return { id, classes: el.className, rect: el.getBoundingClientRect().toJSON(), z: getComputedStyle(el).zIndex };
    }))));
  }
  throw error;
} finally {
  await browser.close();
  await site.close();
}
