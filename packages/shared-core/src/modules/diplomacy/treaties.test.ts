import { describe, expect, it } from 'vitest';
import { createKernel } from '../../kernel/kernel';
import { parseGameData } from '../../data/schemas';
import { createInitialState, type GameState } from '../../state/gameState';
import { deepFreeze } from '../../util/clone';
import { setStance, getStance } from '../../state/diplomacy';
import { knownClosed } from '../../state/rightOfWay';
import { grantsPassage, treatyHistory, goodsBlocked } from '../../state/treaties';
import { diplomacyModule } from '../diplomacy';
import { marketModule } from '../market';
import { movementModule, courseBlockers } from '../movement';
import { armyModule } from '../army';

const kernel = createKernel([diplomacyModule, movementModule, armyModule, marketModule]);
const data = parseGameData({
  version: '1',
  resources: ['metal', 'credits'],
  market: { goods: ['metal'] },
  factions: {},
  buildings: {},
  events: {},
  units: {
    ship: {
      faction: 'x',
      domain: 'space',
      stats: { attack: 1, defense: 1, speed: 10, hp: 10, cargoCapacity: 10 },
    },
    troop: {
      faction: 'x',
      domain: 'ground',
      stats: { attack: 1, defense: 1, speed: 0, hp: 2, cargoSize: 1 },
    },
  },
});
function match() {
  const s = createInitialState({ seed: 'treaty', version: { data: '1', manifest: 'test' } });
  for (const id of ['a', 'b', 'c'])
    s.players[id] = {
      id,
      name: id,
      faction: 'x',
      status: 'active',
      resources: { metal: 10, credits: 100 },
    };
  for (const [i, id] of ['Home', 'Vega', 'Lyra'].entries())
    s.planets[id] = {
      id,
      owner: i ? 'a' : 'b',
      position: { x: i * 10, y: 0 },
      resources: {},
      buildings: [],
      garrison: [],
      traits: [],
      links: i === 1 ? ['Home', 'Lyra'] : ['Vega'],
    };
  setStance(s, 'a', 'b', 'peace');
  s.fleets.F = {
    id: 'F',
    owner: 'b',
    location: 'Home',
    movement: null,
    units: [{ unit: 'ship', count: 1 }],
    landing: [{ unit: 'troop', count: 2 }],
    traits: [],
  };
  return s;
}
function apply(s: GameState, actor: string, type: string, payload: object) {
  return kernel.applyAction(
    deepFreeze(s),
    { id: 'match:' + actor + ':1', issuedAt: 0, playerId: actor, type, payload },
    { data, now: s.time },
  );
}
function ok(s: GameState, actor: string, type: string, payload: object) {
  const r = apply(s, actor, type, payload);
  if (!r.ok) throw new Error(r.code);
  return r.state;
}
const treaty = 'diplomacy.treaty';
const offer = (landing = false) => ({
  op: 'offer',
  target: 'b',
  give: { passage: { provinces: ['Vega'], landing } },
  request: { payment: { resource: 'metal', amount: 3 } },
});
const accept = { op: 'accept', id: 1, target: 'a' };
describe('bilateral treaty execution', () => {
  it('only opens the granted lane after consent, stops a revoked flight, and charges once', () => {
    const pending = ok(match(), 'a', treaty, offer());
    expect(courseBlockers(pending, 'F', { to: 'Vega' })).toEqual(['a']);
    expect(apply(pending, 'a', treaty, { ...accept, target: 'b' })).toMatchObject({ ok: false });
    const active = ok(pending, 'b', treaty, accept);
    expect(treatyHistory(pending, 'a', 'b')[0]?.status).toBe('pending');
    expect(active.players.a!.resources.metal).toBe(13);
    expect(active.players.b!.resources.metal).toBe(7);
    expect(apply(active, 'b', treaty, accept)).toMatchObject({ ok: false });
    expect(courseBlockers(active, 'F', { to: 'Vega' })).toEqual([]);
    expect(courseBlockers(active, 'F', { to: 'Lyra' })).toEqual(['a']);
    expect(knownClosed(active, 'a', 'Home')).toBe(true);
    expect(grantsPassage(active, 'a', 'b', 'Vega', true)).toBe(false);
    const flying = ok(active, 'b', 'fleet.move', { fleetId: 'F', to: 'Vega' });
    expect(flying.fleets.F?.movement?.to).toBe('Vega');
    const ended = ok(flying, 'a', treaty, { op: 'end', id: 1, target: 'b' });
    expect(ended.fleets.F?.movement).toBeNull();
    expect(getStance(ended, 'a', 'b')).toBe('peace');
  });
  it('a counteroffer invalidates the old card and only the new recipient can accept', () => {
    const pending = ok(match(), 'a', treaty, offer());
    const counter = ok(pending, 'b', treaty, {
      op: 'offer',
      target: 'a',
      replaces: 1,
      give: {},
      request: offer(true).give,
    });
    expect(apply(counter, 'b', treaty, accept)).toMatchObject({ ok: false });
    const active = ok(counter, 'a', treaty, { op: 'accept', target: 'b', id: 2 });
    expect(grantsPassage(active, 'a', 'b', 'Vega', true)).toBe(true);
    expect(grantsPassage(active, 'a', 'b', 'Lyra', true)).toBe(false);
    const war = ok(active, 'b', 'diplomacy.declare', { target: 'a', stance: 'war' });
    expect(treatyHistory(war, 'a', 'b').map((r) => r.status)).toEqual(['replaced', 'ended']);
  });
  it('unloads reinforcements only while landing rights still hold', () => {
    const initial = match();
    initial.fleets.F!.location = 'Vega';
    const ordinal = { fleetId: 'F', unit: 'troop', count: 1 };
    const active = ok(ok(initial, 'a', treaty, offer()), 'b', treaty, accept);
    expect(apply(active, 'b', 'army.unload', ordinal)).toMatchObject({
      ok: false,
      code: 'E_FORBIDDEN',
    });
    const grant = ok(ok(active, 'a', treaty, offer(true)), 'b', treaty, { ...accept, id: 2 });
    const unloading = ok(grant, 'b', 'army.unload', ordinal);
    const ended = ok(unloading, 'a', treaty, { op: 'end', target: 'b', id: 2 });
    const time = unloading.fleets.F!.unloading![0]!.doneAt;
    for (const [s, expected] of [
      [unloading, 1],
      [ended, 0],
    ] as const) {
      const result = kernel.advanceTo(s, { data, now: time });
      if (!result.ok) throw new Error(result.code);
      expect(result.state.planets.Vega?.garrison.reduce((sum, st) => sum + st.count, 0)).toBe(
        expected,
      );
      expect(result.state.planets.Vega?.owner).toBe('a');
    }
  });
  it('an embargo blocks the selected trade direction and treaty payment, and can be lifted unilaterally', () => {
    const pending = ok(match(), 'a', treaty, offer());
    const offerBook = ok(pending, 'b', 'market.list', {
      side: 'sell',
      resource: 'metal',
      amount: 2,
      price: 1,
    });
    const blocked = ok(offerBook, 'a', 'diplomacy.embargo', {
      target: 'b',
      changes: [{ resource: 'metal', mode: 'buy' }],
    });
    expect(goodsBlocked(blocked, 'a', 'b', 'metal')).toBe(false);
    expect(goodsBlocked(blocked, 'b', 'c', 'metal')).toBe(false);
    expect(apply(blocked, 'b', treaty, accept)).toMatchObject({ ok: false, code: 'E_EMBARGO' });
    expect(apply(blocked, 'a', 'market.take', { id: blocked.market![0]!.id })).toMatchObject({
      ok: false,
      code: 'E_EMBARGO',
    });
    expect(blocked.players.a!.resources.metal).toBe(10);
    const lifted = ok(blocked, 'a', 'diplomacy.embargo', {
      target: 'b',
      changes: [{ resource: 'metal', mode: 'off' }],
    });
    expect(ok(lifted, 'b', treaty, accept).players.a!.resources.metal).toBe(13);
    expect(getStance(lifted, 'a', 'b')).toBe('peace');
  });
});
