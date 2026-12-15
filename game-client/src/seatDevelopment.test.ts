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
  const bot = new SeatDevelopment(s, undefined, 100);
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
  const a = new SeatDevelopment(s, undefined, 0);
  a.join('p1');
  a.leave('p1', 100, 0);
  const clock = a.clock({ wallTime: 200, gameTime: 0, timeScale: 24, running: true }, s);
  const b = new SeatDevelopment(s, clock, 1000);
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
  expect(new SeatDevelopment(s, clock, grace + 100).policy(s, 'p1', grace + 101, true)).toBeNull();
});
it('leaves reserves and never mobilizes units, spends cards or launches missions', () => {
  let s = board();
  const paid = [];
  for (let n = 0; n < 35; n++) {
    const plan = developmentPlan(s, 'p1', data);
    if (plan.length) {
      const order = plan[0]![0]!;
      expect(['building.construct', 'building.upgrade']).toContain(order.type);
      const r = kernel.applyAction(s, order, { data, now: s.time });
      if (!r.ok) throw Error(r.code);
      paid.push(order.type);
      s = r.state;
    }
    const span = kernel.advanceTo(s, { data, now: s.time + 2 * HOUR });
    if (!span.ok) throw Error(span.code);
    s = span.state;
  }
  expect(paid.length).toBeGreaterThan(1);
  expect(s.players.p1!.claimedAt).toBeUndefined();
  const home = s.planets[s.capital!.p1!]!;
  expect(home.buildings.filter((b) => b.level >= 2).length).toBeGreaterThan(1);
  const poor = board();
  poor.players.p1!.resources = { metal: 1 };
  expect(developmentPlan(poor, 'p1', data)).toEqual([]);
});

it('discards a retained civilian order when the seat is taken before the next slice', () => {
  const state = board();
  const host = new SeatDevelopment(state, undefined, 0);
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
  const host = new SeatDevelopment(state, undefined, 0);
  host.join('p1');
  host.leave('p1', 100, 10);
  host.join('p1');
  host.leave('p1', grace + 101, 10);
  const saved = host.clock(
    { wallTime: grace + 200, gameTime: 0, timeScale: 3600, running: true },
    state,
  );
  const restored = new SeatDevelopment(state, JSON.parse(JSON.stringify(saved)), grace + 201);
  expect(restored.policy(state, 'p1', 2 * grace + 100, false)).toBeNull();
  expect(restored.policy(state, 'p1', 2 * grace + 101, false)).toBe('absent');
  restored.join('p1');
  expect(restored.policy(state, 'p1', 5 * grace, true)).toBeNull();
});
