import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Fleet, GameState } from '../../packages/shared-core/src/index';
import { badgeHit, drawFleetBadges, fleetBadgeBox } from './fleetBadges';
import { activeDock, dockingAngle } from './fleetDocking';
import { beginFleetFrame, rememberHull } from './fleetLosses';
import { clearMapOutcomes, receiveMapOutcomes } from './mapOutcomes';

const flags = vi.hoisted(() => ({ motion: true }));
vi.mock('./mapCamera', () => ({ unworld: (p: unknown) => p, viewWidth: () => 600 }));
vi.mock('./graphicsPrefs', () => ({ motionOn: () => flags.motion, glowOn: () => false }));

const make = (id: string, count: number) =>
  ({
    id,
    owner: 'p',
    location: 'base',
    movement: null,
    battleId: null,
    units: [{ unit: 'cruiser', count }],
  }) as Fleet;
const small = make('a', 7);
const base = make('b', 13);
const merged = make('b', 20);
const state = (...fleets: Fleet[]) =>
  ({
    time: 100,
    players: { p: {} },
    strikes: [],
    battles: {},
    planets: {},
    fleets: Object.fromEntries(fleets.map((f) => [f.id, f])),
  }) as unknown as GameState;
const event = { type: 'fleet.merged', payload: { from: 'a', into: 'b', owner: 'p', at: 'base' } };
let now = 0;

function frame(fleets: Fleet[], detailed = true) {
  const labels: string[] = [];
  const ctx = new Proxy(
    {
      globalAlpha: 1,
      canvas: { clientHeight: 600 },
      fillText: (s: string) => labels.push(s),
    },
    { get: (o, k) => Reflect.get(o, k) ?? (() => {}) },
  ) as unknown as CanvasRenderingContext2D;
  beginFleetFrame();
  const requests = fleets.map((fleet, i) => {
    const anchor = { x: 200, y: 200 + i * 44, ang: 0 };
    const color = '#36da84';
    rememberHull(fleet, anchor, 'cruiser', color, 1, true);
    return {
      fleet,
      anchor,
      color,
      ships: fleet.units[0]!.count,
      selected: false,
      planet: { x: 270, y: 222 },
      clash: 0,
      spread: 1,
    };
  });
  drawFleetBadges(ctx, requests, state(...fleets), 'p', now, detailed);
  return labels;
}

beforeEach(() => {
  clearMapOutcomes();
  flags.motion = true;
  now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('Path2D', class {});
  frame([base, small]);
});
afterEach(() => {
  clearMapOutcomes();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps the receiving orbit and count until contact, with no outgoing hit area', () => {
  const gone = fleetBadgeBox('a')!;
  receiveMapOutcomes(state(merged), 'p', [event]);
  now += 140;
  expect(dockingAngle(merged, Math.PI)).toBeCloseTo(Math.PI + Math.atan2(22, 70));
  expect(frame([merged])).toEqual(['7', '13']);
  expect(badgeHit(gone.cx, gone.cy, true)).toBeNull();
  const b = fleetBadgeBox('b')!;
  expect(badgeHit(b.cx, b.cy, true)?.id).toBe('b');
  expect(b.ships).toBe(20);
  now += 300;
  expect(frame([merged])).toEqual(['20']);
  now += 410;
  expect(dockingAngle(merged, Math.PI)).toBe(Math.PI);
  expect(activeDock(merged, now)).toBeUndefined();
});

it('follows into even when smaller and combines arrivals once using the live total', () => {
  const other = make('c', 4);
  frame([small, base, other]);
  const final = make('a', 24);
  const arrives = (from: string) => ({ ...event, payload: { ...event.payload, from, into: 'a' } });
  receiveMapOutcomes(state(final), 'p', [arrives('b'), arrives('b'), arrives('c')]);
  expect(activeDock(final, now)?.incoming.map((i) => i.id)).toEqual(['b', 'c']);
  expect(frame([final]).at(-1)).toBe('7');
  now += 500;
  expect(frame([final])).toEqual(['24']);
});

it('requires a confirmed local merge and both previous silhouettes', () => {
  receiveMapOutcomes(state(base, small), 'p', [event]);
  receiveMapOutcomes(state(merged), 'p', [
    { ...event, type: 'fleet.merge.pending' },
    { ...event, payload: { ...event.payload, owner: 'other' } },
    { ...event, payload: { ...event.payload, unobservedBy: 'p' } },
  ]);
  expect(activeDock(merged, now)).toBeUndefined();
  beginFleetFrame();
  receiveMapOutcomes(state(merged), 'p', [event]);
  expect(frame([merged])).toEqual(['20']);
});

it.each(['motion', 'session', 'zoom', 'combat', 'offscreen'])(
  'cancels docking on %s change',
  (mode) => {
    receiveMapOutcomes(state(merged), 'p', [event]);
    expect(activeDock(merged, now)).toBeDefined();
    if (mode === 'motion') flags.motion = false;
    if (mode === 'session') clearMapOutcomes();
    if (mode === 'zoom') frame([merged], false);
    if (mode === 'offscreen') frame([]);
    if (mode === 'combat') frame([{ ...merged, battleId: 'battle' }]);
    expect(frame([merged])).toEqual(['20']);
    expect(activeDock(merged, now)).toBeUndefined();
  },
);
