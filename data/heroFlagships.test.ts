/**
 * Линейка флагманских корпусов героя (HPR-1.7.2, §0.40 hero-progression-roadmap.md).
 *
 * Флагман — свой корпус с трейтами `hero` и `flagship`: обычные корпуса герою больше не
 * предлагаются. Роли разведены отсеками и статами, а бюджет отсеков у всех тот же, что у
 * родного корпуса, — иначе выбор корпуса превратился бы в «больше слотов», а не в роль.
 * Навык с требованием корпуса называет только флагманы, иначе его нельзя было бы надеть.
 */
import { describe, expect, it } from 'vitest';
import { shippedGameData } from './bundle';

const data = shippedGameData();
const flagships = Object.keys(data.units).filter((id) => data.units[id]!.traits.includes('flagship'));
const bays = (id: string): number => {
  const s = data.units[id]!.slots;
  return s.weapon + s.defense + s.utility + (s.universal ?? 0);
};

describe('флагманские корпуса', () => {
  it('три роли — штурм, бастион, рейдер — и все они корпуса героя', () => {
    expect(flagships).toEqual(['hero_assault', 'hero_bastion', 'hero_raider']);
    for (const id of flagships) expect(data.units[id]!.traits).toContain('hero');
  });

  it('бюджет отсеков как у родного корпуса, роль — в раскладке', () => {
    for (const id of flagships) expect(bays(id)).toBe(bays('hero'));
    expect(data.units.hero_assault!.slots.weapon).toBe(2);
    expect(data.units.hero_bastion!.slots.defense).toBe(2);
    expect(data.units.hero_raider!.slots.utility).toBe(2);
  });

  it('навык с требованием корпуса называет только корпуса героя', () => {
    const skills = [...Object.values(data.heroAbilities), ...Object.values(data.heroPassives)];
    for (const skill of skills)
      for (const hull of skill.hulls ?? []) expect(data.units[hull]?.traits).toContain('hero');
  });
});
