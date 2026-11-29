import type { GameData } from '../data/schemas';
import type { UnitStack } from '../state/gameState';

/** Only live carriers and installed modules can shorten a cycle. The strongest fitting
 * sets a shared fleet timer; a stored star on an unequipped item does nothing. */
export function moduleCycleStars(stacks: readonly UnitStack[], stat: string, data: GameData): number {
  let best = 0;
  for (const stack of stacks) {
    if (stack.count <= 0) continue;
    for (const id of stack.modules ?? []) {
      if ((data.modules[id]?.effects.stats[stat] ?? 0) <= 0) continue;
      best = Math.max(best, stack.moduleStars?.[id] ?? 0);
    }
  }
  return best;
}

/** The first four stars each save 5% of the base cycle, the last two 2.5% each. */
export function moduleCycleMinutes(base: number, stars: number): number {
  stars = Math.max(0, Math.min(6, Math.floor(stars)));
  const discount = 2 * Math.min(stars, 4) + Math.max(0, stars - 4);
  return base * (40 - discount) / 40;
}

export const MODULE_CYCLE_MINUTES = {
  pointDefense: 20, radarPulseRange: 30, shield: 60, hullRepair: 20, siegeDamage: 60,
  mineCharge: 360,
} as const;

export function fittedCycleMinutes(
  stacks: readonly UnitStack[], stat: keyof typeof MODULE_CYCLE_MINUTES, data: GameData,
): number {
  return moduleCycleMinutes(MODULE_CYCLE_MINUTES[stat], moduleCycleStars(stacks, stat, data));
}
