import { afterEach, expect, it, vi } from 'vitest';
import { SPHERE_PERIOD_MS, sphereFrame } from '../../packages/client/src/holoSphere';
import { drawTerran, terranFrame } from './terranArt';

afterEach(() => vi.unstubAllGlobals());

it('continents repeat only after all eight meridian cycles', () => {
  const turn = SPHERE_PERIOD_MS;
  expect(sphereFrame(turn / 8)).toBe(sphereFrame(0));
  expect(terranFrame(turn / 8)).not.toBe(terranFrame(0));
  for (const t of [-400, 0, 9600, 22000]) {
    expect(terranFrame(t)).toBe(terranFrame(t + turn));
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
  const paint = (ms: number, color = '#3ad17a') =>
    drawTerran(ctx as unknown as CanvasRenderingContext2D, color, 48, 62, 20, ms, 0.65);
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
  for (let t = 0; t < SPHERE_PERIOD_MS; t += 96) paint(t);
  expect(createElement.mock.calls.length).toBeLessThanOrEqual(64);
});
