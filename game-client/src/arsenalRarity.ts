import { heroGradeColor, heroGradeKey } from '../../decisions/heroIdentity';
import { t } from '../../localization/runtime';
import { scientistThresholds } from '../../packages/protocol/src/commanderCollection';
import { isInnateHeroCardId } from '../../packages/shared-core/src/util/heroCardSkills';
import { galacticHeroGrade } from '../../packages/shared-core/src/util/heroSkillPreset';
import { esc } from './format';
import { data } from './gameData';
import { HERO_GRADES } from './heroes';

export const rarityForReader = (name: string) =>
  `<span class="ar-rarity" role="img" aria-label="${esc(name)}"></span>`;

/** The roster uses the same grades as the hero staff. Assembly rarity depends only
 *  on the unlock cost, never on the number of shards already collected. */
export function collectionRarity(kind: 'hero' | 'scientist' | 'hull' | 'skill', id: string) {
  if (kind === 'hero') {
    const grade = heroGradeKey(galacticHeroGrade(id));
    return { color: heroGradeColor(grade), label: rarityForReader(t(HERO_GRADES[grade].name)) };
  }
  if (kind === 'skill') {
    // Match the two ticket weights in the ordinary card pool. Pursuit has its own roll.
    const tier = id === 'pursuit' ? 'legendary' : isInnateHeroCardId(id) ? 'simple' : 'unique';
    return { color: `var(--rar-${tier})`, label: rarityForReader(t('rarity.' + tier)) };
  }
  // The starting hull needs no shards. Scientists start at 100.
  const cost = kind === 'hull' ? data.units[id]?.flagshipShards ?? 0 : scientistThresholds[id] ?? 100;
  const level = kind === 'hull' ? cost : cost - 100;
  const tier = level >= 300 ? 'legendary' : level >= 200 ? 'mythic' : level >= 100 ? 'unique' : 'simple';
  return { color: `var(--rar-${tier})`, label: rarityForReader(t('rarity.' + tier)) };
}

/** Keep the rating visible below the art. The frame conveys rarity alone. */
export function cardProgress(value: number, cap: number) {
  const count = Math.max(0, Math.min(cap, Math.trunc(value)));
  const segments = Array.from({ length: cap }, (_, i) => i < count ? '<i class="earned"></i>' : '<i></i>').join('');
  const stars = '★'.repeat(count) + '☆'.repeat(cap - count);
  const title = t('arsenal.forge.stars', { n: count, cap });
  const amount = `${count}/${cap}`;
  return `<span class="ar-progress" role="img" aria-label="${esc(title)}"><b>${esc(stars)}</b><span>${esc(amount)}</span>` +
    `<span class="ar-segments">${segments}</span></span>`;
}
