/**
 * Ally pings and session chat of one match room — server-side communication, outside the
 * deterministic core. Split out of `matchRoom.ts` (SLIM); the room owns the sockets,
 * the clock and the alliance test and hands them in as {@link RoomSocialHost}.
 */
import { randomBytes } from 'node:crypto';
import { censorChatText } from '@void/protocol';
import { coalitionOf, isBotPair, type GameData, type GameState, type PlayerId } from '@void/shared-core';
import {
  CHAT_TEXT_MAX,
  type ChatMessage, type ChatHistoryQuery,
  type ClientChatSendMessage,
  type ClientPingPlaceMessage,
  type Ping,
  type ServerMessage,
} from './protocol';
import { InMemoryEphemeralStore, type EphemeralStore } from './ephemeral';
import { CHAT_PAGE_SIZE, MemoryMatchChat, coalitionSeatKey, readableChat, type ChatReader, type ChatEntry, type MatchChatStore } from './matchChatStore';
import { PerKeyWindow } from './rateLimit';
import type { MatchRoomOptions, RoomPeer } from './matchRoomTypes';

/** The unique tail of a ping/chat id. Random, not a counter: a room-wide (or even
 *  per-sender) counter would show a recipient, by its gaps, how many pings and messages
 *  went to OTHER audiences — DMs and coalition talk included. Clients only dedupe by id. */
function opaqueId(): string {
  return randomBytes(9).toString('base64url');
}

/** Ally-ping tuning (ephemeral, server-side; never part of the deterministic core). */
const PING_DEFAULT_TTL_MS = 5 * 60_000;
const PING_MAX_PER_PLAYER = 8;
const PING_RATE_WINDOW_MS = 2_000;
const PING_RATE_MAX = 4;
const PING_LABEL_MAX = 40;

/** Session chat. The rate limit runs
 *  on WALL clock (flood protection must keep working while the lobby clock is
 *  frozen); rejoining peers get recent visible messages and can page back. */
const CHAT_RATE_WINDOW_MS = 4_000;
const CHAT_RATE_MAX = 6;
const CHAT_MINUTE_MAX = 20;


/** What the social relays need from their room. */
export interface RoomSocialHost {
  readonly id: string;
  /** Wall clock (rate limits). */
  now(): number;
  /** Match clock (stamps, ping expiry). */
  clock(): number;
  hasPlayer(playerId: PlayerId): boolean;
  account(playerId: PlayerId): string | undefined;
  areAllied(a: PlayerId, b: PlayerId): boolean;
  readonly peers: ReadonlyMap<PlayerId, ReadonlySet<RoomPeer>>;
  send(peer: RoomPeer, message: ServerMessage): void;
  readonly data: GameData;
  state(): GameState;
  /** Worlds the player can currently identify (a precise ping needs one). */
  identifiedNodes(playerId: PlayerId): ReadonlySet<string>;
}

export class RoomSocial {
  private readonly pingTtlMs: number;
  /** Ally pings live behind the ephemeral store (in-memory now, Redis later) — never
   *  in GameState, so they can't trip hashState / replay / the schedule. */
  private readonly ephemeral: EphemeralStore;
  /** Per-player placement timestamps, for the (local, single-process) rate limit. */
  private readonly pingWindow = new PerKeyWindow<PlayerId>(PING_RATE_MAX, PING_RATE_WINDOW_MS);
  /** Per-player chat timestamps (WALL clock), for the chat rate limit. */
  private readonly chatWindow = new PerKeyWindow<PlayerId>(CHAT_RATE_MAX, CHAT_RATE_WINDOW_MS);
  private readonly minuteChatWindow = new PerKeyWindow<PlayerId>(CHAT_MINUTE_MAX, 60_000);
  private readonly history: MatchChatStore;
  private tail: Promise<void> = Promise.resolve();
  private readonly pageWindow = new PerKeyWindow<PlayerId>(12, 2_000);
  private readonly onChat?: (message: Readonly<ChatMessage>) => void;
  private readonly serverChatAllowed?: (playerId: PlayerId) => boolean;

  constructor(
    private readonly host: RoomSocialHost,
    options: Pick<MatchRoomOptions, 'pingTtlMs' | 'ephemeral' | 'onChat' | 'serverChatAllowed' | 'chatStore'>,
  ) {
    this.history = options.chatStore ?? new MemoryMatchChat();
    this.onChat = options.onChat;
    this.serverChatAllowed = options.serverChatAllowed;
    this.pingTtlMs = options.pingTtlMs ?? PING_DEFAULT_TTL_MS;
    // Align store expiry with the room's (lobby-adjusted) clock, not raw wall time.
    this.ephemeral = options.ephemeral ?? new InMemoryEphemeralStore(() => host.clock());
  }
  // --- ally pings (ephemeral, server-side; never part of the deterministic core) ---


  /** A ping is visible to its owner and the owner's allies; never to enemies. The
   *  privacy guarantee is enforced HERE (server-side): an enemy is never sent the
   *  ping at all, exactly like fog. Allies see it even on tiles they can't see —
   *  that is the whole point ("look here"). */
  private canSeePing(recipient: PlayerId, ping: Ping): boolean {
    return this.host.areAllied(recipient, ping.owner);
  }

  /** Relay a ping message to every connected peer who may see that ping. */
  private relayToViewers(ping: Ping, message: ServerMessage): void {
    for (const [pid, peers] of this.host.peers) {
      if (!this.canSeePing(pid, ping)) continue;
      for (const peer of peers) this.host.send(peer, message);
    }
  }

  private pingKey(pingId: string): string {
    return `match:${this.host.id}:ping:${pingId}`;
  }
  private get pingPrefix(): string {
    return `match:${this.host.id}:ping:`;
  }

  async handlePingPlace(
    playerId: PlayerId,
    peer: RoomPeer,
    message: ClientPingPlaceMessage,
  ): Promise<void> {
    if (!this.host.hasPlayer(playerId)) {
      this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_FORBIDDEN' });
      return;
    }
    const now = this.host.clock();
    // rate limit (local, single-process): at most PING_RATE_MAX placements per window.
    // Moves into the ephemeral store as an atomic counter once there's >1 process.
    // WALL clock, like chat: on the frozen lobby clock the window would never
    // expire and PING_RATE_MAX placements would lock the player out for good.
    const wall = this.host.now();
    if (this.pingWindow.limited(playerId, wall)) {
      this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_PING_RATE' });
      return;
    }
    const draft = message.ping;
    if (draft.kind === 'move' && draft.to === undefined) {
      this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_PING_TARGET' });
      return;
    }
    if (draft.kind === 'build') {
      const building = draft.payload?.building;
      if (typeof building !== 'string' || !this.host.data.buildings[building]) {
        this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_PING_BUILD' });
        return;
      }
    }
    // Node anchors must reference a real planet the owner can currently identify —
    // you can't pin a precise marker on a world you've never scouted. Point anchors
    // ({x,y}) are always allowed; they reveal nothing hidden.
    const seen = this.host.identifiedNodes(playerId);
    for (const anchor of [draft.target, draft.to]) {
      if (!anchor || anchor.node === undefined) continue;
      if (!this.host.state().planets[anchor.node]) {
        this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_PING_TARGET' });
        return;
      }
      if (!seen.has(anchor.node)) {
        this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_PING_UNSEEN' });
        return;
      }
    }
    // Evict this player's oldest pings down to the cap (never hard-block the UX).
    const mine = (await this.ephemeral.entries<Ping>(this.pingPrefix))
      .map((e) => e.value)
      .filter((p) => p.owner === playerId)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (mine.length >= PING_MAX_PER_PLAYER) {
      const old = mine.shift()!;
      await this.ephemeral.delete(this.pingKey(old.id));
      this.relayToViewers(old, {
        type: 'ping.removed',
        matchId: this.host.id,
        pingId: old.id,
        reason: 'cleared',
      });
    }
    const ping: Ping = {
      id: `ping:${playerId}:${opaqueId()}`,
      owner: playerId,
      kind: draft.kind,
      target: draft.target,
      createdAt: now,
      expiresAt: now + this.pingTtlMs,
    };
    if (draft.to) ping.to = draft.to;
    if (draft.payload?.building) ping.payload = { building: draft.payload.building };
    if (draft.label) ping.label = censorChatText(draft.label, PING_LABEL_MAX);
    await this.ephemeral.set(this.pingKey(ping.id), ping, this.pingTtlMs);
    this.pingWindow.record(playerId, wall);
    this.relayToViewers(ping, { type: 'ping.added', matchId: this.host.id, ping });
  }

  async handlePingClear(
    playerId: PlayerId,
    peer: RoomPeer,
    pingId?: string,
  ): Promise<void> {
    const entries = await this.ephemeral.entries<Ping>(this.pingPrefix);
    if (pingId !== undefined && !entries.some(({ value }) => value.id === pingId)) {
      // A ping can expire between the client's last snapshot and this request.
      // Confirm absence ONLY to its requester; never relay an unverified id to allies.
      this.host.send(peer, { type: 'ping.removed', matchId: this.host.id, pingId, reason: 'expired' });
      return;
    }
    for (const { value: ping } of entries) {
      if (ping.owner !== playerId) continue;
      if (pingId !== undefined && ping.id !== pingId) continue;
      await this.ephemeral.delete(this.pingKey(ping.id));
      this.relayToViewers(ping, {
        type: 'ping.removed',
        matchId: this.host.id,
        pingId: ping.id,
        reason: 'cleared',
      });
    }
  }

  /** On join: send the recipient every currently-visible ping. The store drops
   *  expired ones lazily, so there is no separate sweep; the client fades a ping on
   *  its own `expiresAt`. */
  async sendVisiblePings(playerId: PlayerId, peer: RoomPeer): Promise<void> {
    for (const { value: ping } of await this.ephemeral.entries<Ping>(this.pingPrefix)) {
      if (this.canSeePing(playerId, ping)) {
        this.host.send(peer, { type: 'ping.added', matchId: this.host.id, ping });
      }
    }
  }

  async reportEvidence(readerSeat: string, reporter: string, authorSeat: string, author: string, messageId: string) {
    const entry = await this.history.findMessage?.(this.host.id, messageId);
    const reader = this.reader(readerSeat);
    if (!entry || (reader.account && reader.account !== reporter) || entry.message.from !== authorSeat ||
        (entry.authorAccount ? entry.authorAccount !== author : entry.sender !== this.seatKey(authorSeat)) ||
        !readableChat(this.host.id, entry, { ...reader, account: reporter })) return null;
    const {id, text, channel, at, sentAt} = entry.message;
    return {id, text, channel, at, sentAt};
  }

  private seatKey(id: string): string {
    const p = this.host.state().players[id];
    return JSON.stringify([id, p?.claimedAt ?? null, p?.freedAt ?? null]);
  }
  private chatGroup(id: string) {
    const state = this.host.state();
    const coalition = coalitionOf(state, id);
    const members = coalition?.members ?? Object.keys(state.players).filter(p => this.host.areAllied(id, p) && !coalitionOf(state, p));
    return { id: coalition?.id, members };
  }
  private reader(id: string): ChatReader {
    const seats = Object.keys(this.host.state().players);
    const group = this.chatGroup(id);
    return { seat: id, account: this.host.account(id), key: this.seatKey(id), coalitionId: group.id,
      current: seats.map(p => this.seatKey(p)), allies: group.members.map(p => this.seatKey(p)) };
  }
  // Serialize database operations for this room. The memory adapter commits synchronously.
  private ordered<T>(op: () => T | Promise<T>): T | Promise<T> {
    if (this.history instanceof MemoryMatchChat) return op();
    const result = this.tail.then(op);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  drain(): Promise<void> { return this.tail; }

  private chatLimited(player: PlayerId, now: number): boolean {
    return this.chatWindow.limited(player, now) || this.minuteChatWindow.limited(player, now);
  }

  private recordChat(player: PlayerId, now: number): void {
    this.chatWindow.record(player, now);
    this.minuteChatWindow.record(player, now);
  }

  private canMessageSeat(from: string, to?: string): to is string {
    return !!to && from !== to && this.host.hasPlayer(to) && !isBotPair(this.host.state(), from, to);
  }

  async handleChatSend(playerId: PlayerId, peer: RoomPeer, message: ClientChatSendMessage): Promise<void> {
    if (!this.host.hasPlayer(playerId)) {
      this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_FORBIDDEN' });
      return;
    }
    // Rate limit on WALL clock — the lobby freeze stops the match clock, not the
    // need for flood protection (people talk in the lobby; a frozen window would
    // never expire and lock everyone out after CHAT_RATE_MAX lines).
    const wall = this.host.now();
    if (this.chatLimited(playerId, wall)) {
      this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_CHAT_RATE' });
      return;
    }
    const text = censorChatText(message.text, CHAT_TEXT_MAX);
    if (!text) {
      this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_CHAT_TEXT' });
      return;
    }
    const msg: ChatMessage = {
      id: `chat:${playerId}:${opaqueId()}`,
      from: playerId,
      channel: message.channel,
      text,
      at: this.host.clock(), // display stamp in match time, like Ping.createdAt
    };
    if (message.channel === 'dm') {
      // A DM must name a real, other seat — the sender is a recipient implicitly.
      if (!this.canMessageSeat(playerId, message.to)) {
        this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_CHAT_TARGET' });
        return;
      }
      msg.to = message.to;
    }
    this.recordChat(playerId, wall);
    try {
      await this.relayChat(msg);
    } catch (error) {
      const code=error instanceof Error && error.message==='E_CHAT_MUTED' ? 'E_CHAT_MUTED':'E_UNAVAILABLE';
      this.host.send(peer, { type: 'error', matchId: this.host.id, code });
      return;
    }
    try {
      this.onChat?.(Object.freeze({ ...msg }));
    } catch {
      // An optional responder must never break an already accepted human message.
    }
  }

  /** Host-only DM, using the ordinary privacy, sanitization, flood limit and
   *  bounded reconnect history. Does not create peers or emit human joins. */
  sendServerChat(from: PlayerId, to: PlayerId, rawText: string): boolean | Promise<boolean> {
    if (
      !this.serverChatAllowed?.(from) ||
      !this.canMessageSeat(from, to) ||
      this.host.state().match.status === 'ended' ||
      this.host.state().players[from]?.status !== 'active' ||
      this.host.state().players[to]?.status !== 'active'
    )
      return false;
    const wall = this.host.now();
    if (this.chatLimited(from, wall)) return false;
    const text = censorChatText(rawText, CHAT_TEXT_MAX);
    if (!text) return false;
    this.recordChat(from, wall);
    const saved = this.relayChat({
      id: `chat:${from}:${opaqueId()}`,
      from,
      to,
      channel: 'dm',
      text,
      at: this.host.clock(),
    });
    return saved instanceof Promise ? saved.then(() => true, () => false) : true;
  }

  private relayChat(msg: ChatMessage): void | Promise<void> {
    msg.sentAt = this.host.now();
    const sender = this.seatKey(msg.from);
    const target = msg.to ? this.seatKey(msg.to) : null;
    const group = msg.channel === 'coalition' ? this.chatGroup(msg.from) : undefined;
    if (group?.id) msg.coalitionId = group.id;
    const audience = group ? group.members.map(id => coalitionSeatKey(this.host.id, this.seatKey(id), this.host.account(id))) : target ? [sender, target] : [];
    const author = this.host.account(msg.from);
    const recipient = msg.to ? this.host.account(msg.to) : undefined;
    const entry = { message: msg, sender, target, audience, authorAccount: author, recipientAccount: recipient };
    const deliver = () => {
      for (const [id, peers] of this.host.peers) {
        if (msg.channel !== 'session' && !readableChat(this.host.id, entry, this.reader(id))) continue;
        for (const p of peers) this.host.send(p, { type: 'chat.msg', matchId: this.host.id, message: msg });
      }
    };
    return this.ordered(() => {
      const saved = this.history.append(this.host.id, entry, author, recipient);
      return saved instanceof Promise ? saved.then(deliver) : deliver();
    });
  }

  sendVisibleChat(id: string, peer: RoomPeer, thread?: ChatHistoryQuery): void {
    if (thread) {
      if (thread.channel === 'dm' && !this.canMessageSeat(id, thread.to)) {
        this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_CHAT_TARGET' });
        return;
      }
      if (this.pageWindow.limited(id, this.host.now())) {
        this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_RATE_LIMIT' });
        return;
      }
      this.pageWindow.record(id, this.host.now());
    }
    const reader = this.reader(id);
    const deliver = (rows: ChatEntry[]) => {
      if (!this.host.peers.get(id)?.has(peer)) return;
      const current = this.reader(id);
      if (current.key !== reader.key) return;
      const messages = rows.filter(e => readableChat(this.host.id, e, current) &&
        (e.message.channel !== 'dm' || this.canMessageSeat(e.message.from, e.message.to))).map(e => e.message);
      if (thread) {
        const query: ChatHistoryQuery = { channel: thread.channel, to: thread.to, before: thread.before };
        if (thread.channel === 'coalition') query.coalitionId = reader.coalitionId;
        this.host.send(peer, { type: 'chat.page', matchId: this.host.id, query,
          messages: messages.slice(-CHAT_PAGE_SIZE), more: messages.length > CHAT_PAGE_SIZE });
      } else {
        for (const message of messages) this.host.send(peer, { type: 'chat.msg', history: true, matchId: this.host.id, message });
      }
    };
    const result = this.ordered(() => {
      const rows = this.history.read(this.host.id, reader, thread);
      return rows instanceof Promise ? rows.then(deliver) : deliver(rows);
    });
    if (result instanceof Promise) void result.catch(() => {
      if (this.host.peers.get(id)?.has(peer)) this.host.send(peer, { type: 'error', matchId: this.host.id, code: 'E_UNAVAILABLE' });
    });
  }

  forgetDirectMessages(id: string): void {
    // PostgreSQL removes DMs in the same transaction as releasing the actual seat.
    // A normal disconnect, archive cache eviction or shutdown retains the conversation.
    if (this.history instanceof MemoryMatchChat) this.history.forgetSeat(this.host.id, id);
  }
}
