import { describe, it, expect } from 'vitest';
import { DEFAULT_HEROES, HERO_GRADES, heroSlots } from './heroes';
import { data } from './gameData';
import { DEFAULT_SETUP, newGame } from './matchSetup';

describe('hero grades — module slots grow with rarity', () => {
  it('maps обычный 1 · редкий 2 · легендарный 3 · главный 4', () => {
    expect(heroSlots('common')).toBe(1);
    expect(heroSlots('rare')).toBe(2);
    expect(heroSlots('legendary')).toBe(3);
    expect(heroSlots('main')).toBe(4);
    expect(HERO_GRADES.main.slots).toBe(4);
  });
});

describe('стартовые способности героев', () => {
  it('сверяет стартовые слоты с игровым каталогом и оставляет место для Коридора', () => {
    expect(DEFAULT_HEROES).toHaveLength(4);
    for (const { grade, abilities } of DEFAULT_HEROES) {
      expect(abilities).toHaveLength(heroSlots(grade));
      expect(abilities).not.toContain('corridor');
      expect(abilities.filter((id) => id === null)).toHaveLength(grade === 'main' || grade === 'rare' ? 1 : 0);
      for (const id of abilities) if (id !== null) expect(data.heroAbilities[id], id).toBeDefined();
    }
    expect(data.heroAbilities.corridor).toBeDefined();
  });

  it('в партии пустые и неизвестные ячейки не вытесняют способности, редкость ограничивает оснащение', () => {
    const state = newGame({
      ...DEFAULT_SETUP,
      heroes: [{ name: 'A', grade: 'rare', abilities: [null, 'missing', 'scan', 'rally', 'bulwark'] }],
    });
    const hero = state.heroes!['hero:p1:1']!;
    expect(hero.abilities).toContain('bulwark');
    expect(hero.abilities).not.toContain('missing');
    // Врождённый навык авангарда занимает первый из двух слотов.
    expect(hero.equipped).toEqual(['vanguard_impulse', 'scan']);
  });
});
