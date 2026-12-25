import { describe, expect, it } from 'vitest';
import { shippedGameData } from '../data/bundle';
import { matchHeroRewards } from './heroRewards';
import type { Hero } from '../packages/shared-core/src/index';

const data = shippedGameData();
describe('получение и развитие героев', () => {
  it('в партии учитываются экземпляры героев, не экипировка', () => {
    const hero: Hero = {
      id: 'one',
      owner: 'p1',
      location: 'home',
      cooldowns: {},
      archetype: 'commander',
    };
    expect(matchHeroRewards([hero], [{ ...hero, equipped: ['scan'] }], data)).toEqual([]);
    expect(matchHeroRewards([hero], [hero, { ...hero, id: 'two' }], data)).toEqual([
      { kind: 'hero', hero: 'commander', id: 'commander', from: 0, to: 0 },
    ]);
  });
});
