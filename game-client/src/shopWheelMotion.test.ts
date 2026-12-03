import { afterEach, expect, it, vi } from 'vitest';
import { wheelMotion } from './shopWheelMotion';

afterEach(() => vi.useRealTimers());
it('keeps spinning until the receipt, brakes onto its sector and reveals once', () => {
  vi.useFakeTimers();
  const paint = vi.fn();
  const spin = wheelMotion(paint);
  spin.start(true);
  vi.advanceTimersByTime(2800);
  expect(spin.read().phase).toBe('spinning');
  spin.land(2, 7);
  const target = spin.read().to;
  expect(target % 360).toBeCloseTo(360 - 720 / 7);
  spin.land(2, 7);
  expect(spin.read().phase).toBe('landing');
  vi.runAllTimers();
  expect(spin.read().phase).toBe('won');
  expect(paint).toHaveBeenCalledTimes(1);
  spin.start(true);
  expect(spin.read().from).toBeCloseTo(target % 360);
  spin.land(0, 7);
  spin.reset();
  vi.runAllTimers();
  expect(paint).toHaveBeenCalledTimes(1);
  spin.start(false);
  spin.land(6, 7);
  expect(spin.read().phase).toBe('won');
});
