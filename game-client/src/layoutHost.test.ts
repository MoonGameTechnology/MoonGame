import { describe, expect, it } from 'vitest';
import { drawLayout } from './layoutHost';
import { generateGalaxy } from './galaxyGenerator';

// M5.3: the host draws a board once per seed and hands the room and the previews the same
// layout. Run from sources there is no worker bundle, so it draws on this thread.
describe('drawLayout', () => {
  it('draws the board the generator draws, once per seed', async () => {
    const first = drawLayout('ffa-4', 'host-1');
    expect(drawLayout('ffa-4', 'host-1')).toBe(first);
    expect(await first).toEqual(generateGalaxy('ffa-4', 'host-1'));
    expect(drawLayout('ffa-4', 'host-2')).not.toBe(first);
  });
});
