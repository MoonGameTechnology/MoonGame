import { currencyHtml } from './currencyIcons';

import {
  buildModuleCopies,
  moduleContribution as contribution,
  type ArsenalItem,
} from '../../packages/shared-core/src/index';
import type {
  ModuleUpgradeQuote,
  MetaEconomyView,
} from '../../packages/protocol/src/metaEconomyView';
import { t, tData } from '../../localization/runtime';
import { data } from './gameData';
import { esc, nfmt } from './format';
import { effectChip, moduleCycleChips, statAmount, STAT_KEY } from './moduleEffect';
import { moduleCardArt } from './moduleIcons';

export function moduleItemEffects(item: ArsenalItem): string[] {
  const def = data.modules[item.defId];
  if (!def || item.kind !== 'module') return [];
  const stars = item.grade ?? 0;
  const stats = contribution(item.defId, stars, data, item.rarity ?? def.rarity ?? 'simple');
  return [...Object.entries(stats).map(([key, value]) => effectChip(key, value)), ...moduleCycleChips(stats, data, stars)];
}
export function moduleItemHtml(item: ArsenalItem): string {
  if (item.kind !== 'module') return '';
  const tier = item.rarity ?? data.modules[item.defId]?.rarity ?? 'simple';
  const cap = data.sectorZeroStars.capByRarity?.[tier] ?? 6;
  return `<div class="mi-summary r-${esc(tier)}"><span class="mi-art" aria-hidden="true">${moduleCardArt(item.defId)}</span><div><b>${esc(t('rarity.' + tier))}</b><span class="mi-stars" aria-label="${esc(t('module.stars', { n: item.grade ?? 0, cap }))}">${'★'.repeat(item.grade ?? 0)}${'☆'.repeat(Math.max(0, cap - (item.grade ?? 0)))}</span></div></div><div class="mi-effects" aria-label="${esc(t('module.effect'))}">${moduleItemEffects(
    item,
  )
    .map((e) => `<span>${esc(e)}</span>`)
    .join('')}</div>`;
}
function cost(q: ModuleUpgradeQuote): string {
  return q.mode === 'rarity' ? t('module.rarity-cost') : currencyHtml(t('module.cost', { n: nfmt(q.warrants) }));
}

function preview(item: ArsenalItem, q: ModuleUpgradeQuote): string {
  const def = data.modules[item.defId];
  if (!def || q.next === null) return '';
  const stars = q.mode === 'stars' ? Number(q.next) : q.grade;
  const tier = q.mode === 'rarity' ? String(q.next) : q.rarity;
  const before = contribution(item.defId, q.grade, data, q.rarity);
  const after = contribution(item.defId, stars, data, tier);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(after)) {
    const old = before[key] ?? 0;
    if (value === old) continue;
    lines.push(old ? `${t(STAT_KEY[key] ?? key)} · ${statAmount(key, old)} → ${statAmount(key, value)}` : effectChip(key, value));
  }
  if (q.mode === 'stars') lines.push(...moduleCycleChips(after, data, q.grade, stars));
  else {
    const limits = data.sectorZeroStars;
    const cap = Math.min(limits.cap, limits.capByRarity?.[tier as keyof NonNullable<typeof limits.capByRarity>] ?? limits.cap);
    if (cap > q.cap) lines.push(`${t('module.star-limit')} · ★${q.cap} → ★${cap}`);
  }
  return lines.map(line => `<strong class="mi-gain">${esc(line)}</strong>`).join('');
}

function upgradeHtml(item: ArsenalItem, q: ModuleUpgradeQuote, busy: boolean): string {
  const stars = q.mode === 'stars';
  const title = stars ? t('module.stars', { n: q.grade, cap: q.cap }) : t('module.rarity-up');
  if (q.next === null) {
    const hint = stars && q.cap < data.sectorZeroStars.cap ? t('err.module-cap') : t('module.max');
    return `<div class="mi-upgrade"><div><b>${title}</b><small>${hint}</small></div></div>`;
  }
  const heading = stars ? `★${q.grade} → ★${q.next} · ${t('module.star-limit')} ★${q.cap}`
    : `${t('rarity.' + q.rarity)} → ${t('rarity.' + q.next)}`;
  const button = stars ? t('module.star-up', { n: q.next }) : t('module.rarity-up');
  const error = q.reason && q.reason !== 'E_MODULE_COPIES' && q.reason !== 'E_MODULE_BLUEPRINT'
    ? t('err.' + q.reason.slice(2).toLowerCase().replaceAll('_', '-')) : '';
  return `<div class="mi-upgrade"><div><b>${esc(heading)}</b>${preview(item, q)}` +
    `<span>${cost(q)} · ${t('module.odds', { n: Math.round(q.chance * 100) })}</span>` +
    (stars && q.pity ? `<small>${t('module.pity', { n: q.misses, max: q.pity })}</small>` : '') +
    (q.ingredientIds.length < 3 ? `<small class="mi-need">${t('module.free-copies', { n: q.ingredientIds.length })}</small>` : '') +
    (q.blueprint ? `<small class="${q.blueprintOwned ? '' : 'mi-need'}">${t('module.blueprint', { tier: t('rarity.' + q.blueprint), n: q.blueprintOwned ?? 0 })}</small>` : '') +
    (error ? `<small class="mi-need">${esc(error)}</small>` : '') +
    `</div><button type="button" class="btn-second" data-ar-upgrade="${esc(item.itemId)}" data-ar-mode="${q.mode}"${busy || q.reason ? ' disabled' : ''}>${button}</button></div>`;
}

export function moduleCopyControls(
  item: ArsenalItem,
  items: readonly ArsenalItem[],
  view: MetaEconomyView,
  busy: boolean,
): string {
  const chosen = buildModuleCopies(items).some((i) => i.itemId === item.itemId);
  const fixed = item.origin === 'starter' || item.origin === 'rent';
  const worn = item.durability === 0;
  const quotes = view.moduleUpgrades?.filter(q => q.itemId === item.itemId) ?? [];
  const hint = worn ? t('module.worn-copy') : fixed ? t('module.fixed-copy') : !chosen && quotes.length ? t('module.select-hint') : '';
  const odds = view.moduleBlueprintOdds;
  const source = odds && chosen && !hint && quotes.some(q => q.blueprint)
    ? `<p class="ar-note">${t('module.blueprint-source', { first: Math.round(odds.first * 100), other: Math.round(odds.other * 100) })}</p>` : '';
  const alternatives = items.some(i => i.kind === 'module' && i.defId === item.defId && i.itemId !== item.itemId && i.durability !== 0);
  const select = chosen ? `<strong class="mi-gain">✓ ${t('module.selected')}</strong>`
    : `<button type="button" class="btn-second" data-ar-select="${esc(item.itemId)}"${busy ? ' disabled' : ''}>${t('module.select')}</button>`;
  return `<div class="mi-upgrades">${moduleItemHtml(item)}` +
    (worn || !alternatives ? '' : `<div class="ar-acts-row">${select}</div>`) +
    (hint ? `<p class="ar-note">${hint}</p>` : quotes.map(q => upgradeHtml(item, q, busy)).join('')) + source + '</div>';
}

export function moduleUpgradeConfirm(
  q: ModuleUpgradeQuote,
  items: readonly ArsenalItem[],
  busy: boolean,
): string {
  const item = items.find((i) => i.itemId === q.itemId);
  if (!item) return '';
  const next = {
    ...item,
    ...(q.mode === 'stars'
      ? { grade: Number(q.next) }
      : { rarity: q.next as ArsenalItem['rarity'] }),
  };
  return `<div class="ar-confirm mi-confirm" role="group"><h4>${t('module.confirm')}</h4><div class="mi-compare"><div>${moduleItemHtml(item)}</div><span aria-hidden="true">→</span><div>${moduleItemHtml(next)}</div></div><p>${cost(q)} · ${t('module.odds', { n: Math.round(q.chance * 100) })}</p><p class="ar-note">${esc(
    t('module.copies', {
      ids: q.ingredientIds
        .map((id) => {
          const i = items.find((x) => x.itemId === id);
          return `${tData(data.modules[i?.defId ?? '']?.name ?? '')} · ${id.slice(-8)}`;
        })
        .join(', '),
    }),
  )}</p>${q.mode === 'stars' ? `<p>${t('module.loss')}</p>` : ''}${item.form === 'blueprint' ? `<p>${t('module.convert-blueprint')}</p>` : ''}${q.binds ? `<p class="ar-note warn">${t('module.bound')}</p>` : ''}<div class="ar-acts-row"><button type="button" class="btn-main" data-ar-upgrade-do${busy ? ' disabled' : ''}>${t('module.confirm')}</button><button type="button" class="btn-quiet" data-ar-cancel>${t('arsenal.cancel')}</button></div></div>`;
}

export function moduleUpgradeResult(
  result:
    | import('../../packages/protocol/src/metaEconomyView').MetaCommandReceipt['moduleUpgrade']
    | undefined,
  items: readonly ArsenalItem[],
): string {
  if (!result?.success) return '';
  const item = items.find((i) => i.itemId === result.itemId);
  if (!item) return '';
  return `<div class="mi-reward" role="status"><span class="mi-spark" aria-hidden="true">✦</span><strong>${t('module.success')}</strong><b>${esc(tData(data.modules[item.defId]?.name ?? item.defId))}</b>${moduleItemHtml(item)}</div>`;
}
