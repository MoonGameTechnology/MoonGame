import { t, tData } from '../../localization/runtime';
import { heroPortraitHtml } from '../../packages/client/src/heroPortraits';
import { data } from './gameData';
import { heroSkillLayout, type HeroSkillPresets } from '../../packages/shared-core/src/util/heroSkillPreset';
import { heroPictogram } from './heroPictograms';
import { esc } from './format';

interface PresetView {
  presets?: HeroSkillPresets;
  presetSlot?: number;
  presetBusy?: boolean;
  presetFailed?: boolean;
}

export function presetSlots(id: string, layout: ReturnType<typeof heroSkillLayout>, presets: HeroSkillPresets) {
  const chosen = presets[id] ?? layout.pool;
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

function skillLabel(key: string): string {
  const passive = data.heroPassives[key];
  const def = passive ?? data.heroAbilities[key]!;
  return heroPictogram(passive ? 'passives' : 'abilities', key) + '<b>' + esc(tData(def.name)) + '</b>';
}

/** Каталог не выдаёт героя аккаунту: в Galactic War состав определяется партией. */
export function arsenalHeroesHtml(selected: string | undefined, wide: boolean, view: PresetView = {}): string {
  const roster = Object.entries(data.heroes).filter(([, hero]) => !hero.boss);
  const id = roster.some(([id]) => id === selected) ? selected! : roster[0]?.[0];
  const cards = roster
    .map(
      ([key, def]) =>
        `<button type="button" class="ar-hero" data-ar-hero="${esc(key)}" ${wide ? `aria-pressed="${key === id}"` : 'aria-haspopup="dialog"'}>${heroPortraitHtml(key)}<b>${esc(tData(def.name))}</b></button>`,
    )
    .join('');
  return `<div class="ar-main ar-heroes"><div class="ar-hero-roster" role="tabpanel">${cards}</div>` +
    (wide && id ? `<aside class="ar-detail">${arsenalHeroDetailHtml(id, view)}</aside>` : '') + '</div>';
}

export function arsenalHeroDetailHtml(id: string | undefined, view: PresetView = {}): string {
  const hero = id && data.heroes[id];
  if (!id || !hero || hero.boss) return '';
  const layout = heroSkillLayout(id, data);
  const slots = presetSlots(id, layout, view.presets ?? {});
  const locked = layout.innate;
  const fixedTile = locked
    ? `<details class="ar-hero-skill ar-fixed-skill"><summary>${skillLabel(locked)}<small>🔒 ${t('arsenal.heroes.skills')}</small></summary><p>${esc(t((data.heroPassives[locked] ?? data.heroAbilities[locked])!.description ?? ''))}</p></details>`
    : '';
  const disabled = view.presetBusy || view.presetFailed ? ' disabled' : '';
  const tiles = slots.map((key, index) =>
    `<button type="button" data-ar-for-hero="${esc(id)}" data-ar-skill-slot="${index}" aria-expanded="${view.presetSlot === index}"${disabled}>` +
    (key ? skillLabel(key) : `<span aria-hidden="true">＋</span><b>${t('hero.slot.empty')}</b>`) + '</button>').join('');
  const index = view.presetSlot;
  let picker = '';
  if (index !== undefined && index >= 0 && index < slots.length) {
    const choices = layout.pool.filter(key => key !== slots[index]).map(key =>
      `<button type="button" data-ar-skill-pick="${esc(key)}"${disabled}>${skillLabel(key)}</button>`).join('');
    const current = slots[index];
    const selected = current ? data.heroAbilities[current] ?? data.heroPassives[current] : undefined;
    const description = selected?.description ? `<p>${esc(t(selected.description))}</p>` : '';
    const remove = slots[index] ? `<button type="button" class="btn-second" data-ar-skill-pick=""${disabled}>${t('hero.slot.remove')}</button>` : '';
    picker = `<div class="ar-skill-picker">${description}<h4>${t('hero.slot.pool')}</h4><div class="ar-skill-tiles">${choices || `<p>${t('hero.abil.empty')}</p>`}</div>${remove}</div>`;
  }
  return `<article class="ar-hero-detail"><header>${heroPortraitHtml(id)}<h3 id="ar-dt-title">${esc(tData(hero.name))}</h3></header><p>${esc(t(hero.description ?? ''))}</p>
      <h4>${t('production.abilities')}</h4><div class="ar-skill-tiles ar-hero-skills">${fixedTile}${tiles}</div>${picker}
      ${view.presetFailed ? `<p role="status">${t('arsenal.failed')} <button class="btn-second" data-ar-preset-retry aria-label="${esc(t('arsenal.heroes.retry'))}">↻</button></p>` : ''}
      <div class="ar-hero-match"><p>${t('arsenal.heroes.match')}</p><button type="button" class="btn-second" data-ar-hero-match>${t('arsenal.heroes.open-match')} <span aria-hidden="true">→</span></button></div>
    </article>`;
}
