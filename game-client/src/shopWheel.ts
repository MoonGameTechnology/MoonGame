import { t } from '../../localization/runtime';
import type { CardWheelView, WheelKind } from '../../packages/protocol/src/cardWheel';
import type { MetaMaterialView } from '../../packages/protocol/src/metaEconomyView';
import { curIc, esc, nfmt } from './format';
import { cardFace, cardResourceAmount, cardTime } from './inventoryCard';

export function shopWheelHtml(
  wheel: CardWheelView,
  kind: WheelKind,
  balance: number,
  busy: boolean,
  prize?: MetaMaterialView,
  quantity = 1,
): string {
  const resourceMode = kind === 'resources';
  const tiers = wheel.tiers;
  const total = tiers.reduce((sum, tier) => sum + tier.weight, 0);
  const resource = prize?.card?.resource ?? wheel.resources[0]!;
  const label = (minutes: number, r: string) =>
    resourceMode ? nfmt(cardResourceAmount(r, minutes / 60)) : cardTime(minutes / 60);
  const index = tiers.findIndex(
    (tier) => tier.minutes === Math.round((prize?.card?.hours ?? 0) * 60),
  );
  const stop = (Math.max(0, index) * 360) / tiers.length;
  const options = (['speedup', 'resources'] as const)
    .map(
      (k) =>
        `<button class="btn-second" data-sh-kind="${k}" aria-pressed="${kind === k}" ${busy ? 'disabled' : ''}>${esc(t(k === 'speedup' ? 'shop.wheel.speedups' : 'shop.wheel.stock'))}</button>`,
    )
    .join('');
  const marks = tiers
    .map((tier, i) => {
      const angle = (2 * Math.PI * i) / tiers.length;
      return `<span style="left:${50 + 34 * Math.sin(angle)}%;top:${50 - 34 * Math.cos(angle)}%">${tier.quantity}×${esc(label(tier.minutes, resource))}</span>`;
    })
    .join('');
  const resourceHeader = wheel.resources
    .map(
      (r) =>
        `<th scope="col" aria-label="${esc(t('hud.resource.' + r))}" title="${esc(t('hud.resource.' + r))}">${curIc(r)}</th>`,
    )
    .join('');
  const odds = tiers
    .map(
      (tier) =>
        `<tr><th scope="row">${nfmt((100 * tier.weight) / total)}%</th><td>${tier.quantity}</td>` +
        (resourceMode
          ? wheel.resources.map((r) => `<td>${label(tier.minutes, r)}</td>`).join('')
          : `<td>${esc(label(tier.minutes, resource))}</td>`) +
        '</tr>',
    )
    .join('');
  const result = prize?.card
    ? `<div class="wheel-result" role="status">${cardFace(prize.card)}
    <div><b>${quantity} × ${esc(t(resourceMode ? prize.nameKey : 'shop.wheel.speedups'))} · ${esc(label(prize.card.hours * 60, resource))}</b><small>${esc(t('shop.wheel.saved'))}</small></div></div>`
    : '';
  return `<section class="shop-wheel"><div class="wheel-kinds">${options}</div>
    <div class="wheel-frame" aria-hidden="true"><div class="wheel-disc${index >= 0 ? ' settled' : ''}" style="--stop:${-stop}deg;--arc:${360 / tiers.length}deg">${marks}</div>
    <b class="wheel-hub">${resourceMode ? curIc(resource) : '»'}</b></div>
    ${result}<button type="button" class="btn-main" data-sh-spin ${busy || balance < wheel.price ? 'disabled' : ''}>${esc(t('shop.wheel.spin', { n: nfmt(wheel.price) }))}</button>
    ${balance < wheel.price ? `<small>${esc(t('shop.short'))} ${nfmt(wheel.price - balance)} ◆</small>` : ''}
    <details><summary>${esc(t('shop.wheel.odds'))}</summary>${resourceMode ? `<p>${esc(t('shop.wheel.resources'))}</p>` : ''}
    <table><thead><tr><th scope="col">%</th><th scope="col" title="${esc(t('arsenal.cat.cards'))}" aria-label="${esc(t('arsenal.cat.cards'))}">×</th>${resourceMode ? resourceHeader : `<th scope="col">${esc(t('shop.wheel.speedups'))}</th>`}</tr></thead><tbody>${odds}</tbody></table></details></section>`;
}
