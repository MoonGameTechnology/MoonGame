import {
  PRACTICE_LESSONS,
  isAcademyAct,
  type GalacticLesson,
  type MedalRewardGrant,
  type MedalGradeRef,
} from '@void/protocol';
import type { MetaEconomyCatalog } from './metaEconomyCatalog';

/** What one medal degree pays under the catalog (`medals`): a medal listed in
 *  `sovereignsOnly` pays its Sovereigns only. */
export function medalReward(
  table: MetaEconomyCatalog['medals'],
  ref: MedalGradeRef,
): MedalRewardGrant {
  const pay = table.grades[ref.grade];
  return table.sovereignsOnly.includes(ref.medalId)
    ? { ...ref, sovereigns: pay.sovereigns, warrants: 0, xp: 0 }
    : { ...ref, ...pay };
}

export const tutorialRef = { medalId: 'tutorial', grade: 3 } as const;
export function tutorialShare(table: MetaEconomyCatalog['medals'], lesson: GalacticLesson) {
  const full = medalReward(table, tutorialRef);
  // The ten original installments are immutable. Acts award an additional first clear.
  const i = isAcademyAct(lesson) ? 0 : PRACTICE_LESSONS.indexOf(lesson);
  const count = PRACTICE_LESSONS.length;
  const part = (value: number) =>
    Math.floor((value * (i + 1)) / count) - Math.floor((value * i) / count);
  return { sovereigns: part(full.sovereigns), warrants: part(full.warrants), xp: part(full.xp) };
}
