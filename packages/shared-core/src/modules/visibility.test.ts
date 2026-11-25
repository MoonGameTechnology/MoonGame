import { describe, expect, it } from 'vitest';
import { parseGameData, type GameData } from '../data/schemas';
import { createKernel } from '../kernel/kernel';
import { createInitialState, type GameState, type Planet, type Player } from '../state/gameState';
import { visibleState } from '../state/visibility';
import type { Context } from '../action/types';
import { movementModule } from './movement';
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
