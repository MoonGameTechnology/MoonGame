import { beforeEach, expect, it, vi } from 'vitest';
import type { DomainEvent, GameState } from '../../packages/shared-core/src/index';
import { clearSalvage, drawSalvage, receiveSalvage } from './salvageBeam';
import { paintSalvage } from './salvageBeamArt';

const viewer = vi.hoisted(() => ({ motion: true, seesFleet: true, knowsNode: false }));
vi.mock('./mapCamera', () => ({
  world: (p: unknown) => p, unworld: (p: unknown) => p, visible: () => true,
}));
vi.mock('./fleetGeometry', () => ({ fleetAnchor: () => ({ x: 30, y: 40 }) }));
vi.mock('./fleetLosses', () => ({ lostHullPoint: (id: string) => id === 'wreck' ? { x: 88, y: 41 } : undefined }));
vi.mock('./mapFog', () => ({ known: () => viewer.knowsNode, fleetSeen: () => viewer.seesFleet }));
vi.mock('./graphicsPrefs', () => ({ motionOn: () => viewer.motion }));
vi.mock('./salvageBeamArt', () => ({ paintSalvage: vi.fn() }));

const game = {
  fleets: { other: { owner: 'ally' }, winner: { owner: 'me' } },
  planets: { p: { position: { x: 600, y: 900 }, owner: 'me' } },
} as unknown as GameState;
const battle = {
  type: 'battle.resolved',
  payload: { location: 'p', winners: ['me', 'ally'], fleets: ['other', 'winner', 'wreck'], phase: 'orbital' },
};
const paid = (n: number, playerId = 'me') => ({
  type: 'salvage.paid', payload: { location: 'p', playerId, resources: { metal: n } },
});
const receive = (...events: DomainEvent[]) => receiveSalvage(game, 'me', events, 0);
const ctx = {} as CanvasRenderingContext2D;
const draw = (t = 710) => drawSalvage(game, ctx, t);

beforeEach(() => {
  clearSalvage();
  vi.clearAllMocks();
  Object.assign(viewer, { motion: true, seesFleet: true, knowsNode: false });
});

it('collects my two payouts in one beam, at the actual visible lane wreck', () => {
  receive(paid(3), battle, paid(80, 'ally'), paid(5));
  draw();
  expect(paintSalvage).toHaveBeenCalledTimes(1);
  expect(paintSalvage).toHaveBeenCalledWith(ctx, { x: 88, y: 41 }, { x: 30, y: 40 }, expect.any(Number), '+8❒');
  draw(4000);
  expect(paintSalvage).toHaveBeenCalledTimes(1);
});
it('does not imply a payout when there is none or reveal another player’s reward', () => {
  receive(battle, paid(0), paid(6, 'ally'));
  receive(battle);
  receive(paid(2));
  draw();
  expect(paintSalvage).not.toHaveBeenCalled();
});
it('drops hidden, interrupted and previous-session cues', () => {
  receive(battle, paid(5));
  viewer.seesFleet = false;
  draw();
  viewer.seesFleet = true;
  draw();
  receive(battle, paid(5));
  clearSalvage();
  draw();
  viewer.motion = false;
  receive(battle, paid(5));
  viewer.motion = true;
  draw();
  expect(paintSalvage).not.toHaveBeenCalled();
});
it('uses the visible captured world when a ground battle has no surviving carrier', () => {
  const ground = { type: battle.type, payload: { location: 'p', winners: ['me'], phase: 'ground' } };
  receive(ground, paid(3));
  viewer.knowsNode = true;
  draw();
  expect(paintSalvage).not.toHaveBeenCalled();
  receive(ground, paid(3));
  draw();
  expect(paintSalvage).toHaveBeenCalledTimes(1);
});
