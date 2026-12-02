/** Likes after a network match on the result panel (owner 2026-12-02): up to three other
 *  players, the receiver sees only a count. The server decides who may be liked
 *  (`GET /matches/:id/likes`); this panel only lists its answer and sends the press. */
import { MATCH_LIKES, type MatchLikesView } from '../../packages/protocol/src/matchLikes';
import { t } from '../../localization/runtime';
import { esc } from './format';
import { detach } from './detach';

export interface MatchLikesClient {
  read(matchId: string): Promise<MatchLikesView>;
  /** The view after the like, or the server's refusal code. */
  like(matchId: string, player: string): Promise<MatchLikesView | { error: string }>;
}

const ERROR_KEY: Record<string, string> = {
  E_COOLDOWN: 'end.likes.err.cooldown',
  E_LIMIT: 'end.likes.err.limit',
};

/** The block: nothing for a match the player cannot like in and received nothing. */
export function matchLikesHtml(
  view: MatchLikesView | null,
  name: (seat: string) => string,
  busy: boolean,
  note: string,
): string {
  if (!view || (!view.open && !view.given.length && !view.received)) return '';
  const received = view.received
    ? `<span class="es-likes-got">${esc(t('end.likes.received', { n: view.received }))}</span>`
    : '';
  // The giver's reward is the motivation to press (owner 2026-12-02): shown while likes are open.
  const reward =
    view.open && view.reward
      ? `<span class="es-likes-pay">${esc(t('end.likes.reward', { n: view.reward }))}</span>`
      : '';
  const head = `<div class="es-likes-head"><b>${esc(t('end.likes.title'))}</b><span>${esc(
    view.open
      ? t('end.likes.left', { n: view.remaining, m: MATCH_LIKES.perMatch })
      : t('end.likes.closed'),
  )}</span>${reward}${received}</div>`;
  const seats = [...view.given, ...view.targets.filter((s) => !view.given.includes(s))];
  const rows = seats
    .map((seat) => {
      const done = view.given.includes(seat);
      const off = done || !view.open || busy ? ' disabled' : '';
      return `<button type="button" class="es-like${done ? ' done' : ''}" data-es="like" data-seat="${esc(seat)}"${off} aria-pressed="${done}" aria-label="${esc(t('end.likes.like', { name: name(seat) }))}"><span aria-hidden="true">👍</span>${esc(name(seat))}${done ? `<small>${esc(t('end.likes.liked'))}</small>` : ''}</button>`;
    })
    .join('');
  const status = note ? `<p class="es-note" role="status">${esc(note)}</p>` : '';
  return `<section class="es-likes">${head}${rows ? `<div class="es-likes-list">${rows}</div>` : ''}${status}</section>`;
}

/** One read per shown match; a press sends one like and repaints with the server's answer. */
export function createMatchLikesPanel(
  matchId: () => string | null,
  client: MatchLikesClient,
  changed: () => void,
): {
  show(visible: boolean): void;
  html(name: (seat: string) => string): string;
  like(seat: string): void;
} {
  let key: string | null = null;
  let view: MatchLikesView | null = null;
  let busy = false;
  let note = '';
  let generation = 0;
  return {
    show(visible) {
      const next = visible ? matchId() : null;
      if (next === key) return;
      key = next;
      view = null;
      note = '';
      busy = false;
      const current = ++generation;
      if (!key) return;
      const id = key;
      detach(
        'лайки матча: чтение',
        client.read(id).then(
          (v) => {
            if (current === generation) {
              view = v;
              changed();
            }
          },
          () => undefined, // no block rather than an error: likes are optional decoration
        ),
      );
    },
    html: (name) => matchLikesHtml(view, name, busy, note),
    like(seat) {
      if (!key || !view?.open || busy || !view.targets.includes(seat)) return;
      const id = key;
      const current = generation;
      busy = true;
      note = '';
      changed();
      detach(
        'лайки матча: отправка',
        client.like(id, seat).then(
          (r) => {
            if (current !== generation) return;
            busy = false;
            if ('error' in r) note = t(ERROR_KEY[r.error] ?? 'end.likes.err.failed');
            else view = r;
            changed();
          },
          () => {
            if (current !== generation) return;
            busy = false;
            note = t('end.likes.err.failed');
            changed();
          },
        ),
      );
    },
  };
}

/** The account's session from the hub, loaded on demand: the result panel must not pull the
 *  whole hub in just to send a like. */
async function session(): Promise<{ base: string; token: string }> {
  const { hubAuthorizedBase } = await import('./hubScreen');
  const auth = await hubAuthorizedBase();
  if (!auth) throw new Error('E_AUTH');
  return auth;
}
export const httpMatchLikes: MatchLikesClient = {
  async read(matchId) {
    const { base, token } = await session();
    const r = await fetch(`${base}/matches/${encodeURIComponent(matchId)}/likes`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error('E_NETWORK');
    return (await r.json()) as MatchLikesView;
  },
  async like(matchId, player) {
    const { base, token } = await session();
    const r = await fetch(`${base}/matches/${encodeURIComponent(matchId)}/likes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ player }),
    });
    const body = (await r.json().catch(() => ({}))) as MatchLikesView | { error?: string };
    if (r.ok) return body as MatchLikesView;
    return {
      error:
        typeof (body as { error?: string }).error === 'string'
          ? (body as { error: string }).error
          : 'E_NETWORK',
    };
  },
};
