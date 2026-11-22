import { describe, expect, it } from 'vitest';
import { drawRingLights, ringLight } from './ringLight';

const KINDS = [
  'accretion_disk',
  'circumbinary_disk',
  'stellar_wind',
  'planetary_nebula',
  'corona',
  'dust_shell',
  'pulsar_wind',
  'black_hole',
];

/** The bearing (or radius) in [from, to) where the light burns brightest. */
function peak(f: (x: number) => number, from: number, to: number): number {
  let best = from;
  for (let x = from; x < to; x += (to - from) / 2000) if (f(x) > f(best)) best = x;
  return best;
}

describe('light running through the rings', () => {
  it('stays between dark and the bake stroke, and moves with the clock', () => {
    for (const kind of KINDS) {
      let moved = false;
      for (let r = 0; r <= 1.2; r += 0.1) {
        for (let a = -Math.PI; a <= Math.PI; a += 0.3) {
          for (const t of [0, 0.7, 13.1, 600]) {
            const v = ringLight(kind, r, a, t, 0.37)!;
            expect(v, kind).toBeGreaterThanOrEqual(0);
            expect(v, kind).toBeLessThanOrEqual(1);
          }
          if (ringLight(kind, r, a, 0, 0.37) !== ringLight(kind, r, a, 1.3, 0.37)) moved = true;
        }
      }
      expect(moved, kind).toBe(true);
    }
  });

  it('gives no light to provinces that are not rings', () => {
    expect(ringLight('nebula', 0.5, 0, 1)).toBeNull();
    expect(ringLight('rift', 0.5, 0, 1)).toBeNull();
    expect(ringLight('star', 0.5, 0, 1)).toBeNull();
  });

  it('turns the accretion disk faster on its inner orbits', () => {
    const turned = (r: number) => peak((a) => ringLight('accretion_disk', r, a, 1)!, 0, (2 * Math.PI) / 3);
    expect(turned(0.4)).toBeGreaterThan(turned(0.9) * 2);
  });

  it('carries the wind out from the star and lets the hole draw light in', () => {
    const wind = (t: number) => peak((r) => ringLight('stellar_wind', r, 0, t)!, 0, 0.4);
    expect(wind(0.4)).toBeGreaterThan(wind(0));
    const hole = (t: number) => peak((r) => ringLight('black_hole', r, 0, t)!, 0.05, 0.5);
    expect(hole(0.4)).toBeLessThan(hole(0));
  });

  it('sends the pulsar light along two opposite beams', () => {
    for (const t of [0, 1.7, 4.2]) {
      const beam = peak((a) => ringLight('pulsar_wind', 0.5, a, t)!, -Math.PI, Math.PI);
      expect(ringLight('pulsar_wind', 0.5, beam + Math.PI, t)).toBeCloseTo(ringLight('pulsar_wind', 0.5, beam, t)!, 3);
      expect(ringLight('pulsar_wind', 0.5, beam + Math.PI / 2, t)!).toBeLessThan(0.5);
    }
  });
});

function recorder() {
  const strokes: { alpha: number; blend: string }[] = [];
  const context = {
    globalAlpha: 0.8,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    strokeStyle: '',
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      strokes.push({ alpha: this.globalAlpha, blend: this.globalCompositeOperation });
    },
  };
  return { context, cx: context as unknown as CanvasRenderingContext2D, strokes };
}

describe('drawing the light', () => {
  const hole = {
    id: 'C5R5',
    kind: 'black_hole',
    color: '#a98bff',
    phase: 0.3,
    poly: [[0, 0], [200, 0], [200, 200], [0, 200]] as [number, number][],
    box: { x: 0, y: 0, width: 200, height: 200 },
    marker: { x: 100, y: 100 },
  };
  const geo = { at: { a: 1 }, nodes: [] };

  it('lights the hole on screen and leaves the canvas as it found it', () => {
    const { context, cx, strokes } = recorder();
    drawRingLights(cx, [hole], geo, { x: 0, y: 0, width: 400, height: 400 }, 1, 2500);
    expect(strokes.length).toBeGreaterThan(0);
    expect(strokes.every((s) => s.blend === 'screen' && s.alpha <= 0.8)).toBe(true);
    expect(context.globalAlpha).toBe(0.8);
    expect(context.globalCompositeOperation).toBe('source-over');
  });

  it('draws nothing off screen, too small to read, or without the map geometry', () => {
    for (const [sight, k, g] of [
      [{ x: 1000, y: 1000, width: 400, height: 400 }, 1, geo],
      [{ x: 0, y: 0, width: 400, height: 400 }, 0.1, geo],
      [{ x: 0, y: 0, width: 400, height: 400 }, 1, null],
    ] as const) {
      const { cx, strokes } = recorder();
      drawRingLights(cx, [hole], g, sight, k, 2500);
      expect(strokes).toHaveLength(0);
    }
  });
});
