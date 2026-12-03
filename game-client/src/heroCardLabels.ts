import { t, tData, LOCALE } from '../../localization/runtime';
import { heroCardValues, isHeroCardId, type HeroCardId, type HeroCardRanks } from '../../packages/shared-core/src/util/heroCardSkills';
import { data } from './gameData';

const numerals = ['I', 'II', 'III', 'IV'] as const;

export function cardRankLabel(rank: number | undefined): string {
  return numerals[(rank ?? 0) - 1] ?? '';
}

export function cardRewardLabel(card: { id: HeroCardId; rank: number }): string | undefined {
  const grade = cardRankLabel(card.rank);
  if (!isHeroCardId(card.id) || !grade) return undefined;
  return tData(data.heroAbilities[card.id]!.name) + ' · ' + grade;
}

const statLabel: Record<HeroCardId, string> = {
  rally: 'production.stat.attack', bulwark: 'dossier.stat.def.name', corridor: 'codex.row.speed',
  scan: 'auction.duration', decoy_signal: 'auction.duration', recall: 'codex.row.cooldown',
  annihilate: 'codex.row.range', warp_jump: 'codex.row.range',
};

/** Identical rank values to the cast, including half-hours and catalogue base range. */
export function cardStats(id: HeroCardId, rank?: number): string {
  const steps = heroCardValues(id, data.heroAbilities[id]!).map((value, i) => {
    let text = value.toLocaleString(LOCALE);
    if (id === 'rally' || id === 'bulwark' || id === 'corridor') text = '+' + Math.round(value * 100) + '%';
    if (id === 'scan' || id === 'decoy_signal' || id === 'recall') text = t('fmt.hours', { n: text });
    return rank === undefined ? numerals[i] + ' ' + text : text;
  });
  return t(statLabel[id]) + ' · ' + (rank === undefined ? steps.join(' / ') : steps[rank - 1]);
}

export function activeCardRank(id: string, ranks?: HeroCardRanks): number | undefined {
  return isHeroCardId(id) && cardRankLabel(ranks?.[id]) ? ranks?.[id] : undefined;
}

/** Catalogue descriptions quote rank I. Keep those numbers labelled beside a ranked cast. */
export function cardDescription(id: string, description: string, ranks?: HeroCardRanks): string {
  const rank = activeCardRank(id, ranks);
  return rank && rank > 1 && isHeroCardId(id)
    ? `I · ${description} ${cardRankLabel(rank)} · ${cardStats(id, rank)}.`
    : description;
}
