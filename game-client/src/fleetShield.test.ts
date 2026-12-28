import { beforeEach, expect, it } from 'vitest';
import type { Fleet } from '../../packages/shared-core/src/index';
import { beginShieldFrame, clearShieldFrames, shieldRecoveryAge } from './fleetShield';

const ship = { unit: 'cruiser', count: 2, modules: ['shield_booster'] };
const fleet = { id: 'a', owner: 'p1', units: [ship], battleId: null } as Fleet;
function step(t: number, cur: number, change: Partial<Fleet> = {}, max = 15) {
  beginShieldFrame();
  return shieldRecoveryAge({ ...fleet, ...change }, { cur, max }, t, t);
}

beforeEach(clearShieldFrames);

it('starts on real fractional regeneration once, rearms only after damage and stops in battle', () => {
  expect(step(0, 0)).toBeUndefined();
  expect(step(100, 0)).toBeUndefined();
  expect(step(200, 0.01)).toBe(0);
  expect(step(400, 0.03)).toBeCloseTo(0.2);
  for (let t = 500; t <= 3000; t += 250) step(t, t / 1000);
  expect(step(3100, 3.1)).toBeUndefined();
  expect(step(3200, 1)).toBeUndefined();
  expect(step(3300, 1.1)).toBe(0);
  expect(step(3400, 1.2, { battleId: 'b' })).toBeUndefined();
});

it('does not replay a charge after fog, a long pause, another match or the middle of a rise', () => {
  step(0, 0);
  beginShieldFrame();
  expect(step(100, 0.01)).toBeUndefined();
  expect(step(200, 0.02)).toBeUndefined();
  step(300, 0);
  expect(step(1200, 0.1)).toBeUndefined();
  step(1300, 0);
  clearShieldFrames();
  expect(step(1400, 0.1)).toBeUndefined();
});

it('does not confuse refits, joining, splitting, casualties or loading with regeneration', () => {
  for (const change of [{ count: 3 }, { count: 1 }, { unit: 'frigate' }]) {
    step(0, 0);
    expect(step(100, 0.1, { units: [{ ...ship, ...change }] })).toBeUndefined();
  }
  step(0, 0);
  expect(step(100, 0.2, {}, 18)).toBeUndefined();
  step(0, 0);
  expect(step(100, 0.2, { landing: [{ unit: 'tank', count: 1 }] })).toBeUndefined();
});
