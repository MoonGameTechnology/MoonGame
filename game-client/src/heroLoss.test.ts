import { beforeEach, expect, it, vi } from 'vitest';
import { createInitialState, type Fleet, type Hero } from '../../packages/shared-core/src/index';
import {
  beginFleetFrame,
  clearFleetLosses,
  drawFleetLosses,
  receiveFleetLosses,
  rememberHeroPortrait,
  rememberHull,
} from './fleetLosses';
import { paintFleetLoss, paintHeroLoss } from './fleetLossArt';

const flags = vi.hoisted(() => ({ motion: true, offset: 0 }));
vi.mock('./mapCamera', () => ({
  visible: () => true,
  unworld: ({ x, y }: { x: number; y: number }) => ({ x: x - flags.offset, y }),
  world: ({ x, y }: { x: number; y: number }) => ({ x: x + flags.offset, y }),
}));
vi.mock('./mapFog', () => ({ known: () => true }));
vi.mock('./graphicsPrefs', () => ({ motionOn: () => flags.motion }));
vi.mock('./fleetLossArt', () => ({
  LOSS_MS: 1800,
  HERO_LOSS_MS: 1000,
  paintHeroLoss: vi.fn(),
  paintFleetLoss: vi.fn(),
}));

const ctx = {} as CanvasRenderingContext2D;
const death = { type: 'hero.died', payload: { owner: 'blue', heroId: 'h' } };
const fleetDeath = { type: 'fleet.destroyed', payload: { owner: 'blue', fleetId: 'f' } };
const fleet = { id: 'f', owner: 'blue' } as Fleet;
const hero = { id: 'h', fleetId: 'f', archetype: 'commander', owner: 'blue' } as Hero;
const state = {
  ...createInitialState({ seed: 'hero-loss', version: { data: '1', manifest: '1' } }),
  fleets: { f: fleet },
  heroes: { h: { ...hero, alive: false, fleetId: undefined } },
};

function seen(shape: 'flagshipCommand' | 'cruiser' = 'flagshipCommand') {
  beginFleetFrame();
  const anchor = { x: 120, y: 210, ang: 1 };
  rememberHull(fleet, anchor, shape, '#6dffba', 1, true);
  // A second portrait can push the hero above the usual position.
  const box = { heroId: 'h', x: 91, y: 38, width: 58, height: 68 };
  rememberHeroPortrait(fleet.id, hero, anchor, box, 'face');
}
beforeEach(() => {
  clearFleetLosses();
  vi.clearAllMocks();
  Object.assign(flags, { motion: true, offset: 0 });
  seen();
});

it('shatters only the old flagship on a surviving fleet, at the actual portrait offset', () => {
  receiveFleetLosses(state, 'blue', [death], 100);
  receiveFleetLosses(state, 'blue', [death], 100);
  flags.offset = 15;
  drawFleetLosses(ctx, 210);
  expect(paintHeroLoss).toHaveBeenCalledTimes(1);
  expect(paintHeroLoss).toHaveBeenCalledWith(
    ctx,
    expect.objectContaining({ dy: -138, commander: 'face', archetype: 'commander' }),
    { x: 135, y: 210 },
    110,
    expect.objectContaining({ shape: 'flagshipCommand' }),
  );
  expect(paintFleetLoss).not.toHaveBeenCalled();
  drawFleetLosses(ctx, 1300);
  expect(paintHeroLoss).toHaveBeenCalledTimes(1);
});

it('does not break the same ship twice if the entire fleet was lost first', () => {
  receiveFleetLosses({ ...state, fleets: {} }, 'blue', [fleetDeath, death], 100);
  drawFleetLosses(ctx, 200);
  expect(paintFleetLoss).toHaveBeenCalledTimes(1);
  expect(paintHeroLoss).toHaveBeenCalledWith(
    ctx,
    expect.anything(),
    expect.anything(),
    100,
    undefined,
  );
});

it('keeps the surviving dominant escort intact', () => {
  seen('cruiser');
  receiveFleetLosses(state, 'blue', [death], 100);
  drawFleetLosses(ctx, 200);
  expect(paintHeroLoss).toHaveBeenCalledWith(
    ctx,
    expect.anything(),
    expect.anything(),
    100,
    undefined,
  );
  expect(paintFleetLoss).not.toHaveBeenCalled();
});

it('requires a confirmed own death, a still-dead hero and a portrait in the last frame', () => {
  receiveFleetLosses(state, 'red', [death], 100);
  receiveFleetLosses(
    { ...state, heroes: { h: { ...hero, owner: 'red', alive: false } } },
    'blue',
    [death],
    100,
  );
  receiveFleetLosses(
    state,
    'blue',
    [{ ...death, payload: { ...death.payload, unobservedBy: 'blue' } }],
    100,
  );
  receiveFleetLosses(state, 'blue', [{ ...death, type: 'hero.demobilized' }], 100);
  receiveFleetLosses({ ...state, heroes: { h: { ...hero, alive: true } } }, 'blue', [death], 100);
  beginFleetFrame();
  receiveFleetLosses(state, 'blue', [death], 100);
  drawFleetLosses(ctx, 200);
  expect(paintHeroLoss).not.toHaveBeenCalled();
});

it('drops queued emblems when disabling motion or leaving the match', () => {
  receiveFleetLosses(state, 'blue', [death], 100);
  flags.motion = false;
  drawFleetLosses(ctx, 200);
  flags.motion = true;
  drawFleetLosses(ctx, 240);
  seen();
  receiveFleetLosses(state, 'blue', [death], 250);
  clearFleetLosses();
  drawFleetLosses(ctx, 320);
  expect(paintHeroLoss).not.toHaveBeenCalled();
});
