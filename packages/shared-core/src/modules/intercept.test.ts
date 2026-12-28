import { GAME_MODULES } from '../gameModules';
import { it, expect } from 'vitest';
import { createKernel } from '../kernel/kernel';
import { createInitialState, type Fleet, type Player } from '../state/gameState';
import { parseGameData } from '../data/schemas';
import { setStance, getStance } from '../state/diplomacy';

const H = 3_600_000;
const data = parseGameData({
  version: '0.1.0',
  resources: ['metal'],
  factions: {},
  buildings: {},
  events: {},
  modules: {
    mine_layer: {
      name: 'Mine Layer',
      slot: 'weapon',
      tag: 'vertical',
      effects: { stats: { mineCharge: 3, mineHit: 0.2 } },
    },
  },
  units: {
    mine: {
      faction: 'neutral',
      stats: { attack: 0, defense: 0, speed: 0, hp: 20 },
      signature: 0.1,
      traits: ['immobile', 'issued', 'mine'],
    },
    fighter: { faction: 'x', stats: { attack: 10, defense: 0, speed: 10, hp: 100 }, line: 'front' },
  },
});
const seat = (id: string): Player => ({
  id,
  name: id,
  faction: 'x',
  status: 'active',
  resources: {},
});
// A–B takes six hours. At hour one, orders may still change the contact at hour three.
function approach({ peace = false, mine = false, thirdParty = false } = {}) {
  const k = createKernel(GAME_MODULES);
  let s = createInitialState({ seed: 'sim-review', version: { data: '0.1.0', manifest: '1' } });
  for (const [id, i, other] of [
    ['A', 0, 'B'],
    ['B', 60, 'A'],
  ] as const)
    s.planets[id] = {
      id,
      owner: null,
      position: { x: i, y: 0 },
      links: [other],
      traits: [],
      garrison: [],
      buildings: [],
      resources: {},
    };
  s.players = { p1: seat('p1'), p2: seat('p2') };
  function f(id: string, owner: string, location: string | null): Fleet {
    return {
      id,
      owner,
      location,
      movement: null,
      units: [{ unit: 'fighter', count: 4 }],
      traits: [],
    };
  }
  s.fleets = {
    D: {
      ...f('D', 'p1', null),
      ...(mine && { units: [{ unit: 'mine', count: 3, modules: ['mine_layer'] }] }),
      edge: { from: 'A', to: 'B', t: 0.5 },
    },
    E: f('E', 'p2', 'A'),
  };
  if (thirdParty) {
    s.players.p3 = seat('p3');
    s.fleets.X = { ...f('X', 'p3', null), edge: { from: 'A', to: 'B', t: 0.75 } };
  }
  if (peace) setStance(s, 'p1', 'p2', 'peace');
  let seq = 0;
  function act(playerId: string, type: string, payload: unknown) {
    const r = k.applyAction(
      s,
      { id: 's:' + playerId + ':' + ++seq, type, playerId, payload, issuedAt: s.time },
      { now: s.time, data },
    );
    if (!r.ok) throw Error(type + ' ' + r.code);
    s = r.state;
  }
  function tick(hours: number) {
    const r = k.advanceTo(s, { now: hours * H, data });
    if (!r.ok) throw Error('advance failed');
    expect(r.failures).toEqual([]);
    expect(r.events.map((e) => e.type)).not.toContain('match.ended');
    s = r.state;
    return r.events.map((e) => e.type);
  }
  act('p2', 'fleet.move', { fleetId: 'E', to: 'B' });
  tick(1);
  function war() {
    act('p1', 'diplomacy.declare', { target: 'p2', stance: 'war' });
    expect(getStance(s, 'p1', 'p2')).toBe('war');
  }
  function truce() {
    act('p1', 'diplomacy.declare', { target: 'p2', stance: 'peace' });
    act('p2', 'diplomacy.declare', { target: 'p1', stance: 'peace' });
    expect(getStance(s, 'p1', 'p2')).toBe('peace');
  }
  return { act, tick, war, truce, state: () => s };
}

it.each([
  { mine: false, contact: 'battle.started' },
  { mine: true, contact: 'mines.triggered' },
])('schedules a single $contact on war after departure', ({ mine, contact }) => {
  const { tick, war, state } = approach({ peace: true, mine });
  war();
  expect(state().scheduled.filter((e) => e.type === 'fleet.intercept')).toHaveLength(1);
  expect(tick(2)).not.toContain(contact);
  expect(tick(3).filter((type) => type === contact)).toHaveLength(1);
});

it('leaves other players’ pending encounters untouched', () => {
  const { war, state } = approach({ peace: true, thirdParty: true });
  const meetings = () => state().scheduled.filter((e) => e.type === 'fleet.intercept');
  const before = meetings();
  expect(before).toHaveLength(1);
  war();
  expect(meetings()).toHaveLength(2);
  expect(meetings()).toContainEqual(before[0]);
});

it('does not attack after peace or schedule a contact that has already passed', () => {
  const { tick, truce, war } = approach();
  truce();
  expect(tick(4)).not.toContain('battle.started');
  war();
  expect(tick(5)).not.toContain('battle.started');
});

it('a renewed war cannot schedule the same mine twice', () => {
  const { tick, truce, war } = approach({ mine: true });
  truce();
  war();
  const events = tick(3);
  expect(events.filter((type) => type === 'fleet.intercept')).toHaveLength(1);
  expect(events.filter((type) => type === 'mines.triggered')).toHaveLength(1);
});

it.each(['original', 'detachment'])(
  'the remaining ships intercept when the %s leaves',
  (leaving) => {
    const { act, tick, state } = approach();
    act('p1', 'fleet.split', { fleetId: 'D', take: [{ unit: 'fighter', count: 2 }] });
    const detached = Object.values(state().fleets).find((f) => f.owner === 'p1' && f.id !== 'D')!;
    expect(detached.edge?.t).toBe(0.5);
    const departing = leaving === 'original' ? 'D' : detached.id;
    const waiting = leaving === 'original' ? detached.id : 'D';
    act('p1', 'fleet.move', { fleetId: departing, to: 'B' });
    expect(tick(3).filter((type) => type === 'battle.started')).toHaveLength(1);
    expect(state().fleets[waiting]?.battleId).toBeTruthy();
  },
);
