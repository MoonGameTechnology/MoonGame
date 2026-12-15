import { expect, it } from 'vitest';
import { newGame, data, HOUR } from './game';
import { networkSeats } from './matchSetup';
import { kernel } from './protoKernel';
import { SeatDevelopment, developmentPlan } from './seatDevelopment';
import { StaggeredAi } from './aiScheduler';
import { serverAiHeartbeat } from './serverAiClock';

const board = () => newGame({ mapId: 'ffa-4', seats: networkSeats('ffa', 'ffa-4') });
const grace = 5 * 24 * HOUR;
it('builds for an open chair with ordinary funds and hands over the running order on claim', () => {
  const s = board(),
    seat = 'p1';
  const bot = new SeatDevelopment(s, undefined, 100, data);
  const order = developmentPlan(s, seat, data);
  expect(bot.policy(s, seat, 100, true)).toBe('vacant');
  expect(order).toHaveLength(1);
  const r = kernel.applyAction(s, order[0]![0]!, { now: s.time, data });
  if (!r.ok) throw Error(r.code);
  expect(r.state.players[seat]!.claimedAt).toBeUndefined();
  expect(r.state.players[seat]!.resources.metal).toBeLessThan(s.players[seat]!.resources.metal!);
  expect(developmentPlan(r.state, seat, data)).toEqual([]);
  const claim = kernel.applyAction(
    r.state,
    { id: 'claim', type: 'seat.claim', payload: {}, issuedAt: 0, playerId: seat },
    { now: 0, data },
  );
  if (!claim.ok) throw Error(claim.code);
  expect(bot.policy(claim.state, seat, 100 + grace, true)).toBeNull();
  expect(claim.state.players[seat]!.resources).toEqual(r.state.players[seat]!.resources);
  expect(claim.state.scheduled).toEqual(r.state.scheduled);
  expect(bot.policy(s, seat, 101, false)).toBeNull();
});
it('counts five wall days per absence across restarts, resets on return, and schedules a wake without peers', () => {
  const s = board(),
    p = s.players.p1!;
  p.claimedAt = 0;
  p.seated = true;
  const a = new SeatDevelopment(s, undefined, 0, data);
  a.join('p1');
  a.leave('p1', 100, 0);
  const clock = a.clock({ wallTime: 200, gameTime: 0, timeScale: 24, running: true }, s);
  const b = new SeatDevelopment(s, clock, 1000, data);
  expect(b.policy(s, 'p1', 99 + grace, false)).toBeNull();
  expect(b.policy(s, 'p1', 100 + grace, false)).toBe('absent');
  const ask = () => b.policy(s, 'p1', 100 + grace, false);
  const schedule = new StaggeredAi<string>(2 * HOUR);
  const room = { state: s, clockScale: 24, isStarted: true };
  expect(serverAiHeartbeat(room, schedule, () => null, 1000, b.nextWake(s, 1000))).toBe(
    grace - 900,
  );
  b.join('p1');
  expect(ask()).toBeNull();
  expect(b.nextWake(s, 100 + grace)).toBeUndefined();
  expect(b.clock(clock, s)?.seatAbsences).toEqual({});
  expect(b.policy(s, 'p1', 100 + grace, true, 'defend')).toBe('steward:defend');
  b.leave('p1', 101 + grace, 0);
  expect(b.policy(s, 'p1', 2 * grace, false)).toBeNull();
  expect(b.policy(s, 'p1', 101 + 2 * grace, false)).toBe('absent');
  p.claimedAt = 88;
  expect(
    new SeatDevelopment(s, clock, grace + 100, data).policy(s, 'p1', grace + 101, true),
  ).toBeNull();
});
it('uses ordinary prices, adds a fort and a small guard, then sleeps until the guard needs replenishing', () => {
  let s = board();
  const host = new SeatDevelopment(s, undefined, 0, data);
  const trained = [];
  for (let n = 0; n < 180 && host.policy(s, 'p1', 0, true); n++) {
    const plan = developmentPlan(s, 'p1', data);
    if (plan.length) {
      expect(plan).toHaveLength(1);
      expect(plan[0]).toHaveLength(1);
      const order = plan[0]![0]!;
      expect([
        'building.construct',
        'building.upgrade',
        'unit.build',
        'technology.research',
      ]).toContain(order.type);
      if (order.type === 'unit.build') {
        expect(order.payload).toEqual({ planetId: s.capital!.p1, unit: 'militia', count: 1 });
        trained.push(s.time);
      }
      const r = kernel.applyAction(s, order, { data, now: s.time });
      if (!r.ok) throw Error(r.code);
      for (const [res, stock] of Object.entries(s.players.p1!.resources))
        expect(r.state.players.p1!.resources[res]).toBeGreaterThanOrEqual(stock / 2);
      s = r.state;
    }
    const span = kernel.advanceTo(s, { data, now: s.time + 2 * HOUR });
    if (!span.ok) throw Error(span.code);
    s = span.state;
  }
  expect(trained).toHaveLength(2);
  expect(s.players.p1!.claimedAt).toBeUndefined();
  expect(s.players.p1!.technologies!.completed).toEqual(
    expect.arrayContaining(['field_fortification', 'militia_training']),
  );
  const home = s.planets[s.capital!.p1!]!;
  expect(home.buildings.filter((b) => b.type === 'fort')).toMatchObject([{ level: 1 }]);
  expect(home.buildings.filter((b) => b.level >= 2).length).toBeGreaterThan(1);
  expect(home.garrison).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ unit: 'militia', count: 5 }),
      expect.objectContaining({ unit: 'garrison', count: 1 }),
    ]),
  );
  expect(host.policy(s, 'p1', 0, true)).toBeNull();
  expect(developmentPlan(s, 'p1', data)).toEqual([]);

  // The same governor runs when a human goes offline, even after the economy is complete.
  const owner = s.players.p1!;
  owner.claimedAt = s.time;
  owner.seated = true;
  host.join('p1');
  home.garrison.find((row) => row.unit === 'militia')!.count -= 2;
  host.leave('p1', 100, owner.claimedAt);
  expect(host.policy(s, 'p1', 100 + grace - 1, false)).toBeNull();
  expect(host.policy(s, 'p1', 100 + grace, false)).toBe('absent');
  const next = developmentPlan(s, 'p1', data)[0]![0]!;
  expect(next.type).toBe('unit.build');
  const started = kernel.applyAction(s, next, { data, now: s.time });
  if (!started.ok) throw Error(started.code);
  expect(developmentPlan(started.state, 'p1', data)).toEqual([]);
  host.join('p1');
  expect(host.policy(started.state, 'p1', 100 + grace, false)).toBeNull();
  owner.resources = { metal: 1 };
  expect(developmentPlan(s, 'p1', data)).toEqual([]);
});

it('counts veteran defenders and respects the player’s construction and research queues', () => {
  const s = board();
  const p = s.players.p1!;
  const home = s.planets[s.capital!.p1!]!;
  for (const type of ['farm', 'power_plant', 'refinery', 'fabricator', 'fort'])
    home.buildings.push({ type, level: 1, hp: 20 });
  p.technologies!.queue = ['signal_corps'];
  expect(
    developmentPlan(s, 'p1', data)
      .flat()
      .some((order) => order.type === 'technology.research'),
  ).toBe(false);
  p.technologies!.queue = [];
  expect(developmentPlan(s, 'p1', data)[0]![0]!.payload).toEqual({
    technology: 'militia_training',
  });
  home.garrison = [{ unit: 'heavy_infantry', count: 4 }];
  expect(
    developmentPlan(s, 'p1', data)
      .flat()
      .some((order) => order.type === 'technology.research'),
  ).toBe(false);
  home.buildQueue = [{ id: 1, kind: 'unit', unit: 'militia', count: 1, playerId: 'p1' }];
  expect(developmentPlan(s, 'p1', data)).toEqual([]);
});

it('discards a retained development order when the seat is taken before the next slice', () => {
  const state = board();
  const host = new SeatDevelopment(state, undefined, 0, data);
  const schedule = new StaggeredAi<string>(2 * HOUR);
  schedule.reset(0);
  const policy = () => host.policy(state, 'p1', 0, true);
  expect(schedule.step(2 * HOUR, ['p1'], policy, () => ['build'])).toEqual({ worked: true });
  state.players.p1!.claimedAt = 0;
  expect(schedule.step(2 * HOUR, ['p1'], policy, () => ['unexpected']).action).toBeUndefined();
  expect(schedule.nextDelay(2 * HOUR, ['p1'], policy)).toBeNull();
});

it('does not renew an older absence after a reconnect, save and second restart', () => {
  const state = board();
  const seat = state.players.p1!;
  seat.claimedAt = 10;
  seat.seated = true;
  const host = new SeatDevelopment(state, undefined, 0, data);
  host.join('p1');
  host.leave('p1', 100, 10);
  host.join('p1');
  host.leave('p1', grace + 101, 10);
  const saved = host.clock(
    { wallTime: grace + 200, gameTime: 0, timeScale: 3600, running: true },
    state,
  );
  const restored = new SeatDevelopment(state, JSON.parse(JSON.stringify(saved)), grace + 201, data);
  expect(restored.policy(state, 'p1', 2 * grace + 100, false)).toBeNull();
  expect(restored.policy(state, 'p1', 2 * grace + 101, false)).toBe('absent');
  restored.join('p1');
  expect(restored.policy(state, 'p1', 5 * grace, true)).toBeNull();
});
