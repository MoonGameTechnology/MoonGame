import { describe, expect, it } from 'vitest';
import { parseGameData, type GameData } from '../data/schemas';
import { createKernel } from '../kernel/kernel';
import { createInitialState, type GameState, type Planet, type Player } from '../state/gameState';
import { provinceSight } from '../state/provinceSight';
import { shareRoadNetwork } from '../state/roads';
import { fleetPositionAt } from '../state/fleetPosition';
import { pinChartCells } from '../state/exploration';
import { fleetRadarReach, visibleState } from '../state/visibility';
import type { Context } from '../action/types';
import { movementModule } from './movement';
import { diplomaticOwner } from '../state/knownOwner';
import { visibilityModule } from './visibility';

const HOUR = 3_600_000;
const data: GameData = parseGameData({
  version: '0.1.0',
  resources: ['metal'],
  units: { cruiser: { faction: 'x', stats: { attack: 4, defense: 4, speed: 6, hp: 20 } } },
  factions: { crimson: { name: 'Crimson Hegemony', passives: {} } },
  buildings: {},
  events: {},
});
const ctx = (now: number): Context => ({ now, data, config: { timeScale: 1 } });

function player(id: string): Player {
  return { id, name: id, faction: 'x', status: 'active', resources: {} };
}
function planet(id: string, owner: string | null, links: string[], extra: Partial<Planet> = {}): Planet {
  return { id, owner, position: { x: 0, y: 0 }, links, resources: {}, buildings: [], garrison: [], traits: [], ...extra };
}

/** A(p1) · B(p2, garrisoned, 100 away — inside A's sight circle) · C(p2, far, never
 *  seen). Зрение — круги (решение владельца 2026-09-24): линии на него не влияют. */
function baseState(): GameState {
  return {
    ...createInitialState({ seed: 'fog', version: { data: '0.1.0', manifest: '1' } }),
    players: { p1: player('p1'), p2: player('p2') },
    planets: {
      A: planet('A', 'p1', ['B']),
      B: planet('B', 'p2', ['A'], { garrison: [{ unit: 'cruiser', count: 3 }], planetType: 'terran', position: { x: 100, y: 0 } }),
      C: planet('C', 'p2', [], { garrison: [{ unit: 'cruiser', count: 9 }], position: { x: 1000, y: 0 } }),
    },
  };
}

describe('visibilityModule (fog-of-war memory, variant B)', () => {
  it('saves the destruction marker on identified worlds only', () => {
    const s = baseState();
    for (const id of ['B', 'C']) Object.assign(s.planets[id]!, { kind: 'dead_world', annihilated: true, owner: null });
    const result = createKernel([visibilityModule]).advanceTo(s, ctx(10));
    if (!result.ok) throw new Error(result.code);
    const memory = result.state.fog?.p1;
    expect(memory?.B?.annihilated).toBe(true);
    expect(memory?.C).toBeUndefined();
  });

  it('remembers the political owner at first border contact, before the fleet enters or identifies the world', () => {
    const kernel = createKernel([visibilityModule]);
    const step = (s: GameState, t: number) => {
      const result = kernel.advanceTo(s, ctx(t));
      if (!result.ok) throw new Error(result.code);
      return result.state;
    };
    let s = baseState();
    s.sight = { world: 0, fleet: 20, radarScale: 1 };
    s.planets.B!.position.x = 200;
    s.players.p3 = { ...player('p3'), npc: 'pirate' };
    s.fleets.scout = { id: 'scout', owner: 'p1', location: null, movement: null,
      edge: { from: 'A', to: 'B', t: 0.399 }, units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    s = step(s, 10);
    expect(s.provinceOwners?.p1).not.toHaveProperty('B');
    s.fleets.scout!.edge!.t = 0.4; // x=80; near border at 100, centre at 200
    s = step(s, 20);
    expect(visibleState(s, 'p1', data).provinceOwners).toEqual({ p1: { A: 'p1', B: 'p2' } });
    expect(visibleState(s, 'p1', data).planets.B).toMatchObject({ owner: null, garrison: [], buildings: [] });
    expect(s.fog?.p1?.B).toBeUndefined();
    expect(s.surveyed?.p1?.B).toBeUndefined();
    expect(visibleState(s, 'p3', data).provinceOwners).toBeUndefined();
    s.fleets.scout!.edge!.t = 0;
    s.planets.B!.owner = 'p3';
    s = step(JSON.parse(JSON.stringify(s)), 30);
    expect(s.provinceOwners?.p1?.B).toBe('p2');
    s.fleets.scout!.edge!.t = 0.51; // inside, centre still out of sight
    s = step(s, 40);
    expect(s.provinceOwners?.p1?.B).toBe('p3');
    s.planets.B!.owner = null;
    s = step(s, 50);
    expect(s.provinceOwners?.p1?.B).toBeNull();
    // After withdrawal a newer identification of the centre also corrects the chart.
    s.fleets.scout!.edge!.t = 0;
    s.planets.B!.owner = 'p2';
    s.sight!.world = 205;
    s = step(s, 60);
    expect(s.provinceOwners?.p1?.B).toBe('p2');
  });

  it('separates optics from radar, mines and missiles and uses an actual polygon corner', () => {
    const radarData = parseGameData({ ...data, units: {
      cruiser: { ...data.units.cruiser, radarRange: 300 },
      mine: { ...data.units.cruiser, traits: ['mine'] }, rocket: { ...data.units.cruiser, traits: ['missile'] },
    }, modules: { optics: { name: 'Optics', slot: 'utility', tag: 'horizontal', effects: { stats: { sightRange: 10 } } } } });
    const s = baseState();
    s.planets = {};
    for (const [id, x, y] of [['A', 0, 0], ['B', 200, 0], ['C', 0, 200], ['D', 200, 200]] as const)
      s.planets[id] = planet(id, 'p2', [], { position: { x, y } });
    s.fleets.f = { id: 'f', owner: 'p1', location: null, movement: null, edge: { from: 'A', to: 'D', t: 0.42 },
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const observe = () => provinceSight(s, radarData, 20, new Set(['p1'])).get('p1');
    expect(observe()).toEqual({ A: 'p2', B: 'p2', C: 'p2' }); // (84,84) to the corner (100,100) is >20
    s.fleets.f.units[0]!.modules = ['optics'];
    expect(observe()?.D).toBe('p2');
    s.planets.berth = planet('berth', 'p2', [], { position: { x: 85, y: 85 }, stationHost: 'A' });
    expect(observe()).not.toHaveProperty('berth');
    for (const unit of ['mine', 'rocket']) {
      s.fleets.f.units = [{ unit, count: 1 }];
      expect(observe()).toBeUndefined();
    }
  });

  it.each([false, true])('records a fly-by between ticks on a split advance (darkFog=%s)', (darkFog) => {
    const kernel = createKernel([visibilityModule]);
    const s = baseState();
    s.match.darkFog = darkFog;
    s.sight = { world: 0, fleet: 40, radarScale: 1 };
    s.planets.B!.kind = 'nebula';
    s.planets.A!.position = { x: 0, y: 0 };
    s.planets.B!.position = { x: 150, y: 60 };
    s.planets.C!.position = { x: 300, y: 0 };
    s.fleets.scout = { id: 'scout', owner: 'p1', location: null,
      movement: { from: 'A', to: 'C', departedAt: 0, arrivesAt: 100 },
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const step = (world: GameState, t: number) => {
      const advanced = kernel.advanceTo(world, ctx(t));
      if (!advanced.ok) throw new Error(advanced.code);
      return advanced.state;
    };
    const whole = step(s, 100), split = step(step(s, 50), 100);
    expect(whole.provinceOwners?.p1?.B).toBe('p2');
    expect(whole.fog?.p1?.B).toBeUndefined();
    expect(whole.provinceOwners).toEqual(split.provinceOwners);
    expect(whole.surveyed?.p1?.B).toEqual(darkFog ? { borderKind: 'nebula' } : undefined);
    expect(whole.surveyed?.p1?.B).toEqual(split.surveyed?.p1?.B);
  });

  it('reveals a rival faction to its observer and remembers it after sight is lost and the match reloads', () => {
    const kernel = createKernel([visibilityModule]);
    const s = baseState();
    s.players.p2!.name = 'Crimson Hegemony II';
    s.players.p2!.faction = 'crimson';
    s.players.p3 = player('p3');
    s.planets.B!.owner = null;
    const hidden = visibleState(s, 'p1', data);
    expect(hidden.players.p2).toMatchObject({ name: 'p2', faction: '' });
    s.planets.B!.owner = 'p2';
    const step = kernel.advanceTo(s, ctx(100));
    if (!step.ok) throw new Error(step.code);
    const learned = step.state;
    expect(learned.players.p1!.knownFactions).toEqual({ p2: 'crimson' });
    learned.planets.B!.owner = null;
    const restored: GameState = JSON.parse(JSON.stringify(learned));
    expect(visibleState(restored, 'p1', data).players.p2!.faction).toBe('crimson');
    expect(visibleState(restored, 'p3', data).players.p2!.faction).toBe('');
    expect(visibleState(restored, 'p3', data).players.p1!.knownFactions).toBeUndefined();
  });
  it('snapshots identified worlds into per-player memory', () => {
    const kernel = createKernel([visibilityModule]);
    const r = kernel.advanceTo(baseState(), ctx(HOUR));
    if (!r.ok) throw new Error(r.code);

    const memP1 = r.state.fog?.p1 ?? {};
    expect(Object.keys(memP1).sort()).toEqual(['A', 'B']); // A owned, B inside its sight circle
    expect(memP1.B?.owner).toBe('p2');
    expect(memP1.B?.garrison).toEqual([{ unit: 'cruiser', count: 3 }]);
    expect(memP1.C).toBeUndefined(); // never identified (far outside every circle)
  });

  it('tells the previous owner who took its last world without revealing subsequent captures', () => {
    const kernel = createKernel([visibilityModule, { id: 'take', version: '1', setup(api) {
      api.onAction('test.take', (a, h) => {
        const world = h.state.planets.A!;
        const from = world.owner;
        world.owner = a.playerId;
        world.garrison = [{ unit: 'cruiser', count: 40 }];
        h.emit('planet.captured', { planetId: 'A', from, owner: a.playerId });
      });
    } }]);
    const initial = baseState();
    initial.players.p3 = player('p3');
    const before = kernel.advanceTo(initial, ctx(1));
    if (!before.ok) throw new Error(before.code);
    let s = before.state;
    for (const [t, captor] of [[2, 'p2'], [3, 'p3']] as const) {
      const r = kernel.applyAction(s, { type: 'test.take', id: captor, playerId: captor, issuedAt: t, payload: {} }, ctx(t));
      if (!r.ok) throw new Error(r.code);
      s = r.state;
      const view = visibleState(s, 'p1', data);
      expect(view.provinceOwners?.p1?.A).toBe('p2');
      expect(view.planets.A).toMatchObject({ owner: 'p2', garrison: [] });
      if (t === 2) expect(visibleState(s, 'p3', data).provinceOwners?.p3?.A).toBeUndefined();
    }
  });

  it('feeds visibleState a greyed last-known world once sight lifts', () => {
    const kernel = createKernel([visibilityModule]);
    const seen = kernel.advanceTo(baseState(), ctx(HOUR));
    if (!seen.ok) throw new Error(seen.code);

    // p1 loses the world that gave sight of B (A becomes neutral) but keeps memory.
    const lost: GameState = { ...seen.state, planets: { ...seen.state.planets, A: { ...seen.state.planets.A!, owner: null } } };
    const view = visibleState(lost, 'p1', data);

    expect(view.remembered).toContain('B');
    expect(view.planets.B?.owner).toBe('p2'); // shown from memory, not stripped
    expect(view.planets.B?.garrison).toEqual([{ unit: 'cruiser', count: 3 }]);
    expect(view.fog).toBeUndefined(); // raw memory never shipped
  });

  it('degrades gracefully — no module ⇒ no memory, unseen worlds read unknown', () => {
    const view = visibleState(baseState(), 'p1', data); // no fog populated
    expect(view.remembered).toEqual([]);
    expect(view.planets.C?.owner).toBeNull(); // unseen, no memory → stripped
  });
});

describe('радиусы зрения режима (решение владельца 2026-09-24)', () => {
  const sight = { world: 330, fleet: 90, radarScale: 2.5 };
  const mdata: GameData = parseGameData({
    version: '0.1.0',
    resources: ['metal'],
    units: { cruiser: { faction: 'x', stats: { attack: 4, defense: 4, speed: 6, hp: 20 } } },
    factions: { crimson: { name: 'Crimson Hegemony', passives: {} } },
    buildings: {},
    events: {},
    modes: { run: { name: 'Run', sight }, plain: { name: 'Plain' } },
  });
  const at = (modeId: string, now: number): Context => ({ now, data: mdata, config: { timeScale: 1, modeId } });

  it('режим со своими числами закрепляет их в матче на первом шаге часов', () => {
    const kernel = createKernel([visibilityModule]);
    const r = kernel.advanceTo(baseState(), at('run', HOUR));
    if (!r.ok) throw new Error(r.code);
    expect(r.state.sight).toEqual(sight);
    // Закреплённые числа не переписываются: идущий матч живёт со своими.
    const pinned = { ...r.state, sight: { world: 1, fleet: 1, radarScale: 1 } };
    const again = kernel.advanceTo(pinned, at('run', 2 * HOUR));
    if (!again.ok) throw new Error(again.code);
    expect(again.state.sight).toEqual({ world: 1, fleet: 1, radarScale: 1 });
  });

  it('таблица по видам провинции закрепляется копией, а не ссылкой на данные', () => {
    const byKind = { planet: 100, void_station: 100 };
    const kdata: GameData = parseGameData({
      version: '0.1.0',
      resources: ['metal'],
      units: { cruiser: { faction: 'x', stats: { attack: 4, defense: 4, speed: 6, hp: 20 } } },
      factions: { crimson: { name: 'Crimson Hegemony', passives: {} } },
      buildings: {},
      events: {},
      modes: { run: { name: 'Run', sight: { world: 0, byKind, fleet: 90, radarScale: 2.5 } } },
    });
    const kernel = createKernel([visibilityModule]);
    const ctx: Context = { now: HOUR, data: kdata, config: { timeScale: 1, modeId: 'run' } };
    const r = kernel.advanceTo(baseState(), ctx);
    if (!r.ok) throw new Error(r.code);
    expect(r.state.sight).toEqual({ world: 0, byKind, fleet: 90, radarScale: 2.5 });
    expect(r.state.sight?.byKind).not.toBe(kdata.modes.run!.sight!.byKind);
  });

  it('режим без раздела — поля нет, действуют общие числа ядра', () => {
    const kernel = createKernel([visibilityModule]);
    const r = kernel.advanceTo(baseState(), at('plain', HOUR));
    if (!r.ok) throw new Error(r.code);
    expect(r.state.sight).toBeUndefined();
  });
});

describe('fleet scouting (A3) — a traveling fleet commits passed nodes to memory', () => {
  const sdata: GameData = parseGameData({
    version: '0.1.0',
    resources: ['metal'],
    units: { scout: { faction: 'x', stats: { attack: 1, defense: 1, speed: 10, hp: 8 } } },
    factions: { crimson: { name: 'Crimson Hegemony', passives: {} } },
    buildings: {},
    events: {},
  });

  it('remembers every node the journey touched, not just the destination', () => {
    // p1 owns NO worlds — sight comes from the moving fleet alone. A(0)–B(100)–C(200),
    // scout speed 10 → 10h per leg, so the fleet stands on B at hour 10.
    const state: GameState = {
      ...createInitialState({ seed: 'scout', version: { data: '0.1.0', manifest: '1' } }),
      players: { p1: player('p1'), p2: player('p2') },
      planets: {
        A: planet('A', null, ['B'], { position: { x: 0, y: 0 } }),
        B: planet('B', 'p2', ['A', 'C'], { position: { x: 100, y: 0 }, garrison: [{ unit: 'scout', count: 2 }] }),
        C: planet('C', null, ['B'], { position: { x: 200, y: 0 } }),
      },
      fleets: {
        probe: { id: 'probe', owner: 'p1', location: 'A', movement: null, units: [{ unit: 'scout', count: 1 }], traits: [] },
      },
    };
    const kernel = createKernel([movementModule, visibilityModule]);
    const sctx = (now: number): Context => ({ now, data: sdata, config: { timeScale: 1 } });

    const move = kernel.applyAction(
      state,
      { id: 's:p1:1', type: 'fleet.move', playerId: 'p1', payload: { fleetId: 'probe', to: 'C' }, issuedAt: 0 },
      sctx(0),
    );
    if (!move.ok) throw new Error(move.code);
    const done = kernel.advanceTo(move.state, sctx(20 * HOUR));
    if (!done.ok) throw new Error(done.code);

    expect(done.state.fleets.probe?.location).toBe('C');
    // The waypoint B was identified in passing and lives on in memory — with the
    // garrison as it stood when the probe flew through.
    expect(Object.keys(done.state.fog?.p1 ?? {}).sort()).toEqual(['A', 'B', 'C']);
    expect(done.state.fog?.p1?.B?.garrison).toEqual([{ unit: 'scout', count: 2 }]);
    // ...and the projection now shows B as a greyed last-known world.
    const view = visibleState(done.state, 'p1', sdata);
    expect(view.remembered).toContain('B');
  });
  // PE-2.2: memory is the world as it stood when sight of it was LOST — not as it stood at
  // whatever instant the span that lost it happened to end. The probe sees B (circle 40)
  // from hour 6 to hour 14; one long jump and ten-minute steps remember the same moment.
  it('a world flown past is remembered as of the instant sight of it was lost, however time is cut', () => {
    const state: GameState = {
      ...createInitialState({ seed: 'scout', version: { data: '0.1.0', manifest: '1' } }),
      players: { p1: player('p1'), p2: player('p2') },
      planets: {
        A: planet('A', null, ['B'], { position: { x: 0, y: 0 } }),
        B: planet('B', 'p2', ['A', 'C'], { position: { x: 100, y: 0 }, garrison: [{ unit: 'scout', count: 2 }] }),
        C: planet('C', null, ['B'], { position: { x: 200, y: 0 } }),
      },
      fleets: {
        probe: { id: 'probe', owner: 'p1', location: 'A', movement: null, units: [{ unit: 'scout', count: 1 }], traits: [] },
      },
    };
    const kernel = createKernel([movementModule, visibilityModule]);
    const sctx = (now: number): Context => ({ now, data: sdata, config: { timeScale: 1 } });
    const move = kernel.applyAction(
      state,
      { id: 's:p1:1', type: 'fleet.move', playerId: 'p1', payload: { fleetId: 'probe', to: 'C' }, issuedAt: 0 },
      sctx(0),
    );
    if (!move.ok) throw new Error(move.code);
    const advance = (s: GameState, t: number): GameState => {
      const r = kernel.advanceTo(s, sctx(t));
      if (!r.ok) throw new Error(r.code);
      return r.state;
    };
    const long = advance(move.state, 20 * HOUR);
    let steps = move.state;
    for (let t = 600_000; t <= 20 * HOUR; t += 600_000) steps = advance(steps, t);
    expect(Math.abs((long.fog?.p1?.B?.at ?? 0) - 14 * HOUR)).toBeLessThanOrEqual(1);
    expect(long.fog?.p1?.B).toEqual(steps.fog?.p1?.B);
  });
});

describe('обследование: тип провинции раскрывается на границе (владелец 2026-10-23)', () => {
  const sdata: GameData = parseGameData({
    version: '0.1.0',
    resources: ['metal'],
    units: { scout: { faction: 'x', stats: { attack: 1, defense: 1, speed: 10, hp: 8 } } },
    factions: { crimson: { name: 'Crimson Hegemony', passives: {} } },
    buildings: {},
    events: {},
  });
  const sctx = (now: number): Context => ({ now, data: sdata, config: { timeScale: 1 } });
  const kernel = createKernel([movementModule, visibilityModule]);

  /** p1 owns no worlds: the scout alone looks, and its own circle reaches no further than
   *  40. A(0)–B(400), speed 10: the border is crossed at hour 20, B's centre reached at 40. */
  function flying(): GameState {
    const state: GameState = {
      ...createInitialState({ seed: 'survey', version: { data: '0.1.0', manifest: '1' } }),
      players: { p1: player('p1'), p2: player('p2') },
      planets: {
        A: planet('A', null, ['B'], { position: { x: 0, y: 0 } }),
        B: planet('B', 'p2', ['A'], {
          position: { x: 400, y: 0 },
          kind: 'graveyard',
          terrain: 'debris_field',
          garrison: [{ unit: 'scout', count: 2 }],
        }),
      },
      fleets: {
        probe: { id: 'probe', owner: 'p1', location: 'A', movement: null, units: [{ unit: 'scout', count: 1 }], traits: [] },
      },
    };
    const move = kernel.applyAction(
      state,
      { id: 's:p1:1', type: 'fleet.move', playerId: 'p1', payload: { fleetId: 'probe', to: 'B' }, issuedAt: 0 },
      sctx(0),
    );
    if (!move.ok) throw new Error(move.code);
    return move.state;
  }
  const at = (state: GameState, hours: number): GameState => {
    const r = kernel.advanceTo(state, sctx(hours * HOUR));
    if (!r.ok) throw new Error(r.code);
    return r.state;
  };

  it('корабль за границей узнаёт тип провинции, но не хозяина и не гарнизон', () => {
    const before = at(flying(), 15);
    expect(before.surveyed?.p1?.B).toBeUndefined(); // ещё по эту сторону границы

    const across = at(before, 25); // за границей, но до центра B ещё 150 — круг его не достаёт
    // Датировано мигом пересечения границы (час 20), а не концом отрезка, в котором его
    // заметили: один длинный шаг и частые шаги пишут одно и то же.
    expect(across.surveyed?.p1?.B).toEqual({ kind: 'graveyard', terrain: 'debris_field', at: 20 * HOUR });
    expect(across.fog?.p1?.B).toBeUndefined(); // это не скан

    const view = visibleState(across, 'p1', sdata);
    expect(view.planets.B?.kind).toBe('graveyard');
    expect(view.planets.B?.terrain).toBe('debris_field');
    expect(view.planets.B?.owner).toBeNull();
    expect(view.planets.B?.garrison).toEqual([]);
    expect(view.remembered).not.toContain('B');
  });

  it('пока тип прежний, запись не переписывается каждым шагом', () => {
    const across = at(at(flying(), 25), 30);
    expect(across.surveyed?.p1?.B?.at).toBe(20 * HOUR);
  });

  it('флот, стоящий в провинции с начала отрезка, датирует её началом отрезка, а не концом', () => {
    const resting = (): GameState => {
      const s = flying();
      s.fleets.probe = { ...s.fleets.probe!, location: 'B', movement: null };
      return s;
    };
    let steps = resting();
    for (let h = 1; h <= 4; h++) steps = at(steps, h / 2);
    expect(at(resting(), 2).surveyed?.p1?.B?.at).toBe(0);
    expect(steps.surveyed?.p1?.B).toEqual(at(resting(), 2).surveyed?.p1?.B);
  });

  it('пересечение границы датируется одинаково при любой нарезке времени', () => {
    let steps = flying();
    for (let h = 1; h <= 25; h++) steps = at(steps, h);
    expect(steps.surveyed?.p1?.B).toEqual(at(flying(), 25).surveyed?.p1?.B);
  });

  it('чужое обследование зрителю не уходит, а необследованная провинция типа не выдаёт', () => {
    const state: GameState = {
      ...baseState(),
      surveyed: { p2: { C: { kind: 'nebula', at: 1 } } },
      planets: { ...baseState().planets, C: { ...baseState().planets.C!, kind: 'nebula' } },
    };
    const view = visibleState(state, 'p1', data);
    expect(view.surveyed).toBeUndefined();
    expect(view.planets.C?.kind).toBeUndefined();
    expect(visibleState(state, 'p2', data).surveyed).toEqual({ p2: { C: { kind: 'nebula', at: 1 } } });
  });
});

describe('optional charted space', () => {
  it('distinguishes touching the border, seeing the centre, and reaching the node', () => {
    const s = baseState();
    s.match.darkFog = true;
    s.sight = { world: 0, fleet: 20, radarScale: 1 };
    Object.assign(s.planets.B!, { kind: 'planet', terrain: 'dust_lane', links: ['A', 'C'] });
    s.planets.C!.links = ['B'];
    s.planets.C!.position.y = 200;
    pinChartCells(s);
    s.fleets.f = { id: 'f', owner: 'p1', movement: null, location: null, edge: { from: 'A', to: 'B', t: .299 },
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const kernel = createKernel([visibilityModule]);
    const step = (world: GameState, t: number) => {
      const next = kernel.advanceTo(world, ctx(t));
      if (!next.ok) throw new Error(next.code);
      return next.state;
    };
    const outside = step(s, 1);
    expect(outside.surveyed?.p1?.B).toBeUndefined();
    // The cruiser is at x=30. Only the rim of its sight touches the boundary at x=50.
    outside.fleets.f!.edge!.t = .3;
    const touching = step(outside, 2);
    const border = visibleState(touching, 'p1', data);
    expect(diplomaticOwner(touching, 'p1', 'B')).toBe('p2');
    expect(diplomaticOwner(border, 'p1', 'B')).toBe('p2');
    expect(border.surveyed?.p1?.B).toEqual({ borderKind: 'planet' });
    expect(border.provinceOwners?.p1?.B).toBe('p2');
    expect(border.planets.B).toMatchObject({ owner: null, garrison: [], buildings: [], links: ['A'] });
    expect(border.planets.B?.kind).toBeUndefined();
    expect(border.planets.B?.planetType).toBeUndefined();
    expect(border.planets.B?.terrain).toBeUndefined();
    expect(border.planets.B?.chartCell).toBeUndefined();
    expect(border.planets.C).toBeUndefined();
    expect(border.signatures).toEqual([]);
    expect(touching.fog?.p1?.B).toBeUndefined();
    expect(visibleState(touching, 'p2', data).surveyed?.p1).toBeUndefined();
    const saved: GameState = JSON.parse(JSON.stringify(touching));
    saved.fleets.f!.edge!.t = 0;
    saved.planets.B!.owner = null;
    const gone = step(saved, 3);
    expect(gone.surveyed?.p1?.B).toEqual({ borderKind: 'planet' });
    expect(visibleState(gone, 'p1', data).provinceOwners?.p1?.B).toBe('p2');
    gone.fleets.f!.edge!.t = .51;
    const inside = step(gone, 4);
    expect(diplomaticOwner(inside, 'p1', 'B')).toBeNull();
    expect(inside.provinceOwners?.p1?.B).toBeNull();
    expect(inside.surveyed?.p1?.B).toEqual({ borderKind: 'planet' });
    inside.fleets.f!.edge!.t = .8;
    const seen = step(inside, 5);
    const close = visibleState(seen, 'p1', data);
    expect(close.planets.B?.planetType).toBe('terran');
    expect(close.planets.B?.garrison).toEqual(s.planets.B!.garrison);
    expect(close.planets.B?.links).toEqual(['A']);
    expect(close.planets.B?.chartCell).toBeUndefined();
    seen.fleets.f!.location = 'B';
    delete seen.fleets.f!.edge;
    const arrived = visibleState(step(seen, 6), 'p1', data);
    expect(arrived.planets.B?.links).toEqual(['A', 'C']);
    expect(arrived.planets.B?.chartCell).toBeDefined();
    expect(arrived.surveyed?.p1?.B?.visited).toBe(true);
  });

  it('keeps radar and optics independent and remembers an unconnected border', () => {
    const radar = parseGameData({ ...data, units: { cruiser: { ...data.units.cruiser, radarRange: 120 } },
      modules: { optics: { name: 'Optics', slot: 'utility', tag: 'horizontal', effects: { stats: { sightRange: 10 } } } } });
    const s = baseState();
    s.match.darkFog = true;
    s.sight = { world: 0, fleet: 20, radarScale: 1 };
    s.planets.B!.kind = 'planet';
    s.planets.C!.kind = 'crystal_field';
    s.planets.C!.position = { x: 0, y: 60 };
    s.fleets.f = { id: 'f', owner: 'p1', location: 'A', movement: null,
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const kernel = createKernel([visibilityModule]);
    const advance = (world: GameState, t: number, catalogue: GameData) => {
      const next = kernel.advanceTo(world, { ...ctx(t), data: catalogue });
      if (!next.ok) throw new Error(next.code);
      return next.state;
    };
    const remote = advance(s, 1, radar);
    expect(remote.surveyed?.p1?.B?.planetType).toBe('terran');
    expect(remote.provinceOwners?.p1?.B).toBeUndefined();
    expect(remote.fog?.p1?.B).toBeUndefined();
    const optics = { ...radar, units: data.units };
    s.fleets.f.units[0]!.modules = ['optics'];
    const edge = advance(s, 1, optics);
    const view = visibleState(edge, 'p1', optics);
    expect(view.surveyed?.p1?.C).toEqual({ borderKind: 'crystal_field' });
    expect(view.provinceOwners?.p1?.C).toBe('p2');
    expect(view.planets.C?.links).toEqual([]);
    expect(view.planets.C?.kind).toBeUndefined();
    expect(view.planets.C?.chartCell).toBeUndefined();
    expect(view.signatures).toEqual([]);
    const upgraded = advance(edge, 2, radar);
    expect(upgraded.surveyed?.p1?.C).toEqual({ kind: 'crystal_field', at: 2 });
    expect(advance(upgraded, 3, optics).surveyed?.p1?.C).toEqual(upgraded.surveyed?.p1?.C);
  });

  it('only arrival opens outgoing lanes, remembers them, and releases the whole map at end', () => {
    const s = baseState();
    s.match.darkFog = true;
    s.sight = { world: 0, fleet: 10, radarScale: 1 };
    s.planets.B!.links = ['A', 'C'];
    s.planets.C!.links = ['B'];
    s.mapGeography = { version: 1, seed: 'private', regions: [
      { id: 'alpha', sectors: ['A', 'B'], landmarks: [{ at: 'B', labelKey: 'data.shard-crown' }] },
    ] };
    s.planets.B!.roads = {
      crossings: { A: { x: 50, y: 0 }, C: { x: 550, y: 0 } },
      trails: [{ exits: ['A', 'C'], fork: { x: 125, y: 0 } }],
    };
    s.provinceOwners = { p1: { A: 'p1', C: 'p2' }, p2: { B: 'p2' } };
    shareRoadNetwork(s.planets);
    pinChartCells(s);
    const first = visibleState(s, 'p1', data);
    expect(first.planets.A?.chartCell?.poly.length).toBeGreaterThan(2);
    expect(first.planets.B?.chartCell).toBeUndefined();
    expect(first.planets.B?.links).toEqual(['A']);
    expect(Object.keys(first.planets.B!.roads!.crossings)).toEqual(['A']);
    expect(first.planets.B?.roads?.trails[0]?.exits).toEqual(['A']);
    expect(s.planets.B?.roads?.trails[0]?.exits).toEqual(['A', 'C']);
    expect(visibleState(s, 'p2', data).planets.B?.roads?.trails[0]?.exits).toEqual(['A', 'C']);
    expect(first.planets.C).toBeUndefined();
    expect(first.provinceOwners).toEqual({ p1: { A: 'p1' } });
    expect(Object.keys(first.surveyed!)).toEqual(['p1']);
    expect(s.provinceOwners.p1?.C).toBe('p2');
    expect(first.mapGeography?.seed).not.toBe('private');
    expect(first.mapGeography?.regions[0]?.landmarks).toEqual([]);
    s.fleets.scout = { id: 'scout', owner: 'p1', location: 'B', movement: null,
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const result = createKernel([visibilityModule]).advanceTo(s, ctx(10));
    if (!result.ok) throw new Error(result.code);
    const saved: GameState = JSON.parse(JSON.stringify(result.state));
    delete saved.fleets.scout;
    const next = visibleState(saved, 'p1', data);
    expect(next.planets.B?.links).toEqual(['A', 'C']);
    expect(next.mapGeography?.regions[0]?.landmarks).toHaveLength(1);
    expect(next.planets.C?.owner).toBeNull();
    s.match.status = 'ended';
    expect(visibleState(s, 'p1', data).planets.C?.owner).toBe('p2');
  });

  it('keeps a marked fleet on its curved road without opening any exits from it', () => {
    const s = baseState();
    s.match.darkFog = true;
    s.sight = { world: 0, fleet: 10, radarScale: 1 };
    s.time = 500;
    s.planets.B!.links = ['A', 'C', 'D'];
    s.planets.C!.links = ['B'];
    s.planets.C!.position.x = 300;
    s.planets.D = planet('D', 'p2', ['B'], { position: { x: 100, y: 200 } });
    const crossing = { x: 200, y: 40 };
    s.planets.B!.roads = {
      crossings: { A: { x: 50, y: 0 }, C: crossing, D: { x: 100, y: 100 } },
      trails: [{ exits: ['C', 'D'], fork: { x: 130, y: 30 } }, { exits: ['A'], fork: null }],
    };
    s.planets.C!.roads = { crossings: { B: crossing }, trails: [{ exits: ['B'], fork: null }] };
    shareRoadNetwork(s.planets);
    s.fleets.enemy = { id: 'enemy', owner: 'p2', location: null, traits: [],
      movement: { from: 'B', to: 'C', departedAt: 0, arrivesAt: 1000 },
      units: [{ unit: 'cruiser', count: 1, marks: [{ owner: 'p1', hero: 'pursuit', start: 0, end: 1, until: 600 }] }] };
    const view = visibleState(s, 'p1', data);
    expect(fleetPositionAt(view, view.fleets.enemy!, s.time)).toEqual(fleetPositionAt(s, s.fleets.enemy, s.time));
    expect(view.planets.B?.links).toEqual(['A']);
    expect(view.planets.C?.links).toEqual([]);
    expect(view.planets.D).toBeUndefined();
    expect(view.planets.B?.roads?.crossings.D).toBeUndefined();
    expect(view.planets.B?.roads?.trails[0]?.exits).toEqual(['C']);
    s.time = 600;
    const lost = visibleState(s, 'p1', data);
    expect(lost.planets.C).toBeUndefined();
    expect(lost.planets.B?.roads?.crossings.C).toBeUndefined();
  });

  it.each([
    { kind: 'blind_veil', y: 80, at: 440 },
    { kind: 'planet', y: 35, at: 407 },
  ])('retains a radar-only fly-by of $kind at the same tick offline and live', ({ kind, y, at }) => {
    const s = baseState();
    s.match.darkFog = true;
    s.sight = { world: 0, fleet: 10, radarScale: 1 };
    s.planets.B!.kind = kind;
    s.planets.B!.position = { x: 500, y };
    s.fleets.eye = { id: 'eye', owner: 'p1', location: null,
      movement: { from: 'A', to: 'C', departedAt: 0, arrivesAt: 1000 },
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const radar = { ...data, units: { ...data.units, cruiser: { ...data.units.cruiser!, radarRange: 100 } } };
    const kernel = createKernel([visibilityModule]);
    const step = (state: GameState, t: number) => {
      const result = kernel.advanceTo(state, { ...ctx(t), data: radar });
      if (!result.ok) throw new Error(result.code);
      return result.state;
    };
    const whole = step(s, 1000), split = step(step(s, 500), 1000);
    expect(whole.surveyed?.p1?.B).toEqual({ kind, planetType: 'terran', at });
    expect(whole.surveyed?.p1?.B).toEqual(split.surveyed?.p1?.B);
    expect(whole.fog?.p1?.B).toBeUndefined();
  });

  it('charts a body without a signal or its neighbours, and hides ships in the veil', () => {
    const s = baseState();
    s.match.darkFog = true;
    const radar = { ...data, units: { ...data.units, cruiser: { ...data.units.cruiser!, radarRange: 300 } } };
    s.sight = { world: 0, fleet: 20, radarScale: 1 };
    s.planets.B!.kind = 'planet';
    s.planets.B!.position.x = 275;
    s.planets.B!.links = ['A','C'];
    s.fleets.eye = { id: 'eye', owner: 'p1', location: 'A', movement: null,
      units: [{ unit: 'cruiser', count: 1 }], traits: [] };
    const view = () => visibleState(s, 'p1', radar);
    expect(view().planets.B).toMatchObject({ kind: 'planet', owner: null, links: ['A'], garrison: [] });
    expect(view().signatures).toEqual([]);
    s.planets.A!.kind = 'gravity_lens';
    expect(fleetRadarReach(s, s.fleets.eye, radar)).toBe(450);
    delete s.planets.A!.kind;
    expect(fleetRadarReach(s, s.fleets.eye, radar)).toBe(300);
    expect(view().planets.C).toBeUndefined();
    s.fleets.enemy = { ...s.fleets.eye, id: 'enemy', owner: 'p2', location: 'B' };
    s.planets.B!.position.x = 200;
    expect(view().signatures).toEqual([{ location: 'B', size: 'S' }]);
    s.planets.B!.kind = 'blind_veil';
    s.planets.B!.position.x = 70;
    expect(view().fleets.enemy).toBeUndefined();
    expect(view().signatures).toEqual([]);
    expect(view().planets.B?.kind).toBe('blind_veil');
    s.fleets.enemy.units = [{ unit: 'cruiser', count: 1, marks: [{ owner: 'p1', hero: 'pursuit', start: 0, end: 1, until: 500 }] }];
    expect(view().fleets.enemy).toBeDefined();
    s.time = 500;
    expect(view().fleets.enemy).toBeUndefined();
    s.planets.B!.position.x = 10;
    expect(view().fleets.enemy).toBeDefined();
  });
});

it('cannot cut through an unvisited node by guessing an endpoint', () => {
  const s = baseState();
  s.match.darkFog = true;
  s.planets.B!.links = ['A','C'];
  s.planets.C!.links = ['B'];
  s.fleets.probe = { id: 'probe', owner: 'p1', location: 'A', movement: null,
    units: [{ unit: 'cruiser', count: 1 }], traits: [] };
  const k = createKernel([movementModule, visibilityModule]);
  const order = (to: string) => k.applyAction(s,
    { id: 's:p1:1', type: 'fleet.move', playerId: 'p1', payload: { fleetId: 'probe', to }, issuedAt: 0 }, ctx(0));
  expect(order('C').ok).toBe(false);
  const sent = order('B');
  if (!sent.ok) throw new Error(sent.code);
  const end = sent.state.fleets.probe!.movement!.arrivesAt;
  const before = k.advanceTo(sent.state, ctx(end - 1));
  if (!before.ok) throw new Error(before.code);
  expect(visibleState(before.state, 'p1', data).planets.B?.links).toEqual(['A']);
  const arrival = k.advanceTo(before.state, ctx(end));
  if (!arrival.ok) throw new Error(arrival.code);
  expect(visibleState(arrival.state, 'p1', data).planets.B?.links).toEqual(['A', 'C']);
  expect(k.applyAction(arrival.state,
    { id: 's:p1:2', type: 'fleet.move', playerId: 'p1', payload: { fleetId: 'probe', to: 'C' }, issuedAt: end },
    ctx(end)).ok).toBe(true);
});

it('retains the last spy scan across expiry and reload without tracking hidden changes', () => {
  const s = baseState();
  s.match.darkFog = true;
  s.intel = { p1: [{ kind: 'planet', target: 'C', until: 50 }] };
  const k = createKernel([visibilityModule]);
  const r = k.advanceTo(s, ctx(30));
  if (!r.ok) throw Error(r.code);
  r.state.planets.C!.garrison[0]!.count = 57;
  const a = k.advanceTo(r.state, ctx(50));
  if (!a.ok) throw Error(a.code);
  const v = visibleState(JSON.parse(JSON.stringify(a.state)), 'p1', data);
  expect(v.remembered).toContain('C');
  expect(v.planets.C?.garrison[0]?.count).toBe(9);
});
