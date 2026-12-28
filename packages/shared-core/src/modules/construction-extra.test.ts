import { describe, it, expect } from 'vitest';
import { createKernel } from '../kernel/kernel';
import type { GameModule } from '../kernel/module';
import { constructionModule } from './construction';
import { hookedDamage } from '../util/combat';
import {
  createInitialState,
  type BuildingInstance,
  type Fleet,
  type GameState,
  type Planet,
  type Player,
} from '../state/gameState';
import { parseGameData, type GameData } from '../data/schemas';
import type { Action, AdvanceResult, ApplyResult, Context } from '../action/types';

const data: GameData = parseGameData({
  version: '0.1.0',
  resources: ['metal', 'credits'],
  units: {
    cruiser: {
      faction: 'x',
      stats: { attack: 5, defense: 5, speed: 5, hp: 40 },
      cost: { metal: 10 },
      buildTimeHours: 2,
    },
    drone: {
      faction: 'x',
      stats: { attack: 1, defense: 1, speed: 10, hp: 6 },
      cost: { metal: 3 },
      buildTimeHours: 0,
    },
  },
  factions: {},
  buildings: {
    mine: { name: 'Mine', cost: { metal: 50 }, buildTimeHours: 4, produces: { metal: 10 } },
    fort: {
      name: 'Fort',
      cost: { metal: 20, credits: 5 },
      buildTimeHours: 1,
      hp: 30,
      defenseBonus: 0.5,
      upgrades: [{ cost: { metal: 40 }, buildTimeHours: 2, hp: 60, defenseBonus: 0.8 }],
    },
    depot: {
      name: 'Depot',
      cost: { metal: 10 },
      buildTimeHours: 1,
      hp: 20,
      defenseBonus: 0,
    },
  },
  events: {},
});

const HOUR = 3_600_000;
function ctx(now: number, timeScale?: number): Context {
  return timeScale === undefined ? { now, data } : { now, data, config: { timeScale } };
}
function player(id: string, resources: Record<string, number> = {}): Player {
  return { id, name: id, faction: 'x', status: 'active', resources };
}
function planet(id: string, owner: string | null, buildings: BuildingInstance[] = []): Planet {
  return {
    id,
    owner,
    position: { x: 0, y: 0 },
    resources: {},
    buildings,
    garrison: [],
    traits: [],
  };
}
function fleet(
  id: string,
  owner: string,
  location: string,
  opts: { orbit?: 'near'; bombarding?: boolean } = {},
): Fleet {
  return {
    id,
    owner,
    location,
    movement: null,
    units: [{ unit: 'cruiser', count: 1 }],
    traits: [],
    orbit: opts.orbit,
    bombarding: opts.bombarding,
  };
}
function stateWith(opts: {
  players?: Player[];
  planets?: Planet[];
  fleets?: Fleet[];
}): GameState {
  const s = createInitialState({ seed: 'con2', version: { data: '0.1.0', manifest: '1' } });
  const players: Record<string, Player> = {};
  for (const x of opts.players ?? []) players[x.id] = x;
  const planets: Record<string, Planet> = {};
  for (const x of opts.planets ?? []) planets[x.id] = x;
  const fleets: Record<string, Fleet> = {};
  for (const x of opts.fleets ?? []) fleets[x.id] = x;
  return { ...s, players, planets, fleets };
}
function construct(building: string, planetId = 'A', playerId = 'p1'): Action {
  return {
    id: `s:${playerId}:1`,
    type: 'building.construct',
    playerId,
    payload: { planetId, building },
    issuedAt: 0,
  };
}
function buildUnit(unit: string, count?: number, planetId = 'A', playerId = 'p1'): Action {
  return {
    id: `s:${playerId}:1`,
    type: 'unit.build',
    playerId,
    payload: { planetId, unit, count },
    issuedAt: 0,
  };
}
function upgrade(building: string, planetId = 'A', playerId = 'p1'): Action {
  return {
    id: `s:${playerId}:1`,
    type: 'building.upgrade',
    playerId,
    payload: { planetId, building },
    issuedAt: 0,
  };
}
function okApply(r: ApplyResult) {
  if (!r.ok) throw new Error(`apply failed: ${r.code}`);
  return r;
}
function okAdvance(r: AdvanceResult) {
  if (!r.ok) throw new Error(`advance failed: ${r.code}`);
  return r;
}
function errCode(r: ApplyResult): string {
  if (r.ok) throw new Error('expected rejection, got ok');
  return r.code;
}

describe('construction module — bombardment blocks new orders', () => {
  it('rejects building.construct while the planet is bombarded', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1', { metal: 200 })],
      planets: [planet('A', 'p1')],
      fleets: [fleet('enemy', 'p2', 'A', { orbit: 'near', bombarding: true })],
    });
    expect(errCode(kernel.applyAction(st, construct('mine'), ctx(0)))).toBe('E_BOMBARDED');
  });

  it('rejects building.upgrade while the planet is bombarded', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1', { metal: 200, credits: 100 })],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 30 }])],
      fleets: [fleet('enemy', 'p2', 'A', { orbit: 'near', bombarding: true })],
    });
    expect(errCode(kernel.applyAction(st, upgrade('fort'), ctx(0)))).toBe('E_BOMBARDED');
  });

  it('rejects unit.build while the planet is bombarded', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1', { metal: 200 })],
      planets: [planet('A', 'p1')],
      fleets: [fleet('enemy', 'p2', 'A', { orbit: 'near', bombarding: true })],
    });
    expect(errCode(kernel.applyAction(st, buildUnit('cruiser', 1), ctx(0)))).toBe('E_BOMBARDED');
  });
});

describe('construction module — deferred completion under bombardment', () => {
  it('reschedules construction.complete if the planet is still bombarded at delivery time', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1', { metal: 200 })],
      planets: [planet('A', 'p1')],
    });
    // Order a mine (4h build time).
    const ordered = okApply(kernel.applyAction(st, construct('mine'), ctx(0)));

    // Simulate: an enemy fleet starts bombarding before completion.
    const bombarded: GameState = {
      ...ordered.state,
      fleets: {
        enemy: {
          id: 'enemy',
          owner: 'p2',
          location: 'A',
          movement: null,
          units: [{ unit: 'cruiser', count: 1 }],
          traits: [],
          orbit: 'near' as const,
          bombarding: true,
        },
      },
    };
    // Advance to 4h → completion fires, but planet is bombarded → reschedule.
    const deferred = okAdvance(kernel.advanceTo(bombarded, ctx(4 * HOUR)));
    expect(deferred.state.planets.A?.buildings).toEqual([]); // not built yet
    // The completion was rescheduled for +1h.
    expect(deferred.state.scheduled.some((e) => e.type === 'construction.complete')).toBe(true);

    // Remove bombardment and advance 1h further → now it completes.
    const cleared: GameState = { ...deferred.state, fleets: {} };
    const done = okAdvance(kernel.advanceTo(cleared, ctx(5 * HOUR)));
    expect(done.state.planets.A?.buildings).toEqual([expect.objectContaining({ type: 'mine', level: 1, hp: 0 })]);
  });
});

describe('construction module — losing a work site', () => {
  const kernel = createKernel([constructionModule]);
  function repairFort(state: GameState, uid: string) {
    return okApply(kernel.applyAction(state, {
      id: 'repair:' + uid, type: 'building.repair', playerId: 'p1', issuedAt: 0,
      payload: { planetId: 'A', building: 'fort', uid },
    }, ctx(0))).state;
  }

  function damage(state: GameState, type: 'planet.bombarded' | 'station.destroyed', at: number) {
    const payload = type === 'planet.bombarded' ? { planetId: 'A', power: 2 } : { planetId: 'A', owner: 'p1' };
    const hit = { id: 'hit', type, seq: state.scheduleSeq, at, payload };
    return okAdvance(kernel.advanceTo({
      ...state, scheduled: [hit, ...state.scheduled], scheduleSeq: state.scheduleSeq + 1,
    }, ctx(at))).state;
  }

  it('removes only the lost repair without waking an unrelated building order', () => {
    const st = stateWith({
      players: [player('p1', { metal: 40, credits: 50 })],
      planets: [planet('A', 'p1', [
        { uid: 'lost', type: 'fort', level: 1, hp: 1 },
        { uid: 'kept', type: 'fort', level: 1, hp: 10 },
      ])],
    });
    const started = repairFort(repairFort(st, 'lost'), 'kept');
    const queued = okApply(kernel.applyAction(started, construct('mine'), ctx(0))).state;
    queued.players.p1!.resources.metal = 50;
    const state = damage(queued, 'planet.bombarded', 1);
    expect(state.players.p1!.resources.metal).toBe(50);
    expect(state.planets.A!.buildQueue).toMatchObject([{ building: 'mine' }]);
    expect(state.scheduled.filter(e => e.type === 'building.repair.complete'))
      .toMatchObject([{ payload: { uid: 'kept' } }]);
    const result = okAdvance(kernel.advanceTo(state, ctx(HOUR)));
    expect(result.state.players.p1!.resources.metal).toBe(0);
    expect(result.events.filter(e => e.type === 'building.repaired')).toMatchObject([{ payload: { uid: 'kept' } }]);
  });

  it('does not wake a new order on the retry timer of a demolished upgrade', () => {
    const st = stateWith({
      players: [player('p1', { metal: 0 })],
      planets: [planet('A', 'p1', [{ uid: 'old', type: 'fort', level: 1, hp: 1 }])],
    });
    const waiting = okApply(kernel.applyAction(st, upgrade('fort'), ctx(0))).state;
    const cleared = damage(waiting, 'planet.bombarded', HOUR / 2);
    const next = okApply(kernel.applyAction(cleared, construct('mine'), ctx(cleared.time))).state;
    next.players.p1!.resources.metal = 50;
    const early = okAdvance(kernel.advanceTo(next, ctx(HOUR))).state;
    expect(early.players.p1!.resources.metal).toBe(50);
    const due = okAdvance(kernel.advanceTo(early, ctx(cleared.time + HOUR))).state;
    expect(due.players.p1!.resources.metal).toBe(0);
    expect(due.scheduled).toMatchObject([{ type: 'construction.complete', payload: { building: 'mine' } }]);
  });

  it('clears repair and retry timers when a station falls, without touching another site', () => {
    const st = stateWith({
      players: [player('p1', { metal: 10, credits: 50 })],
      planets: [planet('A', 'p1', [{ uid: 'lost', type: 'fort', level: 1, hp: 20 }]), planet('B', 'p1')],
    });
    const a = okApply(kernel.applyAction(repairFort(st, 'lost'), construct('mine'), ctx(0))).state;
    const b = okApply(kernel.applyAction(a, construct('mine', 'B'), ctx(0))).state;
    const state = damage(b, 'station.destroyed', 1);
    expect(state.planets.A!.buildQueue).toBeUndefined();
    expect(state.scheduled).toMatchObject([{ type: 'construction.queue.pump', payload: { planetId: 'B' } }]);
  });
});

describe('construction module — planet.bombarded event damages buildings', () => {
  it('reduces building HP when planet.bombarded is emitted', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 30 }])],
    });
    // Inject a scheduled event that emits planet.bombarded.
    st.scheduled = [
      { id: 'evt:0', at: HOUR, type: 'planet.bombarded', payload: { planetId: 'A', power: 10, owner: 'p1' }, seq: 0 },
    ];
    st.scheduleSeq = 1;
    const r = okAdvance(kernel.advanceTo(st, ctx(HOUR)));
    expect(r.state.planets.A?.buildings[0]?.hp).toBe(20); // 30 − 10
  });

  it('destroys a building when bombardment power exceeds HP', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 5 }])],
    });
    st.scheduled = [
      { id: 'evt:0', at: HOUR, type: 'planet.bombarded', payload: { planetId: 'A', power: 20, owner: 'p1' }, seq: 0 },
    ];
    st.scheduleSeq = 1;
    const r = okAdvance(kernel.advanceTo(st, ctx(HOUR)));
    expect(r.state.planets.A?.buildings).toEqual([]);
    expect(r.events.some((e) => e.type === 'building.destroyed')).toBe(true);
  });

  it('ignores planet.bombarded with invalid payload', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 30 }])],
    });
    st.scheduled = [
      { id: 'evt:0', at: HOUR, type: 'planet.bombarded', payload: { planetId: 123, power: 10 }, seq: 0 },
    ];
    st.scheduleSeq = 1;
    const r = okAdvance(kernel.advanceTo(st, ctx(HOUR)));
    // Building untouched (payload validation fails gracefully).
    expect(r.state.planets.A?.buildings[0]?.hp).toBe(30);
  });

  it('ignores planet.bombarded with zero or negative power', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 30 }])],
    });
    st.scheduled = [
      { id: 'evt:0', at: HOUR, type: 'planet.bombarded', payload: { planetId: 'A', power: 0 }, seq: 0 },
    ];
    st.scheduleSeq = 1;
    const r = okAdvance(kernel.advanceTo(st, ctx(HOUR)));
    expect(r.state.planets.A?.buildings[0]?.hp).toBe(30);
  });

  it('skips non-destructible buildings (hp <= 0 in def)', () => {
    const kernel = createKernel([constructionModule]);
    // mine has hp: 0 in its definition → it can't be destroyed
    const st = stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [{ type: 'mine', level: 1, hp: 0 }])],
    });
    st.scheduled = [
      { id: 'evt:0', at: HOUR, type: 'planet.bombarded', payload: { planetId: 'A', power: 100, owner: 'p1' }, seq: 0 },
    ];
    st.scheduleSeq = 1;
    const r = okAdvance(kernel.advanceTo(st, ctx(HOUR)));
    expect(r.state.planets.A?.buildings).toEqual([expect.objectContaining({ type: 'mine', level: 1, hp: 0 })]);
  });

  it('carries overflow damage to the next building', () => {
    const kernel = createKernel([constructionModule]);
    // Two buildings: depot (hp:5) and fort (hp:30). 25 power destroys depot (absorbs 5),
    // then deals 20 to fort.
    const st = stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [
        { type: 'depot', level: 1, hp: 5 },
        { type: 'fort', level: 1, hp: 30 },
      ])],
    });
    st.scheduled = [
      { id: 'evt:0', at: HOUR, type: 'planet.bombarded', payload: { planetId: 'A', power: 25, owner: 'p1' }, seq: 0 },
    ];
    st.scheduleSeq = 1;
    const r = okAdvance(kernel.advanceTo(st, ctx(HOUR)));
    expect(r.state.planets.A?.buildings).toEqual([{ type: 'fort', level: 1, hp: 10 }]);
    expect(r.events.some((e) => e.type === 'building.destroyed')).toBe(true);
  });
});

describe('construction module — additional upgrade edge cases', () => {
  it('drops upgrade completion if building level was already advanced', () => {
    const kernel = createKernel([constructionModule]);
    const st = stateWith({
      players: [player('p1', { metal: 200, credits: 100 })],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 30 }])],
    });
    const ordered = okApply(kernel.applyAction(st, upgrade('fort'), ctx(0)));

    // Manually advance the building to level 2 before the completion fires.
    ordered.state.planets.A!.buildings[0]!.level = 2;
    const r = okAdvance(kernel.advanceTo(ordered.state, ctx(2 * HOUR)));
    // The upgrade should be dropped (building level already != level-1).
    expect(r.state.planets.A?.buildings[0]?.level).toBe(2); // unchanged
    expect(r.events.some((e) => e.type === 'building.upgraded')).toBe(false);
  });
});

describe('construction module — combat.damage hook phase guard', () => {
  // A probe module that runs the hook pipeline exactly the way combat does and
  // reports the piped value, so the phase guard is actually exercised.
  const probe: GameModule = {
    id: 'hook-probe',
    version: '1.0.0',
    setup(api) {
      api.onAction('probe.damage', (action, h) => {
        const args = action.payload as { phase: string; location: string; defender: string };
        // Через ПРОИЗВОДИТЕЛЯ, а не голый хук: снижение с PERK-2.1 пулится в
        // `combat.mitigation` и применяется им, так что проба мимо него форта не увидит.
        h.emit('probe.result', {
          dmg: hookedDamage(h, 100, { ...args, attacker: null, battleId: undefined }),
        });
      });
    },
  };
  const probeState = (): GameState =>
    stateWith({
      players: [player('p1')],
      planets: [planet('A', 'p1', [{ type: 'fort', level: 1, hp: 30 }])],
    });
  const damageVia = (phase: string): number => {
    const kernel = createKernel([constructionModule, probe]);
    const r = okApply(
      kernel.applyAction(
        probeState(),
        {
          id: 's:p1:1',
          type: 'probe.damage',
          playerId: 'p1',
          payload: { phase, location: 'A', defender: 'p1' },
          issuedAt: 0,
        },
        ctx(0),
      ),
    );
    return (r.events.find((e) => e.type === 'probe.result')?.payload as { dmg: number }).dmg;
  };

  it('срезает урон на долю защиты мира — и при штурме, и при обстреле (форт 0.5 → вдвое)', () => {
    // Решение владельца 2026-09-26: доля — прямо проценты урона. В пул она уходит очками
    // r / (1 − r), поэтому одна лишь защита мира даёт ровно r.
    expect(damageVia('ground')).toBeCloseTo(50, 5);
    expect(damageVia('bombard')).toBeCloseTo(50, 5);
  });

  it('does not apply the defense bonus in the orbital phase', () => {
    expect(damageVia('orbital')).toBe(100);
  });
});
