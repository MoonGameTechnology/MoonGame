import type { GameData } from '../data/schemas';
import { scientistsOf, type ActiveResearch, type Player, type PlayerTechnologyState } from '../state/gameState';

/** До появления параллельных исследований в сохранении был один объект вместо списка.
 * Чтение снимка не должно мигрировать его на месте. */
export function activeResearchOf(tech: PlayerTechnologyState | undefined): readonly ActiveResearch[] {
  const active = tech?.active as ActiveResearch[] | ActiveResearch | undefined;
  return active === undefined ? [] : Array.isArray(active) ? active : [active];
}

export function scientistResearchHours(
  player: Player | undefined,
  data: GameData,
  tech: { branch?: string; researchTimeHours: number },
): number {
  const hasSpecialist =
    player?.accountCollections &&
    tech.branch &&
    scientistsOf(player).some((chosen) => data.scientists[chosen.id]?.branch === tech.branch);
  return hasSpecialist ? tech.researchTimeHours * 0.9 : tech.researchTimeHours;
}
