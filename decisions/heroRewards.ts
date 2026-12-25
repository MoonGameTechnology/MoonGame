import type { GameData, Hero } from '../packages/shared-core/src/index';

/** Только фактическое развитие; смена оснащения, расход валюты и повторный снимок — тишина. */
export interface HeroReward {
  kind: 'hero' | 'star';
  hero: string;
  id: string;
  from: number;
  to: number;
}

export function matchHeroRewards(
  before: readonly Hero[],
  after: readonly Hero[],
  data: GameData,
): HeroReward[] {
  const result: HeroReward[] = [];
  for (const hero of after) {
    const id = hero.archetype;
    if (!id || !data.heroes[id] || data.heroes[id]!.boss) continue;
    const previous = before.find((old) => old.id === hero.id);
    if (!previous) result.push({ kind: 'hero', hero: id, id, from: 0, to: 0 });
  }
  return result;
}
