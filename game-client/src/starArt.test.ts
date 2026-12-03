import { describe, expect, it } from 'vitest';

import { drawStar } from './starArt';

function ringRadii(kind: 'pulsar' | 'blue_giant', clockMs: number, count: number): number[] {
  const arcs: number[] = [];
  const noop = () => {};
  const ctx = {
    save: noop,
    restore: noop,
    beginPath: noop,
    stroke: noop,
    moveTo: noop,
    lineTo: noop,
    ellipse: noop,
    bezierCurveTo: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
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
  ] as const)(
    'keeps every $kind ring in its orbit for negative and positive phases',
    ({ kind, count, speed, inner, outer }) => {
      const period = (1000 * count) / speed;
      for (const clockMs of [-18784, -2000, -1, 0, 1, 27500]) {
        const radii = ringRadii(kind, clockMs, count);
        expect(radii).toHaveLength(count);
        for (let i = 0; i < count; i++) {
          const phase = (((clockMs / period + i / count) % 1) + 1) % 1;
          expect(radii[i]).toBeCloseTo(inner + (outer - inner) * phase, 8);
        }
      }
    },
  );
});

describe('a boiling star (owner 2026-12-03)', () => {
  /** Every point the star draws, as the canvas receives it. */
  function points(kind: 'yellow_dwarf' | 'red_giant' | 'blue_giant', clockMs: number): number[][] {
    const out: number[][] = [];
    const noop = () => {};
    const at = (...xy: number[]) => void out.push(xy);
    const ctx = {
      save: noop,
      restore: noop,
      beginPath: noop,
      stroke: noop,
      lineWidth: 1,
      strokeStyle: '',
      lineCap: '',
      setLineDash: noop,
      moveTo: at,
      lineTo: at,
      arc(x: number, y: number, radius: number) {
        if (radius < 0) throw new RangeError('Canvas arc radius is negative');
        out.push([x + radius, y]);
      },
      ellipse(x: number, y: number, rx: number, ry: number) {
        if (rx < 0 || ry < 0) throw new RangeError('Canvas ellipse radius is negative');
        out.push([x, y]);
      },
      bezierCurveTo: (...xy: number[]) => void out.push(xy),
      createLinearGradient: () => ({ addColorStop: noop }),
    };
    drawStar(ctx as unknown as CanvasRenderingContext2D, 0, 0, 20, kind, clockMs);
    return out;
  }

  it.each(['yellow_dwarf', 'red_giant', 'blue_giant'] as const)(
    '%s boils within reach of its body at any clock, negative phases included',
    (kind) => {
      for (const clockMs of [-18784, -1, 0, 1, 4321, 27500, 123456]) {
        for (const p of points(kind, clockMs)) {
          for (const v of p) expect(Number.isFinite(v)).toBe(true);
          // Rays, prominences and an eruption's front all stay within a few radii.
          expect(Math.hypot(p[0]!, p[1]!)).toBeLessThan(20 * 4);
        }
      }
    },
  );

  it('the surface moves with the clock, and a frozen clock draws the same frame', () => {
    expect(points('red_giant', 1000)).toEqual(points('red_giant', 1000));
    expect(points('red_giant', 1000)).not.toEqual(points('red_giant', 1500));
  });
});
