import {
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
  const pay = ref.medalId === 'contribution' && ref.grade === 3 && table.contributionIII
    ? table.contributionIII
    : table.grades[ref.grade];
  return table.sovereignsOnly.includes(ref.medalId)
    ? { ...ref, sovereigns: pay.sovereigns, warrants: 0, xp: 0 }
    : { ...ref, ...pay };
}

export { tutorialRef, tutorialShare } from '@void/protocol';
