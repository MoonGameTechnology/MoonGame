import { describe, expect, it } from 'vitest';
import {
  createInitialState,
  createKernel,
  parseGameData,
  type GameModule,
} from '@void/shared-core';
import { MatchRoom } from './matchRoom';
import { preparationClock } from './matchClock';
import { snapshotOf } from './persistence';
import type { MatchSnapshot } from './store';

const data = parseGameData({
  version: 't',
  resources: ['credits'],
  units: {},
  factions: {},
  buildings: {},
  events: {},
  sectors: {},
  planetTypes: {},
});
const module: GameModule = {
  id: 'clock-proof',
  version: '1',
  setup(api) {
    api.onAction('arm', (_, h) => {
      h.schedule(h.ctx.now + 3_600_000, 'paid', {});
    });
    api.on('paid', (_, h) => {
      h.state.players.p!.resources.credits! += 1;
    });
  },
};
const initial = () => ({
  ...createInitialState({ seed: 'clock', version: { data: 't', manifest: 't' } }),
  players: {
    p: { id: 'p', name: 'P', faction: 'p', status: 'active' as const, resources: { credits: 0 } },
  },
});

describe('durable room clock', () => {
  it('keeps live and restored clocks equal after a backward wall-clock correction', () => {
    let wall = 100_000;
    const make = (snap?: MatchSnapshot) => new MatchRoom({
      id: 'clock', initialState: snap?.state ?? initial(), kernel: createKernel([]), data,
      now: () => wall, initiallyStarted: true, timeScale: 24, initialClock: snap?.clock,
    });
    const live = make();
    wall += 10_000;
    expect(snapshotOf(live).clock?.gameTime).toBe(240_000);
    wall -= 5000;
    const corrected = snapshotOf(live);
    expect(corrected.clock?.gameTime).toBe(240_000);
    wall += 1000;
    const restarted = make(corrected);
    expect(snapshotOf(live).clock?.gameTime).toBe(snapshotOf(restarted).clock?.gameTime);
    expect(snapshotOf(live).clock?.gameTime).toBe(264_000);
    wall += 1000;
    expect(snapshotOf(live).clock?.gameTime).toBe(snapshotOf(restarted).clock?.gameTime);
    expect(snapshotOf(live).clock?.gameTime).toBe(288_000);
  });

  it('keeps idle elapsed time and downtime at the saved scale, then uses the new scale', () => {
    let wall = 100_000;
    const make = (snap?: MatchSnapshot, scale = 24) =>
      new MatchRoom({
        id: 'clock',
        initialState: snap?.state ?? initial(),
        kernel: createKernel([module]),
        data,
        now: () => wall,
        initiallyStarted: true,
        timeScale: scale,
        initialClock: snap?.clock,
      });
    const first = make();
    wall += 60_000;
    const snap = snapshotOf(first); // no actions/ticks: state.time still zero
    expect(snap.state.time).toBe(0);
    wall += 20_000;
    const restarted = make(snap, 2);
    expect(snapshotOf(restarted).clock?.gameTime).toBe(80_000 * 24);
    wall += 1000;
    expect(snapshotOf(restarted).clock?.gameTime).toBe(80_000 * 24 + 2000);
    wall -= 5000; // NTP correction must not rewind an already observed clock
    expect(snapshotOf(restarted).clock?.gameTime).toBe(80_000 * 24 + 2000);
  });

  it('eight hours across a crash processes the scheduled effect once, matching continuous time', () => {
    let wall = 100_000;
    const make = (snap?: MatchSnapshot) =>
      new MatchRoom({
        id: 'clock',
        initialState: snap?.state ?? initial(),
        kernel: createKernel([module]),
        data,
        now: () => wall,
        initiallyStarted: true,
        initialClock: snap?.clock,
        initialSeq: snap?.seq,
      });
    const continuous = make();
    continuous.submitAction('p', {
      id: 'arm:1',
      type: 'arm',
      playerId: 'p',
      issuedAt: 0,
      payload: {},
    });
    const snap = snapshotOf(continuous);
    for (let h = 1; h <= 8; h++) {
      wall = 100_000 + h * 3_600_000;
      continuous.tick();
    }
    const restarted = make(snap);
    restarted.tick();
    expect(restarted.state).toEqual(continuous.state);
    expect(restarted.state.players.p!.resources.credits).toBe(1);
    const again = make(snapshotOf(restarted));
    again.tick();
    expect(again.state.players.p!.resources.credits).toBe(1);
  });

  it.each([1, 24])('starts at the same real deadline at ×%i across joins and restarts', async scale => {
    let wall = 100_000;
    const seed = preparationClock(2, 0, scale, wall)!;
    const make = (snap?: MatchSnapshot) => new MatchRoom({
      id: 'prepared', initialState: snap?.state ?? initial(), kernel: createKernel([module]), data,
      now: () => wall, initiallyStarted: true, timeScale: scale, initialClock: snap?.clock ?? seed,
    });
    const room = make();
    expect(room.msUntilNextEvent()).toBe(120_000);
    wall += 40_000;
    const paused = snapshotOf(room);
    expect(paused.clock).toMatchObject({ gameTime: 0, startsAt: 220_000, running: false });
    const restored = make(paused);
    const messages: Record<string, unknown>[] = [];
    const peer = { send: (msg: string) => messages.push(JSON.parse(msg)) };
    restored.addPeer('p', peer);
    expect(messages[0]).toMatchObject({ type: 'welcome', waiting: true, preparationRemainingMs: 80_000 });
    const order = { id: 'early', type: 'arm', playerId: 'p', issuedAt: 0, payload: {} };
    expect(restored.submitAction('p', order, peer)).toMatchObject({ ok: false, code: 'E_MATCH_PREPARING' });
    expect(await restored.submitServerAction('p', { ...order, id: 'bot' })).toMatchObject({ code: 'E_MATCH_PREPARING' });
    wall = 219_999;
    expect(restored.tick()).toBe(false);
    expect(restored.state.scheduled).toEqual([]);
    expect(restored.msUntilNextEvent()).toBe(1);
    wall++;
    restored.tick();
    expect(messages.at(-1)).toMatchObject({ type: 'delta', serverTime: 0 });
    expect(messages.at(-1)).not.toHaveProperty('waiting');
    expect(restored.isClockRunning).toBe(true);
    expect(restored.submitAction('p', { ...order, id: 'started' }, peer).ok).toBe(true);
    wall += 5000;
    expect(snapshotOf(restored).clock?.gameTime).toBe(5000 * scale);
    const late = make(paused); // process stayed down through the deadline; nobody had joined
    expect(snapshotOf(late).clock?.gameTime).toBe(5000 * scale);
    expect(snapshotOf(make(snapshotOf(late))).clock?.gameTime).toBe(5000 * scale);
  });

  it('does not charge downtime to a lobby that has not started', () => {
    let wall = 100_000;
    const opts = {
      id: 'lobby',
      initialState: initial(),
      kernel: createKernel([]),
      data,
      now: () => wall,
      manualStart: true,
    };
    const snap = snapshotOf(new MatchRoom(opts));
    wall += 8 * 3_600_000;
    const restored = new MatchRoom({ ...opts, initialState: snap.state, initialClock: snap.clock });
    expect(restored.isClockRunning).toBe(false);
    expect(snapshotOf(restored).clock?.gameTime).toBe(0);
  });
});
