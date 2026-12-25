import { expect, it } from 'vitest';
import type { Action, GameState, Hero } from '../../packages/shared-core/src/index';
import { heroCardIds } from '../../packages/shared-core/src/util/heroCardSkills';
import { setStance } from '../../packages/shared-core/src/state/diplomacy';
import { initializeOrdinaryArsenal } from '../../packages/server/src/mainGameArsenal';
import { t } from '../../localization/runtime';
import { data } from './gameData';
import { newGame } from './matchSetup';
import { advance, ctx, kernel, order, type StepOut } from './protoKernel';
import { initHeroStaff } from './heroStaff';
import { replaceArsenalSkill } from './arsenalHeroes';
import { skillInfoHtml } from './arsenalSkills';
import { HOUR } from './time';

function act(state: GameState, type: string, payload: Action['payload']) {
  return order(
    state,
    { id: 'hero-check', playerId: 'p1', issuedAt: state.time, type, payload },
    state.time,
  );
}

function ok(step: StepOut) {
  expect(step.error).toBeUndefined();
  return step.state;
}

function mine(s: GameState, archetype = 'commander') {
  return Object.values(s.heroes!).find((h) => h.owner === 'p1' && h.archetype === archetype)!;
}

function cast(s: GameState, abilityId: string, target?: string, hero = mine(s)) {
  return act(s, 'hero.ability', { heroId: hero.id, abilityId, ...(target ? { target } : {}) });
}

function deploy(s: GameState, h: Hero, at: string, id: string) {
  Object.assign(h, { alive: true, location: at, fleetId: id });
  s.fleets[id] = {
    id,
    owner: 'p1',
    traits: [],
    location: at,
    movement: null,
    units: [{ unit: 'hero', count: 1, heroId: h.id, hp: 40 }],
  };
}

// A short controlled leg and a second target. Use the real ordinary seat, module list and clock.
function setup(skills: string[]) {
  const s = ok(
    act(initializeOrdinaryArsenal(newGame(), data), 'seat.claim', {
      heroStars: { commander: 4, scientist: 2, ravager: 3, vanguard: 2 },
      heroPresets: { commander: skills },
      skillRanks: Object.fromEntries(heroCardIds.map((id) => [id, 4])),
      pursuitRank: 4,
      innateSkillCards: true,
    }),
  );
  const h = mine(s);
  expect(h.equipped).toEqual(['rally_beacon', ...skills]);
  const a = h.home!;
  const home = s.planets[a]!;
  const b = home.links!.find((x) => data.sectorKinds[s.planets[x]!.kind!]?.traversable !== false)!;
  const c = Object.values(s.planets).find(
    (p) => p.kind === 'planet' && p.id !== a && !home.links!.includes(p.id),
  )!.id;
  for (const [id, delta] of [
    [b, 100],
    [c, 400],
  ] as const) {
    const world = Object.values(s.planets).find((planet) => planet.id === id)!;
    Object.assign(world, {
      kind: 'planet',
      planetType: home.planetType,
      owner: 'p2',
      position: { x: home.position.x + delta, y: home.position.y },
      garrison: [],
      buildings: [],
    });
  }
  s.fleets = {};
  s.battles = {};
  s.capital = { p1: a };
  deploy(s, h, a, 'f1');
  s.players.p1!.resources = {
    metal: 9999,
    credits: 9999,
    energy: 9999,
    food: 9999,
    microelectronics: 9999,
  };
  setStance(s, 'p1', 'p2', 'war');
  return { s, h, a, b, c };
}

it('blocks closed borders and starts combat on a hostile warp arrival', () => {
  const { s, b } = setup(['warp_jump']);
  s.fleets.foe = {
    id: 'foe',
    owner: 'p2',
    traits: [],
    location: b,
    movement: null,
    units: [{ unit: 'frigate', count: 2 }],
  };
  setStance(s, 'p1', 'p2', 'peace');
  expect(cast(s, 'warp_jump', b).error).toBe('E_NO_RIGHT_OF_WAY');
  setStance(s, 'p1', 'p2', 'war');
  const moved = ok(cast(s, 'warp_jump', b));
  expect(moved.fleets.f1!.battleId).toBeTruthy();
  expect(moved.fleets.f1!.battleId).toBe(moved.fleets.foe!.battleId);
});

it('cancels the refit once on a jump and ignores its stale completion', () => {
  const { s, h, b } = setup(['warp_jump']);
  s.planets[b]!.owner = null;
  const dock = ok(act(s, 'hero.equip', { heroId: h.id, abilityId: 'scan' }));
  const jump = cast(dock, 'warp_jump', b);
  expect(jump.events.filter((e) => e.type === 'hero.refit.cancelled')).toHaveLength(1);
  const end = ok(jump);
  expect(end.fleets.f1!.refit).toBeUndefined();
  expect(end.players.p1!.resources).toEqual(s.players.p1!.resources);
  expect(mine(ok(advance(end, 2 * HOUR))).equipped).toEqual(h.equipped);
});

it('warp ends the attack order and carries the escort without restarting the skill', () => {
  const { s, a, b } = setup(['pursuit', 'warp_jump']);
  s.planets[b]!.owner = 'p1';
  s.fleets.foe = {
    id: 'foe',
    owner: 'p2',
    traits: [],
    location: b,
    movement: null,
    units: [{ unit: 'frigate', count: 2 }],
  };
  s.fleets.f1!.units.push({ unit: 'frigate', count: 3 });
  const marked = ok(cast(s, 'pursuit', 'foe'));
  expect(marked.fleets.f1!.movement).toBeNull();
  const chase = ok(act(marked, 'fleet.move', { fleetId: 'f1', to: b, follow: 'foe', attackApproach: true }));
  expect(chase.fleets.f1!.follow?.target).toBe('foe');
  const back = ok(cast(chase, 'warp_jump', a));
  expect(back.fleets.f1!.follow).toBeUndefined();
  expect(mine(back).pursuit).toEqual(mine(marked).pursuit);
  expect(ok(advance(back, HOUR / 12)).fleets.f1).toMatchObject({ location: a, movement: null });
  expect(back.fleets.f1!.units[1]!.count).toBe(3);
});

it('a lost capital cannot accept a recall or a refit', () => {
  const { s, h, a, b } = setup(['recall']);
  delete s.capital!.p1;
  s.planets[a]!.owner = 'p2';
  expect(act(s, 'hero.equip', { heroId: h.id, abilityId: 'scan' }).error).toBe('E_NOT_AT_CAPITAL');
  s.fleets.f1!.location = b;
  expect(cast(s, 'recall').error).toBe('E_NO_CAPITAL');
  s.planets[a]!.owner = 'p1';
  expect(ok(cast(s, 'recall')).fleets.f1!.location).toBe(a);
});

it('annihilation only accepts hostile non-capital planets and locks every hero for 48 hours', () => {
  const { s, a, b, c } = setup(['annihilate']);
  const other = mine(s, 'ravager');
  deploy(s, other, a, 'f2');
  expect(cast(s, 'annihilate', a).error).toBe('E_NOT_DESTRUCTIBLE');
  s.capital!.p2 = b;
  expect(cast(s, 'annihilate', b).error).toBe('E_NOT_DESTRUCTIBLE');
  delete s.capital!.p2;
  for (const owner of ['p1', null]) {
    s.planets[b]!.owner = owner;
    expect(cast(s, 'annihilate', b).error).toBe('E_NOT_HOSTILE');
  }
  s.planets[b]!.owner = 'p2';
  s.planets[b]!.kind = 'asteroid';
  expect(cast(s, 'annihilate', b).error).toBe('E_NOT_DESTRUCTIBLE');
  s.planets[b]!.kind = 'planet';
  for (const stance of ['alliance', 'peace'] as const) {
    setStance(s, 'p1', 'p2', stance);
    expect(cast(s, 'annihilate', b).error).toBe('E_NOT_HOSTILE');
  }
  setStance(s, 'p1', 'p2', 'war');
  const hit = ok(cast(s, 'annihilate', b));
  expect(hit.planets[b]!.kind).toBe('dead_world');
  expect(mine(hit, 'ravager').cooldowns.annihilate).toBe(48 * HOUR);
  expect(cast(hit, 'annihilate', c, other).error).toBe('E_COOLDOWN');
  delete mine(hit, 'ravager').cooldowns.annihilate;
  expect(cast(hit, 'annihilate', c, other).error).toBe('E_COOLDOWN');
});

it('uses the parked ship for range, aura, and actual presence for salvage', () => {
  const { s, a, b, c } = setup(['scan', 'rally', 'corridor']);
  deploy(s, mine(s, 'scientist'), a, 'f2');
  for (const id of ['f1', 'f2'])
    Object.assign(s.fleets[id]!, { location: null, edge: { from: a, to: b, t: 0.8 } });
  const x = s.planets[a]!.position.x;
  s.planets[c]!.position.x = x + 450;
  expect(cast(s, 'scan', c).error).toBeUndefined();
  s.planets[c]!.position.x = x - 350;
  expect(cast(s, 'scan', c).error).toBe('E_OUT_OF_RANGE');
  expect(cast(s, 'corridor', b).error).toBe('E_FLEET_BUSY');
  const buff = ok(cast(s, 'rally'));
  const trace = (state: GameState, location: string, attackerFleet = 'f1') =>
    kernel
      .traceHooks(
        state,
        [
          {
            name: 'combat.damage.parallel',
            base: 0,
            args: { attacker: 'p1', attackerFleet, location },
          },
          { name: 'salvage.share', base: 0.05, args: { playerId: 'p1', location } },
        ],
        ctx(state.time, state),
      )!
      .map((t) => Number(t.value));
  expect(trace(buff, a, 'other')).toEqual([0, 0.05]);
  expect(trace(buff, a)[0]).toBeCloseTo(0.13);
  const damage = (state: GameState) => Number(kernel.traceHooks(state, [{
    name: 'combat.damage', base: 100,
    args: { attacker: 'p1', attackerFleet: 'f1', location: a },
  }], ctx(state.time, state))?.[0]?.value);
  const control = structuredClone(buff);
  mine(control).passives = [];
  expect(damage(buff)).toBeCloseTo(damage(control) * 1.11);
  expect(trace(buff, b)[0]).toBeCloseTo(0.13);
});

it('the private corridor survives unrelated arrivals and closes on actual traversal', () => {
  const { s, b, c } = setup(['corridor']);
  const linked = ok(cast(s, 'corridor', c));
  expect(linked.tempLanes![0]!.addedLink).toBe(true);
  function fly(to: string) {
    const flight = ok(act(linked, 'fleet.move', { fleetId: 'f1', to }));
    const at = flight.fleets.f1!.movement!.arrivesAt;
    expect(at).toBeLessThan(6 * HOUR);
    return ok(advance(flight, at));
  }
  expect(fly(b).tempLanes).toHaveLength(1);
  // Bring the target closer for a crossing which ends before the six-hour timeout.
  linked.planets[c]!.position.x -= 300;
  expect(fly(c).tempLanes).toHaveLength(0);
});

it('changing seats cancels pending cards, and a locked deployed hero cannot cast', () => {
  const { s, h, a, b } = setup(['scan']);
  const other = mine(s, 'ravager');
  deploy(s, other, a, 'f2');
  const dock = ok(act(s, 'hero.equip', { heroId: h.id, abilityId: 'warp_jump' }));
  const released = ok(act(dock, 'seat.kick', {}));
  const next = ok(
    act(released, 'seat.claim', {
      heroStars: { commander: 1, ravager: 0 },
      heroPresets: {},
      skillRanks: {},
      innateSkillCards: true,
    }),
  );
  const end = ok(advance(next, 2 * HOUR));
  expect(mine(end).equipped).toEqual(['rally_beacon']);
  expect(cast(end, 'warp_jump', b).error).toBeDefined();
  expect(cast(end, 'annihilate', b, other).error).toBe('E_HERO_LOCKED');
  expect(end.fleets.f2).toBeUndefined();
});

it('the scientist at two stars can use scan while a cleared open slot stays empty', () => {
  const preset = replaceArsenalSkill('commander', {}, 0, null);
  const s = ok(
    act(initializeOrdinaryArsenal(newGame(), data), 'seat.claim', {
      heroStars: { commander: 2, scientist: 2 },
      heroPresets: { commander: preset },
      skillRanks: {},
      innateSkillCards: true,
    }),
  );
  expect(mine(s).equipped).toEqual(['rally_beacon']);
  expect(mine(s, 'scientist').equipped).toEqual(['field_lab', 'scan']);
});

it('pending refit displays live buttons only and preserves damage on a skill change', () => {
  const { s, h } = setup(['scan']);
  const dock = ok(act(s, 'hero.equip', { heroId: h.id, abilityId: 'rally' }));
  const ui = initHeroStaff({
    state: () => dock,
    me: () => 'p1',
    order: () => {},
    note: () => {},
    armCast: () => {},
    armSpawn: () => {},
  });
  ui.focus(h.id);
  const html = ui.paneHtml();
  expect(html).toContain(t('hero.refit.pending-skill'));
  expect(html).not.toContain('data-hcast="' + h.id + '" data-ab="rally"');
  expect(html).toContain('data-hcast="' + h.id + '" data-ab="scan"');
  const end = ok(advance(dock, 2 * HOUR));
  expect(end.fleets.f1!.units[0]!.hp).toBe(ok(advance(s, 2 * HOUR)).fleets.f1!.units[0]!.hp);
  expect(cast(end, 'rally').error).toBeUndefined();
});

it('refreshes upgraded modules with the same id in legacy refits', () => {
  const { s, h } = setup(['scan']);
  h.modules = ['gun'];
  h.moduleSnapshot = { stars: { gun: 2 }, rarity: {} };
  const ship = s.fleets.f1!.units[0]!;
  ship.modules = ['gun'];
  ship.moduleStars = { gun: 1 };
  const dock = ok(act(s, 'hero.equip', { heroId: h.id, abilityId: 'rally' }));
  const end = ok(advance(dock, 2 * HOUR));
  expect(end.fleets.f1!.units[0]!.moduleStars).toEqual({ gun: 2 });
});

it('the collection distinguishes a native effect from a card and shows the next improvement', () => {
  const info = skillInfoHtml('rally_beacon', { commander: { stars: 1, skillRanks: {} } });
  expect(info).toContain(t('arsenal.skills.first-native'));
  expect(info).toContain('+8%');
  const raised = skillInfoHtml('rally_beacon', {
    commander: { stars: 1, skillRanks: { rally_beacon: 1 } },
  });
  expect(raised).toContain(t('arsenal.skills.next'));
  expect(raised).toContain('+9%');
});
