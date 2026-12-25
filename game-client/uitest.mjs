// Headless smoke test for the browser UI: bundle main.ts for node, run it
// against a fake DOM/canvas, drive several animation frames + a click, and
// assert nothing throws. Not a substitute for a real browser, but it exercises
// init, the real-time loop, rendering calls, the side panel and input.
import { build, stop } from 'esbuild';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { clearInterval, setInterval } from 'node:timers';
import { fogBridge } from './fogBridge.mjs';

const listeners = new Map(); // el -> {type: [fn]}
function mkEl(id) {
  const classes = new Set();
  const el = {
    id,
    value: '',
    style: { removeProperty(name) { delete this[name]; }, setProperty(name, value) { this[name] = value; }, getPropertyPriority() { return ''; } },
    setAttribute(name, value) { this[name] = String(value); },
    removeAttribute(name) { delete this[name]; },
    parentNode: null,
    get nextSibling() {
      const siblings = this.parentNode?._children ?? [];
      return siblings[siblings.indexOf(this) + 1] ?? null;
    },
    dataset: {},
    classList: {
      toggle(name, on) { const value = on ?? !classes.has(name); if (value) classes.add(name); else classes.delete(name); return value; },
      add(...names) { names.forEach(name => classes.add(name)); },
      remove(...names) { names.forEach(name => classes.delete(name)); },
      contains(name) { return classes.has(name); },
    },
    focus() { globalThis.document.activeElement = this; },
    _children: [],
    set innerHTML(v) {
      this._html = v;
    },
    get innerHTML() {
      return this._html ?? '';
    },
    textContent: '',
    addEventListener(type, fn) {
      const m = listeners.get(this) ?? {};
      (m[type] ??= []).push(fn);
      listeners.set(this, m);
    },
    contains(node) {
      for (let current = node; current; current = current.parentNode)
        if (current === this) return true;
      return false;
    },
    appendChild(child) {
      child.parentNode?.removeChild(child);
      this._children.push(child);
      child.parentNode = this;
      return child;
    },
    replaceChildren(...kids) {
      for (const c of this._children) c.parentNode = null;
      this._children = [];
      for (const c of kids) this.appendChild(c);
    },
    insertBefore(child, before) {
      child.parentNode?.removeChild(child);
      const index = this._children.indexOf(before);
      this._children.splice(index < 0 ? this._children.length : index, 0, child);
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      this._children = this._children.filter((c) => c !== child);
      child.parentNode = null;
      return child;
    },
    remove() {},
    get children() {
      return this._children;
    },
    get firstElementChild() {
      return this._children[0] ?? null;
    },
    closest() {
      return null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 900, bottom: 600, width: 900, height: 600 };
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    getContext() {
      return ctxProxy;
    },
    setPointerCapture() {},
    width: 900,
    height: 600,
  };
  return el;
}
// Chainable stub: every method returns the proxy, so e.g.
// createRadialGradient(...).addColorStop(...) works.
const ctxProxy = new Proxy(
  {},
  {
    get: () => () => ctxProxy,
    set: () => true,
  },
);

const els = new Map();
const getEl = (id) => {
  if (!els.has(id)) {
    const attached = globalThis.document?.body?._children.find((child) => child.id === id);
    const el = attached ?? mkEl(id);
    els.set(id, el);
    if (!attached) globalThis.document?.body?.appendChild(el);
  }
  return els.get(id);
};

globalThis.document = {
  addEventListener(type, fn) { const m = listeners.get(this) ?? {}; (m[type] ??= []).push(fn); listeners.set(this, m); },
  getElementById: getEl,
  querySelector: () => mkEl('q'), // tab/overlay wiring uses it; a stub element is enough
  querySelectorAll: () => [],
  // The game client bakes offscreen canvases (glow sprites, the static map layer) via
  // document.createElement('canvas') at module load — give the stub a real element
  // (its getContext returns the chainable ctx proxy) so the render path runs.
  createElement: () => mkEl('canvas'),
  createComment: () => ({ ...mkEl('comment'), nodeType: 8 }),
  body: mkEl('body'),
};
// The transfer dialog has fixed children in build.mjs before the controller boots.
const troopsRoot = getEl('troopswin');
troopsRoot.hidden = true;
const troopsHead = troopsRoot.appendChild(mkEl('troops-head'));
const troopsFleet = troopsHead.appendChild(mkEl('troops-fleet'));
const troopsClose = troopsHead.appendChild(mkEl('troops-close'));
troopsClose.dataset.cmd = 'tcancel';
const troopsContent = troopsRoot.appendChild(mkEl('troops-content'));
troopsRoot.querySelector = (selector) => ({
  '.troops-fleet': troopsFleet,
  '.troops-content': troopsContent,
  '[data-cmd="tcancel"]': troopsClose,
})[selector] ?? null;
let t = 0;
const realPerformance = globalThis.performance;
globalThis.performance = new Proxy(realPerformance, {
  get(target, prop) {
    if (prop === 'now') return () => (t += 16);
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
globalThis.Path2D = class Path2D {};
// Net-mode reads localStorage for the saved server URL; stub it (no persistence).
const storage = new Map();
// A returning player's old skin choice must not revive the retired interface.
storage.set('void.holography', '0');
const bootCheck = process.argv.includes('--boot-check');
const soloBootCheck = process.argv.includes('--solo-boot-check');
const bootInput = (bootCheck || soloBootCheck) ? readFileSync(0, 'utf8') : null;
const bootFixture = bootCheck && bootInput ? JSON.parse(bootInput) : null;
const savedAtBoot = bootCheck ? bootFixture?.run : bootInput;
if (savedAtBoot) {
  storage.set(soloBootCheck ? 'void.solo.v1' : 'void.run.v1', savedAtBoot);
  storage.set('void.nick', 'ReturningCommander');
}
if (bootFixture?.progress) storage.set('sector-zero.progress.v1', bootFixture.progress);
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
};
// The local entry has no account server. Never send real HTTP requests from this harness.
globalThis.fetch = async () => new globalThis.Response('', { status: 404 });
// resize() probes coarse-pointer media to spot phones; the fake DOM is a desktop.
const dossierMedia = { matches: false };
globalThis.matchMedia = query => query.includes('(hover:hover)') ? dossierMedia : ({ matches: false });
globalThis.getComputedStyle = (el) => ({ display: el.style.display ?? 'block' });
// The APK Back integration wires popstate/history straight on window at module
// load — give the fake DOM a minimal window + history so init runs headless.
globalThis.window = {
  innerWidth: 900,
  innerHeight: 600,
  devicePixelRatio: 1,
  addEventListener() {},
  matchMedia: globalThis.matchMedia,
  setTimeout,
  clearTimeout,
  // Periodic browser work ends with the page; it must not keep the headless process alive.
  setInterval: (...args) => setInterval(...args).unref(),
  clearInterval,
};
globalThis.addEventListener = globalThis.window.addEventListener;
globalThis.history = { pushState() {}, back() {} };
globalThis.location = { protocol: 'file:', host: '', hostname: '', href: 'file:///', search: '' };
// Behind a full-screen menu the frame loop waits on a timer, and a change of screen wakes
// it through a MutationObserver on the screens' style (rule 9 of decisions/simClock.ts).
// The harness never runs timers between frames, so the fake DOM reports style writes on
// observed elements as a browser does: otherwise no frame would follow login or Start.
globalThis.MutationObserver = class MutationObserver {
  constructor(callback) {
    this.callback = callback;
  }
  observe(el) {
    const report = () => Promise.resolve().then(() => this.callback([], this));
    el.style = new Proxy(el.style, {
      set: (style, name, value) => { style[name] = value; report(); return true; },
      deleteProperty: (style, name) => { delete style[name]; report(); return true; },
    });
  }
  disconnect() {}
};
const rafCbs = [];
globalThis.requestAnimationFrame = (cb) => {
  rafCbs.push(cb);
  return rafCbs.length;
};
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
const click = async id => {
  const el = getEl(id);
  for (const handle of (listeners.get(el) ?? {}).click ?? []) handle({ target: el });
  await flush();
};

// Test-only access to selection; clicks still go through the shipped side-panel delegate.
// Тап по карте — у ввода (`mapInput.ts`, REFM-236): мост берёт его своим импортом.
const bridge = `
import { matchMode } from './game';
import { selectAt as __selectAt } from './mapInput';
// Точка значка боя — у флотов карты (REFM-235); \`main.ts\` сам её не считает.
import { battleAnchor as __battleAnchor } from './fleetGeometry';
// Ведомый первый матч — у обучения (REFM-221).
import { startGuidedMatch as __startGuidedMatch } from './guideFlow';
import { battleBadgePoint as __battleBadgePoint } from '../../decisions/battleTap';
// Узел флота — у тумана (\`mapFog.ts\`): с REFM-224 \`main.ts\` его не импортирует.
import { fleetNode as __fleetNode } from './mapFog';
// Флаг слота схватки — у владельца (\`soloCheckpoint.ts\`): с REFM-245 \`main.ts\` его не читает.
import { saveSolo, soloSaveActive as __soloSaveActive } from './soloCheckpoint';
module.exports = {
  battleFixture: () => {
    const before = s;
    s = structuredClone(s);
    const own = Object.values(s.fleets).find(f => f.owner === ME);
    const foe = Object.values(s.fleets).find(f => f.owner !== ME);
    const loc = Object.values(s.planets).find(p => p.owner === ME).id;
    for (const f of [own, foe]) { f.location = loc; f.movement = null; delete f.edge; f.battleId = 'ui-battle'; }
    s.battles['ui-battle'] = { id: 'ui-battle', location: loc, phase: 'orbital', round: 2,
      nextRoundAt: s.time + HOUR, sides: [
        { ref: { kind: 'fleet', fleetId: own.id }, owner: own.owner, role: 'attacker' },
        { ref: { kind: 'fleet', fleetId: foe.id }, owner: foe.owner, role: 'defender' },
      ] };
    const oldVision = vision; __fog.vision = null;
    clearSelection();
    const badge = __battleBadgePoint(world(__battleAnchor(s.battles['ui-battle'])));
    __selectAt(badge.x, badge.y);
    return { own: own.id, foe: foe.id, loc, restore: () => { s = before; __fog.vision = oldVision; document.getElementById('battlewin').classList.remove('show'); clearSelection(); } };
  },
  links: (id) => [...(s.planets[id].links ?? [])],
  tapWorld: (id) => { const p = world(s.planets[id].position); __selectAt(p.x, p.y); },
  cards: () => ({
    planet: Object.values(s.planets).find(p => p.owner === ME).id,
    fleet: Object.values(s.fleets).find(f => f.owner === ME).id,
    foreign: Object.values(s.fleets).find(f => f.owner !== ME).id,
  }),
  selectCard: (kind, id) => {
    clearSelection();
    if (kind === 'planet') pickWorld(id);
    else {
      setFleetSelection([id]);
      if (kind === 'foreign' && vision) vision.identify.add(__fleetNode(s.fleets[id]));
    }
    renderPanel();
  },
  selected: () => ({ fleet: panelFleet(), planet: selPlanet, orders: [...selFleets] }),
  repaintDossier: renderSwarmDossier,
  dossierProbe: count => {
    const intel = ((s.swarmIntel ??= {})[ME] ??= {});
    if (count) intel['ui-intel'] = { owner: 'p3', location: 'ui-hidden', at: s.time, units: [{ unit: 'swarm_lander', count }] };
    else delete intel['ui-intel'];
  },
  state: () => JSON.stringify(s),
  exploreNext: () => {
    const f = Object.values(s.fleets).find(f => f.owner === ME && f.location);
    const to = s.planets[f.location].links[0];
    if (!playerOrder({ id: 'explore-next', type: 'fleet.move', playerId: ME,
      issuedAt: s.time, payload: { fleetId: f.id, to } })) throw Error('exploration order rejected');
    apply(advance(simulationWorld(), s.fleets[f.id].movement.arrivesAt + 1));
    return to;
  },
  back: () => closeTop(BACK_LAYERS.filter(l => l.id === 'swarm-dossier')),
  backLabel: () => t('side.summary.back'),
  solo: () => ({ active: __soloSaveActive, speed, mode: matchMode(), save: currentSoloSave() }),
  breakTeam: () => {
    const partner = Object.values(s.players).find(p => p.id !== ME && !p.npc && p.team === s.players[ME].team);
    return order(s, { id: 'resume-team-guard', type: 'diplomacy.declare', playerId: ME,
      issuedAt: s.time, payload: { target: partner.id, stance: 'war' } }, s.time).error;
  },
  soloBack: () => closeTop(BACK_LAYERS.filter(l => l.id === 'solo-replace')),
  tutorial: __startGuidedMatch,
  saveSolo: () => saveSolo(true),
  autoSaveSolo: () => { s.players[ME].resources.metal += 1; tickSoloSave(performance.now() + 15000); },
  sandboxBack: () => closeTop(BACK_LAYERS.filter(l => l.id === 'sandbox')),
};`;
const res = await build({
  plugins: [fogBridge],
  stdin: {
    contents: readFileSync('game-client/src/main.ts', 'utf8') + bridge,
    resolveDir: process.cwd() + '/game-client/src',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'es2020',
  loader: { '.webp': 'dataurl', '.svg': 'dataurl' },
  write: false,
  // The build profile is a REQUIRED define (see main.ts) — the smoke test drives
  // the full dev client, same as dist/void-dominion.html.
  define: {
    __PLAYER_BUILD__: process.argv.includes('--player') ? 'true' : 'false',
  },
});

// Child boot checks build their own profile; release this compiler's asset graph first.
await stop();
const mod = { exports: {} };
// Production keeps scheduling after a failed frame. The smoke test must still fail
// when that recovery path logs a render error, rather than report healthy frames.
const frameErrors = [];
const printError = console.error;
console.error = (...args) => {
  if (String(args[0]).startsWith('frame fail')) frameErrors.push(args[1] ?? args[0]);
  printError(...args);
};
const fn = new Function('module', 'exports', 'require', res.outputFiles[0].text);
fn(mod, mod.exports, () => ({}));
await flush();
  assert.equal(getEl('connect').style.display, 'flex', 'the shared entry always starts at login');
  assert.equal(getEl('hub').style.display, 'none', 'login precedes the hub');

// drive ~40 frames (~0.6s real → with speed 2 ≈ many game hours)
let frames = 0;
for (let i = 0; i < 40 && rafCbs.length; i++) {
  const cb = rafCbs.shift();
  cb(performance.now());
  frames++;
}
assert.equal(globalThis.document.body.classList.contains('holo-ui'), true, 'old preferences cannot disable the modern desktop UI');
if (soloBootCheck) {
  assert.equal(storage.get('void.solo.v1'), savedAtBoot, 'boot leaves the normal slot untouched');
  await click('cwgo');
  assert.equal(getEl('hub').style.display, 'flex');
  const valid = savedAtBoot !== '{broken';
  if (process.argv.includes('--player')) {
    // Боевая сборка — только сеть (заказ 2026-11-25): одиночное сохранение не дверь хаба
    // (`decisions/hubDoor.ts`, правило 5), но и не удаляется — его откроет тестовая сборка.
    assert.equal(getEl('hub-solo-continue').hidden, true, 'the player build offers no solo Continue');
    assert.equal(storage.get('void.solo.v1'), savedAtBoot, 'the save is kept for a test build');
  } else assert.equal(getEl('hub-solo-continue').disabled, !valid);
  if (valid && !process.argv.includes('--player')) {
    const expected = JSON.parse(savedAtBoot).payload;
    await click('hub-solo-continue');
    assert.deepEqual(JSON.parse(mod.exports.state()), expected.state);
    assert.deepEqual(mod.exports.solo().save.ai, expected.ai);
    assert.deepEqual(mod.exports.solo().save.memory, expected.memory);
    assert.equal(mod.exports.solo().mode, expected.state.modeId, 'reload restores the resolved match mode');
    if (['team_2v2', 'capital_2v2'].includes(expected.state.modeId))
      assert.equal(mod.exports.breakTeam(), 'E_FORBIDDEN', 'fixed sides remain enforced after Continue');
    assert.equal(mod.exports.solo().speed, 0, 'reload resumes paused');
    for (let i = 0; i < 5 && rafCbs.length; i++) await rafCbs.shift()(performance.now());
    assert.equal(JSON.parse(mod.exports.state()).time, expected.state.time, 'no offline advancement');
    assert.ok(getEl('devline-status').innerHTML.includes('data-solo-play'), 'resume is visible even when the PC speed bar is hidden');
  } else assert.equal(storage.get('void.solo.v1'), savedAtBoot, 'bad saves are not silently deleted');
  assert.equal(frameErrors.length, 0);
  console.log('Solo boot regression OK');
  process.exit(0);
}

if (bootCheck) {
  await flush();
  assert.equal(storage.get('void.run.v1'), savedAtBoot, 'opening the page preserves the run');
  assert.equal(storage.get('sector-zero.progress.v1'), bootFixture.progress);
    assert.equal(getEl('connect').style.display, 'flex', 'login survives asynchronous save loading');
    await click('cwgo'); // the existing offline callsign flow; no auth bypass in the app
    assert.equal(getEl('connect').style.display, 'none');
    assert.equal(getEl('hub').style.display, 'flex', 'sign-in leads to the main hub');
  assert.equal(frameErrors.length, 0);
  console.log('Boot regression OK — login, legacy preference and saved run');
  process.exit(0);
}

// Drive the actual pointer handlers: a synthetic `click` no longer reaches map input.
const canvas = getEl('map');
for (const type of ['pointerdown', 'pointerup']) {
  const handlers = (listeners.get(canvas) ?? {})[type] ?? [];
  assert.ok(handlers.length, `map must register ${type}`);
  for (const handler of handlers)
    handler({
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: 450,
      clientY: 300,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault() {},
    });
}
const sideEl = getEl('side');
const sideClicks = (listeners.get(sideEl) ?? {}).click ?? [];
const clickSide = (dataset) => {
  const button = { disabled: false, dataset };
  for (const handle of sideClicks)
    handle({ target: { closest: (selector) => selector === 'button' ? button : null } });
};
// A foreign fleet is inspected outside the order selection. Both the title and
// the rendered Back button must operate on that card without issuing an order.
for (const [kind, id] of Object.entries(mod.exports.cards())) {
  mod.exports.selectCard(kind, id);
  if (kind === 'planet') {
    // Окно мира (переработка 2026-09-29): второго режима «Сводка» у мира нет — всё её
    // уникальное стоит в шапке (`.pfacts`) и в сведениях окна «i» (UIX-10.12).
    assert.doesNotMatch(sideEl.innerHTML, /data-act="(?:planetinfo|fleetinfo)"/, 'planet: no summary mode');
    assert.ok(sideEl.innerHTML.includes('class="pfacts"'), 'planet: facts under the name');
    assert.ok(!sideEl.innerHTML.includes('class="pstats"'), 'planet: no second row of counters');
    assert.ok((sideEl.innerHTML.match(/data-act="ping"/g) ?? []).length <= 1, 'planet: Ping at most once');
    continue;
  }
  const selected = mod.exports.selected();
  const state = mod.exports.state();
  const backButton = () => [...sideEl.innerHTML.matchAll(/<button[^>]*data-act="([^"]+)"[^>]*>([^<]*)<\/button>/g)]
    .find((match) => match[2] === mod.exports.backLabel()) ?? null;
  assert.equal(backButton(), null, `${kind}: the regular card must not offer Back to itself`);
  const title = 'fleetinfo';
  clickSide({ act: title });
  assert.ok(backButton(), `${kind}: Details must open its section`);
  assert.ok(sideEl.innerHTML.includes('class="object-brief"'));
  assert.ok(sideEl.innerHTML.includes('class="object-detail"'));
  assert.equal((sideEl.innerHTML.match(/data-act="fleetinfo"/g) ?? []).length, 1);
  const back = backButton()[1];
  clickSide({ act: back });
  assert.equal(backButton(), null, `${kind}: Back must restore the regular card`);
  clickSide({ act: back });
  assert.equal(backButton(), null, `${kind}: repeated Back must not reopen the summary`);
  assert.deepEqual(mod.exports.selected(), selected, `${kind}: Back must retain selection`);
  assert.equal(mod.exports.state(), state, `${kind}: card navigation must not change the match`);
  // Reopening and closing by the title remains supported as well.
  clickSide({ act: title });
  assert.ok(backButton(), `${kind}: summary must reopen after Back`);
  clickSide({ act: title });
  assert.equal(backButton(), null, `${kind}: title must close its summary`);
  if (kind === 'foreign') {
    assert.deepEqual(mod.exports.selected().orders, [], 'inspected fleet must never enter orders');
    assert.doesNotMatch(sideEl.innerHTML, /data-act="(?:bombard|assault|retreat|instantrepair)"/);
  }
}
const battleScene = mod.exports.battleFixture();
assert.ok(getEl('battlewin').classList.contains('show'), 'province fallback must not swallow the battle badge');
assert.equal((getEl('battlewinbody').innerHTML.match(/data-battle-side=/g) ?? []).length, 2);
assert.ok(getEl('battlewinbody').innerHTML.includes('data-battle-retreat="' + battleScene.own + '"'));
assert.ok(!getEl('battlewinbody').innerHTML.includes('data-battle-retreat="' + battleScene.foe + '"'));
// Selection behind the modal is unrelated; retreat still uses its explicit participant.
for (const handle of (listeners.get(getEl('battlewin')) ?? {}).click ?? [])
  handle({ target: { classList: { contains: () => false }, closest: selector =>
    selector === '[data-battle-retreat]' ? { dataset: { battleRetreat: battleScene.own } } : null } });
// «Отступить» взводит прицел (аудит механик 2026-09-25): окно уступает карту, флот ещё в бою,
// и только тап по миру уводит его — с точкой отхода, а не на месте боя.
assert.ok(!getEl('battlewin').classList.contains('show'), 'retreat hands the map to the aim');
assert.equal(JSON.parse(mod.exports.state()).fleets[battleScene.own].battleId, 'ui-battle', 'no retreat before the point is picked');
const retreatTo = mod.exports.links(battleScene.loc)[0];
mod.exports.tapWorld(retreatTo);
const retreated = JSON.parse(mod.exports.state()).fleets[battleScene.own];
assert.equal(retreated.battleId, null, 'the picked point pulls the fleet out of battle');
assert.equal(retreated.movement?.destination ?? retreated.movement?.to, retreatTo, 'the fleet heads for the picked point');
battleScene.restore();
console.log('Battle badge and targeted retreat OK');
console.log('Card navigation OK — planet, own fleet and inspected foreign fleet');
// The world «i» card only informs (UIX-10.12): no tabs, no unit catalogs, no second list.
// Its one way into production is «Build», and it opens the production window.
mod.exports.selectCard('planet', mod.exports.cards().planet);
assert.ok(!sideEl.innerHTML.includes('data-act="tab"'), 'the world card has no tabs');
assert.ok(!sideEl.innerHTML.includes('data-act="openunits"'), 'the world card carries no unit catalog');
clickSide({ act: 'openbuild' });
assert.ok(getEl('constructor').classList.contains('show'), 'the entry opens the production window');
for (const handle of (listeners.get(getEl('constructor')) ?? {}).click ?? [])
  handle({ target: getEl('constructor') });
console.log('Unit production entry OK');
for (const fn2 of sideClicks)
  fn2({
    target: { closest: () => ({ disabled: false, dataset: { act: 'build', arg: 'refinery' } }) },
  });

// a few more frames after interaction
for (let i = 0; i < 20 && rafCbs.length; i++) {
  rafCbs.shift()(performance.now());
  frames++;
}

// Exercise the shipped map selector and launch path, including switching back.
// This catches stale geometry/capacity references that pure map tests cannot see.
// Карта выбирается сегментом (UIX-16.1): нажатие на кнопку с `data-map`.
const selectMap = (id) => {
  const chip = { getAttribute: (name) => (name === 'data-map' ? id : null) };
  for (const handle of (listeners.get(getEl('setupmaps')) ?? {}).click ?? [])
    handle({ target: { closest: (selector) => (selector === '[data-map]' ? chip : null) } });
};
await click('cwgo');
await click('hub-solo');
// FFA на 20 мест не рисует строку на каждое место: экран спрашивает, сколько ботов позвать.
selectMap('ffa-20');
assert.equal((getEl('setupmap').innerHTML.match(/data-cand=/g) ?? []).length, 20);
assert.ok(getEl('setupslots').innerHTML.includes('id="setup-bot-count"'));
assert.ok(!getEl('setupslots').innerHTML.includes('data-slot='));
const chooseRule = (id, value) => {
  for (const handle of listeners.get(getEl(id)).click)
    handle({ target: { closest: () => ({ getAttribute: () => value }) } });
};
chooseRule('setup-difficulty', 'ai-strong');
for (const handle of listeners.get(getEl('setupslots')).change)
  handle({ target: { id: 'setup-bot-count', value: '6' } });
assert.ok(getEl('setup-rule-ai-strong').classList.contains('on'));
chooseRule('setup-stock', '5');
selectMap('ffa-4');
const home = () => getEl('setupmap').innerHTML.match(/class="cand you" data-cand="([^"]+)"/)[1];
assert.ok(getEl('setup-rule-charted').classList.contains('on'));
const original = home();
await click('setup-random-home');
assert.notEqual(home(), original);
assert.equal((getEl('setupslots').innerHTML.match(/stog ai strong/g) ?? []).length, 3);
assert.ok(getEl('setup-rule-5').classList.contains('on'));
assert.ok(getEl('setupmaps').innerHTML.includes('data-map="ffa-4" aria-pressed="true"'));
assert.equal((getEl('setupmap').innerHTML.match(/data-cand=/g) ?? []).length, 4);
assert.equal((getEl('setupslots').innerHTML.match(/data-slot=/g) ?? []).length, 3);
// Играть можно только за ДОМА: Улей и легаси-`vanguard` лежат в каталоге фракций, но в
// выбор игрока не попадают (баг «можно играть за Улей», владелец 2026-09-23).
assert.ok(getEl('setupfactions').innerHTML.includes('data-fpick="azure"'));
assert.ok(!getEl('setupfactions').innerHTML.includes('data-fpick="swarm"'), 'the Swarm is not a playable house');
assert.ok(!getEl('setupfactions').innerHTML.includes('data-fpick="vanguard"'));
for (const handle of (listeners.get(getEl('setupgo')) ?? {}).click ?? []) await handle({});
assert.equal(getEl('setup').style.display, 'none');
const launched = mod.exports.solo().save;
assert.equal(launched.state.planets[home()].owner, 'p1');
assert.equal(new Map(launched.ai).get('p2'), 'strong');
for (let i = 0; i < 30 && rafCbs.length; i++) {
  await rafCbs.shift()(performance.now());
  frames++;
}
const beforeAuto = storage.get('void.solo.v1');
mod.exports.autoSaveSolo();
assert.notEqual(storage.get('void.solo.v1'), beforeAuto, 'autosave checkpoints live changes');
globalThis.document.visibilityState = 'hidden';
for (const handler of (listeners.get(globalThis.document) ?? {}).visibilitychange ?? []) handler();
assert.equal(mod.exports.solo().speed, 0, 'hiding the page pauses the normal game');
globalThis.document.visibilityState = 'visible';
// Menu exit persists the running world; Continue loads the same map on pause.
await click('tomenu');
const soloCheckpoint = storage.get('void.solo.v1');
assert.ok(soloCheckpoint);
assert.equal(getEl('hub-solo-continue').disabled, false);
// UIX-10.1: главная дверь называет партию — режим, карта и день.
assert.match(getEl('hub-continue-sub').textContent, / · FFA · 4 (игрока|players) · \S+ \d+$/);
await click('hub-solo-continue');
assert.deepEqual(JSON.parse(mod.exports.state()), JSON.parse(soloCheckpoint).payload.state);
assert.equal(mod.exports.solo().speed, 0);
await click('hub-solo');
selectMap('duel-1');
assert.equal((getEl('setupmap').innerHTML.match(/data-cand=/g) ?? []).length, 2);
for (const handle of (listeners.get(getEl('setupgo')) ?? {}).click ?? []) await handle({});
for (let i = 0; i < 10 && rafCbs.length; i++) {
  await rafCbs.shift()(performance.now());
  frames++;
}

assert.equal(getEl('solo-replace').style.display, 'flex');
const beforeReplace = storage.get('void.solo.v1');
mod.exports.soloBack();
assert.equal(getEl('solo-replace').style.display, 'none');
assert.equal(storage.get('void.solo.v1'), beforeReplace, 'Back cancels replacement');
chooseRule('setup-chart', 'explore');
assert.ok(getEl('setup').classList.contains('random-spawn'));
await click('setupgo');
await click('solo-replace-confirm');
const chart = JSON.parse(mod.exports.state());
assert.equal(chart.match.darkFog, true);
const complete = mod.exports.solo().save.state;
assert.ok(Object.keys(chart.planets).length < Object.keys(complete.planets).length);
const visited = mod.exports.exploreNext();
assert.ok(JSON.parse(mod.exports.state()).surveyed.p1[visited].visited);
await click('tomenu');
await click('hub-solo-continue');
const resumed = JSON.parse(mod.exports.state());
assert.ok(resumed.surveyed.p1[visited].visited);
assert.ok(resumed.planets[visited].chartCell);
assert.equal(Object.keys(mod.exports.solo().save.state.planets).length, Object.keys(complete.planets).length);
assert.ok(Object.keys(resumed.planets).length < Object.keys(complete.planets).length);
assert.equal(JSON.parse(storage.get('void.solo.v1')).payload.state.mapId, 'duel-1');
// The authored team map is a normal saved skirmish too. Exercise its real start and
// Continue callback, including restoration of the immutable-side rules in protoKernel.
await click('tomenu');
await click('hub-solo');
selectMap('team-2v2');
await click('setupgo');
await click('solo-replace-confirm');
assert.equal(JSON.parse(mod.exports.state()).mapId, 'team-2v2');
assert.equal(mod.exports.solo().mode, 'capital_2v2');
for (let i = 0; i < 30 && rafCbs.length; i++) {
  await rafCbs.shift()(performance.now());
  frames++;
}
await click('tomenu');
const teamCheckpoint = storage.get('void.solo.v1');
assert.ok(teamCheckpoint);
assert.equal(getEl('hub-solo-continue').disabled, false, 'team save is offered as resumable');
for (const [checkpoint, extra] of [[soloCheckpoint, []], ['{broken', []], [soloCheckpoint, ['--player']],
  [teamCheckpoint, []], [teamCheckpoint, ['--player']]]) {
  const child = spawnSync(process.execPath, ['game-client/uitest.mjs', '--solo-boot-check', ...extra], {
    input: checkpoint, encoding: 'utf8', timeout: 120000,
  });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  process.stdout.write(child.stdout);
}
await click('tomenu');
const beforeTutorial = storage.get('void.solo.v1');
mod.exports.tutorial();
mod.exports.saveSolo();
assert.equal(storage.get('void.solo.v1'), beforeTutorial, 'training does not overwrite the normal game');

  for (const [run, args] of [
    [JSON.stringify({ v: 1, mode: 'pve_waves' }), []],
    ['{broken', []],
  ]) {
    const reboot = spawnSync(process.execPath, ['game-client/uitest.mjs', '--boot-check', ...args], {
      // Galactic War must leave old local campaign slots untouched.
      input: JSON.stringify({ run, progress: '{}' }),
      encoding: 'utf8', timeout: 120_000,
    });
    assert.equal(reboot.status, 0, reboot.stderr || reboot.error?.message);
    console.log(reboot.stdout.trim());
  }
assert.equal(frameErrors.length, 0, 'the render loop must not silently recover from a broken frame');
console.error = printError;
console.log(
  `UI OK — ran ${frames} frames + clicks with no throw. clock="${getEl('clock').textContent}"`,
);
console.log(`purse="${getEl('purse').textContent}"`);
console.log(`log has ${(getEl('log').innerHTML.match(/<div>/g) || []).length} lines`);
