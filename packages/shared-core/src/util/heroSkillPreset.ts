import type { GameData } from '../data/schemas';
import type { Hero } from '../state/gameState';

export type HeroSkillPresets = Record<string, (string | null)[]>;
const rosterGrades: Readonly<Record<string, string>> = {
  commander: 'main', ravager: 'legendary', vanguard: 'rare', warden: 'common', scientist: 'common',
};

/** Missing stars identify heroes created under the legacy rarity-only rules. */
export function availableHeroSkillSlots(hero: Pick<Hero, 'grade' | 'stars'>, data: GameData): number {
  const ceiling = hero.grade === undefined ? 1 : data.heroGrades[hero.grade]?.skillSlots ?? 1;
  if (hero.stars === undefined) return ceiling;
  const stars = Number.isSafeInteger(hero.stars) ? Math.max(1, hero.stars) : 1;
  return Math.min(ceiling, stars);
}

/** Fielded heroes keep their selected abilities through combat; a casualty can refit in reserve. */
export function heroSkillChangeError(hero: Hero): string | undefined {
  if (hero.stars === undefined) return hero.alive === false ? 'E_HERO_DEAD' : undefined;
  if (hero.mobilization) return 'E_HERO_MOBILIZING';
  return hero.fleetId ? 'E_HERO_DEPLOYED' : undefined;
}

export type GalacticHeroProgress = Record<string, { stars: number; pursuitRank?: number; tokens?: number; copies?: Record<number, number>; shards?: number }>;
export const galacticHeroIds = Object.keys(rosterGrades).sort();
export const galacticHeroGrade = (id: string) => Object.hasOwn(rosterGrades, id) ? rosterGrades[id] : undefined;
export function nextHeroStarCost(stars: number, ceiling: number): number | undefined {
  return Number.isInteger(stars) && stars >= 1 && stars < ceiling ? stars * 10 : undefined;
}

export function heroSkillLayout(id: string, data: GameData, grade = rosterGrades[id] ?? 'common') {
  const def = data.heroes[id];
  const active = (def?.startAbilities ?? []).filter(key => data.heroAbilities[key] && !data.heroAbilities[key]!.type.startsWith('spawn_'));
  // A natural passive is the signature. Archetypes without one lead with their signature cast.
  const innate = def?.startPassives.find(key => data.heroPassives[key] && !data.heroPassives[key]!.slotted) ?? active[0];
  const pool = [
    ...active.filter(key => key !== innate),
    ...(def?.startPassives ?? []).filter(key => data.heroPassives[key]?.slotted),
  ];
  if (galacticHeroGrade(id) && data.heroAbilities.pursuit) pool.push('pursuit');
  const slots = data.heroGrades[grade]?.skillSlots ?? 1;
  return { innate, pool, slots, removable: slots - Number(!!innate) };
}

/** Materialize a copy once on creation/claim. A preset can select only a skill the
 * hero already owns. Perks triggered by deployment do not occupy active slots. */
export function applyHeroSkillPreset(hero: Hero, presets: HeroSkillPresets, data: GameData): void {
  if (!hero.archetype || data.heroes[hero.archetype]?.boss) return;
  const { innate, pool } = heroSkillLayout(hero.archetype, data, hero.grade ?? 'common');
  const slots = availableHeroSkillSlots(hero, data);
  const worn: string[] = [];
  if (innate) {
    if (data.heroAbilities[innate] && !hero.abilities?.includes(innate)) (hero.abilities ??= []).push(innate);
    if (hero.passives?.includes(innate) || hero.abilities?.includes(innate)) worn.push(innate);
  }
  const picks = presets[hero.archetype] ?? [...(hero.abilities ?? []), ...pool];
  for (const key of picks) {
    if (key === 'pursuit' && !presets[hero.archetype]) continue;
    if (!key || worn.includes(key) || worn.length >= slots) continue;
    if (presets[hero.archetype] && !pool.includes(key)) continue;
    const active = hero.abilities?.includes(key) && data.heroAbilities[key] && !data.heroAbilities[key]!.type.startsWith('spawn_');
    const passive = hero.passives?.includes(key) && data.heroPassives[key]?.slotted;
    if (active || passive) worn.push(key);
  }
  hero.equipped = worn;
}

export function validHeroPreset(id: string, value: unknown, data: GameData): value is (string | null)[] {
  if (!Object.hasOwn(data.heroes, id) || data.heroes[id]!.boss || !Array.isArray(value)) return false;
  const { pool, removable } = heroSkillLayout(id, data);
  const picks = value.filter(key => key !== null);
  return value.length <= removable && picks.every(key => typeof key === 'string' && pool.includes(key))
    && new Set(picks).size === picks.length;
}
