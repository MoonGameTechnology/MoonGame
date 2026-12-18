import { beforeEach, expect, it, vi } from 'vitest';
import type { DomainEvent, GameState } from '../../packages/shared-core/src/index';
import { clearMapOutcomes, drawMapOutcomes, mapHullCount, receiveMapOutcomes } from './mapOutcomes';
import { groundRoundLoss } from './groundRoundFeedback';
import { paintMapOutcome } from './paintMapOutcome';

const visible = vi.hoisted(() => ({ node: true, fleet: true, motion: false }));
vi.mock('./mapFog', () => ({
  known: () => visible.node,
  fleetSeen: () => visible.fleet,
  battleKnown: () => visible.node,
}));
vi.mock('./mapCamera', () => ({
  visible: () => true,
  world: (p: unknown) => p,
  unworld: (p: unknown) => p,
}));
vi.mock('./fleetGeometry', () => ({ fleetAnchor: () => ({ x: 21, y: 34 }) }));
vi.mock('./graphicsPrefs', () => ({ motionOn: () => visible.motion }));
vi.mock('./paintMapOutcome', () => ({ LAUNCH_ARRIVAL: 0.68, paintMapOutcome: vi.fn() }));
const state = {
  fleets: { f: { id: 'f', location: 'p', owner: 'blue' } },
  planets: { p: { id: 'p', position: { x: 10, y: 10 } } },
  battles: {},
  players: {},
} as unknown as GameState;
const ctx = {} as CanvasRenderingContext2D;
const shot: DomainEvent = {
  type: 'planet.bombarded',
  payload: { planetId: 'p', fleetId: 'f', buildingsHit: ['mine'] },
};

beforeEach(() => {
  visible.node = visible.fleet = true;
  visible.motion = false;
  clearMapOutcomes();
  vi.clearAllMocks();
});

it('uses the visible firing fleet and the actual target, and checks current fog again at draw time', () => {
  receiveMapOutcomes(state, 'blue', [shot]);
  drawMapOutcomes(state, ctx, performance.now());
  expect(paintMapOutcome).toHaveBeenCalledWith(
    ctx,
    { kind: 'bombard', glyphs: '❒' },
    { x: 21, y: 34 },
    { x: 10, y: 10 },
    expect.any(Number),
    false,
  );
  visible.fleet = false;
  drawMapOutcomes(state, ctx, performance.now());
  expect(paintMapOutcome).toHaveBeenCalledTimes(1);
});

it('never replays a hidden volley once the viewer gains sight or an expired one after resume', () => {
  visible.node = false;
  receiveMapOutcomes(state, 'blue', [shot]);
  visible.node = true;
  drawMapOutcomes(state, ctx, performance.now());
  receiveMapOutcomes(state, 'blue', [shot]);
  drawMapOutcomes(state, ctx, performance.now() + 2000);
  expect(paintMapOutcome).not.toHaveBeenCalled();
});

it('records zero separately from missing intel and clears loss figures across matches', () => {
  const event = {
    type: 'combat.round',
    payload: {
      phase: 'ground',
      battleId: 'b',
      round: 3,
      location: 'p',
      sides: [
        { owner: 'blue', impact: { lost: 0 } },
        { owner: null, impact: { lost: 2 } },
      ],
    },
  };
  receiveMapOutcomes(state, 'blue', [event]);
  expect(groundRoundLoss('b', 0, 'blue', 3)).toBe(0);
  expect(groundRoundLoss('b', 1, null, 3)).toBe(2);
  expect(groundRoundLoss('b', 1, 'blue', 3)).toBeUndefined();
  expect(groundRoundLoss('b', 1, null, 4)).toBeUndefined();
  clearMapOutcomes();
  expect(groundRoundLoss('b', 1, null, 3)).toBeUndefined();
});

it('adds launched hulls to the receiving badge on arrival and shows the total immediately with reduced motion', () => {
  visible.motion = true;
  receiveMapOutcomes(state, 'blue', [
    {
      type: 'ship.launched',
      payload: { planetId: 'p', owner: 'blue', fleetId: 'f', count: 2, unit: 'scout' },
    },
  ]);
  const now = performance.now();
  expect(mapHullCount('f', 7, now)).toBe(5);
  expect(mapHullCount('another', 7, now)).toBe(7);
  expect(mapHullCount('f', 7, now + 1000)).toBe(7);
  visible.motion = false;
  expect(mapHullCount('f', 7, now)).toBe(7);
});

it('draws a confirmed aircraft loss after removal and drops it on switching maps', async () => {
  const { paintWingHit } = await import('./aircraftImpactArt');
  const at = performance.now();
  const hit = { type: 'pd.fired', payload: { targetOwner: 'blue', strikeId: 'gone',
    impact: { x: 55, y: 63 }, damage: 15, downed: 1 } };
  receiveMapOutcomes(state, 'other', [hit]);
  drawMapOutcomes(state, ctx, at + 100);
  expect(paintWingHit).not.toHaveBeenCalled();
  receiveMapOutcomes(state, 'blue', [hit]);
  drawMapOutcomes(state, ctx, at + 100);
  expect(paintWingHit).toHaveBeenCalledWith(ctx, expect.objectContaining({ downed: 1 }), null,
    hit.payload.impact, expect.any(Number), false);
  clearMapOutcomes();
  drawMapOutcomes(state, ctx, at + 200);
  expect(paintWingHit).toHaveBeenCalledTimes(1);
});

it('traces nonlethal return fire from the surviving sortie that was just intercepted', async () => {
  const { paintWingHit } = await import('./aircraftImpactArt');
  const p = { owner: 'blue', targetOwner: 'red', downed: 0, damage: 2 };
  const attacker = { x: 80, y: 92 }, defender = { x: 90, y: 41 };
  receiveMapOutcomes(state, 'blue', [
    { type: 'shuttle.intercepted', payload: { ...p, strikeId: 'air2', impact: defender } },
    { type: 'shuttle.repelled', payload: { ...p, strikeId: 'air1', targetId: 'air2', impact: attacker } },
  ]);
  drawMapOutcomes(state, ctx, performance.now() + 150);
  expect(paintWingHit).toHaveBeenCalledWith(ctx, expect.objectContaining({ downed: 0 }), defender,
    attacker, expect.any(Number), false);
});

vi.mock('./aircraftImpactArt', async importOriginal => ({
  ...await importOriginal<typeof import('./aircraftImpactArt')>(), paintWingHit: vi.fn(),
}));

it('times an aircraft loss to the first tracer only when the shooter is visible', async () => {
  const { paintWingHit } = await import('./aircraftImpactArt');
  const { defenseContact } = await import('./aircraftImpacts');
  visible.motion = true;
  const event = { type: 'pd.fired', payload: { fleetId: 'f', owner: 'blue', strikeId: 'gone',
    impact: { x: 55, y: 63 }, damage: 15, downed: 1 } };
  receiveMapOutcomes(state, 'blue', [event]);
  const start = defenseContact(event)!.at;
  drawMapOutcomes(state, ctx, start + 100);
  drawMapOutcomes(state, ctx, start + 220);
  expect(vi.mocked(paintWingHit).mock.calls[0]?.[4]).toBeLessThan(0);
  expect(vi.mocked(paintWingHit).mock.calls[1]?.[4]).toBeGreaterThan(0);
});

it('targets the visible aircraft on its patrol circle, not the station marker', async () => {
  const { defenseContact, rememberSeenPatrol } = await import('./aircraftImpacts');
  visible.motion = true;
  const impact = { x: 25, y: 30 };
  const event = { type: 'pd.fired', payload: { fleetId: 'f', owner: 'blue', targetOwner: 'red',
    strikeId: 'foreign', impact, damage: 15, downed: 0 } };
  rememberSeenPatrol('red', impact, { x: 34, y: 17, heading: 1 });
  receiveMapOutcomes(state, 'blue', [event]);
  expect(defenseContact(event)?.impact).toMatchObject({ x: 34, y: 17 });
  clearMapOutcomes();
  const next = { ...event };
  receiveMapOutcomes(state, 'blue', [next]);
  expect(defenseContact(next)?.impact).toEqual(impact);
});
