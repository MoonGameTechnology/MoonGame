import { t } from '../../localization/runtime';
import type { Treaty, TreatySide } from '../../packages/shared-core/src/state/treaties';
import { esc } from './format';

const statusKey: Record<Treaty['status'], string> = {
  active: 'treaty.active',
  pending: 'treaty.pending',
  declined: 'treaty.declined',
  ended: 'treaty.ended',
  completed: 'treaty.completed',
  replaced: 'treaty.replaced',
  withdrawn: 'treaty.withdrawn',
};
export function treatyButton(op: string, label: string, id?: number): string {
  return `<button type="button" data-treaty="${op}" ${id === undefined ? '' : `data-id="${id}"`}>${esc(label)}</button>`;
}
function terms(side: TreatySide, place: (id: string) => string): string {
  const lines: string[] = [];
  if (side.passage) {
    const area = side.passage.provinces?.map(place).join(', ') ?? t('treaty.all');
    lines.push(
      t('treaty.transit') + ' · ' + area,
      t(side.passage.landing ? 'treaty.landing' : 'treaty.no-landing'),
    );
  }
  if (side.payment)
    lines.push(`${side.payment.amount} ${t('hud.resource.' + side.payment.resource)}`);
  return lines.map((line) => `<div>${esc(line)}</div>`).join('') || '—';
}
export function treatyCard(row: Treaty, me: string, place: (id: string) => string, otherName: string): string {
  const mine = row.from === me;
  const status = row.status === 'pending' ? (mine ? t('diplo.menu.wait', { who: otherName }) : t('diplo.menu.your-turn')) : t(statusKey[row.status]);
  const btn = (op: string, key: string) => treatyButton(op, t(key), row.id);
  const controls =
    row.status === 'active'
      ? btn('end', 'treaty.end')
      : row.status !== 'pending'
        ? ''
        : mine
          ? btn('withdraw', 'treaty.withdraw')
          : btn('accept', 'diplo.offer.accept') +
            btn('counter', 'treaty.counter') +
            btn('decline', 'diplo.offer.decline');
  return `<article class="tr-card"><header><strong>${t('treaty.title')} №${row.id}</strong><small>${esc(status)}</small></header>
    <dl><dt>${t('treaty.receive')}</dt><dd>${terms(mine ? row.request : row.give, place)}</dd>
    <dt>${t('treaty.give')}</dt><dd>${terms(mine ? row.give : row.request, place)}</dd></dl>
    <footer>${row.give.passage || row.request.passage ? btn('map', 'treaty.map') : ''}${controls}</footer></article>`;
}
