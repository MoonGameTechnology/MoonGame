import type { HeroAbilityDef } from '../data/schemas';

/** Account collection for the normal Galactic War roster. Order is stable for reward rolls. */
export const heroCardIds = [
  'rally', 'scan', 'bulwark', 'annihilate', 'recall', 'corridor', 'warp_jump', 'decoy_signal',
] as const;
export type HeroCardId = typeof heroCardIds[number];
export type HeroCardRanks = Partial<Record<HeroCardId, number>>;
export interface HeroCardLoadout {
  pursuitRank?: number;
  /** Immutable ranks from the current holder's admission. */
  skillRanks?: HeroCardRanks;
  /** Casts added by this account, distinct from native and in-match tree grants. */
  cardGrantedAbilities?: HeroCardId[];
}
export const corridorBaseSpeedBonus = 0.5;

export function isHeroCardId(id: unknown): id is HeroCardId {
  return typeof id === 'string' && (heroCardIds as readonly string[]).includes(id);
}

// I unlocks the ordinary cast. Each further copy improves one axis; the skill tree
// still owns its radius/tier/combat riders. Deltas are in the catalogue's native units.
const progression = {
  rally: { field: 'combatBonus', step: 0.01 },
  scan: { field: 'durationHours', step: 0.5 },
  bulwark: { field: 'defenseBonus', step: 0.01 },
  annihilate: { field: 'range', step: 10 },
  recall: { field: 'cooldownHours', step: -1 },
  corridor: { field: 'speedBonus', step: 0.05 },
  warp_jump: { field: 'range', step: 25 },
  decoy_signal: { field: 'durationHours', step: 0.5 },
} as const;

function rankValue(id: HeroCardId, def: HeroAbilityDef, rank: number): number {
  const { field, step } = progression[id];
  const base = field === 'range' || field === 'cooldownHours' ? def[field] : def.params[field];
  const value = typeof base === 'number' ? base : id === 'corridor' ? corridorBaseSpeedBonus : 0;
  return Math.max(0, value + (rank - 1) * step);
}

export function heroCardValues(id: HeroCardId, def: HeroAbilityDef): number[] {
  return [1, 2, 3, 4].map(rank => rankValue(id, def, rank));
}

/** Never mutate the shared catalogue. Only apply the rank pinned on the participant's
 * match hero. Legacy saves, unowned cards and rank I use the catalogue verbatim. */
export function rankedHeroAbility(id: string, def: HeroAbilityDef, ranks?: HeroCardRanks): HeroAbilityDef {
  if (!ranks || !isHeroCardId(id)) return def;
  const rank = ranks[id];
  if (rank === undefined || !Number.isInteger(rank) || rank < 2 || rank > 4) return def;
  const { field } = progression[id];
  const value = rankValue(id, def, rank);
  return field === 'range' || field === 'cooldownHours'
    ? { ...def, [field]: value }
    : { ...def, params: { ...def.params, [field]: value } };
}
