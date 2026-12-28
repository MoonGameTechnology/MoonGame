import { describe, it, expect } from 'vitest';
import { createKernel } from '../kernel/kernel';
import { instantRepairModule } from './instantRepair';
import { movementModule } from './movement';
import { createInitialState, type Fleet, type GameState, type Player } from '../state/gameState';
import { parseGameData, type GameData } from '../data/schemas';
import type { Action, ApplyResult, Context } from '../action/types';

const data: GameData = parseGameData({
  version: '0.1.0',
  resources: ['credits'],
  units: {
    cruiser: { faction: 'x', domain: 'space', stats: { attack: 5, defense: 5, speed: 6, hp: 40 } },
    militia: { faction: 'x', domain: 'ground', stats: { attack: 2, defense: 2, speed: 2, hp: 10 } },
  },
  factions: {},
  buildings: {},
  events: {},
  modules: {
    plating: {
      name: 'P',
      slot: 'defense',
      tag: 'vertical',
      effects: { stats: { hp: 12 } },
      cost: { metal: 50 },
    },
  },
});
const ctx: Context = { now: 0, data };

function player(id: string, credits = 0): Player {
  return { id, name: id, faction: 'x', status: 'active', resources: { credits } };
}
function fleet(
  id: string,
  owner: string,
  units: Array<[string, number, number?]> = [],
  over: Partial<Fleet> = {},
): Fleet {
  return {
    id,
    owner,
    location: 'A',
    movement: null,
    units: units.map(([unit, count, hp]) => ({ unit, count, ...(hp !== undefined ? { hp } : {}) })),
    traits: [],
    ...over,
  };
}
function stateWith(opts: { players?: Player[]; fleets?: Fleet[] }): GameState {
  const s = createInitialState({ seed: 'ir', version: { data: '0.1.0', manifest: '1' } });
  const players: Record<string, Player> = {};
  for (const x of opts.players ?? []) players[x.id] = x;
  const fleets: Record<string, Fleet> = {};
  for (const x of opts.fleets ?? []) fleets[x.id] = x;
  return { ...s, players, fleets };
}
function act(fleetId: string, playerId = 'p1'): Action {
  return { id: `a:${playerId}:1`, type: 'fleet.premiumRepair', playerId, payload: { fleetId }, issuedAt: 0 };
}
function okApply(r: ApplyResult) {
  if (!r.ok) throw new Error(`apply failed: ${r.code}`);
  return r;
}
function errCode(r: ApplyResult): string {
  if (r.ok) throw new Error('expected rejection, got ok');
  return r.code;
}

it('rejects the retired credit repair order even with sufficient funds', () => {
  const ship = fleet('f1', 'p1', [['cruiser', 1, 25]], { landing: [{ unit: 'militia', count: 1, hp: 3 }] });
  const state = stateWith({ players: [player('p1', 100)], fleets: [ship] });
  const r = createKernel([instantRepairModule]).applyAction(state, { ...act('f1'), type: 'fleet.instantRepair' }, ctx);
  expect(errCode(r)).toBe('E_UNKNOWN_ACTION');
  expect(state.players.p1!.resources.credits).toBe(100);
  expect(state.fleets.f1!.units[0]!.hp).toBe(25);
  expect(state.fleets.f1!.landing![0]!.hp).toBe(3);
});

describe('host-issued fleet.premiumRepair', () => {
  it('restores the speed of a crippled fleet in flight', () => {
    const kernel = createKernel([movementModule, instantRepairModule]);
    const s = stateWith({ players: [player('p1', 100)], fleets: [fleet('f1', 'p1', [['cruiser', 1, 6]])] });
    const hour = 3_600_000;
    for (const id of ['A', 'B']) {
      s.planets[id] = { id, owner: 'p1', position: { x: id === 'A' ? 0 : 60, y: 0 },
        links: [id === 'A' ? 'B' : 'A'], buildings: [], traits: [], resources: {}, garrison: [] };
    }
    const start = okApply(kernel.applyAction(s, { ...act('f1'), type: 'fleet.move',
      payload: { fleetId: 'f1', to: 'B' } }, ctx)).state;
    expect(start.fleets.f1!.movement!.arrivesAt).toBe(20 * hour);
    // At 15% hull, speed was 3 for four hours. Cover the remaining 48 at full speed 6.
    const repaired = okApply(kernel.applyAction(start, { ...act('f1'), id: 'mend', issuedAt: 4 * hour },
      { ...ctx, now: 4 * hour })).state;
    expect(repaired.fleets.f1!.movement!.startT).toBeCloseTo(0.2);
    expect(repaired.fleets.f1!.movement!.arrivesAt).toBe(12 * hour);
    const final = kernel.advanceTo(repaired, { ...ctx, now: 20 * hour });
    if (!final.ok) throw Error(final.code);
    expect(final.events.filter(e => e.type === 'fleet.arrived')).toHaveLength(1);
    expect(final.state.fleets.f1!.location).toBe('B');
  });

  it('leaves the shield pool alone — hull only', () => {
    const kernel = createKernel([instantRepairModule]);
    const s = stateWith({
      players: [player('p1', 100)],
      fleets: [{ ...fleet('f1', 'p1'), units: [{ unit: 'cruiser', count: 1, hp: 30, shieldHp: 3 }] }],
    });
    const r = okApply(kernel.applyAction(s, act('f1'), ctx));
    expect(r.state.fleets.f1?.units[0]?.hp).toBeUndefined();
    expect(r.state.fleets.f1?.units[0]?.shieldHp).toBe(3);
  });

  it('reports the actual fitted hull repaired by the host', () => {
    const kernel = createKernel([instantRepairModule]);
    const per = 40 + 12; // cruiser 40hp + plating +12
    const s = stateWith({
      players: [player('p1', 500)],
      fleets: [
        {
          ...fleet('f1', 'p1'),
          units: [{ unit: 'cruiser', count: 2, hp: 100, modules: ['plating'] }],
        },
      ],
    });
    const r = okApply(kernel.applyAction(s, act('f1'), ctx));
    expect(r.events).toContainEqual({
      type: 'fleet.instantRepaired',
      payload: { fleetId: 'f1', owner: 'p1', credits: 0, hull: per * 2 - 100 },
    });
    expect(r.state.players.p1?.resources.credits).toBe(500);
  });

  it('rejects a bad payload and a poisoned __proto__ fleet id', () => {
    const kernel = createKernel([instantRepairModule]);
    const s = stateWith({ players: [player('p1', 100)] });
    expect(errCode(kernel.applyAction(s, { ...act('f1'), payload: {} }, ctx))).toBe('E_BAD_PAYLOAD');
    expect(errCode(kernel.applyAction(s, act('__proto__'), ctx))).toBe('E_NO_FLEET');
  });

  it('чинит корпус и десант, не трогая ресурсы матча', () => {
    const kernel = createKernel([instantRepairModule]);
    const s = stateWith({
      players: [player('p1', 0)],
      fleets: [
        fleet('f1', 'p1', [['cruiser', 2, 40]], { landing: [{ unit: 'militia', count: 2, hp: 5 }] }),
      ],
    });
    const r = okApply(kernel.applyAction(s, act('f1'), ctx));
    expect(r.state.fleets.f1?.units[0]?.hp).toBeUndefined();
    expect(r.state.fleets.f1?.landing?.[0]?.hp).toBeUndefined();
    expect(r.state.players.p1?.resources.credits).toBe(0);
  });

  it('отклоняет ремонт целого, чужого или сражающегося флота', () => {
    const kernel = createKernel([instantRepairModule]);
    const full = stateWith({ players: [player('p1')], fleets: [fleet('f1', 'p1', [['cruiser', 2]])] });
    expect(errCode(kernel.applyAction(full, act('f1'), ctx))).toBe('E_NOTHING_TO_REPAIR');
    const foreign = stateWith({
      players: [player('p1'), player('p2')],
      fleets: [fleet('f2', 'p2', [['cruiser', 2, 40]])],
    });
    expect(errCode(kernel.applyAction(foreign, act('f2', 'p1'), ctx))).toBe('E_NO_FLEET');
    const busy = stateWith({
      players: [player('p1')],
      fleets: [{ ...fleet('f1', 'p1', [['cruiser', 2, 40]]), battleId: 'b1' }],
    });
    expect(errCode(kernel.applyAction(busy, act('f1'), ctx))).toBe('E_IN_BATTLE');
  });
});
