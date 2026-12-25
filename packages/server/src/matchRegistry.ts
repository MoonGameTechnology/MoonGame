import { journeyDestination, playablePlayerIds, type GameState } from '@void/shared-core';
import { MS_PER_DAY, type GameData, type MatchConfig } from '@void/shared-core';
import type { MatchKind, MatchLists, MatchSummary } from '@void/protocol';
import type { MatchRoom } from './matchRoom';
import type { AccountStore } from './store';
import type { RoomRegistry } from './roomRegistry';
import type { MatchArchiveCatalog } from './matchArchiveCatalog';
import type { ArchiveSummaryMetadata } from './matchArchiveMetadata';

export type { MatchKind, MatchLists, MatchSummary };

/** Real-time retention, independent of match speed. Rewards outlive this view. */
export const MATCH_ARCHIVE_MS = 7 * MS_PER_DAY;

/**
 * The multi-match registry behind the main-menu match browser.
 *
 * Design invariant (docs/main-menu.md §2): NONE of this lives in `GameState`. The
 * deterministic core knows nothing about menus, maps, rules-as-metadata or archive
 * flags — that is between-match meta-state. The registry holds match metadata beside
 * each room; personal archive choices live in AccountStore beside the participant's
 * seat. It projects the three browser tabs and accepts fail-secure archive intents.
 * The authenticated host supplies the verified login used to resolve that seat.
 */

/** Per-match metadata the browser shows that the simulation itself doesn't carry. */
export interface MatchMeta {
  entryTerms?: MatchSummary['entryTerms'];
  name?: string;
  /** Label of the map/scenario the match runs (the core drops the map id at build). */
  mapId: string;
  /** The ruleset this match runs under (time scale + victory conditions). */
  rules: MatchConfig;
  /** BRW-1: the game mode this match was created with (→ `data.modes`), copied from
   *  the match's own `MatchConfig.modeId` (PVE-0.2) rather than invented here — the
   *  browser must show the mode the room actually runs, not a label beside it. Absent
   *  ⇒ no mode (every session created before modes existed). */
  modeId?: string;
  /** Wall-clock ms the match was created — for ordering and (later) honest age. */
  createdAt: number;
  endedAt?: number;
  /** The world-time (`GameState.time`) the match's clock began at. "Days running" is
   *  elapsed game time = `(state.time - startedAt) / MS_PER_DAY`. Default 0 (matches
   *  that start at time 0); dev matches start at the boot instant, so without this the
   *  day count would be days-since-epoch, not days-since-start. */
  startedAt?: number;
  /** Entry window (SES-2.3): how long a NEW player may still claim a free seat, in
   *  REAL milliseconds since the session was created. Absent ⇒ no window (always
   *  joinable — the default for dev / test matches). The prototype host sets it (4
   *  real days). Measured as `state.time / rules.timeScale` (real world-uptime — see
   *  {@link MatchRegistry.entryOpen}), so it survives a restart and honours the
   *  session's time scale. A RECONNECT (a nick already holding a seat) is never
   *  gated — only a first-time claim. */
  entryWindowMs?: number;
}

// Форма ленты браузера матчей объявлена в `@void/protocol` — её ЧИТАЕТ второй конец,
// значит это контракт провода, а не внутренний тип сервера (тот же довод, что у
// сообщений сокета). Реэкспорт оставлен, чтобы десятки внутренних импортов сервера
// продолжали брать типы отсюда, а правка не растеклась по файлам, которые к ленте
// отношения не имеют. ЛОГИКА осталась здесь: `matchKind()` ниже выводит `kind` из
// пресета режима — клиент читает готовое поле и правило не переизобретает.

/**
 * Метаданные ленты для ЖИВОЙ сессии — то, что хост кладёт в {@link MatchRegistry.register}.
 *
 * Функция существует, чтобы у этой сборки был ОДИН экземпляр (BRW-0). Раньше она была
 * литералом внутри прото-хоста, и пока сессии не различались, это ничего не стоило: все
 * поля были константами. Как только карта и режим стали разными, литерал у хоста стал бы
 * ровно тем зеркалом, которое в этом репозитории уже дорого обходилось — тест на ленту
 * собирал бы мету сам и зеленел бы при сломанном хосте.
 *
 * Оба переменных поля читаются ИЗ САМОЙ сессии: карта из состояния (переживает рестарт),
 * режим — из резолвнутого конфига комнаты. `modeId` не подставляется дефолтом: «нет
 * режима» и «режим standard» — разные утверждения, и клиент обязан читать молчание как
 * «неизвестно», а не отсеивать строку (правило 3 в `matchRow.ts`).
 */
export function sessionMeta(
  room: {
    state: { match?: { darkFog?: boolean }; mapId?: string; time: number; startedAt?: number };
    modeId?: string;
    victoryRules?: MatchConfig['victory'];
  },
  opts: { timeScale: number; createdAt: number; entryWindowMs?: number },
): MatchMeta {
  const victory = room.victoryRules;
  return {
    mapId: room.state.mapId ?? 'nexus',
    // This is the host's wall→game clock scale, not the kernel's duration scale.
    rules: { timeScale: opts.timeScale, ...(room.state.match?.darkFog ? { darkFog: true } : {}), ...(victory !== undefined ? { victory } : {}) },
    ...(room.modeId !== undefined ? { modeId: room.modeId } : {}),
    createdAt: opts.createdAt,
    startedAt: room.state.startedAt ?? 0,
    ...(opts.entryWindowMs !== undefined ? { entryWindowMs: opts.entryWindowMs } : {}),
  };
}

/** The mode's kind, or undefined when the match has no mode / the mode is unknown.
 *  «PvE» is defined exactly once, here: the preset carries a `pve` section. */
export function matchKind(data: GameData | undefined, modeId: string | undefined): MatchKind | undefined {
  if (!data || modeId === undefined) return undefined;
  const mode = data.modes[modeId];
  if (!mode) return undefined; // unknown mode: say nothing rather than guess "pvp"
  return mode.pve ? 'pve' : 'pvp';
}

/** Fail-secure result of an archive/restore intent (A10: a stable code, no detail). */
export type ArchiveResult = { ok: true } | { ok: false; code: 'E_NO_MATCH' | 'E_FORBIDDEN' | 'E_ARCHIVE_STORE' };

/** Omit unknown times, including later legs where the current movement only times a waypoint. */
export function nextPersonalEvent(
  state: GameState, seat: string, clock: MatchRoom['clockSnapshot'],
): MatchSummary['nextEvent'] {
  if (!clock?.running || !(clock.timeScale > 0)) return undefined;
  let soonest = Infinity;
  let kind: 'order' | 'arrival' = 'order';
  for (const e of state.scheduled) {
    if (e.type === 'construction.complete' && e.at > clock.gameTime && e.at < soonest &&
        (e.payload as { playerId?: string } | null)?.playerId === seat) soonest = e.at;
  }
  for (const fleet of Object.values(state.fleets)) {
    const mv = fleet.movement;
    if (fleet.owner !== seat || !mv || mv.path?.length || journeyDestination(mv) !== mv.to) continue;
    if (mv.arrivesAt > clock.gameTime && mv.arrivesAt < soonest) {
      kind = 'arrival';
      soonest = mv.arrivesAt;
    }
  }
  return Number.isFinite(soonest)
    ? { kind, at: clock.wallTime + Math.ceil((soonest - clock.gameTime) / clock.timeScale) }
    : undefined;
}

interface Entry {
  rotationWindow?: boolean;
  room: MatchRoom;
  meta: MatchMeta;
}
export interface MatchArchives {
  catalog: MatchArchiveCatalog;
  rooms: RoomRegistry;
  rules?(metadata: ArchiveSummaryMetadata): MatchConfig;
}

export class MatchRegistry {
  private readonly entries = new Map<string, Entry>();

  /** `data` is optional so every existing caller keeps working: without it the feed
   *  simply carries no `kind` (graceful degradation), which the browser already has
   *  to handle for an older server. */
  constructor(
    readonly accounts: AccountStore,
    private readonly data?: GameData,
    private readonly now: () => number = Date.now,
    private readonly archives?: MatchArchives,
  ) {}

  /** Add a match (room + its meta). Re-registering the same id replaces the entry. */
  register(room: MatchRoom, meta: MatchMeta): void {
    this.entries.set(room.id, { room, meta: { ...meta } });
  }

  get(id: string): MatchRoom | undefined {
    const entry = this.entries.get(id);
    return entry && !this.expired(entry) ? entry.room : this.archives?.rooms.get(id);
  }

  async resolve(id: string): Promise<MatchRoom | undefined> {
    const entry = this.entries.get(id);
    if (entry && !this.expired(entry)) return entry.room;
    return this.archives?.rooms.resolve?.(id) ?? this.archives?.rooms.get(id);
  }

  /** Pre-join browsing stays public for resident ongoing matches. An archive may
   * load or remain in use only for its participant, before touching the lazy cache. */
  async resolveForBrowser(id: string, nick: string | null): Promise<MatchRoom | undefined> {
    const room = this.get(id);
    if (room?.state.match.status === 'ongoing') return room;
    if (!nick || !(await this.accounts.seatOf(id, nick))) return undefined;
    return room ?? this.resolve(id);
  }

  /** A durably saved, unwatched terminal host can retire to catalog-only storage. */
  unregister(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return true;
    if (entry.room.state.match.status !== 'ended' || entry.room.peerCount > 0) return false;
    this.entries.delete(id);
    return true;
  }

  /** Managed public rooms have a deadline even when no simulation event wakes them. */
  useRotationWindow(id: string): void {
    const entry = this.entries.get(id);
    if (entry) entry.rotationWindow = true;
  }

  /** Detach a closed, bot-only rotation room after host drain, inside the removal transaction. */
  discardClosed(room: MatchRoom): void {
    if (this.entries.get(room.id)?.room !== room || room.peerCount || this.entryOpen(room.id))
      throw Error('E_ROTATION_HOST');
    this.entries.delete(room.id);
  }

  retain(id: string): void { this.archives?.rooms.retain?.(id); }
  release(id: string): void { this.archives?.rooms.release?.(id); }

  has(id: string): boolean {
    return this.entries.has(id) || this.archives?.rooms.get(id) !== undefined;
  }

  ids(): string[] {
    return [...new Set([...this.entries.keys(), ...(this.archives?.rooms.ids() ?? [])])]
      .filter((id) => this.get(id) !== undefined);
  }

  private finishedAt(entry: Entry): number | undefined {
    if (entry.room.state.match.status !== 'ended') return undefined;
    return entry.room.endedAt ?? (entry.meta.endedAt ??= this.now());
  }

  private expired(entry: Entry): boolean {
    const endedAt = this.finishedAt(entry);
    return endedAt !== undefined && this.now() >= endedAt + MATCH_ARCHIVE_MS;
  }

  /** Drop only the playable archive view, never durable results or reward evidence. */
  pruneExpired(): string[] {
    const removed: string[] = [];
    for (const [id, entry] of this.entries) {
      if (!this.expired(entry)) continue;
      for (const player of entry.room.connectedPlayers()) entry.room.evict(player, 'E_ENTRY_CLOSED');
      this.entries.delete(id);
      removed.push(id);
    }
    return [...removed, ...(this.archives?.rooms.pruneExpired?.() ?? [])];
  }

  /** Real ms the session has been running, from its game clock: `state.time` is game
   *  time accrued from creation (the prototype host starts every session at game-time
   *  0), and `rules.timeScale` is the wall→game multiplier, so `state.time / timeScale`
   *  is real elapsed world-uptime. It resumes from the persisted `state.time` after a
   *  restart (the entry window can't be reopened by bouncing the server) and pauses
   *  while a session is hibernated (idle) — the window measures real time the world
   *  actually ran, which is what «сессия открыта N дней» means. */
  private realAgeMs(entry: Entry): number {
    const scale =
      entry.meta.rules.timeScale && entry.meta.rules.timeScale > 0 ? entry.meta.rules.timeScale : 1;
    const simulatedAge = entry.room.state.time / scale;
    return entry.rotationWindow ? Math.max(simulatedAge, this.now() - entry.meta.createdAt) : simulatedAge;
  }

  /** SES-2.3: may a NEW player still claim a free seat in this match? An unknown match
   *  is closed (fail-secure — you cannot claim a seat in a match that isn't here). No
   *  `entryWindowMs` ⇒ always open (dev / test default). A RECONNECT is decided by the
   *  caller (a nick already holding a seat) and never reaches this gate. */
  entryOpen(matchId: string): boolean {
    const entry = this.entries.get(matchId);
    if (!entry || entry.room.state.match.status === 'ended') return false;
    if (entry.meta.entryWindowMs === undefined) return true;
    return this.realAgeMs(entry) < entry.meta.entryWindowMs;
  }

  private async summary(entry: Entry): Promise<MatchSummary> {
    const st = entry.room.state;
    const window = entry.meta.entryWindowMs;
    const open = this.entryOpen(entry.room.id);
    const endedAt = this.finishedAt(entry);
    const kind = matchKind(this.data, entry.meta.modeId);
    return {
      matchId: entry.room.id,
      ...(entry.meta.entryTerms ? { entryTerms: entry.meta.entryTerms } : {}),
      ...(entry.meta.name ? { name: entry.meta.name } : {}),
      mapId: entry.meta.mapId,
      rules: entry.meta.rules,
      ...(entry.meta.modeId !== undefined ? { modeId: entry.meta.modeId } : {}),
      ...(kind !== undefined ? { kind } : {}),
      days: Math.max(0, Math.floor((st.time - (entry.meta.startedAt ?? 0)) / MS_PER_DAY)),
      players: {
        seated: await this.accounts.occupiedSeats(entry.room.id),
        capacity: playablePlayerIds(st).length,
      },
      status: st.match.status,
      createdAt: entry.meta.createdAt,
      ...(endedAt !== undefined ? { endedAt, archiveExpiresAt: endedAt + MATCH_ARCHIVE_MS } : {}),
      entryOpen: open,
      entryClosesInMs:
        !open ? 0 : window === undefined ? Number.MAX_SAFE_INTEGER : Math.max(0, window - this.realAgeMs(entry)),
    };
  }

  /**
   * Project the three tabs for one viewer:
   *  - archived: matches the viewer moved to their own archive;
   *  - active:   matches the viewer holds a seat in (and hasn't archived);
   *  - available: joinable matches (a free seat, not ended) the viewer isn't in.
   * A full match the viewer isn't in is neither joinable nor theirs, so it is omitted.
   * Without a nick (anonymous) only Available is meaningful; Active/Archived are empty.
   */
  async list(nick: string | null): Promise<MatchLists> {
    const out: MatchLists = { available: [], active: [], archived: [] };
    const archived = new Set(nick ? await this.accounts.archivedMatches(nick, [...this.entries.keys()]) : []);
    for (const entry of this.entries.values()) {
      if (this.expired(entry)) continue;
      const sum = await this.summary(entry);
      const seat = nick ? await this.accounts.seatOf(entry.room.id, nick) : null;
      if (seat && (sum.status === 'ended' || archived.has(entry.room.id))) {
        out.archived.push(sum);
        continue;
      }
      if (seat) {
        // A seated player keeps their match on Active regardless of the entry window —
        // the window only gates NEW claims, never a return to a seat you already hold.
        const next = nextPersonalEvent(entry.room.state, seat, entry.room.clockSnapshot);
        if (next) sum.nextEvent = next;
        out.active.push(sum);
      } else if (
        sum.status !== 'ended' &&
        sum.players.seated < sum.players.capacity &&
        sum.entryOpen
      ) {
        // Joinable only while the entry window is still open (SES-2.3): a closed-window
        // match with free seats is no longer offered to newcomers.
        out.available.push(sum);
      }
    }
    if (nick && this.archives) {
      const seen = new Set([...out.available, ...out.active, ...out.archived].map((row) => row.matchId));
      const rows = await this.archives.catalog.list(nick, this.now() - MATCH_ARCHIVE_MS);
      for (const meta of rows) {
        if (seen.has(meta.matchId) || this.now() >= meta.endedAt + MATCH_ARCHIVE_MS) continue;
        const kind = matchKind(this.data, meta.modeId);
        out.archived.push({
          matchId: meta.matchId, mapId: meta.mapId,
          ...(meta.name ? { name: meta.name } : {}),
          rules: this.archives.rules?.(meta) ?? { timeScale: meta.timeScale },
          ...(meta.modeId !== undefined ? { modeId: meta.modeId } : {}),
          ...(kind !== undefined ? { kind } : {}),
          days: Math.max(0, Math.floor((meta.gameTime - meta.startedAt) / MS_PER_DAY)),
          players: { seated: meta.seated, capacity: meta.capacity }, status: 'ended',
          createdAt: meta.createdAt, endedAt: meta.endedAt, archiveExpiresAt: meta.endedAt + MATCH_ARCHIVE_MS,
          entryOpen: false, entryClosesInMs: 0,
        });
      }
    }
    // Newest first, id as a deterministic tiebreak.
    const byNewest = (a: MatchSummary, b: MatchSummary): number =>
      b.createdAt - a.createdAt || (a.matchId < b.matchId ? -1 : a.matchId > b.matchId ? 1 : 0);
    out.available.sort(byNewest);
    out.active.sort(byNewest);
    out.archived.sort(byNewest);
    return out;
  }

  /** Move a match to a player's OWN archive. Fail-secure: unknown id → E_NO_MATCH; a
   *  nick that holds no seat in the match → E_FORBIDDEN (you archive your own matches,
   *  not strangers'). Per-player — it never affects anyone else's view. Idempotent. */
  async archive(matchId: string, nick: string): Promise<ArchiveResult> {
    const entry = this.entries.get(matchId);
    if (!entry || this.expired(entry)) return { ok: false, code: 'E_NO_MATCH' };
    if (!nick || !(await this.accounts.seatOf(matchId, nick))) return { ok: false, code: 'E_FORBIDDEN' };
    return this.saveArchive(matchId, nick, true);
  }

  /** Restore a match from a player's archive (the inverse of {@link archive}). */
  async unarchive(matchId: string, nick: string): Promise<ArchiveResult> {
    const entry = this.entries.get(matchId);
    if (!entry || this.expired(entry)) return { ok: false, code: 'E_NO_MATCH' };
    if (!nick || !(await this.accounts.seatOf(matchId, nick))) return { ok: false, code: 'E_FORBIDDEN' };
    if (entry.room.state.match.status === 'ended') return { ok: false, code: 'E_FORBIDDEN' };
    return this.saveArchive(matchId, nick, false);
  }

  private async saveArchive(matchId: string, nick: string, archived: boolean): Promise<ArchiveResult> {
    try {
      return await this.accounts.setMatchArchived(matchId, nick, archived)
        ? { ok: true } : { ok: false, code: 'E_FORBIDDEN' };
    } catch {
      return { ok: false, code: 'E_ARCHIVE_STORE' };
    }
  }
}
