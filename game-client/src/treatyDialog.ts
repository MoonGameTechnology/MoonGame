import { t } from '../../localization/runtime';
import { treatyOrder, setResourceEmbargo } from '../../decisions/actions';
import { getStance, type GameState, type Action } from '../../packages/shared-core/src/index';
import {
  embargoMode,
  treatyHistory,
  type TreatySide,
  type EmbargoMode,
} from '../../packages/shared-core/src/state/treaties';
import { esc } from './format';
import { provinceMap } from './treatyMap';
import { treatyButton, treatyCard } from './treatyCards';

interface Host {
  state(): GameState;
  me(): string;
  placeName(id: string): string;
  playerOrder(a: Action): boolean;
}
const embargoKeys: Record<EmbargoMode, string> = {
  off: 'treaty.off',
  buy: 'treaty.buy',
  sell: 'treaty.sell',
  both: 'treaty.both',
};
const scopeKeys = { none: 'treaty.none', all: 'treaty.all', selected: 'treaty.selected' };
const resourceName = (r: string) => t('hud.resource.' + r);
const options = (entries: string[], value: string, label: (v: string) => string) =>
  entries
    .map(
      (v) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label(v))}</option>`,
    )
    .join('');
function editSide(
  s: GameState,
  me: string,
  owner: string,
  title: string,
  side: TreatySide,
  goods: string[],
  place: (id: string) => string,
): string {
  const scope = side.passage ? (side.passage.provinces ? 'selected' : 'all') : 'none';
  return `<fieldset><legend>${esc(title)}</legend><label>${t('treaty.transit')}
    <select name="scope">${options(['none', 'all', 'selected'], scope, (k) => t(scopeKeys[k as keyof typeof scopeKeys]))}</select></label>
    <div data-area ${scope === 'selected' ? '' : 'hidden'}>${provinceMap(s, me, owner, place, side.passage?.provinces ? side.passage : undefined, true)}</div>
    <label data-land ${scope === 'none' ? 'hidden' : ''}><input name="landing" type="checkbox" ${side.passage?.landing ? 'checked' : ''}>${t('treaty.landing')}</label>
    <label>${t('treaty.payment')}<select name="resource">${options(['', ...new Set([...goods, 'credits'])], side.payment?.resource ?? '', (v) => (v ? resourceName(v) : t('treaty.none')))}</select></label>
    <label data-amount ${side.payment ? '' : 'hidden'}>${t('treaty.amount')}<input name="amount" type="number" min="1" max="9007199254740991" step="1" value="${side.payment?.amount ?? 1}"></label></fieldset>`;
}
function readSide(field: HTMLFieldSetElement): TreatySide | null {
  const scope = field.querySelector<HTMLSelectElement>('[name=scope]')!.value;
  const provinces = [...field.querySelectorAll<HTMLInputElement>('[name=province]:checked')]
    .map((x) => x.value)
    .sort();
  const resource = field.querySelector<HTMLSelectElement>('[name=resource]')!.value;
  const amount = field.querySelector<HTMLInputElement>('[name=amount]')!.valueAsNumber;
  if (
    (scope === 'selected' && (!provinces.length || provinces.length > 128)) ||
    (resource && (!Number.isSafeInteger(amount) || amount < 1))
  )
    return null;
  return {
    ...(scope === 'none'
      ? {}
      : {
          passage: {
            provinces: scope === 'all' ? null : provinces,
            landing: field.querySelector<HTMLInputElement>('[name=landing]')!.checked,
          },
        }),
    ...(resource ? { payment: { resource, amount } } : {}),
  };
}

export function openTreatyDialog(
  host: Host,
  seat: string,
  goods: string[],
  name: string,
  op: string,
  id?: number,
): void {
  const me = host.me();
  const state = host.state();
  const history = treatyHistory(state, me, seat);
  const row = history.find((r) => r.id === id);
  const place = (pid: string) => host.placeName(pid);
  const action = (cmd: 'accept' | 'withdraw' | 'decline' | 'end') =>
    id !== undefined && host.playerOrder(treatyOrder(me, { target: seat, op: cmd, id }));
  if (op === 'accept' || op === 'withdraw' || op === 'decline') {
    action(op);
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'tr-dialog';
  const button = (cmd: string, key: string) => treatyButton(cmd, t(key));
  const paint = (title: string, body: string) => {
    dialog.innerHTML = `<header><div><small>${esc(name)}</small><h2>${esc(title)}</h2></div>${button('close', 'hud.close')}</header>${body}<p role="alert"></p>`;
  };
  if (op === 'new' || op === 'counter') {
    const prior = op === 'counter' ? row : undefined;
    if (op === 'counter' && !prior) return;
    const mine = prior?.from === me;
    const editor = (owner: string, key: string, side?: TreatySide) =>
      editSide(state, me, owner, t(key), side ?? {}, goods, place);
    paint(
      t('treaty.new'),
      editor(me, 'treaty.give', mine ? prior?.give : prior?.request) +
        editor(seat, 'treaty.receive', mine ? prior?.request : prior?.give) +
        (history.some((r) => r.status === 'active')
          ? `<p>${esc(t('treaty.replace-hint'))}</p>`
          : '') +
        button('send', 'treaty.send'),
    );
  } else if (op === 'map' && row) {
    const map = (owner: string, side: TreatySide, title: string) =>
      side.passage
        ? `<h3>${t(title)}</h3>${provinceMap(state, me, owner, place, side.passage, false)}`
        : '';
    paint(
      t('treaty.map'),
      map(row.from, row.give, row.from === me ? 'treaty.give' : 'treaty.receive') +
        map(row.to, row.request, row.to === me ? 'treaty.give' : 'treaty.receive'),
    );
  } else if (op === 'end' && row) {
    paint(t('treaty.end'), `<p>${t('treaty.end-hint')}</p>` + button('confirm-end', 'treaty.end'));
  } else if (op === 'embargo') {
    paint(
      t('treaty.embargo'),
      `<p>${t('treaty.embargo-hint')}</p>` +
        goods
          .map(
            (r) =>
              `<label>${esc(resourceName(r))}<select data-good="${esc(r)}">${options(['off', 'buy', 'sell', 'both'], embargoMode(state, me, seat, r), (k) => t(embargoKeys[k as EmbargoMode]))}</select><small>${t('treaty.their-policy')} · ${t(embargoKeys[embargoMode(state, seat, me, r)])}</small></label>`,
          )
          .join('') +
        button('save', 'treaty.apply'),
    );
  } else {
    const peaceful = getStance(state, me, seat) !== 'war';
    const pending = history.find((r) => r.status === 'pending');
    paint(
      t('treaty.list'),
      `<nav>${peaceful && !pending ? button('new', 'treaty.new') : ''}${button('embargo', 'treaty.embargo')}</nav>` +
        (peaceful ? '' : `<p>${t('comms.mapshare.war')}</p>`) +
        [...history]
          .reverse()
          .map((r) => treatyCard(r, me, place))
          .join(''),
    );
  }
  dialog.onchange = (e) => {
    const input = e.target as HTMLInputElement;
    const field = input.closest('fieldset');
    if (!field) return;
    if (input.name === 'scope') {
      field.querySelector<HTMLElement>('[data-area]')!.hidden = input.value !== 'selected';
      field.querySelector<HTMLElement>('[data-land]')!.hidden = input.value === 'none';
    } else if (input.name === 'resource')
      field.querySelector<HTMLElement>('[data-amount]')!.hidden = !input.value;
    else if (input.name === 'province')
      field
        .querySelector(`[data-node="${CSS.escape(input.value)}"]`)
        ?.classList.toggle('selected', input.checked);
  };
  dialog.onclick = (e) => {
    const target = e.target as Element;
    const node = target.closest('[data-node]')?.getAttribute('data-node');
    if (node) {
      target
        .closest('fieldset')
        ?.querySelector<HTMLInputElement>(`[name=province][value="${CSS.escape(node)}"]`)
        ?.click();
      return;
    }
    const cmd = target.closest<HTMLElement>('[data-treaty]');
    if (!cmd) return;
    const next = cmd.dataset.treaty!;
    if (next === 'send') {
      const [give, request] = [...dialog.querySelectorAll('fieldset')].map(readSide);
      if (
        !give ||
        !request ||
        !(give.passage || request.passage || give.payment || request.payment)
      ) {
        dialog.querySelector('[role=alert]')!.textContent = t('treaty.invalid');
        return;
      }
      if (
        !host.playerOrder(
          treatyOrder(me, {
            target: seat,
            op: 'offer',
            give,
            request,
            ...(op === 'counter' ? { replaces: id } : {}),
          }),
        )
      )
        return;
    } else if (next === 'save') {
      const changes = [...dialog.querySelectorAll<HTMLSelectElement>('[data-good]')]
        .map((select) => ({
          resource: select.dataset.good!,
          mode: select.value as EmbargoMode,
        }))
        .filter((c) => c.mode !== embargoMode(state, me, seat, c.resource));
      if (changes.length && !host.playerOrder(setResourceEmbargo(me, seat, changes))) return;
    } else if (next === 'confirm-end') {
      if (!action('end')) return;
    } else if (next !== 'close') {
      dialog.close();
      openTreatyDialog(
        host,
        seat,
        goods,
        name,
        next,
        cmd.dataset.id ? Number(cmd.dataset.id) : undefined,
      );
      return;
    }
    dialog.close();
  };
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
