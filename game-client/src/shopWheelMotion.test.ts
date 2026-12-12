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
  expect(target % 360).toBeCloseTo(720 / 7);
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

it('allows a fast receipt to finish the launch before braking', () => {
  vi.useFakeTimers();
  const paint = vi.fn(() => spin.land(3, 9));
  const spin = wheelMotion(paint);
  spin.start(true);
  spin.land(3, 9);
  spin.land(3, 9);
  expect(spin.read().phase).toBe('spinning');
  vi.advanceTimersByTime(900);
  expect(spin.read().phase).toBe('landing');
  expect(paint).toHaveBeenCalledTimes(1);
  vi.runAllTimers();
  expect(spin.read().phase).toBe('won');
  expect(spin.read().to % 360).toBeCloseTo(120);
});
