#!/usr/bin/env node
/* global window -- имя живёт внутри page.evaluate, то есть в браузере */
/**
 * Ракеты из ангара (missiles-roadmap, решения владельца 2026-11-09), проверенные настоящим
 * браузером на ПК и телефоне.
 *
 * Правила пуска и самонаведения покрыты в `packages/shared-core/src/modules/missiles.test.ts`.
 * Здесь вопрос другой — «игрок пускает ракеты из ангара»: у своей базы с ракетами значок
 * ракеты, тап по нему открывает карточку ракетной эскадры с «Пуск» и «Залп» и без удара,
 * патруля и перелёта; «Залп» взводит прицел, тап по чужому флоту пускает ракеты, и они
 * долетают и бьют цель.
 *
 *   node game-client/missiletest.mjs                     # или pnpm run smoke:missiles
 *   MISSILE_SHOTS=каталог node game-client/missiletest.mjs   # плюс снимки
 */
import assert from 'node:assert/strict';
import {
  enterSkirmish,
  instrumentedGame,
  launchBrowser,
  serve,
  withDiagnostics,
} from './harnessKit.mjs';

const hooks = `import { mapWasEntered as __mapWasEntered } from './mapLoading';
import { hpOfLevel as __hpOfLevel } from './game';
import { hangarHits as __hangarHits } from './mapHangars';
import { fleetAnchor as __fleetAnchor } from './fleetGeometry';
import { canOrder as __canOrder, kernel as __kernel } from './protoKernel';
import { launchMissiles as __launch } from '../../decisions/actions';
import { setStance as __setStance, getStance as __getStance, isVisibleTo as __isVisibleTo, isMissileFleet as __isMissileFleet } from '../../packages/shared-core/src/index';
window.__missileTest = {
  prepared: () => inMatch() && __mapWasEntered && !mapPreparation.active,
  // Свой мир с портом и тремя ракетами в ангаре; в 120 восточнее стоит чужой флот, с хозяином
  // которого война. Выбора нет, мир в центре экрана.
  prepare: () => {
    speed = 0;
    s = structuredClone(s);
    const home = Object.values(s.planets).find((p) => p.owner === ME);
    home.buildings = home.buildings.filter((b) => b.type !== 'spaceport');
    home.buildings.push({ type: 'spaceport', level: 1, hp: __hpOfLevel('spaceport', 1) });
    home.hangar = [
      { id: 'sq:' + ME + ':m', units: [{ unit: 'cruise_missile', count: 3 }] },
      { id: 'wing-port', units: [{ unit: 'interceptor', count: 1 }] },
    ];
    delete home.sortie;
    const foe = Object.values(s.fleets).find((x) => x.owner !== ME && s.players[x.owner]);
    __setStance(s, ME, foe.owner, 'war');
    foe.location = null;
    foe.movement = null;
    foe.battleId = null;
    foe.edge = null;
    foe.flight = undefined;
    // Чужой флот висит в точке у нашего мира: стоянка на дороге — та же, что у мины.
    // Дорога на запад: карточка ПК встаёт справа от выбора и не должна закрыть цель.
    const lane = [...home.links].sort((a, b) => s.planets[a].position.x - s.planets[b].position.x)[0];
    const far = Math.hypot(
      s.planets[lane].position.x - home.position.x,
      s.planets[lane].position.y - home.position.y,
    );
    foe.edge = { from: home.id, to: lane, t: Math.min(0.5, 120 / far) };
    // Глаза на цель: свой разведчик рядом с ней (чужой флот за туманом — не цель).
    const eye = Object.values(s.fleets).find((x) => x.owner === ME);
    s.fleets.__eye = { ...structuredClone(eye), id: '__eye', location: null, movement: null,
      battleId: null, edge: { ...foe.edge, t: Math.max(0.01, foe.edge.t - 0.05) } };
    clearSelection();
    invalidatePanel();
    renderPanel();
    centerOn(home.position, Math.max(cam.scale, 1.6));
    return { home: home.id, sq: 'sq:' + ME + ':m', foe: foe.id };
  },
  prepareHold: () => {
    s = structuredClone(s);
    const carrier = Object.values(s.fleets).find(f => f.owner === ME && f.location);
    carrier.units = [{ unit: 'shuttle_carrier', count: 1 }];
    carrier.hangar = [
      { id: 'missile-hold', units: [{ unit: 'cruise_missile', count: 4 }] },
      { id: 'wing-hold', units: [{ unit: 'interceptor', count: 1 }] },
    ];
    const target = Object.values(s.planets).find(p => !p.owner && p.kind === 'planet');
    const foe = Object.keys(s.players).find(id => id !== ME);
    __setStance(s, ME, foe, 'peace');
    target.owner = foe;
    target.buildings = [{ type: 'mine', level: 3, hp: __hpOfLevel('mine', 3) }];
    carrier.location = target.id;
    carrier.battleId = null;
    carrier.movement = null;
    clearSelection();
    invalidatePanel();
    renderPanel();
    centerOn(target.position, 2.2);
    return { id: target.id, hp: target.buildings[0].hp };
  },
  prepareBlindHold: () => {
    s = structuredClone(s);
    // Place the same carrier just outside sensor range of an unexplored planet.
    const carrier = Object.values(s.fleets).find(f => f.hangar?.some(q => q.id === 'missile-hold'));
    s.sight = { world: 0, fleet: 0, radarScale: 0 };
    const target = Object.values(s.planets).find(p => !p.owner && p.kind === 'planet' && p.links.length &&
      !__isVisibleTo(s, ME, { planetId: p.id }, data));
    const neighbour = s.planets[target.links[0]];
    const length = Math.hypot(neighbour.position.x - target.position.x, neighbour.position.y - target.position.y);
    carrier.location = null;
    carrier.edge = { from: target.id, to: neighbour.id, t: Math.min(0.5, 70 / length) };
    const foe = Object.keys(s.players).find(id => id !== ME);
    __setStance(s, ME, foe, 'peace');
    target.owner = foe;
    target.buildings = [{ type: 'mine', level: 3, hp: __hpOfLevel('mine', 3) }];
    clearSelection();
    invalidatePanel();
    renderPanel();
    centerOn(target.position, 1.5);
    return { id: target.id, blind: !__isVisibleTo(s, ME, { planetId: target.id }, data) };
  },
  blindMissiles: () => Object.values(s.fleets).filter(f => f.flight?.blindLaunch).length,
  planetAt: (id) => {
    const pos = world(s.planets[id].position);
    const r = canvas.getBoundingClientRect();
    return { x: r.left + pos.x, y: r.top + pos.y };
  },
  flight: () => Object.values(s.ordnance?.guidance ?? {}),
  warheads: () => Object.values(s.ordnance?.warheads ?? {}),
  relation: id => __getStance(s, ME, s.planets[id].owner),
  structureHp: id => s.planets[id].buildings[0]?.hp ?? 0,
  stockPort: (id) => {
    s = structuredClone(s);
    s.planets[id].hangar = [];
    s.planets[id].buildings = s.planets[id].buildings.filter(b => b.type !== 'missile_silos');
    s.players[ME].resources = { credits: 20000, metal: 20000, microelectronics: 2000, energy: 2000, food: 2000 };
    s.players[ME].technologies = { completed: ['spaceport_infrastructure', 'missile_infrastructure', 'guidance_arrays', 'shard_payloads', 'nuclear_payloads'] };
  },
  openPort: (id) => shipyard.open('squads', id),
  openTree: () => techTree.open(),
  stock: ({ id, hull }) => (s.planets[id].hangar ?? []).flatMap(sq => sq.units)
    .reduce((n, u) => n + (u.unit === hull ? u.count : 0), 0),
  hits: () => {
    const r = canvas.getBoundingClientRect();
    return __hangarHits().map((h) => ({ x: r.left + h.x, y: r.top + h.y, kind: h.kind, ids: h.squadronIds }));
  },
  foeAt: (id) => {
    const a = __fleetAnchor(s.fleets[id]);
    const r = canvas.getBoundingClientRect();
    return a && { x: r.left + a.x, y: r.top + a.y };
  },
  sel: () => ({ squadron: selSquadron }),
  probe: (a) => __canOrder(s, __launch(ME, { planetId: a.home }, a.sq, { targetFleetId: a.foe }, 3)),
  missiles: () => Object.values(s.fleets).filter((f) => __isMissileFleet(f, data)).length,
  left: (sq) => {
    for (const p of Object.values(s.planets)) {
      const q = (p.hangar ?? []).find((x) => x.id === sq);
      if (q) return q.units.reduce((n, st) => n + st.count, 0);
    }
    return 0;
  },
  hp: (id) => s.fleets[id]?.units.map((u) => u.hp ?? null) ?? null,
  run: (hours) => {
    const r = __kernel.advanceTo(s, { now: s.time + hours * 3600000, data });
    if (r.ok) s = r.state;
    invalidatePanel();
    renderPanel();
    return r.ok;
  },
};`;

const shots = process.env.MISSILE_SHOTS;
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
      ...(process.env.MISSILE_LOCALE ? { locale: process.env.MISSILE_LOCALE } : {}),
    });
    const page = await context.newPage();
    if (process.env.MISSILE_LOCALE)
      await page.addInitScript((locale) => window.localStorage.setItem('vd.locale', locale), process.env.MISSILE_LOCALE);
    page.setDefaultTimeout(15000);
    const press = (locator) => (phone ? locator.tap() : locator.click());
    const tapAt = (p) => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
    const frame = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
          ),
      );
    const shot = async (name) => {
      if (!shots) return;
      await frame();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${shots}/${tag}-${name}.png` });
    };
    const t = (fn, arg) => page.evaluate(([f, a]) => window.__missileTest[f](a), [fn, arg]);
    await withDiagnostics(page, `missile-${tag}`, async () => {
      await page.goto(site.url + '/');
      await enterSkirmish(page, { tap: phone });
      await page.waitForFunction(() => window.__missileTest.prepared());
      const ids = await t('prepare');
      const marker = async (kind, squadron) => {
        await page.waitForFunction(([k, id]) =>
          window.__missileTest.hits().some(h => h.kind === k && h.ids.includes(id)), [kind, squadron]);
        const hit = (await t('hits')).find(h => h.kind === kind && h.ids.includes(squadron));
        assert.deepEqual(hit.ids, [squadron]);
        return hit;
      };
      const aircraft = await marker('aircraft', 'wing-port');
      const badge = await marker('missile', ids.sq);
      assert.ok(aircraft.x < badge.x, 'separate icons on a mixed port');
      await shot('0-znachki-porta');
      await tapAt(badge);
      await frame();
      assert.equal((await t('sel')).squadron, ids.sq, 'тап по значку выделил ракеты');
      if (phone && !(await page.locator('#side [data-act="mslsalvo"]').isVisible()))
        await page.locator('#mobile-sheet .mobile-info').tap();
      await shot('1-kartochka');
      for (const act of ['msllaunch', 'mslsalvo'])
        assert.equal(await page.locator(`#side [data-act="${act}"]`).count(), 1, `кнопка ${act}`);
      for (const act of ['wingstrike', 'wingpatrol', 'wingrelocate'])
        assert.equal(await page.locator(`#side [data-act="${act}"]`).count(), 0, `нет ${act}`);

      await press(page.locator(`#side [data-act="mslsalvo"][data-arg="${ids.sq}"]`));
      await frame();
      await shot('2-pricel');
      const foe = await t('foeAt', ids.foe);
      assert.ok(foe, 'чужой флот нарисован');
      assert.equal(await t('probe', ids), null, 'ядро примет залп по цели');
      await tapAt(foe);
      await frame();
      assert.equal(await t('missiles'), 3, 'залп: три ракеты в полёте');
      assert.equal(await t('left', ids.sq), 0, 'в ангаре закончились ракеты');
      const remaining = await t('hits');
      assert.ok(!remaining.some(h => h.ids.includes(ids.sq)));
      assert.ok(remaining.some(h => h.kind === 'aircraft' && h.ids.includes('wing-port')));
      await shot('3-v-polyote');

      assert.ok(await t('run', 1), 'мир шагнул на час');
      assert.equal(await t('missiles'), 0, 'ракеты долетели');
      const hp = await t('hp', ids.foe);
      assert.ok(hp === null || hp.some((v) => v !== null), 'цель получила урон или погибла');
      await shot('4-popadanie');

      const target = await t('prepareHold');
      const wing = await marker('aircraft', 'wing-hold');
      const rocket = await marker('missile', 'missile-hold');
      assert.ok(wing.x < rocket.x, 'separate icons on a mixed carrier');
      await shot('4b-znachki-nositelya');
      await tapAt(rocket);
      await frame();
      assert.equal((await t('sel')).squadron, 'missile-hold');
      assert.equal(await page.locator('#side [data-act="msllaunch"]').count(), 1);

      // Fire from the compact carrier card at the name printed beside the planet.
      await press(page.locator('#side [data-act="msllaunch"]'));
      await frame();
      assert.ok(await page.locator('#toasts .aim-hint').isVisible());
      const targetWorld = await t('planetAt', target.id);
      // The phone at overview zoom shows only the marker. At desktop detail zoom its
      // name is drawn to the right, past the marker's ordinary pick radius.
      await tapAt({ x: targetWorld.x + (phone ? 0 : 40), y: targetWorld.y - 2 });
      await frame();
      assert.deepEqual(await t('warheads'), [30], 'one basic missile fired at the planet');
      assert.equal(await t('relation', target.id), 'war');
      const guidance = await t('flight');
      assert.equal(guidance[0]?.planetId, target.id, JSON.stringify(guidance));
      await press(page.locator('#side [data-act="msllaunch"]'));
      await frame();
      await tapAt(targetWorld);
      await frame();
      assert.deepEqual(await t('warheads'), [30, 30], 'a second launch before the first impact');
      assert.ok(await t('run', 1));
      assert.equal(await t('missiles'), 0);
      assert.ok(await t('structureHp', target.id) < target.hp, 'the rocket damaged a building');

      const hidden = await t('prepareBlindHold');
      assert.ok(hidden.blind, 'the planet is outside identification range');
      await frame();
      await tapAt(await marker('missile', 'missile-hold'));
      await frame();
      await press(page.locator('#side [data-act="msllaunch"]'));
      await frame();
      await tapAt(await t('planetAt', hidden.id));
      await frame();
      assert.equal(await t('blindMissiles'), 1, 'a tap on the fogged planet fires');
      assert.equal(await t('relation', hidden.id), 'peace', 'launch does not reveal the hidden owner');
      assert.ok(await t('run', 1));
      assert.equal(await t('relation', hidden.id), 'war', 'diplomacy changes at impact');

      await t('openTree');
      await press(page.locator('#tech [data-ttab="missile"]'));
      const rows = page.locator('#tech .tt-row');
      assert.equal(await rows.count(), 6);
      assert.equal(await rows.locator('[data-tech]').count(), 8);
      assert.ok(await rows.first().locator('[data-tech="missile_infrastructure"]').count());
      await shot('5-derevo');
      await press(rows.last().locator('[data-tech="orbital_resonance"]'));
      assert.ok(await page.locator('#tech [data-tech-modal="orbital_resonance"]').isVisible());
      await press(page.locator('#tech .tt-mx'));
      await press(page.locator('#tech .tw-close'));

      // Order a silo on the selected world from a locked missile's building link.
      const openMissiles = async () => {
        await t('openPort', ids.home);
        assert.equal(await page.locator('#constructor [data-missile-order]').count(), 0);
        await press(page.locator('#constructor .pw-cat-head [data-ctab="missiles"]'));
        assert.equal(await page.locator('#constructor [data-cnhull="interceptor"]').count(), 0);
      };
      await t('stockPort', ids.home);
      await openMissiles();
      const button = (hull) => page.locator(`#constructor [data-missile-order="${hull}"]`);
      const types = ['cruise_missile', 'shard_missile', 'nuclear_missile'];
      await shot('kosmoport-rakety');
      await press(page.locator('#constructor [data-ctab="squads"]'));
      assert.ok(await page.locator('#constructor [data-cnhull="interceptor"]').isVisible());
      assert.equal(await page.locator('#constructor [data-missile-order]').count(), 0);
      await shot('kosmoport-shattly');
      await press(page.locator('#constructor [data-ctab="missiles"]'));
      for (const hull of types) assert.ok(await button(hull).isDisabled(), hull);
      await press(page.locator('#constructor [data-pw-building="missile_silos"]').first());
      await press(page.locator('#constructor [data-bw-go="missile_silos"]'));
      await openMissiles();
      assert.ok(await button(types[0]).isDisabled(), 'the silo under construction is insufficient');
      assert.ok(await t('run', 25));
      for (const hull of types) {
        await openMissiles();
        const card = button(hull).locator('xpath=ancestor::article');
        assert.equal(await card.locator('img').count(), 1);
        const count = hull === 'shard_missile' ? 2 : 1;
        if (count > 1) await press(card.locator('[data-missile-step="+"]'));
        if (shots && count > 1) {
          await button(hull).scrollIntoViewIfNeeded();
          await shot('6-proizvodstvo');
        }
        await press(button(hull));
        assert.equal(await page.locator('#constructor.pw-fitting-open').count(), 0);
        assert.ok(await t('run', 25));
        assert.equal(await t('stock', { id: ids.home, hull }), count, hull);
      }
    });
    console.log(`Missile launch ${tag} passed.`);
    await context.close();
  }
  console.log('Missile smoke passed: three hulls built and delivered, badge, card, salvo aim, launch, hit — desktop and phone.');
} finally {
  await browser.close();
  await site.close();
}
