import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadGameData } from '../data/loadGameData';
import { createKernel } from '../kernel/kernel';
import { setStance } from '../state/diplomacy';
import { createInitialState, type Fleet, type GameState, type ShuttleStrike } from '../state/gameState';
import { visibleState } from '../state/visibility';
import { effectiveStats } from '../util/loadout';
import { fittedCycleMinutes } from '../util/moduleCycles';
import { fleetAirReturnFire, fleetMissileDefense, fleetPointDefense } from '../util/pointDefense';
import { constructionModule } from './construction';
import { loadoutEffectsModule } from './loadoutEffects';
import { minefieldModule } from './minefield';
import { movementModule } from './movement';
import { orbitalModule } from './orbital';
import { shuttleModule } from './shuttle';

const data = loadGameData(name => JSON.parse(readFileSync(new URL('../../../../data/' + name, import.meta.url), 'utf8')));
const kernel = createKernel([movementModule, orbitalModule, constructionModule, shuttleModule, minefieldModule, loadoutEffectsModule]);
const minute = 60_000;

function world(moduleId: string, star: number): GameState {
  const state = createInitialState({ seed: 'cycles', version: { data: data.version, manifest: 'test' } });
  for (const [id, x] of [['A', 0], ['B', 250]] as const) {
    state.planets[id] = { id, owner: 'enemy', position: { x, y: 0 }, buildings: [], traits: [], garrison: [], resources: {}, links: [id === 'A' ? 'B' : 'A'] };
  }
  for (const id of ['player', 'enemy', 'ally']) {
    state.players[id] = { id, name: id, faction: 'vanguard', resources: {}, status: 'active' };
  }
  setStance(state, 'player', 'enemy', 'war');
  setStance(state, 'player', 'ally', 'alliance');
  state.fleets.F = {
    id: 'F', owner: 'player', location: 'A', orbit: 'near', movement: null, traits: [],
    units: [{ unit: 'picket_frigate', count: 1, modules: [moduleId], moduleStars: { [moduleId]: star } }],
  };
  return state;
}

function order(state: GameState, type: string, payload: unknown, playerId = 'player') {
  return kernel.applyAction(state, { type, playerId, id: 'cycles:1', issuedAt: state.time, payload }, { now: state.time, data });
}

function advance(state: GameState, minutes: number) {
  const r = kernel.advanceTo(state, { now: minutes * minute, data });
  if (!r.ok) throw new Error(r.code);
  return r;
}

function flight(owner: string, x: number): ShuttleStrike {
  return { id: owner, owner, base: { kind: 'planet', id: 'A' }, squadronId: owner,
    units: [{ unit: 'interceptor', count: 5 }], target: { kind: 'point' }, to: { x, y: 0 },
    leg: 'patrol', departedAt: 0, arrivesAt: 120 * minute };
}

describe('fitted ship module cycles', () => {
  it('shares one 20-to-15 minute battery clock and ignores allied flights', () => {
    const deadlines = [20, 19, 18, 17, 16, 15.5, 15];
    for (const [star, minutes] of deadlines.entries()) {
      const s = world('point_defense_array', star);
      s.strikes = [flight('ally', 12)];
      const idle = advance(s, 1);
      expect(idle.state.fleets.F!.pdCooldownUntil).toBeUndefined();
      idle.state.strikes!.push(flight('enemy', 12));
      const fired = advance(idle.state, 2);
      expect(fired.events.filter((e) => e.type === 'pd.fired').map(e => e.payload)).toMatchObject([{ targetOwner: 'enemy' }]);
      expect(fired.state.fleets.F!.pdCooldownUntil).toBe((2 + minutes) * minute);
      expect(advance(fired.state, 2 + minutes - 0.1).events.some(e => e.type === 'pd.fired')).toBe(false);
    }
  });

  it('keeps missile, aircraft and direct return damage independently tunable', () => {
    const fleet = world('point_defense_array', 6).fleets.F!;
    const split = structuredClone(data);
    split.modules.point_defense_array!.effects.stats.missileDefense = 0;
    expect(fleetMissileDefense(fleet, split)).toBe(0);
    expect(fleetPointDefense(fleet, split)).toBeGreaterThan(4);
    const unarmedBattery = structuredClone(fleet);
    delete unarmedBattery.units[0]!.modules;
    expect(fleetAirReturnFire(fleet, split)).toBe(fleetAirReturnFire(unarmedBattery, split));
  });

  it('takes one private radar snapshot and enforces range, equipment, owner and cooldown', () => {
    const s = world('radar_module', 6);
    s.strikes = [flight('enemy', 150), flight('ally', 5), { ...flight('enemy', 170), id: 'far' }];
    const missile: Fleet = { ...s.fleets.F!, id: 'M', owner: 'enemy', units: [{ unit: 'missile', count: 1 }] };
    s.fleets.M = missile;
    expect(order(s, 'fleet.radarPulse', { fleetId: 'F' }, 'enemy')).toMatchObject({ code: 'E_NO_FLEET' });
    const other = world('repair_bay', 6);
    expect(order(other, 'fleet.radarPulse', { fleetId: 'F' })).toMatchObject({ code: 'E_NO_MODULE' });
    const scan = order(s, 'fleet.radarPulse', { fleetId: 'F' });
    if (!scan.ok) throw new Error(scan.code);
    expect(scan.state.fleets.F!.radarPulse?.contacts).toEqual([{ kind: 'missile', x: 0, y: 0 }, { kind: 'shuttle', x: 150, y: 0 }]);
    expect(scan.state.fleets.F!.radarPulseReadyAt).toBe(22.5 * minute);
    expect(order(scan.state, 'fleet.radarPulse', { fleetId: 'F' })).toMatchObject({ code: 'E_COOLDOWN' });
    const enemy = visibleState(scan.state, 'enemy', data).fleets.F;
    expect(enemy).toBeDefined();
    expect(enemy?.radarPulse).toBeUndefined();
    expect(enemy?.radarPulseReadyAt).toBeUndefined();
  });

  it('starts repair and shield recovery after their own delays, including a jump across the deadline', () => {
    const s = world('repair_bay', 6);
    const f = s.fleets.F!;
    f.lastCombatExitAt = 5 * minute;
    f.lastDamagedAt = 0;
    const stack = f.units[0]!;
    stack.modules!.push('shield_booster');
    stack.moduleStars!.shield_booster = 6;
    stack.hp = 10;
    stack.shieldHp = 0;
    expect(advance(s, 20).state.fleets.F!.units[0]!.hp).toBe(10);
    const at45 = advance(s, 45).state;
    expect(at45.fleets.F!.units[0]!.hp).toBeGreaterThan(10);
    expect(at45.fleets.F!.units[0]!.shieldHp).toBe(0);
    const resumed = advance(at45, 50).state.fleets.F!.units[0]!;
    const jumped = advance(s, 50).state.fleets.F!.units[0]!;
    expect(jumped.shieldHp).toBeGreaterThan(0);
    expect(resumed.shieldHp).toBeCloseTo(jumped.shieldHp!);
    expect(resumed.hp).toBeCloseTo(jumped.hp!);
  });

  it('discards siege preparation when a cruiser departs before the first volley', () => {
    const s = world('siege_platform', 6);
    s.fleets.F!.units[0]!.unit = 'cruiser';
    const armed = order(s, 'fleet.bombard', { fleetId: 'F', on: true });
    if (!armed.ok) throw new Error(armed.code);
    expect(armed.state.fleets.F!.bombardNextAt).toBe(45 * minute);
    const moving = order(armed.state, 'fleet.move', { fleetId: 'F', to: 'B' });
    if (!moving.ok) throw new Error(moving.code);
    expect(moving.state.fleets.F!.bombardNextAt).toBeUndefined();
    expect(moving.state.fleets.F!.bombarding).toBe(false);
  });

  it('shortens the mine cycle, while rarity alone grants an extra charge', () => {
    const s = world('mine_layer', 6);
    const stack = s.fleets.F!.units[0]!;
    expect(effectiveStats(data.units[stack.unit]!, stack, data).mineCharge).toBe(3);
    stack.moduleRarity = { mine_layer: 'mythic' };
    expect(effectiveStats(data.units[stack.unit]!, stack, data).mineCharge).toBe(4);
    const laid = order(s, 'fleet.layMines', { fleetId: 'F' });
    if (!laid.ok) throw new Error(laid.code);
    expect(laid.state.minefields?.readyAt.F).toBe(270 * minute);
    expect(laid.state.minefields?.installations?.F?.stack.count).toBe(4);
    expect(fittedCycleMinutes([{ ...stack, modules: [] }], 'mineCharge', data)).toBe(360);
  });
});
