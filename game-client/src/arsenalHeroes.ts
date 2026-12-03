import { activeCardRank, cardDescription, cardName, cardRankLabel, cardStats } from './heroCardLabels';
import { heroCardDropChance, heroCardIds, isHeroCardId, isInnateHeroCardId, type HeroCardId } from '../../packages/shared-core/src/util/heroCardSkills';
import { HERO_COPY_SHARDS, mergeHeroCopies } from '../../packages/protocol/src/commanderCollection';
import { t, tData, LOCALE } from '../../localization/runtime';
import { heroPortraitHtml } from '../../packages/client/src/heroPortraits';
import { data } from './gameData';
import { heroSkillLayout, nextHeroStarCost, type HeroSkillPresets } from '../../packages/shared-core/src/util/heroSkillPreset';
import { heroPictogram } from './heroPictograms';
import { esc } from './format';

interface PresetView {
  presets?: HeroSkillPresets;
  heroProgress?: import('../../packages/shared-core/src/util/heroSkillPreset').GalacticHeroProgress;
  presetSlot?: number;
  presetBusy?: boolean;
  presetFailed?: boolean;
}

export function presetSlots(id: string, layout: ReturnType<typeof heroSkillLayout>, presets: HeroSkillPresets) {
  const chosen = presets[id] ?? layout.basePool;
  return Array.from({ length: layout.removable }, (_, i) => chosen[i] ?? null);
}

export function replaceArsenalSkill(hero: string, presets: HeroSkillPresets, slot: number, pick: string | null) {
  const layout = heroSkillLayout(hero, data);
  const slots = presetSlots(hero, layout, presets);
  if (slot < 0 || slot >= slots.length || (pick && !layout.pool.includes(pick))) return undefined;
  const previous = pick ? slots.indexOf(pick) : -1;
  if (previous >= 0) slots[previous] = slots[slot] ?? null;
  slots[slot] = pick;
  return slots;
}

function skillLabel(key: string, progress?: NonNullable<PresetView['heroProgress']>[string]): string {
  const passive = data.heroPassives[key];
  const def = passive ?? data.heroAbilities[key]!;
  if (key === 'pursuit') return heroPictogram('abilities', key) + `<b class="r-legendary">${esc(tData(def.name))} · ${progress?.pursuitRank ?? 1}</b><small>${esc(t('rarity.legendary'))}</small>`;
  const rank = activeCardRank(key, progress?.skillRanks);
  if (rank && isHeroCardId(key)) return heroPictogram(passive ? 'passives' : 'abilities', key) + `<b>${esc(tData(def.name))} · ${cardRankLabel(rank)}</b><small>${esc(cardStats(key, rank))}</small>`;
  return heroPictogram(passive ? 'passives' : 'abilities', key) + '<b>' + esc(tData(def.name)) + '</b>';
}

/** Подробности героя арсенала. Каталог не выдаёт героя аккаунту: в Galactic War состав
 *  определяется партией. Плитки героев рисует `arsenalStock.ts`. */
export function arsenalHeroDetailHtml(id: string | undefined, view: PresetView = {}): string {
  const hero = id && data.heroes[id];
  if (!id || !hero || hero.boss) return '';
  const layout = heroSkillLayout(id, data);
  const slots = presetSlots(id, layout, view.presets ?? {});
  const locked = layout.innate;
  const progress = view.heroProgress ? view.heroProgress[id] ?? { stars: 1, tokens: 0 } : undefined;
  const fixedTile = locked
    ? `<details class="ar-hero-skill ar-fixed-skill"><summary>${skillLabel(locked, progress)}<small>🔒 ${t('arsenal.heroes.skills')}</small></summary><p>${esc(cardDescription(locked, t((data.heroPassives[locked] ?? data.heroAbilities[locked])!.description ?? ''), progress?.skillRanks))}</p></details>`
    : '';
  const disabled = view.presetBusy || view.presetFailed ? ' disabled' : '';
  const open = progress ? Math.min(layout.slots, progress.stars) - Number(!!locked) : layout.removable;
  const cost = progress ? nextHeroStarCost(progress.stars, layout.slots) : undefined;
  const collection = progress?.copies && progress.shards !== undefined
    ? { stars: progress.stars, copies: progress.copies, shards: progress.shards } : undefined;
  const starPanel = collection ? `<div class="ar-hero-match"><b>★ ${collection.stars} / ${layout.slots}</b> · ${t('collection.shards', { n: collection.shards })} / ${HERO_COPY_SHARDS}
    <p>${t('collection.copies', { n: collection.copies[1] ?? 0 })}</p>${collection.stars > 0 && collection.stars < layout.slots
      ? `<button class="btn-second" data-ar-star="${esc(id)}" data-from="${collection.stars}"${disabled || !mergeHeroCopies(collection, collection.stars, layout.slots) ? ' disabled' : ''}>${t('collection.merge', { n: collection.stars + 1 })}</button>` : ''}</div>` : progress ? `<div class="ar-hero-match"><b>★ ${progress.stars} / ${layout.slots}</b> · ${t('hero.star.tokens', { n: progress.tokens ?? 0 })}${cost === undefined ? '' : ` <button class="btn-second" data-ar-star="${esc(id)}" data-from="${progress.stars}"${disabled || (progress.tokens ?? 0) < cost ? ' disabled' : ''}>${t('hero.star.raise', { n: cost })}</button>`}</div>` : '';
  const tiles = slots.map((key, index) => index >= open
    ? `<div class="ar-hero-skill">🔒 ${t('hero.slot.required-stars', { n: index + Number(!!locked) + 1 })}</div>`
    :
    `<button type="button" data-ar-for-hero="${esc(id)}" data-ar-skill-slot="${index}" aria-expanded="${view.presetSlot === index}"${disabled}>` +
    (key ? skillLabel(key, progress) : `<span aria-hidden="true">＋</span><b>${t('hero.slot.empty')}</b>`) + '</button>').join('');
  const index = view.presetSlot;
  let picker = '';
  if (index !== undefined && index >= 0 && index < open) {
    const choices = layout.pool.filter(key => key !== slots[index] && (layout.basePool.includes(key) || (key === 'pursuit' ? progress?.pursuitRank : activeCardRank(key, progress?.skillRanks)))).map(key =>
      `<button type="button" data-ar-skill-pick="${esc(key)}"${disabled}>${skillLabel(key, progress)}</button>`).join('');
    const current = slots[index];
    const selected = current ? data.heroAbilities[current] ?? data.heroPassives[current] : undefined;
    const description = current && selected?.description ? `<p>${esc(cardDescription(current, t(selected.description), progress?.skillRanks))}</p>` : '';
    const remove = slots[index] ? `<button type="button" class="btn-second" data-ar-skill-pick=""${disabled}>${t('hero.slot.remove')}</button>` : '';
    picker = `<div class="ar-skill-picker">${description}<h4>${t('hero.slot.pool')}</h4><div class="ar-skill-tiles">${choices || `<p>${t('hero.abil.empty')}</p>`}</div>${remove}</div>`;
  }
  let cards = '';
  if (progress?.skillRanks) {
    const ranks = progress.skillRanks;
    const earned = heroCardIds.filter(key => activeCardRank(key, ranks)).length + Number(!!progress.pursuitRank);
    const pursuit = data.heroAbilities.pursuit!;
    const percent = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 6 });
    const chanceLine = (key: HeroCardId | 'pursuit') => {
      const chance = heroCardDropChance(key, ranks, progress.pursuitRank);
      if (!chance) return '';
      return `<br><small>${esc(t('hero.card.final-chance', { p: percent.format(chance) }))}</small>`;
    };
    const catalog = heroCardIds.map(key => {
      const grade = cardRankLabel(ranks[key]) || '🔒';
      return `<p><b>${esc(cardName(key))} · ${grade}</b>${isInnateHeroCardId(key) ? ' · ' + esc(t('arsenal.heroes.skills')) + ' ×2' : ''}<br>${esc(cardStats(key))}${chanceLine(key)}</p>`;
    }).join('');
    cards = `<details class="ar-hero-match"><summary>${t('hero.card.collection')} · ${earned} / ${heroCardIds.length + 1}</summary>` +
      `<p>${esc(t('hero.card.drop-rule', { name: tData(pursuit.name) }))}</p><p><b>${esc(tData(pursuit.name))} · ${cardRankLabel(progress.pursuitRank) || '🔒'}</b><br>${esc(t(pursuit.description ?? ''))}${chanceLine('pursuit')}</p>${catalog}</details>`;
  }
  return `<article class="ar-hero-detail"><header>${heroPortraitHtml(id)}<h3 id="ar-dt-title">${esc(tData(hero.name))}</h3></header><p>${esc(t(hero.description ?? ''))}</p>
      ${starPanel}<h4>${t('production.abilities')}</h4><div class="ar-skill-tiles ar-hero-skills">${fixedTile}${tiles}</div>${picker}${cards}
      ${view.presetFailed ? `<p role="status">${t('arsenal.failed')} <button class="btn-second" data-ar-preset-retry aria-label="${esc(t('arsenal.heroes.retry'))}">↻</button></p>` : ''}
      <div class="ar-hero-match"><p>${t('arsenal.heroes.match')}</p><button type="button" class="btn-second" data-ar-hero-match>${t('arsenal.heroes.open-match')} <span aria-hidden="true">→</span></button></div>
    </article>`;
}
