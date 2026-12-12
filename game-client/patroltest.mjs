#!/usr/bin/env node
/* global window, document -- эти имена живут внутри page.evaluate, то есть в браузере */
/**
 * SHU-6.3 — патруль шаттлов в ИНТЕРФЕЙСЕ, проверенный настоящим браузером.
 *
 * Правила патруля покрыты в ядре (`shuttlePatrol.test.ts`, `shuttleHold.test.ts`), метки —
 * в `decisions/patrolMarks.test.ts`. Здесь вопрос другой — «игрок может поставить и снять
 * патруль»: кнопка в карточке эскадры, тап по точке карты кладёт в состояние патруль,
 * выбор едет за эскадрой на её вылет, и его карточка показывает «Вернуть», которое
 * разворачивает эскадру домой. Приказы эскадре живут только в её карточках (UIX-10.14).
 *
 * SHU-6.6 — «Держать патруль»: переключатель в карточке патруля ставит и снимает удержание,
 * удерживаемый патруль после посадки встаёт снова без единого нажатия, а эскадру, которая
 * ждёт дома с удержанием, карточка отпускает своей кнопкой.
 *
 * Базы обе (резолюция владельца 2026-10-04, §0.7): мир с портом и корабль, у которого
 * эскадры в трюме. Экраны обе: ПК и телефон — у пальца нет наведения, и прицел обязан
 * работать без него.
 *
 * SHU-6.10 — чужой висящий патруль: тот, что висит в моём обзоре, попадает в зрение
 * кадра (и рисуется кругом цвета хозяина), дальний — нет.
 *
 * SHU-6.18 — бросок и правило целей: переключатель «Бить по радару» в карточке патруля
 * ставит и снимает правило; удерживаемый патруль над чужим флотом на тике бросается на
 * него, карточка броска держит «Держать» включённым, а севшая эскадра помнит точку.
 *
 *   node game-client/patroltest.mjs      # или pnpm run smoke:patrol
 *   PATROL_SHOTS=каталог node game-client/patroltest.mjs   # плюс снимки висящего патруля
 *   PATROL_LOCALE=ru-RU …                                 # язык браузера для снимков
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
// Прочность постройки по уровню — у миров карты (REFM-235); \`main.ts\` сам её не зовёт.
import { hpOfLevel as __hpOfLevel } from './game';
// Метки патрулей — у решения: с REFM-223 \`main.ts\` их не импортирует.
import { patrolMarks as __patrolMarks } from '../../decisions/patrolMarks';
import { pickSquadron as __pickSquadron, pickStrike as __pickStrike } from './interaction';
import { patrolShuttle as __patrolShuttle } from '../../decisions/actions';
let __base = null;
window.__patrolTest = {
  prepared: () => inMatch() && __mapWasEntered && !mapPreparation.active,
  // База — свой мир с целым портом или свой «Носитель» у него; в ангаре два перехватчика.
  // Эскадра выделена (как тапом по значку ангара), база стоит в центре экрана. Ждать постройки на живой карте значило бы
  // проверять экономику, а не кнопку.
  prepare: (kind) => {
    speed = 0;
    s = structuredClone(s);
    const deck = [{ id: 'sq:' + ME + ':' + kind, units: [{ unit: 'interceptor', count: 2 }] }];
    const home = Object.values(s.planets).find((p) => p.owner === ME);
    let id = home.id;
    if (kind === 'port') {
      home.buildings = home.buildings.filter((b) => b.type !== 'spaceport');
      home.buildings.push({ type: 'spaceport', level: 1, hp: __hpOfLevel('spaceport', 1) });
      home.hangar = deck;
      delete home.sortie;
      __base = { planet: home.id };
    } else {
      const f = Object.values(s.fleets).find((x) => x.owner === ME && x.location);
      f.units = [{ unit: 'shuttle_carrier', count: 1 }];
      f.hangar = deck;
      delete f.sortie;
      f.location = home.id;
      f.movement = null;
      f.battleId = null;
      id = f.id;
      __base = { fleet: f.id };
    }
    __pickSquadron(deck[0].id);
    invalidatePanel();
    renderPanel();
    // Центруем ПОСЛЕ панели: открытая панель сужает поле карты, и центр считается от него.
    centerOn(home.position, cam.scale);
    return id;
  },
  armed: () => strikeAim,
  // Где база сейчас: у мира — его точка, у корабля — живая позиция флота.
  base: () => (__base.fleet ? fleetPos(s.fleets[__base.fleet]) : s.planets[__base.planet].position),
  // Выделить вылет или эскадру — как тап по ним на карте или по значку ангара.
  pickStrike: (id) => {
    __pickStrike(id);
    invalidatePanel();
    renderPanel();
  },
  pickSquadron: (id) => {
    __pickSquadron(id);
    invalidatePanel();
    renderPanel();
  },
  selStrike: () => selStrike,
  // Точка страницы в dx мировых единиц восточнее базы: внутри круга удара перехватчика.
  near: (dx) => {
    const p = window.__patrolTest.base();
    return toScreen(world({ x: p.x + dx, y: p.y }), canvas.getBoundingClientRect(), VW, VH);
  },
  patrols: () =>
    (s.strikes ?? [])
      .filter((st) => st.target.kind === 'point')
      .map((st) => ({
        id: st.id,
        leg: st.leg,
        to: st.to,
        base: st.base,
        hold: st.patrol?.hold === true,
        radar: st.patrol?.radar === true,
      })),
  // Мир доходит до точки: патруль повисает, у круга появляется отсчёт.
  arrive: () => {
    const st = s.strikes.find((x) => x.target.kind === 'point');
    apply(advance(s, st.arrivesAt));
    invalidatePanel();
    renderPanel();
  },
  marks: () => __patrolMarks(s.strikes, { me: ME, now: s.time }),
  // Мир доходит до конца ЭТОЙ ноги вылета: висение кончилось — разворот, вернулся — посадка
  // (удерживаемый патруль встанет снова, когда эскадра заправится — refuel).
  leg: (id) => {
    const st = s.strikes.find((x) => x.id === id);
    apply(advance(s, st.arrivesAt));
    invalidatePanel();
    renderPanel();
  },
  // Самый поздний срок заправки своих эскадр; 0 — никто не заправляется.
  refuelAt: () => {
    const homes = [...Object.values(s.planets), ...Object.values(s.fleets)];
    const at = homes.flatMap((h) => (h.hangar ?? []).map((q) => q.readyAt ?? 0));
    return Math.max(0, ...at.filter((t) => t > s.time));
  },
  // Мир доходит до конца заправки (решение владельца 2026-11-17).
  refuel: () => {
    apply(advance(s, window.__patrolTest.refuelAt()));
    invalidatePanel();
    renderPanel();
  },
  // Id эскадры, которую положил prepare.
  squadron: (kind) => 'sq:' + ME + ':' + kind,
  // Эскадра дома и держит патруль — так она ждёт конца перезарядки или боя корабля.
  // Ждать их на живой карте значило бы проверять часы, а не кнопку.
  holdAtHome: (sqId) => {
    const host = [...Object.values(s.planets), ...Object.values(s.fleets)].find((x) =>
      (x.hangar ?? []).some((q) => q.id === sqId),
    );
    host.hangar.find((q) => q.id === sqId).hold = {};
    invalidatePanel();
    renderPanel();
  },
  homeHold: (sqId) => {
    for (const x of [...Object.values(s.planets), ...Object.values(s.fleets)]) {
      const q = (x.hangar ?? []).find((y) => y.id === sqId);
      if (q) return q.hold ?? null;
    }
    return undefined;
  },
  // SHU-6.10: два чужих висящих патруля — у моего мира (в обзоре) и над самым дальним.
  foreign: () => {
    speed = 0;
    const rival = Object.keys(s.players).find((id) => id !== ME);
    const home = Object.values(s.planets).find((p) => p.owner === ME);
    const d = (p) => Math.hypot(p.position.x - home.position.x, p.position.y - home.position.y);
    const far = Object.values(s.planets).reduce((a, b) => (d(b) > d(a) ? b : a));
    const hang = (id, at) => ({
      id,
      owner: rival,
      base: { kind: 'planet', id: far.id },
      squadronId: 'sq:' + rival + ':smoke',
      units: [{ unit: 'interceptor', count: 3 }],
      target: { kind: 'point' },
      to: { x: at.x, y: at.y },
      departedAt: s.time,
      arrivesAt: s.time + 4 * HOUR,
      leg: 'patrol',
      patrol: { hours: 4, radius: 60 },
    });
    s = structuredClone(s);
    const near = { x: home.position.x + 30, y: home.position.y };
    s.strikes = [...(s.strikes ?? []), hang('strike:near', near), hang('strike:far', far.position)];
    forgetVision();
    clearSelection();
    centerOn(home.position, cam.scale);
    return { rival, near };
  },
  seenPatrols: () => (vision ? vision.seenPatrols : null),
  // SHU-6.18: чужой фрегат на дороге от базы, в 80 от неё, и удерживаемый патруль ровно над
  // ним. Ближняя половина круга опознаёт фрегат, и первый тик бросает эскадру на него.
  dive: () => {
    const home = s.planets[__base.planet];
    const rival = Object.keys(s.players).find((id) => id !== ME);
    const nb = s.planets[(home.links ?? [])[0]];
    if (!nb) return { error: 'no lane' };
    const len = Math.hypot(nb.position.x - home.position.x, nb.position.y - home.position.y);
    const t = 80 / len;
    const spot = {
      position: {
        x: home.position.x + (nb.position.x - home.position.x) * t,
        y: home.position.y + (nb.position.y - home.position.y) * t,
      },
    };
    s = structuredClone(s);
    s.fleets['smoke:foe'] = {
      id: 'smoke:foe',
      owner: rival,
      location: null,
      edge: { from: home.id, to: nb.id, t },
      movement: null,
      units: [{ unit: 'frigate', count: 1 }],
      traits: [],
      battleId: null,
    };
    const sq = home.hangar[0].id;
    if (!playerOrder(__patrolShuttle(ME, { planetId: home.id }, sq, spot.position, true))) return null;
    const st = s.strikes.find((x) => x.target.kind === 'point');
    apply(advance(s, st.arrivesAt));
    const tick = s.scheduled.find((e) => e.type === 'shuttle.patrol.tick' && e.payload.strikeId === st.id);
    if (!tick) return { error: 'no tick', leg: st.leg, sched: s.scheduled.map((e) => e.type) };
    apply(advance(s, tick.at));
    const now = s.strikes.find((x) => x.id === st.id);
    return { id: st.id, sq, at: spot.position, target: now?.target ?? null, rejoin: now?.rejoin ?? null };
  },
  resumeAfterHit: (id) => {
    for (let i = 0; i < 80; i++) {
      const st = s.strikes?.find((flight) => flight.id === id);
      if (!st || st.leg === 'back') return null;
      if (st.leg === 'patrol') return st.to;
      const event = s.scheduled.filter((e) => e.payload?.strikeId === id && e.at > s.time).sort((a, b) => a.at - b.at)[0];
      if (!event) return null;
      apply(advance(s, event.at));
    }
    return null;
  },
  // Мир доходит до посадки вылета: бросок, удар, обратная нога.
  land: (id) => {
    const trace = [];
    for (let i = 0; i < 30 && s.strikes?.some((x) => x.id === id); i++) {
      const st = s.strikes.find((x) => x.id === id);
      trace.push(st.leg + ':' + st.target.kind + ':' + Math.round((st.arrivesAt - s.time) / 60_000));
      apply(advance(s, Math.max(s.time + 60_000, st.arrivesAt)));
    }
    invalidatePanel();
    renderPanel();
    return (s.strikes ?? []).some((x) => x.id === id) ? trace.join(' ') : true;
  },
};`;

// Снимки — для человека: двойная плотность и, если задан, язык браузера.
const shotLook = process.env.PATROL_SHOTS
  ? { deviceScaleFactor: 2, ...(process.env.PATROL_LOCALE ? { locale: process.env.PATROL_LOCALE } : {}) }
  : {};
const site = await serve(await instrumentedGame(hooks));
// Opening a wing can show its first-use explanation over the mobile controls.
async function patrolPage(context) {
  const page = await context.newPage();
  const intro = page.locator('#intro.show .in-ok');
  await page.addLocatorHandler(intro, () => intro.click());
  return page;
}

const browser = await launchBrowser();
try {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    for (const kind of ['port', 'hold']) {
      const phone = viewport.width < 600;
      const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, ...shotLook });
      const page = await patrolPage(context);
      page.setDefaultTimeout(15000);
      const press = (locator) => (phone ? locator.tap() : locator.click());
      // Ввод меняет состояние сразу, а прячет панель под прицел игра в своём кадре (PT-03):
      // прочитать экран раньше — увидеть кнопку окна базы над точкой патруля.
      const frame = () =>
        page.evaluate(
          () =>
            new Promise((resolve) =>
              window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
            ),
        );
      await withDiagnostics(page, `patrol-${kind}-${viewport.width}`, async () => {
        await page.goto(site.url + '/');
        await enterSkirmish(page, { tap: phone });
        await page.waitForFunction(() => window.__patrolTest.prepared());
        const id = await page.evaluate((k) => window.__patrolTest.prepare(k), kind);
        const base = kind === 'port' ? { kind: 'planet', id } : { kind: 'fleet', id };
        // Телефон показывает сначала короткую карточку; кнопки живут в подробностях.
        const open = async (locator) => {
          // Новый выбор сворачивает лист в своём кадре: смотреть на экран — после него.
          await frame();
          if (phone && !(await locator.isVisible()))
            await page.locator('#mobile-sheet .mobile-info').tap();
          await locator.waitFor({ state: 'visible' });
          return locator;
        };
        await open(page.locator('[data-act="wingpatrol"]'));

        // Кнопка у эскадры, и она ВЗВОДИТ прицел патруля, а не удар.
        await press(page.locator('[data-act="wingpatrol"]'));
        await frame();
        const armed = await page.evaluate(() => window.__patrolTest.armed());
        assert.equal(armed?.patrol, true, 'прицел взведён как патруль');
        assert.deepEqual(armed?.from, kind === 'port' ? { planetId: id } : { fleetId: id });

        // Тап по точке карты внутри круга — и в состоянии патруль ровно в этой точке.
        const at = await page.evaluate(() => window.__patrolTest.near(40));
        const under = await page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.tagName,
          at,
        );
        assert.equal(under, 'CANVAS', 'точка патруля не под панелью');
        if (phone) await page.touchscreen.tap(at.x, at.y);
        else await page.mouse.click(at.x, at.y);
        const [flight] = await page.evaluate(() => window.__patrolTest.patrols());
        assert.ok(flight, 'патруль поднят');
        assert.equal(flight.leg, 'out');
        assert.deepEqual(flight.base, base);
        const pos = await page.evaluate(() => window.__patrolTest.base());
        assert.ok(
          Math.abs(flight.to.x - (pos.x + 40)) < 3,
          `точка там, куда тапнули (${flight.to.x})`,
        );
        assert.ok(Math.abs(flight.to.y - pos.y) < 3, `точка там, куда тапнули (${flight.to.y})`);
        assert.equal(await page.evaluate(() => window.__patrolTest.armed()), null, 'прицел погас');

        // Выбор уехал за эскадрой на её вылет.
        assert.equal(await page.evaluate(() => window.__patrolTest.selStrike()), flight.id);
        // Повис — у метки есть отсчёт, в карточке вылета «Вернуть».
        await page.evaluate(() => window.__patrolTest.arrive());
        const [mark] = await page.evaluate(() => window.__patrolTest.marks());
        assert.equal(mark?.active, true, 'патруль висит над точкой');
        assert.ok((mark?.leftMs ?? 0) > 0, 'отсчёт идёт');
        await open(page.locator(`[data-act="wingrecall"][data-arg="${flight.id}"]`));
        if (process.env.PATROL_SHOTS) {
          const shot = `${process.env.PATROL_SHOTS}/patrol-${kind}-${viewport.width}.png`;
          await page.screenshot({ path: shot });
        }

        // «Держать патруль» (SHU-6.6) — переключатель в той же карточке: ставит и снимает.
        const keep = await open(page.locator(`[data-act="wingkeep"][data-arg="${flight.id}"]`));
        const held = async () =>
          (await page.evaluate(() => window.__patrolTest.patrols()))[0]?.hold;
        await press(keep);
        assert.equal(await held(), true, 'патруль держится');
        await press(keep);
        assert.equal(await held(), false, 'удержание снято тем же переключателем');
        await press(keep);
        assert.equal(await held(), true, 'и поставлено снова');

        // «Бить по радару» (SHU-6.18) — переключатель правила целей рядом: по умолчанию
        // погашен (только опознанные), нажатие включает и снимает.
        const radarTile = await open(page.locator(`[data-act="wingradar"][data-arg="${flight.id}"]`));
        const radar = async () =>
          (await page.evaluate(() => window.__patrolTest.patrols()))[0]?.radar;
        assert.equal(await radar(), false, 'по умолчанию — только опознанные');
        assert.equal(await radarTile.getAttribute('aria-pressed'), 'false');
        await press(radarTile);
        assert.equal(await radar(), true, 'бьёт по любой метке радара');
        await frame();
        const lit = await open(page.locator(`[data-act="wingradar"][data-arg="${flight.id}"]`));
        assert.equal(await lit.getAttribute('aria-pressed'), 'true', 'плитка горит');
        if (process.env.PATROL_SHOTS) {
          await page.screenshot({ path: `${process.env.PATROL_SHOTS}/patrol-radar-${kind}-${viewport.width}.png` });
        }
        await press(lit);
        assert.equal(await radar(), false, 'и снова только опознанные');

        // Висение кончилось — домой; сел, заправился — и встал снова сам, игрок ничего не
        // нажимал. До конца заправки в небе пусто.
        await page.evaluate((id) => window.__patrolTest.leg(id), flight.id);
        await page.evaluate((id) => window.__patrolTest.leg(id), flight.id);
        assert.ok((await page.evaluate(() => window.__patrolTest.refuelAt())) > 0, 'севшая эскадра заправляется');
        assert.deepEqual(await page.evaluate(() => window.__patrolTest.patrols()), [], 'до заправки не взлетает');
        await page.evaluate(() => window.__patrolTest.refuel());
        const [again] = await page.evaluate(() => window.__patrolTest.patrols());
        assert.ok(again && again.id !== flight.id, 'удерживаемый патруль встал снова');
        assert.equal(again.leg, 'out');
        assert.equal(again.hold, true, 'и держится дальше');
        assert.deepEqual(again.base, base);

        // Новый вылет — новый выбор: игрок тапает его на карте.
        await page.evaluate((id) => window.__patrolTest.pickStrike(id), again.id);
        // «Вернуть» разворачивает эскадру домой и снимает удержание; кнопка остаётся помеченной
        // с причиной «уже повернула домой» (decisions/orderGate.ts, заказ владельца 2026-11-26).
        const recall = await open(page.locator(`[data-act="wingrecall"][data-arg="${again.id}"]`));
        await press(recall);
        const [back] = await page.evaluate(() => window.__patrolTest.patrols());
        assert.equal(back?.leg, 'back', 'патруль повернул домой');
        assert.equal(back?.hold, false, 'вернул игрок — встать снова сам патруль не должен');
        assert.deepEqual(await page.evaluate(() => window.__patrolTest.marks()), []);
        await page.waitForFunction(
          (id) => document.querySelector(`[data-act="wingrecall"][data-arg="${id}"]`)?.getAttribute('data-why') === 'order.why.returning',
          again.id,
        );

        // Эскадра дома и ждёт с удержанием — карточка отпускает её своей кнопкой.
        await page.evaluate((id) => window.__patrolTest.leg(id), back.id);
        const sqId = await page.evaluate((k) => window.__patrolTest.squadron(k), kind);
        await page.evaluate((q) => window.__patrolTest.holdAtHome(q), sqId);
        await page.evaluate((q) => window.__patrolTest.pickSquadron(q), sqId);
        const release = await open(page.locator(`[data-act="wingrelease"][data-arg="${sqId}"]`));
        await press(release);
        assert.equal(
          await page.evaluate((q) => window.__patrolTest.homeHold(q), sqId),
          null,
          'удержание снято с эскадры дома',
        );
        await release.waitFor({ state: 'detached' });
      });
      console.log(`Patrol UI ${kind} ${viewport.width}px passed.`);
      await context.close();
    }

    // SHU-6.10: чужой висящий патруль — в обзоре виден кругом и составом, дальний — нет.
    const phone = viewport.width < 600;
    const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, ...shotLook });
    const page = await patrolPage(context);
    page.setDefaultTimeout(15000);
    await withDiagnostics(page, `patrol-foreign-${viewport.width}`, async () => {
      await page.goto(site.url + '/');
      await enterSkirmish(page, { tap: phone });
      await page.waitForFunction(() => window.__patrolTest.prepared());
      const { rival, near } = await page.evaluate(() => window.__patrolTest.foreign());
      await page.waitForFunction(() => window.__patrolTest.seenPatrols()?.length > 0);
      const seen = await page.evaluate(() => window.__patrolTest.seenPatrols());
      assert.deepEqual(
        seen,
        [{ owner: rival, at: near, radius: 60, units: [{ unit: 'interceptor', count: 3 }] }],
        'виден ровно патруль у моего мира — кругом и составом, дальний скрыт',
      );
      if (process.env.PATROL_SHOTS) {
        await page.waitForTimeout(300);
        await page.screenshot({
          path: `${process.env.PATROL_SHOTS}/patrol-foreign-${viewport.width}.png`,
        });
      }
    });
    console.log(`Foreign patrol ${viewport.width}px passed.`);
    await context.close();

    // SHU-6.18: удерживаемый патруль бросается на чужой флот в круге и после посадки помнит точку.
    const diveContext = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, ...shotLook });
    const divePage = await patrolPage(diveContext);
    divePage.setDefaultTimeout(15000);
    await withDiagnostics(divePage, `patrol-dive-${viewport.width}`, async () => {
      await divePage.goto(site.url + '/');
      await enterSkirmish(divePage, { tap: phone });
      await divePage.waitForFunction(() => window.__patrolTest.prepared());
      await divePage.evaluate(() => window.__patrolTest.prepare('port'));
      const dive = await divePage.evaluate(() => window.__patrolTest.dive());
      assert.ok(dive && !dive.error, `патруль поднят: ${JSON.stringify(dive)}`);
      assert.deepEqual(dive.target, { kind: 'fleet', id: 'smoke:foe' }, 'на тике — бросок на фрегат');
      assert.deepEqual(dive.rejoin, { at: dive.at }, 'бросок помнит точку патруля');
      await divePage.evaluate((id) => window.__patrolTest.pickStrike(id), dive.id);
      await divePage.evaluate(
        () => new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r))),
      );
      const keep = divePage.locator(`[data-act="wingkeep"][data-arg="${dive.id}"]`);
      if (phone && !(await keep.isVisible())) await divePage.locator('#mobile-sheet .mobile-info').tap();
      await keep.waitFor({ state: 'visible' });
      assert.equal(await keep.getAttribute('aria-pressed'), 'true', '«Держать» у броска горит');
      if (process.env.PATROL_SHOTS) {
        await divePage.screenshot({ path: `${process.env.PATROL_SHOTS}/patrol-dive-${viewport.width}.png` });
      }
      assert.deepEqual(await divePage.evaluate((id) => window.__patrolTest.resumeAfterHit(id), dive.id), dive.at, 'вернулся к точке патруля');
      assert.equal(await divePage.evaluate((id) => window.__patrolTest.land(id), dive.id), true, 'сел');
      assert.deepEqual(
        await divePage.evaluate((q) => window.__patrolTest.homeHold(q), dive.sq),
        { at: dive.at },
        'севшая эскадра встанет в ту же точку',
      );
    });
    console.log(`Patrol dive ${viewport.width}px passed.`);
    await diveContext.close();
  }
  console.log(
    'Patrol UI smoke passed: port and hold, button, map point, countdown, hold patrol, radar rule, recall, foreign patrol in sight, dive with hold — desktop and phone.',
  );
} finally {
  await browser.close();
  await site.close();
}
