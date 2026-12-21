import type { PressFrame, RefereeAction } from '../../packages/protocol/src/pressMatch';
import { t } from '../../localization/runtime';

type Seat = { playerId: string; nick: string; tenure?: number };
const labels = {
  pause: () => t('judge.pause'),
  resume: () => t('judge.resume'),
  warn: () => t('judge.warn'),
  mute: () => t('judge.mute'),
  exclude: () => t('judge.exclude'),
  restore: () => t('judge.restore'),
  dismiss: () => t('judge.dismiss'),
  report: () => t('judge.report'),
} satisfies Record<RefereeAction, () => string>;
const label = (action: RefereeAction) => labels[action]();

export function judgePanel(canvas: HTMLElement, url: string, token: string, current: () => boolean) {
  const form = document.createElement('form');
  form.className = 'judge-panel';
  const clock = document.createElement('button');
  clock.dataset.clock = '';
  clock.className = 'btn-main';
  const target = document.createElement('select');
  target.ariaLabel = t('judge.target');
  const ruling = document.createElement('select');
  ruling.ariaLabel = t('judge.title');
  for (const action of ['warn','mute','exclude','restore','dismiss'] as const)
    ruling.add(new Option(label(action), action));
  const apply = document.createElement('button');
  apply.className = 'btn-second';
  apply.textContent = t('judge.apply');
  const reason = document.createElement('input');
  reason.maxLength = 200;
  reason.required = true;
  reason.placeholder = t('judge.reason');
  const status = document.createElement('span');
  status.role = 'status';
  const journal = document.createElement('details');
  const history = document.createElement('ol');
  history.reversed = true;
  journal.append(document.createElement('summary'), history);
  form.append(clock, target, ruling, apply, reason, status, journal);
  canvas.before(form);
  let version = -1, fingerprint = '', busy = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (!current() || busy || !reason.value.trim()) return;
    const timing = event.submitter === clock;
    if (!timing && !target.value) return target.focus();
    const action = timing ? clock.value : ruling.value;
    const data = timing ? {} : JSON.parse(target.value);
    if (action === 'dismiss' && data.incident === undefined) {
      status.textContent = t('judge.report') + ' · ' + t('judge.target');
      target.focus();
      return;
    }
    if (!window.confirm(t('judge.confirm') + '\n' + label(action as RefereeAction) + ' ' + (data.nick ?? '') + '\n' + reason.value.trim())) return;
    busy = true;
    try {
      const result = await fetch(url, { method: 'POST', credentials: 'omit', redirect: 'error',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, action, revision: version, reason: reason.value.trim() }),
        signal: AbortSignal.timeout(8000) });
      if (!result.ok) throw Error();
      reason.value = '';
      target.value = '';
      status.textContent = '✓ ' + label(action as RefereeAction);
    } catch { status.textContent = t('report.error'); }
    finally { busy = false; }
  };
  return (frame: PressFrame & { seats?: Seat[] }) => {
    const log = frame.referee ?? [];
    const seats = frame.seats ?? [];
    clock.disabled = !frame.running && !frame.pauseReason;
    clock.value = frame.pauseReason ? 'resume' : 'pause';
    clock.textContent = frame.pauseReason ? t('judge.resume') : t('judge.pause');
    const key = JSON.stringify(seats);
    if (version === log.length && key === fingerprint) return;
    version = log.length;
    fingerprint = key;
    const before = target.value;
    target.replaceChildren(new Option(t('judge.target'), ''));
    const list = history;
    list.replaceChildren();
    let pending = 0;
    log.forEach((entry, i) => {
      const item = document.createElement('li');
      item.textContent = new Date(entry.wall).toLocaleTimeString(undefined, { hour12: false }) + ' · ' + entry.actor + ' · ' +
        label(entry.action) + (entry.nick ? ' → ' + entry.nick : '') + ' · ' + entry.reason;
      list.prepend(item);
      if (entry.action !== 'report' || log.some(e => e.incident === i)) return;
      const seat = seats.find(s => s.playerId === entry.seat && s.tenure === entry.tenure);
      if (!seat) return;
      pending++;
      target.add(new Option('#' + (i + 1) + ' · ' + seat.nick,
        JSON.stringify({ seat: seat.playerId, nick: seat.nick, tenure: seat.tenure, incident: i })));
    });
    for (const seat of seats) target.add(new Option(seat.nick,
      JSON.stringify({ seat: seat.playerId, nick: seat.nick, tenure: seat.tenure })));
    target.value = before;
    form.querySelector('summary')!.textContent = t('judge.journal') + ' · ' + log.length + '　' + t('judge.report') + ' · ' + pending;
  };
}
