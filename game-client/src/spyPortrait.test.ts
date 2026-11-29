import { describe, expect, it } from 'vitest';
import { spyFaceIndex, spyFaceIndexes, spyPortraitSvg } from './spyPortrait';
import { SPY_FACES } from './spyPortraitArt';

describe('spyPortraitSvg', () => {
  it('draws ten distinct faces and cycles callsigns past them', () => {
    expect(SPY_FACES).toHaveLength(10);
    const faces = new Set(SPY_FACES.map((f) => f()));
    expect(faces.size).toBe(10);
    expect(spyFaceIndex(0)).toBe(0);
    expect(spyFaceIndex(10)).toBe(0);
    expect(spyFaceIndex(13)).toBe(3);
    expect(spyPortraitSvg(3)).toContain(SPY_FACES[3]!());
  });

  it('gives live spies different faces: a clash takes the next free one', () => {
    // Slots 1..3 of generation 0 and the replacement in slot 3 (callsign 10 → face 0).
    expect(spyFaceIndexes([0, 1, 10])).toEqual([0, 1, 2]);
    expect(spyFaceIndexes([9, 19, 29, 0])).toEqual([9, 0, 1, 2]);
    expect(spyFaceIndexes([])).toEqual([]);
  });

  it('draws the face alone: the rank sum is text the window lays over it (SPM-3)', () => {
    expect(spyPortraitSvg(1)).toBe(`<svg class="spy-photo" viewBox="0 0 96 96" aria-hidden="true">${SPY_FACES[1]!()}</svg>`);
    expect(spyPortraitSvg(11)).toBe(spyPortraitSvg(1));
  });

  it('uses no ids: the portrait is inlined twice on one page', () => {
    for (const f of SPY_FACES) expect(f()).not.toMatch(/\sid=/);
    expect(spyPortraitSvg(0)).not.toMatch(/\sid=/);
  });
});
