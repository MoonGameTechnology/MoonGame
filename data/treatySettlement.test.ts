import { expect, it } from 'vitest';
import { shippedGameData } from './bundle';
import {
  createInitialState,
  createKernel,
  GAME_MODULES,
  type GameState,
} from '../packages/shared-core/src/index';
import {
  getStance,
  hasMapShare,
  hasMapShareOffer,
  setStance,
} from '../packages/shared-core/src/state/diplomacy';
import { treatyHistory } from '../packages/shared-core/src/state/treaties';

const data = shippedGameData(),
  kernel = createKernel(GAME_MODULES);
const hour = 3600000;
function world() {
  const s = createInitialState({
    seed: 'treaties',
    version: { data: data.version, manifest: '1' },
  });
  for (const id of ['a', 'b', 'c'])
    s.players[id] = {
      id,
      name: id,
      faction: 'vanguard',
      status: 'active',
      resources: Object.fromEntries(data.resources.map((r) => [r, 9999])),
      technologies: { completed: [] },
    };
  for (const [i, owner] of ['a', 'b', 'c', 'a'].entries()) {
    const id = 'node' + i;
    s.planets[id] = {
      id,
      owner,
      kind: 'planet',
      position: { x: 50 * i, y: 0 },
      links: [],
      resources: { metal: 50 },
      buildings: [],
      traits: [],
      garrison: [],
    };
  }
  setStance(s, 'a', 'b', 'peace');
  setStance(s, 'b', 'c', 'peace');
  return s;
}
function apply(s: GameState, playerId: string, type: string, payload: object) {
  return kernel.applyAction(
    s,
    { id: 'test', playerId, type, payload, issuedAt: s.time },
    { now: s.time, data },
  );
}
function ok(r: ReturnType<typeof apply>) {
  if (!r.ok) throw Error(r.code);
  return r.state;
}
function advance(s: GameState, hours: number) {
  return ok(kernel.advanceTo(s, { data, now: s.time + hours * hour }));
}
const transfer = 'diplomacy.transfer',
  treaty = 'diplomacy.treaty',
  maps = 'diplomacy.mapshare';
const offer = { op: 'offer', target: 'b', give: { territory: 'node0' }, request: {} };
const accept = { op: 'accept', target: 'a', id: 1 };
const gift = (s: GameState) => ok(apply(ok(apply(s, 'a', transfer, offer)), 'b', transfer, accept));

it.each(['dead_world', 'graveyard'])('does not farm capture rewards by returning a %s', (kind) => {
  const s = world();
  s.planets.node0!.kind = kind;
  const given = gift(s);
  const returned = ok(
    apply(ok(apply(given, 'b', transfer, { ...offer, target: 'a' })), 'a', transfer, {
      ...accept,
      target: 'b',
      id: 2,
    }),
  );
  expect(returned.planets.node0!.owner).toBe('a');
  for (const id of ['a', 'b'])
    expect(returned.players[id]!.resources).toEqual(s.players[id]!.resources);
});

it.each(['hangar', 'construction'])(
  'rechecks %s on acceptance even if empty at offer time',
  (condition) => {
    function occupy(s: GameState) {
      if (condition === 'construction')
        return ok(
          apply(s, 'a', 'building.construct', { planetId: 'node0', building: 'power_plant' }),
        );
      const copy = structuredClone(s);
      copy.planets.node0!.hangar = [{ id: 'air', units: [{ unit: 'interceptor', count: 3 }] }];
      return copy;
    }
    const s = world(),
      pending = ok(apply(s, 'a', transfer, offer));
    const blocked = { ok: false, code: 'E_TERRITORY_TRANSFER_BLOCKED' };
    expect(apply(occupy(s), 'a', transfer, offer)).toMatchObject(blocked);
    expect(apply(occupy(pending), 'b', transfer, accept)).toMatchObject(blocked);
  },
);

it('settles only the profitable part of a ramp even when nobody watches the match', () => {
  const s = world();
  s.planets.node0!.buildings = [{ type: 'power_plant', level: 1, hp: 20 }];
  s.planets.node1!.buildings = [{ type: 'fabricator', level: 1, hp: 20 }];
  const pending = ok(
    apply(gift(s), 'b', treaty, {
      op: 'offer',
      target: 'c',
      give: { shares: [{ resource: 'energy', percent: 100 }] },
      request: {},
    }),
  );
  const live = ok(apply(pending, 'c', treaty, { ...accept, target: 'b' }));
  const offline = advance(live, 24);
  let hourly = live;
  for (let i = 0; i < 24; i++) hourly = advance(hourly, 1);
  expect(offline.players.c!.resources.energy!).toBeGreaterThan(live.players.c!.resources.energy!);
  for (const id of ['b', 'c'])
    expect(offline.players[id]!.resources.energy).toBeCloseTo(
      hourly.players[id]!.resources.energy!,
      7,
    );
});

it('ends active and pending agreements and intel when the AI goes to war', () => {
  const s = world();
  const trade = ok(
    apply(s, 'a', treaty, {
      op: 'offer',
      target: 'b',
      give: { shares: [{ resource: 'metal', percent: 50 }] },
      request: {},
    }),
  );
  const pending = ok(apply(trade, 'a', maps, { target: 'b', on: true }));
  const active = ok(
    apply(ok(apply(pending, 'b', maps, { target: 'a', on: true })), 'b', treaty, accept),
  );
  for (const setup of [pending, active]) {
    const before = Object.assign(structuredClone(setup), { approval: { b: { a: 0 } } });
    before.players.b!.ai = true;
    const war = advance(before, 1);
    expect(getStance(war, 'a', 'b')).toBe('war');
    expect(hasMapShare(war, 'a', 'b')).toBe(false);
    expect(hasMapShareOffer(war, 'a', 'b')).toBe(false);
    expect(treatyHistory(war, 'a', 'b')[0]!.status).toBe('ended');
  }
});

it('withdraws a map proposal without cancelling a share already accepted by the peer', () => {
  const pending = ok(apply(world(), 'a', maps, { target: 'b', on: true }));
  const withdrawal = { target: 'b', on: false, withdrawOnly: true };
  expect(hasMapShareOffer(ok(apply(pending, 'a', maps, withdrawal)), 'a', 'b')).toBe(false);
  const active = ok(apply(pending, 'b', maps, { target: 'a', on: true }));
  expect(apply(active, 'a', maps, withdrawal)).toMatchObject({ ok: false, code: 'E_NO_MAPSHARE' });
  expect(hasMapShare(active, 'a', 'b')).toBe(true);
});
