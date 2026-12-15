import { LOCALE, t, tData } from '../../localization/runtime';
import { heroCardDropChance, heroCardIds, isHeroCardId, isInnateHeroCardId } from '../../packages/shared-core/src/util/heroCardSkills';
import type { GalacticHeroProgress } from '../../packages/shared-core/src/util/heroSkillPreset';
import { pursuitLevels } from '../../packages/shared-core/src/util/pursuitSkill';
import { collectionRarity } from './arsenalRarity';
import { skillRank, skillRing } from './arsenalSkillRing';
import { esc } from './format';
import { data } from './gameData';
import { cardRankLabel, cardStatSteps, escortText } from './heroCardLabels';

export const arsenalSkillIds = ['pursuit', ...heroCardIds] as const;
const definition = (id: string) => data.heroPassives[id] ?? data.heroAbilities[id];
export const arsenalSkillName = (id: string) => tData(definition(id)!.name);

// The hero-stars projection repeats the account's card collection on every roster entry.
function accountCards(progress?: GalacticHeroProgress) {
  return Object.values(progress ?? {}).find(entry => entry.skillRanks !== undefined || entry.pursuitRank !== undefined);
}

export function ownedSkillCount(progress?: GalacticHeroProgress) {
  const cards = accountCards(progress);
  return cards?.skillRanks ? arsenalSkillIds.filter(id => skillRank(id, cards)).length : undefined;
}

export function skillTile(id: string, progress?: GalacticHeroProgress) {
  const cards = accountCards(progress);
  const rank = skillRank(id, cards);
  const rarity = collectionRarity('skill', id);
  return `<button type="button" class="ar-tile ar-sc${rank === 0 ? ' miss' : ''}" data-ar-skill-info="${esc(id)}" style="--rar:${rarity.color}" aria-haspopup="dialog">
    ${skillRing(id, rank)}<span class="ar-nm">${esc(arsenalSkillName(id))}</span>${rarity.label}</button>`;
}

function effectLabel(id: string) {
  const n = Number(definition(id)!.params.radius);
  switch (id) {
    case 'rally_beacon':
    case 'rally': return t('arsenal.effect.rally', { n });
    case 'bulwark': return t('arsenal.effect.bulwark', { n });
    case 'scan': return t('arsenal.effect.scan', { n });
    case 'decoy_signal': return t('arsenal.effect.decoy');
    case 'warp_jump': return t('arsenal.effect.warp');
    case 'vanguard_impulse': return t('arsenal.effect.impulse');
    case 'field_lab': return t('arsenal.effect.lab');
    case 'annihilate': return t('arsenal.effect.annihilate');
    case 'recall': return t('arsenal.effect.recall');
    case 'corridor': return t('arsenal.effect.corridor');
    case 'pursuit': return t('arsenal.effect.pursuit');
    default: return '';
  }
}

function nextCard(id: string, rank: number | undefined, steps: string[]) {
  if (rank === undefined || !steps[rank]) return '';
  const first = isInnateHeroCardId(id) && rank === 0
    ? t(data.heroPassives[id] ? 'arsenal.skills.first-native' : 'arsenal.skills.first-transfer') : '';
  const escort = rank === 3 && isHeroCardId(id) && escortText(id);
  return `<div class="ar-skill-next"><span>${esc(t('arsenal.skills.next'))} → ${cardRankLabel(rank + 1)}</span>` +
    (first ? `<p>${esc(first)}</p>` : `<b>${esc(steps[rank]!)}</b>`) +
    (escort ? `<p>${esc(escort)}</p>` : '') + '</div>';
}

export function skillInfoHtml(id: string, progress?: GalacticHeroProgress) {
  const def = definition(id);
  if (!def) return '';
  const cards = accountCards(progress);
  const rank = skillRank(id, cards);
  const steps = id === 'pursuit' ? pursuitLevels.map(level =>
    '+' + Math.round(level.speedBonus * 100) + '% · ' + t('fmt.hours', { n: level.hours }))
    : isHeroCardId(id) ? cardStatSteps(id) : [];
  const rarity = collectionRarity('skill', id);
  const description = esc(t(def.description ?? ''));
  const name = `<h3 id="ar-skill-title">${esc(arsenalSkillName(id))}</h3>${rarity.label}`;
  const header = `<header style="--rar:${rarity.color}">${skillRing(id, rank)}<div>${name}`;
  if (!steps.length) return header + `</div></header><p>${description}</p>`;

  // Unranked signature skills already grant their native effect. Never infer ownership for a guest.
  const native = isInnateHeroCardId(id);
  const active = rank || (rank === 0 && native ? 1 : 0);
  const state = rank === 4 ? t('arsenal.skills.maximum', { rank: cardRankLabel(rank) })
    : rank ? t('arsenal.skills.short', { rank: cardRankLabel(rank) }) + ' / IV'
    : rank === 0 ? t(native ? 'arsenal.skills.native-effect' : 'arsenal.skills.uncollected') : '';
  const rankTitle = rank ? t('arsenal.skills.rank', { rank: cardRankLabel(rank) }) : state;
  const effect = rank === undefined ? `<b>I · ${esc(steps[0]!)}</b>`
    : active ? `<b title="${esc(t('arsenal.skills.current-effect'))}">${esc(steps[active - 1]!)}</b>` : '';
  const chance = (id === 'pursuit' || isHeroCardId(id)) && cards?.skillRanks && heroCardDropChance(id, cards.skillRanks, cards.pursuitRank);
  const odds = chance ? new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 6 }).format(chance) : '';
  const summary = t(rank === 4 ? 'arsenal.details' : 'arsenal.ways');
  const escort = isHeroCardId(id) && escortText(id);
  return header + `<p>${esc(effectLabel(id))}</p><div class="ar-skill-value">${effect}<span title="${esc(rankTitle)}">${esc(state)}</span></div></div></header>` +
    (rank === 4 && escort ? `<div class="ar-skill-next"><p>${esc(escort)}</p></div>` : nextCard(id, rank, steps)) +
    `<details><summary>${esc(summary)}${odds ? `<span>${esc(odds)}</span>` : ''}</summary>` +
    (odds ? `<p>${esc(t('hero.card.final-chance', { p: odds }))}</p>` : '') +
    (rank !== 4 ? `<p>${esc(t('arsenal.skills.how'))}</p>` : '') +
    `<p>${native ? esc(t('arsenal.heroes.skills')) + ' · ' : ''}${isHeroCardId(id) ? 'I · ' : ''}${description}</p>` +
    `<dl>${steps.map((step, i) => `<div${i + 1 === rank ? ' class="current"' : ''}><dt>${cardRankLabel(i + 1)}</dt><dd>${esc(step)}${i === 3 && escort ? ' · ' + esc(escort) : ''}</dd></div>`).join('')}</dl></details>`;
}
