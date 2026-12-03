import { LOCALE, t, tData } from '../../localization/runtime';
import { heroCardDropChance, heroCardIds, isHeroCardId, isInnateHeroCardId } from '../../packages/shared-core/src/util/heroCardSkills';
import type { GalacticHeroProgress } from '../../packages/shared-core/src/util/heroSkillPreset';
import { pursuitLevels } from '../../packages/shared-core/src/util/pursuitSkill';
import { collectionArt } from './collectionArt';
import { esc } from './format';
import { data } from './gameData';
import { cardRankLabel, cardStats } from './heroCardLabels';

export const arsenalSkillIds = ['pursuit', ...heroCardIds] as const;
const definition = (id: string) => data.heroPassives[id] ?? data.heroAbilities[id];
export const arsenalSkillName = (id: string) => tData(definition(id)!.name);

// The hero-stars projection repeats the account's card collection on every roster entry.
function accountCards(progress?: GalacticHeroProgress) {
  return Object.values(progress ?? {}).find(entry => entry.skillRanks !== undefined || entry.pursuitRank !== undefined);
}

function rankOf(id: string, cards: ReturnType<typeof accountCards>) {
  return id === 'pursuit' ? cards?.pursuitRank : isHeroCardId(id) ? cards?.skillRanks?.[id] : undefined;
}

export function ownedSkillCount(progress?: GalacticHeroProgress) {
  const cards = accountCards(progress);
  return cards?.skillRanks ? arsenalSkillIds.filter(id => rankOf(id, cards)).length : undefined;
}

export function skillTile(id: string, progress?: GalacticHeroProgress) {
  const cards = accountCards(progress);
  const rank = cardRankLabel(rankOf(id, cards));
  const missing = cards?.skillRanks && !rank;
  return `<button type="button" class="ar-tile ar-sc${missing ? ' miss' : ''}" data-ar-skill-info="${esc(id)}" aria-haspopup="dialog">
    <span class="ar-art">${collectionArt('skill', id)}${rank ? `<b class="ar-n">${rank}</b>` : ''}</span>
    <span class="ar-nm">${esc(arsenalSkillName(id))}</span></button>`;
}

export function skillInfoHtml(id: string, progress?: GalacticHeroProgress) {
  const def = definition(id);
  if (!def) return '';
  const cards = accountCards(progress);
  const rank = rankOf(id, cards);
  const collectible = id === 'pursuit' || isHeroCardId(id);
  const label = cardRankLabel(rank);
  const state = label ? t('arsenal.skills.rank', { rank: label }) : cards?.skillRanks && collectible ? t('arsenal.skills.uncollected') : '';
  const innate = isInnateHeroCardId(id) ? t('arsenal.heroes.skills') : '';
  const lines = id === 'pursuit' ? pursuitLevels.map(level =>
    t('codex.row.speed') + ' +' + Math.round(level.speedBonus * 100) + '% · ' + t('fmt.hours', { n: level.hours }))
    : isHeroCardId(id) ? [1, 2, 3, 4].map(level => cardStats(id, level)) : [];
  const chance = collectible && cards?.skillRanks && heroCardDropChance(id, cards.skillRanks, cards.pursuitRank);
  const odds = chance ? t('hero.card.final-chance', { p: new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 6 }).format(chance) }) : '';
  return `<header>${collectionArt('skill', id)}<div><h3 id="ar-skill-title">${esc(arsenalSkillName(id))}</h3><small>${esc([innate, state].filter(Boolean).join(' · '))}</small></div></header>
    <p>${isHeroCardId(id) ? 'I · ' : ''}${esc(t(def.description ?? ''))}</p>${lines.length ? `<dl>${lines.map((line, i) =>
      `<div${i + 1 === rank ? ' class="current"' : ''}><dt>${cardRankLabel(i + 1)}</dt><dd>${esc(line)}</dd></div>`).join('')}</dl>` : ''}
    ${odds ? `<p>${esc(odds)}</p>` : ''}`;
}
