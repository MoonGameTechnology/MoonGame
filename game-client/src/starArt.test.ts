import { describe, expect, it } from 'vitest';

import { drawStar } from './starArt';

function ringRadii(kind: 'pulsar' | 'blue_giant', clockMs: number, count: number): number[] {
  const arcs: number[] = [];
  const noop = () => {};
  const ctx = {
    save: noop, restore: noop, beginPath: noop, stroke: noop, moveTo: noop, lineTo: noop,
    arc(_x: number, _y: number, radius: number) {
      if (radius < 0) throw new RangeError('Canvas arc radius is negative');
      arcs.push(radius);
    },
  };
  drawStar(ctx as unknown as CanvasRenderingContext2D, 0, 0, 10, kind, clockMs);
  // Waves are followed by the star's outline.
  return arcs.slice(0, count);
}

describe('stellar waves with a position-dependent animation clock', () => {
  it.each([
    { kind: 'pulsar', count: 3, speed: 0.9, inner: 4, outer: 19 },
    { kind: 'blue_giant', count: 4, speed: 0.35, inner: 12, outer: 24 },
  ] as const)('keeps every $kind ring in its orbit for negative and positive phases', ({
    kind, count, speed, inner, outer,
  }) => {
    const period = 1000 * count / speed;
    for (const clockMs of [-18784, -2000, -1, 0, 1, 27500]) {
      const radii = ringRadii(kind, clockMs, count);
      expect(radii).toHaveLength(count);
      for (let i = 0; i < count; i++) {
        const phase = ((clockMs / period + i / count) % 1 + 1) % 1;
        expect(radii[i]).toBeCloseTo(inner + (outer - inner) * phase, 8);
      }
    }
  });
});
