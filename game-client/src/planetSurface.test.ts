import { afterEach, expect, it, vi } from 'vitest';
import { SPHERE_PERIOD_MS, sphereFrame } from '../../packages/client/src/holoSphere';
import { oceanicSky } from './oceanicArt';
import { planetNoise, WIDTH } from './planetTexture';
import { drawPlanetSurface, planetFrame } from './planetSurface';

afterEach(() => vi.unstubAllGlobals());

it('surfaces repeat only after all eight meridian cycles', () => {
  const turn = SPHERE_PERIOD_MS;
  expect(sphereFrame(turn / 8)).toBe(sphereFrame(0));
  expect(planetFrame(turn / 8)).not.toBe(planetFrame(0));
  for (const t of [-400, 0, 9600, 22000]) {
    expect(planetFrame(t)).toBe(planetFrame(t + turn));
  }
});

it('caches a stationary globe, changes owner tint and recycles its surfaces', () => {
  const uploads: Uint8ClampedArray[] = [];
  const createElement = vi.fn(() => {
    const canvas = {
      getContext: () => ({
        canvas,
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h) }),
        putImageData: (img: ImageData) => uploads.push(img.data.slice()),
      }),
    };
    return canvas;
  });
  vi.stubGlobal('document', { createElement });
  const ctx = { globalAlpha: 0.4, drawImage: vi.fn() };
  const paint = (ms: number, color = '#3ad17a', type: 'terran' | 'barren' | 'oceanic' = 'terran') =>
    drawPlanetSurface(
      ctx as unknown as CanvasRenderingContext2D,
      color,
      48,
      62,
      20,
      ms,
      0.65,
      type,
    );
  expect(paint(0)).toBe(true);
  expect(ctx.globalAlpha).toBe(0.4);
  expect(ctx.drawImage.mock.calls[0]!.slice(5)).toEqual([28, 42, 40, 40]);
  paint(0);
  paint(SPHERE_PERIOD_MS);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]![3]).toBe(0);
  paint(0, '#ff4444');
  const green = uploads[0]!,
    red = uploads[1]!;
  expect(green.some((v, i) => i % 4 === 1 && v > red[i]!)).toBe(true);
  expect(green.some((v, i) => i % 4 === 0 && v < red[i]!)).toBe(true);
  expect(green.every((v, i) => i % 4 !== 3 || v === red[i])).toBe(true);
  paint(SPHERE_PERIOD_MS / 8);
  expect(green.some((v, i) => v !== uploads[2]![i])).toBe(true);
  paint(0, '#3ad17a', 'barren');
  paint(SPHERE_PERIOD_MS, '#3ad17a', 'barren');
  expect(uploads).toHaveLength(4);
  const cratered = uploads[3]!;
  expect(cratered.every((v, i) => i % 4 !== 3 || green[i] === v)).toBe(true);
  expect(cratered.some((v, i) => v !== green[i])).toBe(true);
  paint(SPHERE_PERIOD_MS / 8, '#3ad17a', 'barren');
  expect(cratered.some((v, i) => v !== uploads[4]![i])).toBe(true);
  paint(0, '#ff4444', 'barren');
  expect(cratered.some((v, i) => i % 4 === 0 && v < uploads[5]![i]!)).toBe(true);
  paint(0, '#3ad17a', 'oceanic');
  paint(SPHERE_PERIOD_MS, '#3ad17a', 'oceanic');
  expect(uploads).toHaveLength(7);
  const ocean = uploads[6]!;
  expect(ocean.some((v, i) => v !== green[i])).toBe(true);
  expect(ocean.some((v, i) => v !== cratered[i])).toBe(true);
  expect(ocean.every((v, i) => i % 4 !== 3 || green[i] === v)).toBe(true);
  for (let t = 0; t < SPHERE_PERIOD_MS; t += 96) paint(t);
  expect(createElement.mock.calls.length).toBeLessThanOrEqual(64);
});

it('turns the clouds even in surface coordinates and restores them on rewind', () => {
  const sky = oceanicSky(planetNoise());
  const still = sky(0).slice();
  const next = sky(WIDTH / 4);
  expect(next.every(Number.isFinite)).toBe(true);
  expect(next.some((v, i) => Math.abs(v - still[i]!) > 0.3)).toBe(true);
  expect(sky(0).every((v, i) => v === still[i])).toBe(true);
});
