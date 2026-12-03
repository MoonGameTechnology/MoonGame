import { expect, it } from 'vitest';
import { blackHoleFocus, fadeBlackHole } from './blackHoleSound';

const view = { left: 20, right: 380, top: 110, bottom: 690 };
const centre = { x: 200, y: 400 };
const identity = (p: typeof centre) => p;
const at = (x: number, zoom: number) => blackHoleFocus([{ x, y: centre.y }], identity, view, zoom, 6);

it('fades with both camera axes and zoom and is silent outside the playable area', () => {
  expect(at(200, 1)).toBe(0);
  expect(at(200, 2)).toBeGreaterThan(0);
  expect(at(200, 2)).toBeLessThan(at(200, 4));
  expect(at(200, 6)).toBe(1);
  expect(at(290, 6)).toBeCloseTo(0.5);
  expect(at(110, 6)).toBeCloseTo(0.5);
  expect(at(381, 6)).toBe(0);
  expect(blackHoleFocus([{ x: 200, y: 700 }], identity, view, 6, 6)).toBe(0);
  expect(blackHoleFocus([], identity, view, 6, 6)).toBe(0);
  expect(blackHoleFocus([centre, centre], identity, view, 6, 6)).toBe(1);
  expect(blackHoleFocus([centre], identity, view, 6, 48)).toBeLessThan(1);
});

it('eases sudden camera jumps, then reaches silence at any supported frame rate', () => {
  const near = fadeBlackHole(0, 1, 33);
  expect(near).toBeGreaterThan(0);
  expect(near).toBeLessThan(1);
  let far = fadeBlackHole(near, 0, 16);
  expect(far).toBeLessThan(near);
  expect(far).toBeGreaterThan(0);
  for (let i = 0; i < 120; i++) far = fadeBlackHole(far, 0, 16);
  expect(far).toBe(0);
});

it('uses the province terrain to select the sound of a star node', async () => {
  const { trackCelestialSound } = await import('./blackHoleSound');
  const ids: string[] = [];
  const track = trackCelestialSound(['pulsar'], id => { ids.push(id); return 'pulsar'; }, () => {}, () => {});
  track([{ id: 'vela', sector: 'star', x: 0, y: 0, links: [], owner: null }], false, 16);
  expect(ids).toEqual(['vela']);
});
