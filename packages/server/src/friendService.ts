import { createHash } from 'node:crypto';
import type { BotRosterStore } from './botRoster';
import type { FriendEdge, FriendParty, FriendStore, UserStore } from './store';

/**
 * FRIENDS-1 — the friend list: requests, acceptance, and the roster.
 *
 * The whole feature is a social graph plus five rules, all enforced HERE and never in
 * the client (invariant #5 / OWASP A01): the client asks and renders, the server
 * decides. Every failure is a stable `E_*` code with no detail (invariant #4 / A10) —
 * in particular, «no such callsign» and «that account already has an edge with you»
 * must not become an account-enumeration oracle for a stranger, so a request to a
 * callsign that does not exist reads exactly like one that does but is already linked.
 *
 * The rules:
 *  1. You cannot befriend yourself.
 *  2. The target must exist — resolved by CALLSIGN, because that is what a player
 *     types and the only handle they ever see. Lookup is case-insensitive (UserStore).
 *  3. One edge per pair, ever: a second request (either direction) or a request to an
 *     existing friend is `E_EXISTS`.
 *  4. Only the ASKED side may accept — the store's `accept` enforces it, so the rule
 *     survives even if a future caller forgets it.
 *  5. A roster cap, so the list stays a list and not a mailing target (A10 abuse).
 *
 * Deliberately NOT here: presence («онлайн», «в матче»). It is not a property of the
 * graph but of the live server, so it is computed at the API edge from the match
 * registry — see `friendApi.ts`. Keeping it out of the service is what lets the whole
 * of this file be pure rules over a store.
 */

export type FriendErrorCode =
  | 'E_BAD_TARGET'
  | 'E_SELF'
  | 'E_NO_ACCOUNT'
  | 'E_EXISTS'
  | 'E_NO_EDGE'
  | 'E_LIMIT';

export type FriendFail = { ok: false; code: FriendErrorCode };

/** How many accepted friends one account may hold. */
export const FRIEND_LIMIT = 100;
export const BOT_FRIEND_REQUEST_MS = 24 * 60 * 60 * 1000;

/** Stable social identifier. Public friend lists never expose the internal roster key. */
export function botFriendParty(bot: { id: string; login: string }): FriendParty {
  const bytes = createHash('sha256').update('averion/friends/' + bot.id).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80; // UUIDv8, application-defined
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex', 0, 16);
  const accountId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  return { login: bot.login, accountId };
}

export interface FriendServiceDeps {
  friends: FriendStore;
  /** Accounts, for resolving a typed callsign to a real account (case-insensitive). */
  users: UserStore;
  bots?: Pick<BotRosterStore, 'findByLogin'>;
  /** Injectable clock (deterministic tests). */
  now?: () => number;
  /** Roster cap; injectable so a test does not have to add a hundred rows. */
  limit?: number;
}

export class FriendService {
  private readonly friends: FriendStore;
  private readonly users: UserStore;
  private readonly bots: FriendServiceDeps['bots'];
  private readonly now: () => number;
  private readonly limit: number;

  constructor(deps: FriendServiceDeps) {
    this.friends = deps.friends;
    this.users = deps.users;
    this.bots = deps.bots;
    this.now = deps.now ?? ((): number => Date.now());
    this.limit = deps.limit ?? FRIEND_LIMIT;
  }

  /** Everything the viewer's friends screen shows: accepted friends and both pending
   *  directions, each already presented from the viewer's side by the store. */
  async list(accountId: string): Promise<FriendEdge[]> {
    const edges = await this.friends.edgesOf(accountId, this.now());
    // Newest change first inside each group; the API groups, this only orders.
    return edges.sort((a, b) => b.at - a.at || (a.login < b.login ? -1 : a.login > b.login ? 1 : 0));
  }

  expireRequests(): Promise<void> {
    return this.friends.expireRequests(this.now());
  }

  /** Ask a CALLSIGN to be friends. The typed string never reaches the store — it is
   *  resolved against accounts first and then the roster. */
  async request(who: FriendParty, callsign: string): Promise<{ ok: true } | FriendFail> {
    const typed = callsign.trim();
    if (!typed || typed.length > 64 || typed.includes('\0'))
      return { ok: false, code: 'E_BAD_TARGET' };
    const user = await this.users.findUser(typed);
    const bot = user ? null : await this.bots?.findByLogin(typed);
    const target = user ? { accountId: user.userId, login: user.login } : bot ? botFriendParty(bot) : null;
    if (!target) return { ok: false, code: 'E_NO_ACCOUNT' };
    if (target.accountId === who.accountId) return { ok: false, code: 'E_SELF' };
    // Checked here for the ASKER's sake (no point asking with a full list) and again in
    // `accept` for BOTH sides: pending requests take no slot, so an asker could send many
    // and see them all accepted past the cap if only the accepting side were counted.
    if (await this.atLimit(who.accountId)) return { ok: false, code: 'E_LIMIT' };
    const at = this.now();
    const made = await this.friends.request(who, target, at, bot ? at + BOT_FRIEND_REQUEST_MS : undefined);
    return made.ok ? { ok: true } : { ok: false, code: 'E_EXISTS' };
  }

  /** Accept an INCOMING request. `E_NO_EDGE` covers all three ways this can be wrong
   *  (no such edge, already accepted, or it is your own outgoing one) — one opaque
   *  code, because distinguishing them tells a caller about rows it cannot see. */
  async accept(accountId: string, otherId: string): Promise<{ ok: true } | FriendFail> {
    if (!otherId || otherId.includes('\0')) return { ok: false, code: 'E_BAD_TARGET' };
    // Accepting fills a slot on BOTH lists, so both are checked: the asker may have
    // filled theirs since the request went out.
    if ((await this.atLimit(accountId)) || (await this.atLimit(otherId)))
      return { ok: false, code: 'E_LIMIT' };
    const done = await this.friends.accept(accountId, otherId, this.now());
    return done.ok ? { ok: true } : { ok: false, code: 'E_NO_EDGE' };
  }

  /** Decline, withdraw, or unfriend — one operation, because all three mean «no edge
   *  between us». Either side may drop; there is nothing to gate. */
  async drop(accountId: string, otherId: string): Promise<{ ok: true } | FriendFail> {
    if (!otherId || otherId.includes('\0')) return { ok: false, code: 'E_BAD_TARGET' };
    const done = await this.friends.drop(accountId, otherId, this.now());
    return done.ok ? { ok: true } : { ok: false, code: 'E_NO_EDGE' };
  }

  /** FRIENDS-2 · Are these two accounts ACCEPTED friends? A pending request is not a
   *  friendship: it must not unlock invites or the friend's match. */
  async areFriends(accountId: string, otherId: string): Promise<boolean> {
    const edges = await this.friends.edgesOf(accountId, this.now());
    return edges.some((e) => e.accountId === otherId && e.kind === 'friend');
  }

  /** FRIENDS-2 · «Скрывать мои партии от друзей». */
  hidesMatches(accountId: string): Promise<boolean> {
    return this.friends.hidesMatches(accountId);
  }

  setHidesMatches(accountId: string, hide: boolean): Promise<void> {
    return this.friends.setHidesMatches(accountId, hide);
  }

  /** Accepted friends only — pending edges cost nothing until they are accepted. */
  private async atLimit(accountId: string): Promise<boolean> {
    const edges = await this.friends.edgesOf(accountId, this.now());
    return edges.filter((e) => e.kind === 'friend').length >= this.limit;
  }
}
