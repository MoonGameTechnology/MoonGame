import { lastDecision, eligibleReport, personalRuling } from './refereeLog';
import { RoomPushPresence } from './roomPushPresence';
import { SessionProvinceOwners } from './sessionProvinceOwners';
import { SessionFactions } from './sessionFactions';
import { currentProjection, type RulesetProjection } from './rulesets/projection';
import { roomConfiguration } from './rulesets/roomConfig';
import type { MatchRulesetBinding } from './rulesets/types';
import { MATCH_PURCHASES_ENABLED, type MatchRulesCatalog } from '@void/protocol';
import { blockedPublicText } from './publicTextGuard';
import { roomRejectionEvent, type SecurityAudit } from './securityAudit';
import type {
  Action,
  ApplyResult,
  Context,
  CoalitionClock,
  ReplayStep,
  DomainEvent,
  GameData,
  GameState,
  Kernel,
  PlayerId,
  SignatureContact,
  VictoryRules,
} from '@void/shared-core';
import {
  blocksTreatyOrder,
  terminalCasualties,
  CLIENT_ACTION_TYPES,
  diffState,
  hashState,
} from '@void/shared-core';
import type { AcceptedAction, ActionGate } from '@void/action-layer';
import {
  parseClientMessage,
  serializeServerMessage,
  type LobbyField,
  type ServerErrorCode,
  type ServerMessage,
  type ServerRejectionMessage,
} from './protocol';
import type { ArsenalStore, MatchSnapshot, StoredReceipt } from './store';
import {
  emptyCareer,
  careerOwners,
  foldCareerEvents,
  type CareerLedger,
  type CareerOwners,
} from './playerCareer';
import { arsenalSnapshotOf } from './arsenal';
import { validatedClockTransitions } from './matchClock';
import { RoomSocial } from './roomSocial';
import { eventVisibleTo, redactEvent } from './eventFog';
import { PerKeyWindow } from './rateLimit';
import { detach } from './detach';
import { captureMetaEconomyActivity, type OwnOrder } from './metaEconomyActivity';
import { foldMatchRewardProgress, type MatchRewardProgress } from './matchRewardProgress';
import { isMeaningfulRewardOrder } from './matchRewardOrder';
import type {
  RoomPeer,
  MatchRoomOptions,
  ActionReceipt,
  RoomObservation,
  SubmitResult,
} from './matchRoomTypes';

// Re-exported so the room's importers keep a single entry point.
export type {
  RoomPeer,
  MatchRoomOptions,
  ActionReceipt,
  RoomObservation,
  SubmitResult,
} from './matchRoomTypes';

import {
  TRANSIENT_VERDICT, canSend, envelopeActionId, isEmptyDelta, sameArsenal,
  type CommitVerdict, type ApplyPlan, type CommittablePlan, type FrontDecision,
} from './roomSubmission';

/** Includes the active write; excess work gets a transient refusal, never a receipt. */
export const MAX_PENDING_COMMITS = 64;

/** Backpressure cap: drop a peer whose unflushed outbound buffer exceeds this (it
 *  isn't draining — a fast sender outrunning a slow receiver). Deltas are KB-sized,
 *  so 1 MiB is hundreds of un-acked updates — a genuinely stuck client, not a blip.
 *  Counted on top of the last full snapshot sent to the peer (see `send`). */
const MAX_BUFFERED_BYTES = 1_048_576;

/** Max partial-advance chunks one `advance` call will chain before returning. Each
 *  chunk is up to the kernel's `MAX_ADVANCE_STEPS` of work, so this bounds the
 *  synchronous work of a single catch-up (an enormous-but-legit backlog finishes
 *  across several calls; a same-instant runaway is caught after one non-progressing
 *  chunk). Keeps the event loop responsive instead of hanging on a huge advance. */
const MAX_CATCHUP_CHUNKS = 10;

/** Idempotency-receipt + action-rate bounds (DoS / memory; audit F-03/F-04). */
const RECEIPTS_MAX_DEFAULT = 10_000;
const ACTION_RATE_MAX_DEFAULT = 20;
const ACTION_RATE_WINDOW_MS_DEFAULT = 1_000;

/** Desync-report cool-down per player (M1): a full resync snapshot is not free
 *  (fog projection + full-state serialize), so a client claiming desync more often
 *  than this is throttled — the report is still observed (the log must not miss a
 *  real desync storm), only the resync reply is skipped. */
const DESYNC_RESYNC_COOLDOWN_MS = 2_000;

/** Min interval between accepted client perf samples (M2). The client sends every
 *  ~30 s; anything faster is a bug or a flood — dropped silently (telemetry). */
const PERF_SAMPLE_MIN_MS = 5_000;

/** How often one player's delta carries the snapshot hash (M1 desync check, wall ms).
 *  The hash is a third to a half of what a delta costs the server per player (a
 *  1675-province view: ~16 ms), while the client checks its rebuild in slices over the
 *  next frames (~2 s on a desktop at that size) and skips every delta that lands
 *  meanwhile: a hash on each snapshot was mostly computed for nobody. A divergence that
 *  lasts is still caught at the next hashed delta. Full snapshots are always hashed. */
const STATE_HASH_EVERY_MS = 3_000;

export class MatchRoom {
  readonly id: string;

  readonly ruleset?: MatchRulesetBinding;
  readonly rulesCatalog?: MatchRulesCatalog;
  private readonly projection: RulesetProjection;
  private readonly kernel: Kernel;
  private readonly data: GameData;
  private readonly config: Context['config'];
  private readonly now: () => number;
  readonly createdAt: number;
  private endedAtValue?: number;

  /** Stable real finish instant; never derived from a scaled or paused clock. */
  get endedAt(): number | undefined {
    return this.endedAtValue;
  }
  private readonly maxPayloadBytes: number;
  /** Lobby gate (null = run freely). The world clock only accrues while all these
   *  players are connected. */
  private readonly waitFor: ReadonlySet<PlayerId> | null;
  private clockAnchored = false;
  private clockFloor = 0;
  private decisions: import('@void/protocol').RefereeEvent[] = [];
  private startsAt: number | undefined;
  private lobbyAccrued = 0; // game-ms accrued while running
  private lobbyRunningSince: number | null = null; // raw ms when running began, else null
  /** Historical boundaries not necessarily reached by the saved world yet. Only
   * snapshot metadata: applying them still goes through recorded module actions. */
  private readonly coalitionTransitions: CoalitionClock[];
  /** Manual-start lobby (host presses Start). `host` = first player to connect. */
  private readonly manualStart: boolean;
  private host: PlayerId | null = null;
  private started = false;
  private readonly emitStateHash: boolean;
  /** Fog for host extension keys (see options.hostFog). */
  private readonly hostFog?: (view: GameState, viewerId: PlayerId) => GameState;
  private readonly singlePeerPerPlayer: boolean;
  private readonly pushPresence: RoomPushPresence;
  /** Аккаунт, подключённый ЭТИМ сокетом (может отсутствовать — дев-путь без аккаунтов).
   *  `WeakMap`, потому что живёт ровно столько же, сколько сам сокет. */
  private readonly peerAccountId = new WeakMap<RoomPeer, string | undefined>();
  /** Bytes of the last full snapshot (welcome, resync) sent to each socket, which the
   *  backpressure cap leaves room for (see `send`). `WeakMap` for the same reason. */
  private readonly snapshotBytes = new WeakMap<RoomPeer, number>();
  private readonly securityAudit?: SecurityAudit;
  private readonly observe?: (event: RoomObservation) => void;
  /** Ally pings and match chat live outside the simulation. */
  private readonly social: RoomSocial;
  private readonly record?: (step: { at: number; action?: Action }) => void;
  /** Durable write for strict commit-before-broadcast (see options.persist). */
  private readonly persist?: (snapshot: MatchSnapshot, receipt: StoredReceipt) => Promise<void>;
  /** Province ownership remembered for seats of a match that predates the political-intel rules. */
  private readonly provinceIntel: SessionProvinceOwners;
  get sessionProvinceOwnersSnapshot(): MatchSnapshot['sessionProvinceOwners'] {
    return this.provinceIntel.snapshot();
  }
  /** Server-side participation evidence, never part of the deterministic state or wire view. */
  private readonly factions: SessionFactions;
  get sessionFactionsSnapshot(): MatchSnapshot['sessionFactions'] {
    return this.factions.snapshot();
  }
  private economyActivity: Record<string, string[]>;
  private matchRewardProgress: MatchRewardProgress | undefined;
  private readonly careerTracking: boolean;
  private career: CareerLedger;
  private careerHumans: CareerOwners;
  /** Opt-in action-layer front-door (see options.gate). */
  private readonly gate?: ActionGate;
  private readonly denyPlayerActions?: (type: string) => string | null | undefined;
  /** Bare-path wire catalog (see options.clientActionTypes). */
  private readonly clientActionTypes: ReadonlySet<string>;
  /** LARS-1 live ownership read (see options.arsenalStore). */
  private readonly arsenalStore?: ArsenalStore;
  /** PVE-5.2 server-side order source (see options.serverOrders). */
  private readonly serverOrders?: (state: GameState, seq: number) => Action[];
  /** Action-id sequence for server orders — OWNED HERE so two ticks can never mint
   *  the same id (a repeat would be swallowed by the receipt cache as a retry). */
  private serverOrderSeq = 0;
  /** True while a batch of server orders is in flight: without it a tick could read a
   *  state whose previous batch has not been applied yet and re-issue the same moves. */
  private serverOrdersBusy = false;
  private serverOrdersWork: Promise<void> = Promise.resolve();
  /** playerId → accountId until the seat is explicitly released (see `evict`).
   *  Ordinary disconnects keep the binding; a kick lets the next owner replace it. */
  private readonly playerAccountId = new Map<PlayerId, string>();
  /** Changes on identity/seat revocation, including when no peer is connected.
   *  An async handshake must not admit a lookup made before that revocation. */
  private admissionVersion = 0;
  /** The actor mailbox (SV-0.2): serializes state-touching operations whose critical
   *  section spans an `await` — a committed submit (its persist) and a lobby `start`
   *  — so one runs fully before the next, and neither interleaves with the other's
   *  broadcast. Synchronous ops (the no-persist `submitAction`, `tick`) can't interleave
   *  anyway; `tick` uses the `committing` flag rather than the mailbox (skip ≡ defer for
   *  a recomputable advance, and skip is cheaper). */
  private mailbox: Promise<void> = Promise.resolve();
  private pendingCommits = 0;
  /** True during a committed submit's critical section (incl. its persist await) so a
   *  concurrent `tick()` skips instead of mutating the world under the submit, and
   *  `msUntilNextEvent()` reports null so a wakeup driver idles (rather than firing skipped
   *  ticks that look overdue). The submit re-arms the driver when it commits. */
  private committing = false;
  private endObserved = false; // 'end' is reported once
  private readonly peers = new Map<PlayerId, Set<RoomPeer>>();
  private readonly receipts = new Map<string, ActionReceipt>();
  private seq = 0;
  /** Per-player wire sequence: the `seq` a client sees counts only the deltas sent to
   *  THAT player. The room-wide `seq` counts every receipt (any player's action, any
   *  rejection), so on the wire it would time and count actions the player cannot see.
   *  Kept across reconnects (only ever rises); the client only needs it monotonic within a
   *  connection, and a room restart starts it over behind a fresh `welcome`. */
  private readonly wireSeq = new Map<PlayerId, number>();
  private stateValue: GameState;
  /** Per-player baseline the deltas diff against — each player's last broadcast
   *  *visible* view (fog of war is server-authoritative, so every player holds a
   *  different state). A peer's `welcome` (re)sets its player's baseline. */
  private readonly lastVisible = new Map<PlayerId, GameState>();
  private readonly teams: Record<PlayerId, string>;
  /** Cap on retained idempotency receipts (FIFO eviction past it — bounds memory). */
  private readonly maxReceipts: number;
  /** Per-player action rate limit (local, single-process; → ephemeral store at >1 proc). */
  private readonly actionRateMax: number;
  private readonly actionRateWindowMs: number;
  /** Per-player submit timestamps, for the action rate limit. */
  private readonly actionWindow: PerKeyWindow<PlayerId>;
  /** Per-player wall time of the last desync-triggered resync reply (cool-down). */
  private readonly lastResyncAt = new Map<PlayerId, number>();
  /** Per-player wall time of the last accepted perf sample (rate limit). */
  private readonly lastPerfAt = new Map<PlayerId, number>();
  /** Per-player wall time from which a delta carries the snapshot hash again. */
  private readonly hashDueAt = new Map<PlayerId, number>();
  /** Players booked on the hash schedule so far — places each new one in the period. */
  private hashBooked = 0;
  /** Wall→game clock multiplier (1 = real-time; >1 fast-forwards the match). */
  private readonly timeScale: number;
  /** Множитель игрового времени к реальному. Нужен снаружи там, где окно измеряется в
   *  РЕАЛЬНЫХ часах (истечение заявки на место, ENTRY-3): игровую длительность делят на
   *  него, как это делает окно входа. */
  get clockScale(): number {
    return this.timeScale;
  }

  constructor(options: MatchRoomOptions) {
    this.id = options.id;
    this.stateValue = options.initialState;
    this.careerTracking = !!options.initialCareer || options.initialState.match.status !== 'ended';
    this.career = structuredClone(
      options.initialCareer ?? emptyCareer(options.now?.() ?? Date.now()),
    );
    this.careerHumans = {
      ...this.career.owners,
      ...careerOwners(options.initialState, options.careerAccounts ?? {}),
    };
    this.kernel = options.kernel;
    this.data = options.data;
    this.provinceIntel = new SessionProvinceOwners(options.initialSessionProvinceOwners);
    this.provinceIntel.restore(this.stateValue, this.data);
    this.factions = new SessionFactions(options.initialSessionFactions);
    this.economyActivity = structuredClone(options.initialEconomyActivity ?? {});
    this.matchRewardProgress = structuredClone(options.initialMatchRewardProgress ??
      (options.matchRewardPolicy && options.initialSeq === undefined && options.initialState.match.status !== 'ended'
        ? { policy: options.matchRewardPolicy, players: {} } : undefined));
    this.serverOrders = options.serverOrders;
    // A pinned world retains its native defaults. Only unpinned local harnesses
    // resolve against the currently linked core; network hosts always supply a pin.
    const rules = roomConfiguration(options);
    this.config = rules.config;
    this.ruleset = rules.ruleset;
    this.rulesCatalog = options.rulesCatalog;
    this.projection = options.projection ?? currentProjection;
    this.now = options.now ?? (() => Date.now());
    this.createdAt = options.initialCreatedAt ?? this.now();
    this.endedAtValue = options.initialState.match.status === 'ended'
      ? options.initialEndedAt ?? this.now()
      : undefined;
    this.maxPayloadBytes = options.maxPayloadBytes ?? 32_768;
    this.waitFor =
      options.waitForPlayers && options.waitForPlayers.length > 0
        ? new Set(options.waitForPlayers)
        : null;
    this.manualStart = options.manualStart ?? false;
    const anchor = options.initialClock;
    this.clockAnchored = !!(anchor || options.initiallyStarted || this.manualStart || this.waitFor);
    const transitions = validatedClockTransitions(anchor);
    this.coalitionTransitions = options.initialState.coalitionClock
      ? transitions.map(({ wallTime, gameTime, timeScale }) => ({ wallTime, gameTime, timeScale }))
      : [];
    this.clockFloor = options.initialState.time;
    if (anchor) {
      const wall = this.now();
      // A wait-for-players room is paused while its peers are absent.
      this.decisions = anchor.referee ?? [];
      this.startsAt = anchor.startsAt;
      const origin = anchor.startsAt ?? anchor.wallTime;
      const running = anchor.startsAt !== undefined || (anchor.running && !this.waitFor);
      this.started = options.initiallyStarted === true || (this.manualStart && running);
      this.lobbyAccrued = Math.max(
        options.initialState.time,
        anchor.gameTime + (running ? Math.max(0, wall - origin) * anchor.timeScale : 0),
      );
      this.lobbyRunningSince = running ? Math.max(wall, anchor.startsAt ?? wall) : null;
    } else if (options.initiallyStarted) {
      // Born running: anchor the clock at the initial game time (a fresh world's 0,
      // a restored snapshot's saved instant) and accrue scaled time from now. With
      // manualStart this resumes past the lobby; without it, it IS the no-lobby
      // auto-start mode (SES-2.1) — there is no host and nothing to press.
      this.started = true;
      this.lobbyAccrued = options.initialState.time;
      this.lobbyRunningSince = this.now();
    }
    // Desync detector (audit S5, 2026-07-25): default ON in production so the
    // `hashState` cross-engine divergence check is enforced, not opt-in. The
    // architecture doc (§8) calls this the "residual risk catcher" for the
    // bit-exact-IEEE-754 `Math.sqrt` determinism claim — leaving it off by
    // default in prod defeated the claim. Tests and dev harnesses override
    // explicitly when they need deterministic-off (e.g. snapshot replay).
    this.emitStateHash = options.emitStateHash ?? process.env.NODE_ENV === 'production';
    this.hostFog = options.hostFog ?? this.projection.hostFog;
    this.singlePeerPerPlayer = options.singlePeerPerPlayer ?? false;
    // Enforce the metrics invariant (docs/metrics-roadmap): an observer is PURE
    // telemetry and must NEVER feed back into the room. Wrap it once here so a
    // throwing observer can't escape a commit/broadcast (a metrics bug must not take
    // the match down) — every `this.observe(...)` call site is guarded for free.
    this.securityAudit = options.securityAudit;
    const raw = options.observe;
    this.observe = raw
      ? (event): void => {
          try {
            raw(event);
          } catch {
            /* swallow — telemetry only; a bad consumer never disrupts the room */
          }
        }
      : undefined;
    this.pushPresence = new RoomPushPresence(this.observe, this.stateValue, this.careerHumans);
    this.record = options.record;
    this.persist = options.persist;
    this.gate = options.gate;
    if (options.denyPlayerActions) this.denyPlayerActions = options.denyPlayerActions;
    this.clientActionTypes = new Set(options.clientActionTypes ?? CLIENT_ACTION_TYPES);
    this.arsenalStore = options.arsenalStore;
    if (options.initialSeq && options.initialSeq > 0) this.seq = options.initialSeq;
    this.maxReceipts = options.maxReceipts ?? RECEIPTS_MAX_DEFAULT;
    this.actionRateMax = options.actionRateMax ?? ACTION_RATE_MAX_DEFAULT;
    this.actionRateWindowMs = options.actionRateWindowMs ?? ACTION_RATE_WINDOW_MS_DEFAULT;
    this.actionWindow = new PerKeyWindow(this.actionRateMax, this.actionRateWindowMs);
    this.timeScale =
      options.timeScale && Number.isFinite(options.timeScale) && options.timeScale > 0
        ? options.timeScale
        : 1;
    if (options.initialReceipts) {
      // Rehydration must respect the cap — seed only the most recent `maxReceipts`.
      for (const r of options.initialReceipts.slice(-this.maxReceipts)) {
        this.receipts.set(r.actionId, r);
      }
    }
    this.teams = options.teams ?? {};
    this.social = new RoomSocial(
      {
        id: this.id,
        now: () => this.now(),
        clock: () => this.clock(),
        account: id => this.playerAccountId.get(id) ?? (this.careerHumans[id]?.claimedAt === (this.stateValue.players[id]?.claimedAt ?? null) ? this.careerHumans[id]?.accountId : undefined),
        hasPlayer: (playerId) => this.hasPlayer(playerId),
        areAllied: (a, b) => this.areAllied(a, b),
        peers: this.peers,
        send: (peer, message) => this.send(peer, message),
        data: this.data,
        state: () => this.stateValue,
        identifiedNodes: (playerId) =>
          this.projection.identifiedNodes(this.stateValue, playerId, this.data),
      },
      options,
    );
  }

  /** `hashState` of a per-player view, for the desync field (only when enabled). */
  private hashField(view: GameState): { hash?: string } {
    return this.emitStateHash ? { hash: hashState(view) } : {};
  }

  /** Whether this broadcast's delta to `playerId` carries the snapshot hash: the first
   *  delta at or after each point of the player's own grid (their phase, then every
   *  `STATE_HASH_EVERY_MS`). Counted from the grid, not from the delta that carried it:
   *  two players whose points fall between the same two broadcasts share that one and
   *  then part, where counting from the delta would keep them together for good (in an
   *  hour-long model of irregular broadcasts, all 50 seats ended up on one). */
  private hashDue(playerId: PlayerId, wall: number): boolean {
    const due = this.hashDueAt.get(playerId) ?? wall;
    if (!this.emitStateHash || wall < due) return false;
    const passed = Math.floor((wall - due) / STATE_HASH_EVERY_MS); // points an idle spell skipped
    this.hashDueAt.set(playerId, due + (passed + 1) * STATE_HASH_EVERY_MS);
    return true;
  }

  /** Report a match end exactly once (after an action ends it). */
  private observeEndIfNeeded(): void {
    if (this.endObserved || this.stateValue.match.status !== 'ended') return;
    this.endObserved = true;
    this.observe?.({
      kind: 'end',
      winner: this.stateValue.match.winner,
      ...(this.stateValue.match.reason ? { reason: this.stateValue.match.reason } : {}),
      ...(this.stateValue.match.rewards ? { rewards: this.stateValue.match.rewards } : {}),
    });
  }

  /** Whether every required player is currently connected (always true when no
   *  lobby gate is configured). */
  private get lobbyRunning(): boolean {
    if (!this.waitFor) return true;
    for (const p of this.waitFor) if ((this.peers.get(p)?.size ?? 0) === 0) return false;
    return true;
  }

  /** True while the world clock is frozen: in manual-start mode until the host
   *  presses Start; in waitForPlayers mode while a required player is missing. */
  private get waiting(): boolean {
    if (this.pauseReason) return true;
    if (this.startsAt !== undefined && this.now() < this.startsAt) return true;
    if (this.manualStart) return !this.started;
    return this.waitFor !== null && !this.lobbyRunning;
  }

  /** Lobby roster + flags for the manual-start screen (only in that mode). */
  private lobbyField(): LobbyField {
    const remaining = this.preparationRemainingMs;
    if (remaining > 0) return { waiting: true, preparationRemainingMs: remaining };
    if (this.pauseReason) return { waiting: true, pauseReason: this.pauseReason };
    const out: LobbyField = {};
    if (this.waiting) out.waiting = true;
    if (this.manualStart) {
      out.lobby = { host: this.host, connected: [...this.peers.keys()], started: this.started };
    }
    return out;
  }

  get pauseReason(): string | undefined {
    if (!this.decisions.length) return undefined;
    const last = lastDecision(this.decisions, e => e.action === 'pause' || e.action === 'resume');
    return last?.action === 'pause' ? last.reason : undefined;
  }

  private restricted(id: string, kind: 'mute' | 'exclude'): boolean {
    const tenure = this.stateValue.players[id]?.claimedAt;
    const event = lastDecision(this.decisions, e => e.seat === id && e.tenure === tenure &&
      (e.action === kind || e.action === 'restore'));
    return event?.action === kind && (kind === 'exclude' || event.wall + 3600000 > this.now());
  }

  private personalRuling(id: string): LobbyField {
    return personalRuling(this.decisions, id, this.stateValue.players[id]?.claimedAt, this.now());
  }

  /** Match-only interventions, serialized with orders. Never publish an uncommitted clock. */
  async referee(event: Omit<import('@void/protocol').RefereeEvent, 'game' | 'wall'>,
    revision: number | undefined, save: (snapshot: MatchSnapshot) => Promise<void>): Promise<boolean> {
    let accepted = false;
    await this.enqueue(async () => {
      const now = this.now();
      if (!this.clockAnchored || this.manualStart || this.waitFor || this.stateValue.match.status === 'ended') return;
      const { action, seat, incident } = event;
      if (revision !== undefined && revision !== this.decisions.length) return;
      if (seat && (!this.hasPlayer(seat) || this.stateValue.players[seat]?.claimedAt !== event.tenure)) return;
      if (incident !== undefined) {
        const reported = this.decisions[incident];
        if (reported?.action !== 'report' || reported.seat !== seat || reported.tenure !== event.tenure ||
          this.decisions.some(e => e.incident === incident)) return;
      }
      if (action === 'report') {
        if (this.decisions.some(e => e.actor === event.actor && e.request === event.request)) { accepted = true; return; }
        if (!eligibleReport(this.decisions, event.actor, now)) return;
      }
      if (this.decisions.length >= 500 && action !== 'resume' && action !== 'restore') return;
      if (action === 'pause' && !this.isClockRunning) return;
      if (action === 'resume' && !this.pauseReason) return;
      const snapshot = this.snapshot(this.stateValue, this.seq + 1);
      const clock = snapshot.clock!;
      const entries = [...this.decisions, { ...event, game: clock.gameTime, wall: now }];
      clock.referee = entries;
      if (action === 'pause') clock.running = false;
      if (action === 'resume') clock.startsAt = now + 5000;
      this.committing = true;
      try {
        await save(snapshot);
        this.seq = snapshot.seq;
        this.decisions = entries;
        if (action === 'pause' || action === 'resume') {
          this.startsAt = clock.startsAt;
          this.lobbyAccrued = clock.gameTime;
          this.lobbyRunningSince = clock.startsAt ?? null;
          this.clockFloor = clock.gameTime;
        }
        accepted = true;
      } finally {
        this.committing = false;
        this.observe?.({ kind: 'lobby', waiting: this.waiting });
      }
      if (action !== 'report') this.broadcastState([]);
    }, () => {});
    return accepted;
  }

  get preparationRemainingMs(): number {
    return this.startsAt === undefined ? 0 : Math.max(0, this.startsAt - this.now());
  }

  /** Host-only: begin the match now (manual-start lobby). Releases the frozen
   *  clock — Day 1 starts at the press — and never re-freezes after. */
  start(playerId: PlayerId): void {
    if (!this.manualStart || this.started || playerId !== this.host) return;
    this.started = true;
    this.lobbyRunningSince = this.now();
    this.observe?.({ kind: 'lobby', waiting: false });
    this.broadcastState([]);
  }

  /** The world clock: raw wall time unless something anchored or gated it — a
   *  lobby gate (waitForPlayers / manualStart) accrues only while running, and an
   *  auto-started room (`initiallyStarted`, no lobby) accrues scaled time from
   *  its anchor at `initialState.time` (SES-2.1). */
  private clock(wall = this.now()): number {
    if (this.stateValue.match.status === 'ended') return this.stateValue.time;
    const raw = !this.clockAnchored
      ? wall
      : this.lobbyAccrued +
        (this.lobbyRunningSince === null ? 0 : Math.max(0, wall - this.lobbyRunningSince)) *
          this.timeScale;
    const floor = Math.max(this.clockFloor, this.stateValue.time);
    if (this.clockAnchored && raw < floor) {
      // Rebase the live anchor too: saving (new wall, old floor) while the live
      // clock still uses the previous wall anchor would charge the gap on restart.
      this.lobbyAccrued = floor;
      if (this.lobbyRunningSince !== null) this.lobbyRunningSince = wall;
    }
    this.clockFloor = Math.max(floor, raw);
    return this.clockFloor;
  }

  /** Capture once so the persisted wall/game pair cannot drift between reads. */
  get clockSnapshot(): MatchSnapshot['clock'] {
    return this.captureClock(this.stateValue);
  }

  private captureClock(state: GameState): MatchSnapshot['clock'] {
    if (!this.clockAnchored) return undefined;
    const wallTime = this.now();
    // A planned durable snapshot may finish before stateValue is committed.
    const gameTime = state.match.status === 'ended' ? state.time : this.clock(wallTime);
    const coalitionTransitions = this.pendingCoalitionClocks(state);
    return {
      wallTime,
      gameTime,
      timeScale: this.timeScale,
      ...(this.decisions.length ? { referee: this.decisions } : {}),
      running: this.lobbyRunningSince !== null && (this.startsAt === undefined || wallTime >= this.startsAt) && state.match.status !== 'ended',
      ...(this.startsAt !== undefined && wallTime < this.startsAt ? { startsAt: this.startsAt } : {}),
      ...(coalitionTransitions.length > 0 ? { coalitionTransitions } : {}),
    };
  }

  get matchRewardSnapshot(): MatchRewardProgress | undefined {
    return structuredClone(this.matchRewardProgress);
  }

  get careerSnapshot(): CareerLedger | undefined {
    return this.careerTracking
      ? structuredClone({ ...this.career, owners: this.careerHumans })
      : undefined;
  }

  get economyActivitySnapshot(): Record<string, string[]> {
    return structuredClone(this.economyActivity);
  }

  /** Re-evaluate running/paused after a connection change: freeze or resume the
   *  clock. Returns true if the lobby state flipped (so callers can notify peers). */
  private syncLobbyClock(): boolean {
    if (!this.waitFor) return false;
    const running = this.lobbyRunning;
    if (running && this.lobbyRunningSince === null) {
      this.lobbyRunningSince = this.now(); // start / resume
      this.observe?.({ kind: 'lobby', waiting: false });
      return true;
    }
    if (!running && this.lobbyRunningSince !== null) {
      this.lobbyAccrued = this.clock(); // freeze, including a possible backward wall correction
      this.lobbyRunningSince = null;
      this.observe?.({ kind: 'lobby', waiting: true });
      return true;
    }
    return false;
  }

  /** Режим матча — из УЖЕ резолвнутого конфига (`resolveMatchConfig` отработал в
   *  конструкторе), а не второй источник правды рядом. Читает его лента браузера
   *  партий: `MatchMeta.modeId` обязан совпадать с тем, по каким правилам комната
   *  реально живёт, иначе строка обещает игроку не тот матч (BRW-0). */
  get modeId(): string | undefined {
    return this.config?.modeId;
  }

  /** Public rules from the same resolver the victory evaluator uses, including
   *  effective defaults. The fresh allowlisted copy keeps the pinned config private. */
  get victoryRules(): VictoryRules {
    return this.projection.effectiveVictoryRules(this.config);
  }

  get state(): GameState {
    return this.stateValue;
  }

  /**
   * RULES-3. «Приняли бы всю эту ПОСЛЕДОВАТЕЛЬНОСТЬ приказов?» — вердикт ядра без
   * применения к комнате: первый код отказа или `null`, если проходит целиком.
   *
   * Нужен серверным драйверам постоянных приказов. Они издают приказы от лица игрока и
   * раньше переписывали правила ядра своими условиями, чтобы не сыпать обречёнными
   * приказами каждый тик. Вопрос именно про последовательность, а не про один приказ:
   * авто-штурм издаёт ПАРУ «встать на низкую орбиту → штурм», и штурм нелегален с
   * дальней орбиты — спросив только про него, драйвер получил бы `E_WRONG_ORBIT` про
   * мир ДО первого действия пары и не выдал бы приказ никогда. Спросив только про
   * орбиту — применил бы половину обречённой пары.
   *
   * Читающий вход: работает на ЧЕРНОВИКЕ (`applyAction` возвращает новое состояние,
   * инвариант #2), `this.stateValue` не трогается.
   */
  canApplyAll(state: GameState, actions: readonly Action[], now: number): string | null {
    return this.kernel.canApplyAll(state, actions, this.context(now));
  }

  /** TEC-3.1: the reducer's context at the live world clock — a host prices an order paid
   *  in ◆ with the same data, scale and clock the reducer will check that price against. */
  liveContext(): Context {
    return this.context(this.clock());
  }

  get sequence(): number {
    return this.seq;
  }

  /** Whether a manual-start match has begun (lobby passed). */
  get isStarted(): boolean {
    return this.started && this.preparationRemainingMs === 0;
  }

  /** Whether the world clock is currently ADVANCING (vs. a lobby or ended match).
   *  Mirrors the `clock()` gate exactly: a no-lobby room (auto-start SES-2.1, or the
   *  plain dev match) always runs; a waitForPlayers/manualStart lobby runs only once
   *  released (`lobbyRunningSince` set). The offline heartbeat beats only a running
   *  room — a frozen lobby has no live clock to keep on-screen, and its "due" events
   *  must not fire (which would also trip the driver's stall guard). */
  get isClockRunning(): boolean {
    return (
      this.stateValue.match.status !== 'ended' &&
      (!this.clockAnchored || this.lobbyRunningSince !== null) && this.preparationRemainingMs === 0
    );
  }

  /** Number of connected sockets across all seats — 0 means the match is unwatched
   *  and a lifecycle registry may hibernate it (persist + evict). */
  get peerCount(): number {
    let n = 0;
    for (const set of this.peers.values()) n += set.size;
    return n;
  }

  hasPlayer(playerId: PlayerId): boolean {
    return (
      Object.hasOwn(this.stateValue.players, playerId) &&
      this.stateValue.players[playerId] !== undefined
    );
  }

  get admissionRevision(): number {
    return this.admissionVersion;
  }

  addPeer(
    playerId: PlayerId,
    peer: RoomPeer,
    sessionId?: string,
    welcomeExtras?: { seatTicket?: string },
    accountId?: string,
    /** Личность подключающегося ДОКАЗАНА рукопожатием — join-токен (`auth`) или билет
     *  места (`seatLock`). Дев-путь `?player=`/`?nick=` личность не доказывает: там
     *  идентификатор просто назван в адресе. Решает, можно ли перехватить занятое
     *  кресло (см. ниже) — по недоказанной личности нельзя. */
    verified = false,
  ): boolean {
    if (!this.hasPlayer(playerId)) {
      this.send(peer, { type: 'error', matchId: this.id, code: 'E_UNKNOWN_PLAYER' });
      peer.close?.(1008, 'unknown player');
      return false;
    }
    // LARS-1: remember which account this seat is, for the live arsenal-ownership
    // read at unit.build admission (options.arsenalStore). Only a seat release
    // (`evict`) clears this binding for the next owner.
    if (accountId && !this.playerAccountId.has(playerId))
      this.playerAccountId.set(playerId, accountId);
    // Одно живое соединение на кресло — но выигрывает НОВОЕ, а не старое.
    //
    // Раньше отказывали пришедшему: место занято, приходи позже. «Позже» означало до
    // ~30 секунд (реап мёртвых сокетов идёт heartbeat'ом в два интервала по 15 с), и
    // держало кресло чаще всего собственное мёртвое соединение игрока: у телефона
    // пропал сигнал, TCP-FIN не дошёл, сервер про обрыв ещё не знает. Игрок открывал
    // игру заново и получал обвинение, что играет с другого устройства, — за своим же
    // столом. Поймано на живом плейтесте.
    //
    // Личность пришедшего к этому моменту уже проверена рукопожатием (join-токен или
    // билет места), то есть это ТОТ ЖЕ человек. Значит правильный ответ — впустить его
    // и попрощаться со старым соединением: инвариант «одна рука на империи» цел,
    // меняется только кто из двух остаётся. Старому уходит тот же `E_SLOT_TAKEN` —
    // «этим именем уже играют, другая вкладка или устройство?» читается там верно.
    if (this.singlePeerPerPlayer) {
      const held = [...(this.peers.get(playerId) ?? [])];
      if (held.length > 0) {
        // ПЕРЕХВАТ ТОЛЬКО ПО ДОКАЗАННОЙ ЛИЧНОСТИ И ТОЛЬКО СВОЕГО ЖЕ МЕСТА.
        //
        // Две дыры, которые эти условия закрывают (обе найдены ревью на PR #939):
        //
        //  · Дев-рукопожатие берёт `?player=` прямо из адреса и ничего не проверяет
        //    (`wsServer.ts`), а прототип — боевой хост плейтестов — поднимает комнату с
        //    `singlePeerPerPlayer`. Без `verified` любой, кто знает id матча и игрока,
        //    выселял бы сидящего и забирал его империю. Раньше место защищал отказ.
        //  · Даже с доказанной личностью токен доказывает лишь, что он КОГДА-ТО был
        //    выдан на это место. После админского кика и передачи кресла другому
        //    аккаунту прежний токен живёт ещё до четверти часа — и им можно было бы
        //    выселить нового владельца. Поэтому сверяем аккаунт с тем, кто сидит СЕЙЧАС.
        //
        // Не совпало — прежнее поведение: отказ пришедшему. Место дороже удобства.
        const sitting = this.peerAccountId.get(held[0]!);
        if (!verified || sitting !== accountId) {
          this.send(peer, { type: 'error', matchId: this.id, code: 'E_SLOT_TAKEN' });
          peer.close?.(1008, 'slot taken');
          return false;
        }
        for (const stale of held) {
          this.send(stale, { type: 'error', matchId: this.id, code: 'E_SLOT_TAKEN' });
          stale.close?.(1008, 'slot taken over');
          // Снимаем СИНХРОННО: обработчик закрытия сокета придёт позже, а место должно
          // освободиться до того, как ниже добавится новый.
          this.removePeer(playerId, stale);
        }
      }
    }
    const playerPeers = this.peers.get(playerId) ?? new Set<RoomPeer>();
    playerPeers.add(peer);
    this.peers.set(playerId, playerPeers);
    // The welcome below is hashed; the player's first hashed delta falls within one period.
    // Golden-ratio steps of the booking count spread players over it, so the ones who
    // arrive together (a restart's reconnect wave) are not all hashed on one broadcast.
    if (this.emitStateHash && !this.hashDueAt.has(playerId)) {
      const phase = (this.hashBooked++ * 0.6180339887) % 1;
      this.hashDueAt.set(playerId, this.now() + phase * STATE_HASH_EVERY_MS);
    }
    // Кто именно сидит на этом сокете. Отдельно от `playerAccountId`: та карта хранит
    // владельца до ЯВНОГО освобождения кресла, а для перехвата нужен тот, кто сидит сейчас.
    this.peerAccountId.set(peer, accountId);
    if (verified && accountId)
      Object.assign(this.careerHumans, careerOwners(this.stateValue, { [playerId]: accountId }));
    this.observe?.({ kind: 'join', playerId, ...(accountId ? { accountId } : {}) });
    if (this.manualStart && this.host === null) this.host = playerId; // first in hosts
    const flipped = this.syncLobbyClock(); // last player in? the match resumes
    const view = this.viewFor(playerId);
    this.lastVisible.set(playerId, view.base);
    this.send(peer, {
      type: 'welcome', chatHistory: true,
      ...(this.rulesCatalog ? { ruleset: { ...this.rulesCatalog, clockScale: this.clockAnchored ? this.clockScale : 1 } } : {}),
      matchId: this.id,
      playerId,
      seq: this.wireSeqOf(playerId),
      serverTime: this.clock(),
      state: view.base,
      signatures: view.signatures,
      remembered: view.remembered,
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(this.gate ? { gated: true } : {}), // tell the client to send action.v1 envelopes
      // Seat lock: a ticket minted at THIS join rides the welcome once (the transport
      // keeps only its hash) — the client stores it and presents it on reconnect.
      ...(welcomeExtras?.seatTicket !== undefined ? { seatTicket: welcomeExtras.seatTicket } : {}),
      ...this.hashField(view.base),
      ...this.lobbyField(), ...this.personalRuling(playerId),
    });
    // The delta baseline is per PLAYER, and the welcome just reset it. The player's other
    // sockets get the same point as a full snapshot: a delta from the new baseline would
    // skip whatever changed since their last one (a hidden action sends them nothing).
    if (playerPeers.size > 1) {
      const sync = this.stateMessageFor(playerId, view);
      for (const other of playerPeers) if (other !== peer) this.send(other, sync);
    }
    detach('маркеры союзников при входе', this.social.sendVisiblePings(playerId, peer)); // best-effort
    this.social.sendVisibleChat(playerId, peer); // the visible chat back-log, on join
    // Tell already-present peers the wait ended (waitForPlayers) or the lobby
    // roster changed (manualStart, pre-start), so their lobby screen updates.
    if (flipped || (this.manualStart && !this.started)) this.broadcastState([]);
    return true;
  }

  /** What `playerId` may see right now: a clean visible `GameState` baseline
   *  (fog applied, internal memory stripped), the fog extras for the wire, and
   *  the identify set behind them (one coverage pass serves view + event fog). */
  private viewFor(playerId: PlayerId, state = this.stateValue) {
    const live = state === this.stateValue;
    const result = this.factions.project(state, playerId, this.data, this.projection, this.hostFog, live);
    this.provinceIntel.project(state, result.base, playerId, this.data, live);
    return result;
  }

  removePeer(playerId: PlayerId, peer: RoomPeer): void {
    const playerPeers = this.peers.get(playerId);
    if (!playerPeers) return;
    if (!playerPeers.delete(peer)) return;
    this.pushPresence.disconnected(playerId, playerPeers, peer);
    if (playerPeers.size === 0) {
      this.peers.delete(playerId);
      this.lastVisible.delete(playerId); // reclaim the per-player snapshot — no leak after a leave
      this.lastResyncAt.delete(playerId); // and the desync-resync cool-down stamp
      this.lastPerfAt.delete(playerId); // and the perf-sample rate-limit stamp
      this.hashDueAt.delete(playerId); // and the snapshot-hash schedule
      this.observe?.({ kind: 'leave', playerId });
      // Manual-start lobby: if the host leaves before starting, hand the Start
      // button to whoever's still here (insertion order) so the lobby isn't stuck.
      if (this.manualStart && !this.started && this.host === playerId) {
        this.host = this.peers.keys().next().value ?? null;
      }
    }
    // Broadcast on a waitForPlayers freeze, or on any pre-start manual-start roster
    // change, so the remaining lobby screens update.
    if (this.syncLobbyClock() || (this.manualStart && !this.started)) this.broadcastState([]);
  }

  /** Места, за которыми ПРЯМО СЕЙЧАС открыт хотя бы один сокет (ADM-1).
   *  Админскому составу нужно отличать «ушёл» от «сидит и мешает»: это разные
   *  поводы для кика, и по состоянию мира их не различить. */
  connectedPlayers(): PlayerId[] {
    return [...this.peers.keys()];
  }

  /**
   * ADM-1: снять игрока с места — закрыть ЕГО сокеты, назвав причину.
   *
   * Кик состоит из трёх шагов, и этот — последний: ядро уже освободило кресло, стор уже
   * отвязал позывной, а клиент об этом ещё не знает и продолжает играть за сторону,
   * которая ему больше не принадлежит. Молча оборвать связь нельзя: клиент прочитал бы
   * это как «сеть моргнула» и переподключался бы в цикле. Поэтому сперва кадр `error`
   * с кодом, потом закрытие.
   *
   * Отсоединение — НЕ выход из партии: место в мире остаётся, за ним доигрывает ИИ, и
   * следующий вошедший садится в это кресло. Сокет снимается СИНХРОННО, чтобы уже
   * отправленные кадры не дошли до ядра после кика; повторный `removePeer` по событию
   * закрытия ничего не делает и не удваивает метрики.
   *
   * Возвращает число закрытых соединений (0 — игрока сейчас нет на связи; кик от этого
   * не перестаёт быть выполненным, он про кресло, а не про сокет).
   */
  evict(playerId: PlayerId, code: ServerErrorCode = 'E_KICKED'): number {
    this.admissionVersion += 1;
    // A released empire may be inherited by another account; private talk may not.
    // Ordinary disconnect/logout keeps the seat and does not take this path.
    if (code === 'E_KICKED') this.social.forgetDirectMessages(playerId);
    this.playerAccountId.delete(playerId);
    this.observe?.({ kind: 'push-owner', playerId });
    const playerPeers = this.peers.get(playerId);
    if (!playerPeers) return 0;
    let closed = 0;
    for (const peer of [...playerPeers]) {
      this.send(peer, { type: 'error', matchId: this.id, code });
      // 1000 «normal closure»: это не сбой связи, и клиенту не за что цепляться
      // авто-переподключением — причину он уже получил кадром выше.
      peer.close?.(1000, code);
      // Already-buffered messages may arrive before the close handshake completes.
      this.removePeer(playerId, peer);
      closed += 1;
    }
    return closed;
  }

  /**
   * Отзыв сессии: закрыть сокеты ОДНОГО АККАУНТА во всех креслах этой комнаты — после
   * смены пароля (`/auth/reset`). Тот же кадр `error` + закрытие 1000, что у `evict`,
   * но с двумя отличиями.
   *
   * Отбор — по аккаунту КАЖДОГО сокета (`peerAccountId`), а не по креслу: кресло могло
   * перейти к другому аккаунту (админский кик), и его сокеты отзыв не касается.
   *
   * Сокет снимается из `peers` СИНХРОННО, как при перехвате кресла в `addPeer`: `close()`
   * лишь переводит соединение в CLOSING, и уже отправленные кадры укравшего аккаунт ещё
   * доехали бы до `receive`. Повторный `removePeer` по событию закрытия ничего не делает —
   * сокета в наборе уже нет. Место в партии не освобождается: это не кик, владелец
   * вернётся в своё кресло с новой сессией.
   */
  evictAccount(accountId: string, code: ServerErrorCode): number {
    this.admissionVersion += 1;
    let closed = 0;
    for (const [playerId, playerPeers] of [...this.peers]) {
      for (const peer of [...playerPeers]) {
        if (this.peerAccountId.get(peer) !== accountId) continue;
        this.send(peer, { type: 'error', matchId: this.id, code });
        peer.close?.(1000, code);
        this.removePeer(playerId, peer);
        closed += 1;
      }
    }
    return closed;
  }

  async receive(
    playerId: PlayerId,
    peer: RoomPeer,
    raw: string,
    sessionId?: string,
  ): Promise<void> {
    // Сокет, снятый с кресла, больше не говорит от его имени. Перехват (см. `addPeer`)
    // убирает прежний сокет из набора СИНХРОННО, но `close()` лишь переводит соединение
    // в CLOSING до ответного кадра, а обработчик `message` при этом жив: уже
    // отправленные кадры могут доехать сюда и применить действие ПАРАЛЛЕЛЬНО новому —
    // ровно то, что обещание «одна рука на империи» запрещает. Молча: выселенному уже
    // сказали `E_SLOT_TAKEN`, второй раз объясняться незачем.
    if (!this.peers.get(playerId)?.has(peer)) return;
    if (raw.length > this.maxPayloadBytes) {
      this.send(peer, { type: 'error', matchId: this.id, code: 'E_PAYLOAD_TOO_LARGE' });
      return;
    }
    const message = parseClientMessage(raw);
    if (!message) {
      this.send(peer, { type: 'error', matchId: this.id, code: 'E_BAD_MESSAGE' });
      return;
    }
    if (message.type === 'ping') {
      this.pushPresence.visibility(playerId, this.peers.get(playerId), peer, message.foreground);
      this.send(peer, { type: 'pong', matchId: this.id, serverTime: this.clock(),
        ...(message.clientTime !== undefined ? { clientTime: message.clientTime } : {}) });
      return;
    }
    if (message.type === 'start') {
      // Serialize the lobby release through the mailbox in committed mode, so its
      // broadcast can't interleave with an in-flight action's persist await. (`start`
      // itself is synchronous and host-only; ignored otherwise.)
      if (this.persist)
        await this.enqueue(
          () => this.start(playerId),
          () => this.send(peer, { type: 'error', matchId: this.id, code: 'E_RATE_LIMIT' }),
        );
      else this.start(playerId);
      return;
    }
    if (message.type === 'ping.place') {
      await this.social.handlePingPlace(playerId, peer, message);
      return;
    }
    if (message.type === 'ping.clear') {
      await this.social.handlePingClear(playerId, peer, message.pingId);
      return;
    }
    if (message.type === 'chat.history') return this.social.sendVisibleChat(playerId, peer, message);
    if (message.type === 'chat.send') {
      if (this.restricted(playerId, 'mute') || this.restricted(playerId, 'exclude')) {
        this.send(peer, { type: 'error', matchId: this.id, code: 'E_CHAT_MUTED' });
        return;
      }
      await this.social.handleChatSend(playerId, peer, message);
      return;
    }
    if (message.type === 'desync') {
      // M1 desync detector, server half: log the report (observation), answer with a
      // full resync snapshot so the client recovers in place. The reply is cooled down
      // per player (a resync costs a fog projection + full serialize); the observation
      // is NOT — a desync storm must be visible in the metrics even while throttled.
      this.observe?.({ kind: 'desync', playerId, atSeq: message.seq, clientHash: message.hash });
      const wallNow = this.now();
      const last = this.lastResyncAt.get(playerId);
      if (last === undefined || wallNow - last >= DESYNC_RESYNC_COOLDOWN_MS) {
        this.lastResyncAt.set(playerId, wallNow);
        this.resyncPlayer(playerId, peer);
      }
      return;
    }
    if (message.type === 'perf') {
      // M2 client perf telemetry: observe-and-forget. Rate-limited per player; a
      // too-frequent sample is dropped silently (telemetry is not a conversation,
      // and answering floods would be the amplification we're avoiding).
      const wallNow = this.now();
      const last = this.lastPerfAt.get(playerId);
      if (last === undefined || wallNow - last >= PERF_SAMPLE_MIN_MS) {
        this.lastPerfAt.set(playerId, wallNow);
        // The parse built the message from validated fields only, so the rest carries no
        // unchecked or undefined key into the metrics stream.
        const { type: _type, ...sample } = message;
        this.observe?.({ kind: 'client_perf', playerId, ...sample });
      }
      return;
    }
    if (message.type === 'action.v1') {
      // Gated envelope path (SV-1.1). Requires a configured gate AND the connection's
      // sessionId (bound by the transport at handshake) — without both there is nothing
      // to authorize against, so it is an unroutable message.
      if (this.gate && sessionId !== undefined) {
        // Player-action deny-list (e.g. AvA mode owns the diplomacy stances, AVA-8):
        // peek the envelope's action type BEFORE the gate — a denied type never
        // reaches validation/sequencing, so it costs the client no `clientSeq`.
        const envAction = (message.envelope as { action?: { id?: unknown; type?: unknown } } | null)
          ?.action;
        const deniedCode =
          typeof envAction?.type === 'string'
            ? this.denyPlayerActions?.(envAction.type)
            : undefined;
        if (deniedCode) {
          this.sendReject(
            peer,
            playerId,
            typeof envAction?.id === 'string' ? envAction.id : 'unknown',
            deniedCode,
          );
          return;
        }
        await this.admitEnvelope(playerId, peer, message.envelope, sessionId);
      } else {
        this.send(peer, { type: 'error', matchId: this.id, code: 'E_BAD_MESSAGE' });
      }
      return;
    }
    // Bare-action path. A gated room refuses it: a bare action would bypass envelope
    // validation, authorization and the sequence gate.
    if (this.gate) {
      this.send(peer, { type: 'error', matchId: this.id, code: 'E_BAD_MESSAGE' });
      return;
    }
    // The gate's type catalog on the bare path too: a type with no client payload schema
    // (a host-issued action — premium repair, supply, arsenal sync, seat confirm — or an
    // unknown type) is refused with the gate's own code. Host-issued actions reach the
    // reducer through `submitAction`/`submitServerAction`, never through `receive`.
    if (!this.clientActionTypes.has(message.action.type)) {
      this.sendReject(peer, playerId, message.action.id, 'E_BAD_PAYLOAD');
      return;
    }
    // The same player deny-list on the bare path. Server-internal drivers (AI /
    // standing orders / the AvA war escalation itself) do NOT pass through `receive`,
    // so they stay unaffected — the deny is a WIRE rule, not a reducer rule.
    const denied = this.denyPlayerActions?.(message.action.type);
    if (denied) {
      this.sendReject(peer, playerId, message.action.id, denied);
      return;
    }
    if (this.persist) {
      await this.submitActionCommitted(playerId, message.action, peer);
    } else {
      this.submitAction(playerId, message.action, peer);
    }
  }

  /**
   * The `@void/action-layer` front door (SV-1.1): validate → authorize → sequence →
   * dedup an incoming envelope, then apply an accepted action through the sync reducer
   * core and record the verdict in the gate for idempotent replay. Every failure is a
   * stable `E_*` code with no internal detail (fail-secure, OWASP A10).
   */
  private async admitEnvelope(
    playerId: PlayerId,
    peer: RoomPeer,
    envelope: unknown,
    sessionId: string,
  ): Promise<void> {
    // Durable committed path: serialize the WHOLE admit+commit through the actor mailbox,
    // so the ActionGate's sequence reservation and the async durable apply are one atomic
    // step. Otherwise a later action's admit could advance the cursor past an earlier one
    // whose persist is still in flight, making that earlier one's transient failure
    // un-retriable (E_REPLAY). The sync path can't interleave, so it needs no mailbox.
    if (this.persist) {
      await this.enqueue(
        () =>
          this.admitCommitted(playerId, peer, envelope, sessionId).catch(() => {
            try {
              this.sendReject(peer, playerId, envelopeActionId(envelope), 'E_INTERNAL');
            } catch {
              /* peer gone */
            }
          }),
        () => this.sendReject(peer, playerId, envelopeActionId(envelope), 'E_RATE_LIMIT'),
      );
      return;
    }
    const accepted = this.admitDecision(playerId, peer, envelope, sessionId);
    if (!accepted) return;
    // Apply through the shared SYNC reducer core — no re-dedup / re-rate-limit /
    // re-ownership (the gate + the rate-limit above already enforced them).
    const result = this.applyAndBroadcast(playerId, accepted.action, peer);
    this.gate!.commit(
      accepted.envelope,
      result.ok ? { ok: true } : { ok: false, code: result.code ?? 'E_INTERNAL' },
    );
  }

  /** Gated committed apply (runs inside the mailbox): admit, then push an accepted action
   *  through the durable `commitApply`, recording the durable verdict in the ActionGate. A
   *  transient (non-durable) failure is NOT cached, so the action stays retriable. */
  private async admitCommitted(
    playerId: PlayerId,
    peer: RoomPeer,
    envelope: unknown,
    sessionId: string,
  ): Promise<void> {
    // A queued intent may outlive its connection or be superseded by a reconnect.
    // Check again at execution time, before reserving a cursor or touching the store.
    if (!this.peers.get(playerId)?.has(peer)) return;
    const accepted = this.admitDecision(playerId, peer, envelope, sessionId);
    if (!accepted) return;
    const isCurrent = () => this.peers.get(playerId)?.has(peer) === true;
    let durable = false;
    try {
      await this.maybeSyncArsenal(playerId, accepted.action, isCurrent);
      if (!isCurrent()) return;
      const verdict = await this.commitApply(playerId, accepted.action, peer);
      if (verdict.ok) {
        this.gate!.commit(accepted.envelope, { ok: true });
        durable = true;
      } else if (verdict.durable) {
        this.gate!.commit(accepted.envelope, { ok: false, code: verdict.code });
        durable = true;
      }
    } catch {
      if (isCurrent()) this.sendReject(peer, playerId, accepted.envelope.actionId, 'E_UNAVAILABLE');
    } finally {
      // Reads can fail before commitApply supplies a verdict. Release their cursor
      // too, so a transient failure never turns the retry into E_REPLAY.
      if (!durable) this.gate!.rollback(accepted.envelope);
    }
  }

  /** The shared front of the gated path (both sync and committed): rate-limit → gate.admit,
   *  handling a duplicate replay or a rejection inline. Returns the accepted action to apply,
   *  or null when it was already handled (rejected / replayed). */
  private admitDecision(
    playerId: PlayerId,
    peer: RoomPeer,
    envelope: unknown,
    sessionId: string,
  ): AcceptedAction | null {
    // Rate-limit BEFORE the sequence-reserving admit: a throttled action must not reserve
    // its clientSeq, or a legitimate backoff-retry of the same seq would hit E_REPLAY. This
    // is the fine-grained per-player limit (the connection-level flood guard is in wsServer).
    if (this.rateLimited(playerId)) {
      this.sendReject(peer, playerId, envelopeActionId(envelope), 'E_RATE_LIMIT');
      return null;
    }
    const admission = this.gate!.admit(envelope, { matchId: this.id, playerId, sessionId });
    if (!admission.ok) {
      this.sendReject(peer, playerId, envelopeActionId(envelope), admission.code);
      return null;
    }
    const value = admission.value;
    if (value.status === 'duplicate') {
      // Idempotent replay — mirror the bare path's dedup response: a full resync for an
      // action that succeeded, the cached rejection otherwise. No re-apply.
      if (value.receipt.ok) this.resyncPlayer(playerId, peer);
      else
        this.sendReject(peer, playerId, value.receipt.actionId, value.receipt.code ?? 'E_INTERNAL');
      return null;
    }
    return value;
  }

  submitAction(playerId: PlayerId, action: Action, peer?: RoomPeer, throttle = true): SubmitResult {
    const front = this.frontGate(playerId, action.id, peer, throttle);
    if (front.kind === 'cached') {
      const { receipt } = front;
      return { ok: receipt.ok, seq: receipt.seq, events: [], code: receipt.code };
    }
    if (front.kind === 'rate-limited') {
      return { ok: false, seq: this.seq, events: [], code: 'E_RATE_LIMIT' };
    }

    if (action.playerId !== playerId || !this.hasPlayer(playerId)) {
      const receipt = this.recordReceipt(action, playerId, false, 'E_FORBIDDEN');
      if (peer) this.sendRejection(peer, receipt);
      return { ok: false, seq: receipt.seq, events: [], code: receipt.code };
    }

    return this.applyAndBroadcast(playerId, action, peer);
  }

  /** Server-internal submit (AI stand-ins / standing orders / steward drivers). On an
   *  in-memory room it is the plain sync submit; on a DURABLE room it serializes
   *  through the actor mailbox and commits-before-broadcast like any player action —
   *  a raw sync `submitAction` there mutates `stateValue`/`seq` in the middle of a
   *  `commitApply` persist await, and the await's resolution then overwrites the
   *  driver's acked change and rewinds `seq` (bug-hunt CRIT: silent state loss). */
  async submitServerAction(
    playerId: PlayerId,
    action: Action,
    /** Connection-bound work may expire while queued. Check at execution, before
     *  dedup/rate admission or persistence; never cancel a write already started. */
    isCurrent?: () => boolean,
    /** `throttle: false` — host bookkeeping that must land whatever the player's own
     *  order budget (a revoke after a sale): skips the per-player rate limit and does
     *  not spend from it. Dedup and the mailbox bound still apply. Never for orders a
     *  driver issues on the player's behalf. */
    options: { throttle?: boolean } = {},
  ): Promise<{ ok: boolean; code?: string }> {
    const throttle = options.throttle ?? true;
    if (!this.persist) {
      if (isCurrent && !isCurrent()) return { ok: false, code: 'E_FORBIDDEN' };
      const r = this.submitAction(playerId, action, undefined, throttle);
      return { ok: r.ok, ...(r.code !== undefined ? { code: r.code } : {}) };
    }
    let out: { ok: boolean; code?: string } = { ok: false, code: 'E_INTERNAL' };
    await this.enqueue(
      async () => {
        if (isCurrent && !isCurrent()) {
          // No receipt: a reconnect may reuse this action id with a live connection.
          out = { ok: false, code: 'E_FORBIDDEN' };
          return;
        }
        const front = this.frontGate(playerId, action.id, undefined, throttle); // без пира: у драйвера нет сокета
        if (front.kind === 'cached') {
          const { receipt } = front;
          out = { ok: receipt.ok, ...(receipt.code !== undefined ? { code: receipt.code } : {}) };
          return;
        }
        if (front.kind === 'rate-limited') {
          out = { ok: false, code: 'E_RATE_LIMIT' }; // transient — the driver's next pass retries
          return;
        }
        const verdict = await this.commitApply(playerId, action);
        out = verdict.ok ? { ok: true } : { ok: false, code: verdict.code ?? 'E_INTERNAL' };
      },
      () => {
        out = { ok: false, code: 'E_RATE_LIMIT' };
      },
    ).catch(() => {
      out = { ok: false, code: 'E_INTERNAL' };
    });
    return out;
  }

  /**
   * Фронт подачи (NETA2-8): дедуп по квитанции и per-player лимит — общий для всех трёх
   * голых путей (sync `submitAction`, durable `doCommittedSubmit`, серверный
   * `submitServerAction`). Отвечает пиру сам, потому что ответ — часть решения: успешная
   * квитанция переигрывается ПОЛНЫМ снимком (клиент мог потерять дельту), отказная —
   * тем же отказом, а лимит — отказом без квитанции, чтобы повтор после бэкоффа не
   * встретил идемпотентный «уже отвергнуто».
   */
  private frontGate(
    playerId: PlayerId,
    actionId: string,
    peer?: RoomPeer,
    throttle = true,
  ): FrontDecision {
    const cached = this.receipts.get(actionId);
    if (cached) {
      if (peer) {
        if (cached.ok) this.resyncPlayer(playerId, peer);
        else this.sendRejection(peer, cached);
      }
      return { kind: 'cached', receipt: cached };
    }
    // F-03: лимит подач на игрока. Перебор отвергается ТРАНЗИЕНТНО — квитанция не
    // пишется, поэтому честный повтор после бэкоффа применяется (идемпотентность не
    // должна превращать лимит в вечный отказ).
    if (throttle && this.rateLimited(playerId)) {
      if (peer) this.sendReject(peer, playerId, actionId, 'E_RATE_LIMIT');
      return { kind: 'rate-limited' };
    }
    return { kind: 'pass' };
  }

  /** The single pure reducer entry for player orders and trusted clock actions.
   * Planning owns their ordering; callers own durable commits and replay. */
  private reduceAction(state: GameState, action: Action, at: number): ApplyResult {
    return this.kernel.applyAction(state, action, this.context(at));
  }

  /**
   * ЧИСТАЯ половина подачи (NETA2-8): догнать мир и применить действие, НИЧЕГО не
   * фиксируя — ни `stateValue`, ни `seq`, ни рассылки. Ровно это позволяет durable-пути
   * дождаться записи перед коммитом (мир, ещё не ставший долговечным, снаружи не виден),
   * а sync-пути — закоммитить сразу: разница между путями сжимается до одного `await`.
   */
  private planApply(action: Action, serverNow: number, fromPlayer: boolean): ApplyPlan {
    if (this.pauseReason && (fromPlayer || !['seat.confirm', 'arsenal.sync'].includes(action.type)))
      return { kind: 'advance-failed', code: 'E_MATCH_PAUSED' };
    if (this.decisions.length && this.restricted(action.playerId, 'exclude') && !['seat.confirm', 'arsenal.sync'].includes(action.type))
      return { kind: 'advance-failed', code: 'E_DISQUALIFIED' };
    const preparing = !!this.pauseReason || this.preparationRemainingMs > 0;
    if (preparing && (fromPlayer || !['seat.claim', 'seat.confirm', 'seat.release', 'seat.kick', 'arsenal.sync'].includes(action.type)))
      return { kind: 'advance-failed', code: 'E_MATCH_PREPARING' };
    let advanced = preparing
      ? { ok: true as const, state: this.stateValue, events: [], steps: [] }
      : this.computeAdvance(this.stateValue, serverNow);
    if (!advanced.ok) return { kind: 'advance-failed', code: advanced.code };
    // A speculative first coalition clock belongs only to a successful departure.
    const catchUp = advanced;
    if (
      !advanced.state.coalitionClock &&
      (action.type === 'coalition.leave' || action.type === 'coalition.kick') &&
      this.kernel.manifest.modules.some((module) => module.id === 'diplomacy') &&
      advanced.state.match.status !== 'ended'
    ) {
      const rebased = this.rebaseCoalitionClock(advanced.state, this.liveCoalitionClock());
      if (!rebased.ok) return { kind: 'advance-failed', code: rebased.code };
      advanced = {
        ...advanced,
        state: rebased.state,
        events: [...advanced.events, ...rebased.events],
        steps: [...advanced.steps, rebased.step],
      };
    }
    const at = Math.max(serverNow, advanced.state.time);
    const { state: st, events, steps } = advanced;
    if (fromPlayer && !MATCH_PURCHASES_ENABLED && action.type === 'queue.finish')
      return { kind: 'rejected', code: 'E_GOLD_OFF', state: st, events, steps };
    if (blockedPublicText(action) || ((action.type === 'diplomacy.treaty' || action.type === 'diplomacy.transfer') && blocksTreatyOrder(st, action.playerId, action.payload))) return { kind: 'rejected', code: 'E_BAD_PAYLOAD', state: st, events, steps };
    const result = this.reduceAction(advanced.state, action, at);
    if (!result.ok) {
      // SRV-1: действие отвергнуто, но догон уже посчитан и его события (прилёты, бои,
      // захваты) терять нельзя — коммитится и рассылается ОН, без результата действия.
      return {
        kind: 'rejected',
        code: result.code,
        state: catchUp.state, events: catchUp.events, steps: catchUp.steps,
      };
    }
    return {
      kind: 'applied',
      state: result.state,
      events: [...advanced.events, ...result.events],
      at,
      advanced: advanced.state,
      steps: advanced.steps,
    };
  }

  /**
   * ФИКСИРУЮЩАЯ половина подачи (NETA2-8): принять посчитанный план в мир — состояние,
   * журнал реплея, рассылку, банк наград, отказ игроку. Квитанцию делает вызывающий
   * (sync — сразу через `recordReceipt`, durable — только после ack записи), потому что
   * именно в ней сидит разница путей; всё остальное здесь общее и потому не дрейфует.
   */
  private commitPlan(
    plan: CommittablePlan,
    action: Action,
    receipt: ActionReceipt,
    peer?: RoomPeer,
    order = this.ownOrder(plan, action, peer),
    endedAt?: number,
  ): void {
    // RPL-2: граница, которой мир ДЕЙСТВИТЕЛЬНО достиг (throttled-догон не доходит до
    // `now`) — пустой догон границей не считается, чтобы журнал не пух.
    for (const step of plan.steps) this.record?.(step);
    this.economyActivity = captureMetaEconomyActivity(
      this.economyActivity,
      plan.events,
      this.stateValue,
      order,
    );
    this.matchRewardProgress = foldMatchRewardProgress(this.matchRewardProgress, this.stateValue, plan.state,
      plan.events, this.careerHumans, this.data, order);
    this.career = foldCareerEvents(this.career, plan.events, this.stateValue, this.careerHumans);
    this.stateValue = plan.state;
    this.provinceIntel.commit(plan.state, this.data, plan.events);
    if (plan.state.match.status === 'ended') this.endedAtValue ??= endedAt ?? this.now();
    if (plan.kind === 'applied') this.record?.({ at: plan.at, action }); // RPL-2: только УСПЕШНЫЕ
    if (plan.events.length > 0 || plan.kind === 'applied') {
      // A rejected plan commits only the catch-up, so «the world without this action» is
      // the committed state itself.
      const without = plan.kind === 'applied' ? plan.advanced : plan.state;
      this.broadcastState(plan.events, { actor: action.playerId, without });
    }
    // Догон мог ЗАВЕРШИТЬ матч (порог очков/доминирования перейден на span'е
    // `time.advanced`) — тогда действие отвергается с E_MATCH_ENDED, но награды всё
    // равно банкуются. Идемпотентно, поэтому зовётся на каждом коммите.
    this.observeEndIfNeeded();
    if (plan.kind === 'rejected' && peer) this.sendRejection(peer, receipt);
  }

  /** Presence evidence for meta rewards: an applied order from the player's own
   *  connection. Drivers (AI, Steward, host bookkeeping) submit without a peer. */
  private ownOrder(plan: CommittablePlan, action: Action, peer?: RoomPeer): OwnOrder | undefined {
    return peer && plan.kind === 'applied'
      ? { playerId: action.playerId, at: plan.at, wall: this.now(), type: action.type,
          meaningful: isMeaningfulRewardOrder(action, plan.advanced, plan.state) }
      : undefined;
  }

  /**
   * Sync-путь: план → коммит без ожидания. AFTER the front gates (dedup, rate-limit,
   * ownership) — shared by the bare `submitAction` and the gated `admitEnvelope` (which
   * pre-clears the gates via the ActionGate), so neither re-runs a gate the other applied.
   */
  private applyAndBroadcast(playerId: PlayerId, action: Action, peer?: RoomPeer): SubmitResult {
    const startedAt = this.observe ? performance.now() : 0;
    try {
      const plan = this.planApply(action, this.clock(), peer !== undefined);
      if (plan.kind === 'advance-failed') {
        const receipt = this.recordReceipt(action, playerId, false, plan.code);
        if (peer) this.sendRejection(peer, receipt);
        return { ok: false, seq: receipt.seq, events: [], code: receipt.code };
      }
      const ok = plan.kind === 'applied';
      const receipt = this.recordReceipt(action, playerId, ok, ok ? undefined : plan.code);
      this.commitPlan(plan, action, receipt, peer);
      return ok
        ? { ok: true, seq: receipt.seq, events: plan.events }
        : { ok: false, seq: receipt.seq, events: [], code: receipt.code };
    } finally {
      // M1 submit timing: the whole advance→apply→broadcast span (the doc's
      // "submit → broadcast" latency; target p95 < 20 ms on the sync path).
      this.observe?.({
        kind: 'timing',
        op: 'submit',
        ms: performance.now() - startedAt,
        seq: this.seq,
        actionType: action.type,
      });
    }
  }

  /** Per-player action rate limit (F-03): true if `playerId` is over `actionRateMax`
   *  submits in the trailing `actionRateWindowMs`. When under, records this submit's
   *  timestamp and returns false. Shared by every action path so the cap is per-player,
   *  not per-path. Pure check-and-record — the caller sends the transient reject. */
  private rateLimited(playerId: PlayerId): boolean {
    const rateNow = this.now();
    if (this.actionWindow.limited(playerId, rateNow)) return true;
    this.actionWindow.record(playerId, rateNow);
    return false;
  }

  /** Advance the world to the current clock and broadcast what changed — the
   *  offline heartbeat. It fires due scheduled events (arrivals, battles,
   *  captures) with NO player action, so the world keeps running 24/7 while
   *  everyone is away. A wakeup driver calls this when `msUntilNextEvent` elapses.
   *  No-op while the clock is frozen (lobby) or when nothing is due yet. */
  tick(): boolean {
    // Skip while a committed submit holds the world: its catch-up is computed but not yet
    // committed to `stateValue` (commit-before-broadcast), so advancing here would race
    // the submit's pending commit. `msUntilNextEvent` reports null while committing, so a
    // driver idles rather than firing skipped ticks; the submit re-arms it on commit.
    if (this.waiting || this.committing || this.stateValue.match.status === 'ended') return false;
    const starting = this.startsAt !== undefined;
    this.startsAt = undefined;
    const before = this.stateValue.time;
    const startedAt = this.observe ? performance.now() : 0;
    const advanced = this.advance(this.clock());
    if (advanced.ok && (starting || advanced.events.length > 0)) {
      this.broadcastState(advanced.events);
      this.observeEndIfNeeded();
      // M1 advance timing: the cost of this heartbeat catch-up (advance + fan-out).
      // Only ticks that actually fired events are reported — an idle heartbeat that
      // moved nothing would just flood the stream with 0 ms noise.
      this.observe?.({
        kind: 'timing',
        op: 'advance',
        ms: performance.now() - startedAt,
        seq: this.seq,
      });
    }
    // PVE-5.2: after the world has caught up, let the server's own orchestrator act on
    // the fresh state. Deliberately AFTER the advance and the broadcast — orders are a
    // reaction to what just happened, not a participant in it.
    this.runServerOrders();
    // Whether the world clock moved forward — a wakeup driver uses this to tell a
    // legit (progressing) catch-up from a same-instant runaway (stalled) and back off.
    return this.stateValue.time > before;
  }

  /**
   * Compute and submit one batch of server orders (PVE-5.2). Fire-and-forget by
   * design — `tick()` must stay synchronous for its driver — but NOT a race: every
   * order goes through `submitServerAction`, which on a durable room queues behind the
   * same actor mailbox as everything else. What the flag guards is different and
   * subtler: without it the next tick would read a state whose orders are still in
   * flight and issue them a SECOND time under fresh ids, which the receipt cache
   * cannot dedupe (different id = different action).
   *
   * A throwing orchestrator must never take the room down — tactics are not load-
   * bearing. It is swallowed the same way a throwing observer is.
   */
  private runServerOrders(): void {
    if (!this.serverOrders || this.serverOrdersBusy || this.stateValue.match.status === 'ended') return;
    let orders: Action[];
    try {
      orders = this.serverOrders(this.stateValue, this.serverOrderSeq);
    } catch {
      return; // a broken tactic costs the NPC its turn, nothing else
    }
    if (orders.length === 0) return;
    this.serverOrderSeq += orders.length;
    this.serverOrdersBusy = true;
    this.serverOrdersWork = (async () => {
      try {
        for (const action of orders) {
          if (this.stateValue.match.status === 'ended') break;
          await this.submitServerAction(action.playerId, action);
        }
      } catch {
        /* a rejected order is a normal outcome — the reducer said no, that is all */
      } finally {
        this.serverOrdersBusy = false;
      }
    })();
    detach('приказы серверной автоматики', this.serverOrdersWork);
  }

  /** After the host stops ingress and drivers, await already accepted work before
   * taking its final snapshot. Internal batches may enqueue their next action only
   * after the previous commit, so the mailbox alone is not the whole drain. */
  async drain(): Promise<void> {
    await this.social.drain();
    // An unexpected batch rejection is logged by detach; it must not skip saving
    // unrelated accepted actions or the world's final snapshot.
    await this.serverOrdersWork.catch(() => {});
    let pending: Promise<void>;
    do {
      pending = this.mailbox;
      await pending;
    } while (pending !== this.mailbox);
  }

  /** Wall-ms until the soonest scheduled event comes due — what an offline wakeup
   *  driver sleeps for before calling `tick`. `null` when nothing is pending or
   *  the clock is frozen (lobby): there is nothing to wake for. The world clock
   *  advances 1:1 with wall-time, so the game-ms gap to the event IS the wall-ms
   *  to sleep; clamped at 0 for an already-overdue event. */
  msUntilNextEvent(): number | null {
    // While a committed submit owns the world, its catch-up isn't committed to
    // `stateValue` yet, so the still-pending events read as overdue (ms 0). Report
    // "nothing to wake for" so a driver idles instead of spinning on skipped ticks and
    // tripping its stall guard — the submit re-arms the driver when it commits.
    if (this.committing || this.stateValue.match.status === 'ended') return null;
    if (this.startsAt !== undefined) return this.preparationRemainingMs;
    if (this.waiting) return null;
    if (this.pendingCoalitionClocks(this.stateValue).length > 0) return 0;
    const scheduled = this.stateValue.scheduled;
    if (scheduled.length === 0) return null;
    let soonest = Infinity;
    for (const e of scheduled) if (e.at < soonest) soonest = e.at;
    // game-ms gap → wall-ms to sleep (the clock runs `timeScale`× faster than wall-time).
    return Math.max(0, (soonest - this.clock()) / this.timeScale);
  }

  /** A full per-player resync snapshot (fog applied), e.g. for a deduped retry.
   *  Resets that player's delta baseline. */
  private stateMessageFor(playerId: PlayerId, view = this.viewFor(playerId)): ServerMessage {
    this.lastVisible.set(playerId, view.base);
    return {
      type: 'state',
      matchId: this.id,
      seq: this.wireSeqOf(playerId),
      serverTime: this.clock(),
      state: view.base,
      signatures: view.signatures,
      remembered: view.remembered,
      ...this.hashField(view.base),
      ...this.lobbyField(), ...this.personalRuling(playerId),
    };
  }

  /** A full snapshot to `peer` AND every other socket of `playerId`. The delta baseline is
   *  per player, so resetting it for one socket must bring the rest to the same point. */
  private resyncPlayer(playerId: PlayerId, peer: RoomPeer): void {
    const message = this.stateMessageFor(playerId);
    const targets = new Set(this.peers.get(playerId) ?? []);
    targets.add(peer);
    for (const target of targets) this.send(target, message);
  }

  /** Advance `this.stateValue` to `now`, committing the catch-up in place. Thin wrapper
   *  over the pure `computeAdvance` — used by the sync `submitAction` and `tick`. */
  private advance(now: number): { ok: true; events: DomainEvent[] } | { ok: false; code: string } {
    const r = this.computeAdvance(this.stateValue, now);
    if (!r.ok) return { ok: false, code: r.code };
    this.economyActivity = captureMetaEconomyActivity(
      this.economyActivity,
      r.events,
      this.stateValue,
    );
    this.matchRewardProgress = foldMatchRewardProgress(this.matchRewardProgress, this.stateValue, r.state,
      r.events, this.careerHumans, this.data);
    this.career = foldCareerEvents(this.career, r.events, this.stateValue, this.careerHumans);
    this.stateValue = r.state;
    this.provinceIntel.commit(r.state, this.data, r.events);
    if (r.state.match.status === 'ended') this.endedAtValue ??= this.now();
    // RPL-2: actual boundaries, or the request horizon for a same-instant finish.
    // A no-op advance is not a boundary; a terminal event still needs replaying.
    for (const step of r.steps) this.record?.(step);
    return { ok: true, events: r.events };
  }

  /** Linear mapping for the CURRENT running-clock segment. The previous mapping
   * stays in state until catch-up reaches this segment's game-time boundary. */
  private liveCoalitionClock(): CoalitionClock {
    if (!this.clockAnchored) return { wallTime: 0, gameTime: 0, timeScale: 1 };
    return {
      wallTime: this.lobbyRunningSince ?? this.now(),
      gameTime: this.lobbyAccrued,
      timeScale: this.timeScale,
    };
  }

  private coalitionClockChanged(state: GameState, clock = this.liveCoalitionClock()): boolean {
    return (
      !!state.coalitionClock &&
      (state.coalitionClock.timeScale !== clock.timeScale ||
        Math.abs(this.projection.coalitionWallNow(state, clock.gameTime) - clock.wallTime) > 0.001)
    );
  }

  /** Derive the remaining boundaries from the committed/prospective mapping,
   * never by consuming a mutable cursor before the durable write succeeds. */
  private pendingCoalitionClocks(state: GameState): CoalitionClock[] {
    if (!state.coalitionClock || state.match.status === 'ended') return [];
    const segments: CoalitionClock[] = [];
    for (const clock of [...this.coalitionTransitions, this.liveCoalitionClock()]) {
      const previous = segments.at(-1);
      // Equivalent consecutive mappings need only their first boundary.
      if (
        previous &&
        previous.timeScale === clock.timeScale &&
        Math.abs(
          previous.wallTime +
            (clock.gameTime - previous.gameTime) / previous.timeScale -
            clock.wallTime,
        ) <= 0.001
      )
        continue;
      segments.push({ ...clock });
    }
    // A same-rate restart can move the anchor forward without changing time.
    // Such a first segment does not require catching up to its anchor to apply it.
    while (segments[0] && !this.coalitionClockChanged(state, segments[0])) segments.shift();
    let applied = -1;
    for (let index = 0; index < segments.length; index++) {
      const clock = segments[index]!;
      if (clock.gameTime <= state.time && !this.coalitionClockChanged(state, clock))
        applied = index;
    }
    return segments.slice(applied + 1);
  }

  private rebaseCoalitionClock(
    state: GameState,
    clock: CoalitionClock,
  ):
    | { ok: true; state: GameState; events: DomainEvent[]; step: ReplayStep }
    | { ok: false; code: string } {
    // Re-anchor at the reached instant, so the action never silently advances time.
    const mapping: CoalitionClock = {
      wallTime: clock.wallTime + (state.time - clock.gameTime) / clock.timeScale,
      gameTime: state.time,
      timeScale: clock.timeScale,
    };
    const action: Action = {
      id: `coalition-clock:${mapping.wallTime}:${mapping.gameTime}:${mapping.timeScale}`,
      type: 'coalition.clock.rebase',
      playerId: Object.keys(state.players).sort()[0] ?? '__system',
      issuedAt: state.time,
      payload: mapping,
    };
    const result = this.reduceAction(state, action, state.time);
    if (!result.ok) return result;
    return {
      ok: true,
      state: result.state,
      events: result.events,
      step: { at: state.time, action },
    };
  }

  /** Preserve the old clock's offline segment, then record the mapping change and
   * re-project future coalition events. Pure plans carry their replay steps until
   * the durable caller has acknowledged the resulting snapshot. */
  private computeAdvance(
    from: GameState,
    now: number,
  ):
    | { ok: true; state: GameState; events: DomainEvent[]; steps: ReplayStep[] }
    | { ok: false; code: string } {
    const steps: ReplayStep[] = [];
    const events: DomainEvent[] = [];
    let state = from;
    // If an event at the starting instant ends the match, preserve its request
    // horizon: runUntil skips an advance whose target already equals state.time.
    // No further world steps follow this terminal boundary.
    for (const clock of this.pendingCoalitionClocks(state)) {
      const boundary = Math.max(state.time, Math.min(now, clock.gameTime));
      const old = this.computeAdvanceRaw(state, boundary);
      if (!old.ok) return old;
      if (
        old.state.time > state.time ||
        (old.events.length > 0 && old.state.match.status === 'ended')
      )
        steps.push({ at: old.state.time > state.time ? old.state.time : boundary });
      state = old.state;
      events.push(...old.events);
      // A bounded catch-up can stop before the boundary. Keep the old mapping
      // intact and resume that same segment on the next tick.
      if (state.time < boundary || state.match.status === 'ended')
        return { ok: true, state, events, steps };
      const rebased = this.rebaseCoalitionClock(state, clock);
      if (!rebased.ok) return rebased;
      state = rebased.state;
      events.push(...rebased.events);
      steps.push(rebased.step);
    }
    const current = this.computeAdvanceRaw(state, now);
    if (!current.ok) return current;
    if (
      current.state.time > state.time ||
      (current.events.length > 0 && current.state.match.status === 'ended')
    )
      steps.push({ at: current.state.time > state.time ? current.state.time : now });
    return { ok: true, state: current.state, events: [...events, ...current.events], steps };
  }

  /**
   * Pure world catch-up from `from` to `now` — returns the advanced state WITHOUT
   * mutating `this.stateValue`, so the committed path can compute the advance, persist
   * it, and only THEN expose it (a mid-persist read / new-peer welcome must not see a
   * not-yet-durable world). The kernel bounds each `advanceTo` and returns a `partial`
   * advance rather than discarding it; chain a bounded number of chunks so an
   * enormous-but-legit backlog finishes without hanging the event loop, and a
   * same-instant runaway (clock stops progressing) is surfaced instead of looping.
   */
  private computeAdvanceRaw(
    from: GameState,
    now: number,
  ): { ok: true; state: GameState; events: DomainEvent[] } | { ok: false; code: string } {
    if (now <= from.time) return { ok: true, state: from, events: [] };
    let state = from;
    const events: DomainEvent[] = [];
    for (let chunk = 0; chunk < MAX_CATCHUP_CHUNKS; chunk++) {
      const before = state.time;
      const result = this.kernel.advanceTo(state, this.context(now));
      if (!result.ok) return { ok: false, code: result.code };
      if (result.failures.length > 0) {
        // Dead-lettered events must not vanish silently — surface them to the host's
        // observation stream (JSONL log / metrics), the "details belong in server
        // logs" half of invariant #4.
        this.observe?.({ kind: 'dead_letter', failures: result.failures });
      }
      state = result.state;
      events.push(...result.events);
      if (!result.partial) return { ok: true, state, events }; // reached `now`
      if (state.time <= before) {
        // Clock did not move despite work being done → a same-instant runaway. Stop.
        this.observe?.({
          kind: 'advance_overflow',
          reachedTime: state.time,
          targetTime: now,
          reason: 'stalled',
        });
        return { ok: true, state, events };
      }
    }
    // Made forward progress but ran out of chunks — a genuinely huge backlog. Yield.
    this.observe?.({
      kind: 'advance_overflow',
      reachedTime: state.time,
      targetTime: now,
      reason: 'throttled',
    });
    return { ok: true, state, events };
  }

  private context(now: number): Context {
    return { now, data: this.data, config: this.config };
  }

  private recordReceipt(
    action: Action,
    playerId: PlayerId,
    ok: boolean,
    code?: string,
  ): ActionReceipt {
    this.seq += 1;
    const receipt =
      code === undefined
        ? { actionId: action.id, playerId, seq: this.seq, ok }
        : { actionId: action.id, playerId, seq: this.seq, ok, code };
    // Sync path: not inside a `committing` window, so emitting the observation now is safe
    // (a driver reschedule sees the committed clock). The committed path retains + observes
    // separately so it can defer the observation past its `committing` window.
    this.retainReceipt(receipt);
    this.observeAction(receipt, action.type);
    return receipt;
  }

  /** Retain a receipt in the in-memory idempotency map (FIFO-capped). No side effects
   *  beyond the map, so the committed path can retain during its `committing` window and
   *  emit the observation only after it clears. */
  private retainReceipt(receipt: ActionReceipt): void {
    this.receipts.set(receipt.actionId, receipt);
    // Bound memory (F-04): idempotency is needed for the retry window (minutes), not
    // forever — evict the oldest receipts past the cap (Map preserves insertion order).
    while (this.receipts.size > this.maxReceipts) {
      const oldest = this.receipts.keys().next().value;
      if (oldest === undefined) break;
      this.receipts.delete(oldest);
    }
  }

  /** Emit the `action` observation (metrics + the driver re-arm). MUST be called with
   *  `committing` false: a driver's `reschedule` reads `msUntilNextEvent`, which reports
   *  null while committing — so emitting mid-commit would leave the driver un-armed and
   *  the 24/7 world stalled for connected players until their next action. */
  private observeAction(receipt: ActionReceipt, actionType: string, durable = false): void {
    this.observe?.({
      kind: 'action',
      actionId: receipt.actionId,
      playerId: receipt.playerId,
      type: actionType,
      ok: receipt.ok,
      seq: receipt.seq,
      ...(receipt.code ? { code: receipt.code } : {}),
      ...(durable ? { durable: true } : {}),
    });
  }

  /** Builds a durable snapshot of a specific `(state, seq)` — used by the committed
   *  path to persist a prospective result BEFORE committing it. */
  private snapshot(
    state: GameState,
    seq: number,
    events: readonly DomainEvent[] = [],
    order?: OwnOrder,
  ): MatchSnapshot {
    const clock = this.captureClock(state);
    return {
      matchId: this.id,
      dataVersion: state.version.data,
      ...(this.ruleset ? { ruleset: this.ruleset } : {}),
      seq,
      status: state.match.status === 'ended' ? 'ended' : 'ongoing',
      createdAt: this.createdAt,
      ...(state.match.status === 'ended' ? { endedAt: this.endedAtValue ?? this.now() } : {}),
      state,
      ...(this.careerTracking
        ? { career: foldCareerEvents(this.career, events, this.stateValue, this.careerHumans) }
        : {}),
      sessionFactions: this.sessionFactionsSnapshot,
      sessionProvinceOwners: this.provinceIntel.at(state, this.data, events),
      matchRewardProgress: foldMatchRewardProgress(this.matchRewardProgress, this.stateValue, state,
        events, this.careerHumans, this.data, order),
      economyActivity: captureMetaEconomyActivity(
        this.economyActivity,
        events,
        this.stateValue,
        order,
      ),
      ...(clock
        ? { clock: { ...clock, running: clock.running && state.match.status !== 'ended' } }
        : {}),
    };
  }

  /** Append a task to the actor mailbox — it runs after any in-flight one, so their
   *  critical sections (incl. awaits) never interleave. The stored link must NEVER be a
   *  rejected promise: `.then` on a rejected upstream skips its callback, which would
   *  silently stop EVERY future task on this room. Tasks own their error handling; this
   *  is the backstop. */
  private enqueue(task: () => void | Promise<void>, onFull: () => void): Promise<void> {
    // Bound admission BEFORE retaining an envelope or waiting for PostgreSQL. The
    // per-player rate check runs inside this mailbox and cannot bound a stalled tail.
    // Refusal reserves no sequence and writes no receipt: retry after backoff is safe.
    if (this.pendingCommits >= MAX_PENDING_COMMITS) {
      onFull();
      return Promise.resolve();
    }
    this.pendingCommits += 1;
    const run = this.mailbox.then(task).finally(() => {
      this.pendingCommits -= 1;
    });
    this.mailbox = run.catch(() => undefined);
    return run;
  }

  /**
   * Strict commit-before-broadcast action path (options.persist). Serialized per room
   * via the actor mailbox, so the async persist await can never let a second action (or
   * a lobby start) race the reducer. The tail (advance → apply → persist → commit →
   * broadcast) runs with `committing` set so a concurrent `tick()` skips. An unexpected
   * throw is contained (transient reject) and never wedges the mailbox.
   */
  private submitActionCommitted(
    playerId: PlayerId,
    action: Action,
    peer?: RoomPeer,
  ): Promise<void> {
    return this.enqueue(
      () =>
        this.doCommittedSubmit(playerId, action, peer).catch(() => {
          // Last-resort: report and swallow. The `send` itself must not throw (a dead
          // socket would otherwise reject the task), so guard it too.
          try {
            if (peer) this.sendReject(peer, playerId, action.id, 'E_INTERNAL');
          } catch {
            /* peer gone */
          }
        }),
      () => {
        if (peer) this.sendReject(peer, playerId, action.id, 'E_RATE_LIMIT');
      },
    );
  }

  private async doCommittedSubmit(
    playerId: PlayerId,
    action: Action,
    peer?: RoomPeer,
  ): Promise<void> {
    if (peer && !this.peers.get(playerId)?.has(peer)) return;
    if (this.frontGate(playerId, action.id, peer).kind !== 'pass') return;
    const isCurrent = () => !peer || this.peers.get(playerId)?.has(peer) === true;
    await this.maybeSyncArsenal(playerId, action, isCurrent);
    if (!isCurrent()) return;
    await this.commitApply(playerId, action, peer);
  }

  /** LARS-1 — refresh ownership and selected module values before every
   *  `unit.build` or `hero.install`. A no-op unless
   *  every precondition holds: `arsenalStore` configured, the seat's `accountId`
   *  known (from `addPeer`), a snapshot present on the player (no snapshot = already
   *  unrestricted — nothing to refresh). A changed snapshot submits an internal
   *  `arsenal.sync` (own id namespace, own
   *  `commitApply` — a REAL, persisted, broadcast, hash-consistent action, never a
   *  silent state patch) BEFORE the caller's `commitApply` for the original action,
   *  so the unchanged ARS-3 check in `construction.ts` sees current ownership. */
  private async maybeSyncArsenal(
    playerId: PlayerId,
    action: Action,
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!this.arsenalStore || this.preparationRemainingMs > 0 || !['unit.build', 'hero.install'].includes(action.type)) return;
    const accountId = this.playerAccountId.get(playerId);
    if (!accountId) return;
    const player = this.stateValue.players[playerId];
    if (!player?.arsenal) return;
    const fresh = arsenalSnapshotOf(await this.arsenalStore.listOf(accountId));
    if (!isCurrent() || this.playerAccountId.get(playerId) !== accountId) return;
    if (sameArsenal(player.arsenal, fresh)) return; // no persisted sync needed
    const synced = await this.commitApply(
      playerId,
      {
        id: `srv:arsenal-sync:${playerId}:${this.seq}`,
        type: 'arsenal.sync',
        playerId,
        payload: fresh,
        issuedAt: this.clock(),
      },
      undefined,
    );
    // A failed refresh must not turn a temporary persistence outage into a
    // durable E_NOT_OWNED verdict for the original build.
    if (!synced.ok) throw new Error('E_UNAVAILABLE');
  }

  /**
   * The durable commit-before-broadcast CORE (advance → apply → persist → commit →
   * broadcast), AFTER the front gates (dedup, rate-limit — and, on the gated path, the
   * ActionGate's authorize/sequence). Runs with `committing` set so a concurrent `tick()`
   * skips. Returns the durable verdict so the gated path can record it in the ActionGate;
   * a `durable:false` verdict is a transient failure (persist down) that must NOT be
   * cached (the action stays retriable). Shared by the bare committed path and the gated
   * committed path.
   */
  private async commitApply(
    playerId: PlayerId,
    action: Action,
    peer?: RoomPeer,
  ): Promise<CommitVerdict> {
    this.committing = true;
    const startedAt = this.observe ? performance.now() : 0;
    // Deferred to the `finally` (after `committing` clears): emitting the `action`
    // observation re-arms the clock driver, which reads `msUntilNextEvent` — null while
    // committing. Emitting mid-commit would leave the driver un-armed and stall the 24/7
    // world for connected players until their next action.
    let observeCommitted: (() => void) | undefined;
    try {
      // Authorization — a durable failure receipt (no state change).
      if (action.playerId !== playerId || !this.hasPlayer(playerId)) {
        const receipt = await this.commitReject(playerId, action, 'E_FORBIDDEN', peer);
        if (!receipt) return TRANSIENT_VERDICT;
        observeCommitted = () => this.observeAction(receipt, action.type, true); // durable: persist already wrote the receipt
        return { ok: false, code: 'E_FORBIDDEN', durable: true };
      }

      // Тот же план, что и на sync-пути (NETA2-8) — считается ЧИСТО, без касания
      // `this.stateValue`: внешнее чтение во время ожидания записи (welcome нового пира,
      // обработчик пинга) не должно увидеть ещё не долговечный мир.
      const plan = this.planApply(action, this.clock(), peer !== undefined);
      if (plan.kind === 'advance-failed') {
        const receipt = await this.commitReject(playerId, action, plan.code, peer);
        if (!receipt) return TRANSIENT_VERDICT;
        observeCommitted = () => this.observeAction(receipt, action.type, true); // durable: persist already wrote the receipt
        return { ok: false, code: plan.code, durable: true };
      }

      // ЕДИНСТВЕННОЕ отличие durable-пути от sync: запись ждётся ДО коммита плана.
      // Провал записи не коммитит ничего — повтор пересчитает план заново (в том числе
      // догон и его события), поэтому терять здесь нечего.
      const ok = plan.kind === 'applied';
      const seq = this.seq + 1;
      const receipt: ActionReceipt = ok
        ? { actionId: action.id, playerId, seq, ok: true }
        : { actionId: action.id, playerId, seq, ok: false, code: plan.code };
      const order = this.ownOrder(plan, action, peer); // one wall reading for both writes
      const snapshot = this.snapshot(plan.state, seq, plan.events, order);
      if (
        !(await this.persistGuarded(
          snapshot,
          receipt,
          action.id,
          peer,
        ))
      ) {
        return TRANSIENT_VERDICT;
      }
      this.seq = seq;
      this.retainReceipt(receipt);
      observeCommitted = () => this.observeAction(receipt, action.type, true); // durable: persist already wrote the receipt
      this.commitPlan(plan, action, receipt, peer, order, snapshot.endedAt);
      return ok ? { ok: true } : { ok: false, code: plan.code, durable: true };
    } finally {
      this.committing = false;
      observeCommitted?.(); // now that committing is false, the driver re-arm sees the real next event
      // M1 submit timing for the durable path: advance→apply→persist→commit→broadcast —
      // the client-felt submit latency INCLUDING the durable write. Emitted after
      // `committing` clears, same as the action observation above.
      this.observe?.({
        kind: 'timing',
        op: 'submit',
        ms: performance.now() - startedAt,
        seq: this.seq,
        actionType: action.type,
      });
    }
  }

  /** Persist a failure receipt (state unchanged) before acking the rejection, so a
   *  retry after a restart stays deduped. A failed write ⇒ transient reject, no commit.
   *  Returns the committed receipt (for the caller's deferred observation) or null on a
   *  transient failure. Retains the receipt but does NOT observe — the caller emits the
   *  observation after its `committing` window (see commitApply). */
  private async commitReject(
    playerId: PlayerId,
    action: Action,
    code: string,
    peer?: RoomPeer,
  ): Promise<ActionReceipt | null> {
    const seq = this.seq + 1;
    const receipt: ActionReceipt = { actionId: action.id, playerId, seq, ok: false, code };
    if (
      !(await this.persistGuarded(this.snapshot(this.stateValue, seq), receipt, action.id, peer))
    ) {
      return null;
    }
    this.seq = seq;
    this.retainReceipt(receipt);
    if (peer) this.sendRejection(peer, receipt);
    return receipt;
  }

  /** Awaits the durable write. On reject/throw: commit nothing, send a TRANSIENT reject
   *  (no receipt) so the client's retry lands once the store recovers. Returns success. */
  private async persistGuarded(
    snapshot: MatchSnapshot,
    receipt: StoredReceipt,
    actionId: string,
    peer?: RoomPeer,
  ): Promise<boolean> {
    try {
      await this.persist!(snapshot, receipt);
      return true;
    } catch {
      if (peer) this.sendReject(peer, receipt.playerId, actionId, 'E_UNAVAILABLE');
      return false;
    }
  }

  /** Send a rejection that records NO room receipt. Whether the action is retriable is
   *  per-code and the client's call: transient (E_RATE_LIMIT / E_UNAVAILABLE / E_INTERNAL)
   *  vs. permanent (E_FORBIDDEN / E_BAD_PAYLOAD / a sequence code). Used by both the bare
   *  committed path and the action-layer gate front door. */
  private sendReject(peer: RoomPeer, playerId: PlayerId, actionId: string, code: string): void {
    const seq = this.wireSeqOf(playerId);
    this.send(peer, { type: 'rejection', matchId: this.id, seq, actionId, code });
  }

  /** `playerId`'s current wire `seq` (see `wireSeq`): what a snapshot or a rejection
   *  carries — the count of deltas sent to that player so far. */
  private wireSeqOf(playerId: PlayerId): number {
    return this.wireSeq.get(playerId) ?? 0;
  }

  /** The next wire `seq` for a delta to `playerId`. */
  private nextWireSeq(playerId: PlayerId): number {
    const next = (this.wireSeq.get(playerId) ?? 0) + 1;
    this.wireSeq.set(playerId, next);
    return next;
  }

  /**
   * `cause` marks a broadcast caused by one player's action: `without` is the world the
   * same catch-up produces WITHOUT that action. Any other player whose view the action
   * does not change, and who sees none of the batch's events besides the clock span, gets
   * nothing now — otherwise a bare delta at that instant would time and count orders they
   * cannot see. Their baseline stays put; the next broadcast (the heartbeat at the latest)
   * carries the catch-up.
   */
  private broadcastState(
    events: DomainEvent[],
    cause?: { actor: PlayerId; without: GameState },
  ): void {
    // M1 events observation: surface the raw (pre-fog) domain events of this committed
    // change to the metrics stream — battles/captures/arrivals are countable even with
    // no peer connected (the 24/7 world fights alone). Clock spans are pure noise here.
    if (this.observe && events.length > 0) {
      const observable = events.filter((e) => e.type !== 'time.advanced');
      if (observable.length > 0) {
        this.observe({ kind: 'events', seq: this.seq, events: observable });
      }
    }
    // Fog of war is a server boundary: each player gets a delta against THEIR own
    // last visible view, so hidden worlds/fleets are physically never sent. Only
    // what changed in that player's view goes out (an idle world ⇒ tiny payload).
    const now = this.clock();
    const wall = this.now();
    const lobby = this.lobbyField();
    const startedAt = this.observe ? performance.now() : 0;
    // Бои, которые начались и кончились в этом же пакете: в состоянии их нет ни кадром
    // раньше, ни сейчас, и аудиторию им дают только их же события (замечание Codex на
    // #1408 — первый залп скрытого перехвата добивал флот, и стороны не узнавали о бое).
    const flash = this.projection.flashBattles(events, this.stateValue);
    const finalLosses = terminalCasualties(events);
    const deltaBytes: Record<PlayerId, number> = {};
    for (const [playerId, playerPeers] of this.peers) {
      // Broadcast is BEST-EFFORT and per-player isolated: computing one player's fogged
      // view (viewFor/diffState/identifiedNodes) must never abort delivery to the others,
      // and must never escape into the action path — a delivery slip can't undo an
      // already-committed, already-persisted action (the client resyncs on reconnect). The
      // durable commit is the source of truth; this is just how we tell peers about it.
      try {
        const view = this.viewFor(playerId);
        const baseline = this.lastVisible.get(playerId) ?? view.base;
        const identify = view.identified;
        // Бои, которые игрок видит сейчас или видел кадром раньше: `battle.resolved`
        // приходит, когда боя в состоянии уже нет.
        const battles = new Set([
          ...Object.keys(baseline.battles),
          ...Object.keys(view.base.battles),
        ]);
        for (const [id, owners] of flash)
          if (this.projection.inVisionBloc(this.stateValue, playerId, owners)) battles.add(id);
        const visibleEvents = events
          .filter((e) => eventVisibleTo(e, playerId, identify, battles, this.stateValue.fleets))
          .map(e => redactEvent(e, identify, playerId, finalLosses.has(e) ? baseline.fleets : undefined));
        if (
          cause &&
          playerId !== cause.actor &&
          visibleEvents.every((e) => e.type === 'time.advanced') &&
          this.actionUnseenBy(playerId, view, cause.without)
        ) {
          continue;
        }
        const delta = diffState(baseline, view.base);
        const message: ServerMessage = {
          type: 'delta',
          matchId: this.id,
          seq: this.nextWireSeq(playerId),
          serverTime: now,
          delta,
          events: visibleEvents,
          signatures: view.signatures,
          remembered: view.remembered,
          ...(this.hashDue(playerId, wall) ? this.hashField(view.base) : {}),
          ...lobby, ...this.personalRuling(playerId),
        };
        this.lastVisible.set(playerId, view.base);
        if (this.observe) deltaBytes[playerId] = JSON.stringify(delta).length;
        for (const peer of playerPeers) this.send(peer, message);
      } catch {
        /* skip this player's delta this round; a reconnect gets a fresh welcome */
      }
    }
    // M1 broadcast observation: fan-out cost + per-player delta size (fog efficiency).
    // Only when someone actually received a delta — an empty room has nothing to report.
    if (this.observe && this.peers.size > 0) {
      this.observe({
        kind: 'broadcast',
        seq: this.seq,
        ms: performance.now() - startedAt,
        deltaBytes,
      });
    }
  }

  /** True when `playerId`'s view of the committed world equals their view of `without`
   *  (the same catch-up minus the action) — the action changed nothing they can see. */
  private actionUnseenBy(
    playerId: PlayerId,
    view: { base: GameState; signatures: SignatureContact[]; remembered: string[] },
    without: GameState,
  ): boolean {
    if (without === this.stateValue) return true;
    const other = this.viewFor(playerId, without);
    return (
      isEmptyDelta(diffState(other.base, view.base)) &&
      JSON.stringify(other.signatures) === JSON.stringify(view.signatures) &&
      JSON.stringify(other.remembered) === JSON.stringify(view.remembered)
    );
  }

  private sendRejection(peer: RoomPeer, receipt: ActionReceipt): void {
    const message: ServerRejectionMessage = {
      type: 'rejection',
      matchId: this.id,
      // The receipt's room-wide `seq` counts everyone's actions — the wire carries the
      // recipient's own sequence instead.
      seq: this.wireSeqOf(receipt.playerId),
      actionId: receipt.actionId,
      code: receipt.code ?? 'E_INTERNAL',
    };
    this.send(peer, message);
  }

  reportEvidence(...args: Parameters<RoomSocial['reportEvidence']>) { return this.social.reportEvidence(...args); }
  sendServerChat(from: PlayerId, to: PlayerId, rawText: string): boolean | Promise<boolean> {
    return this.social.sendServerChat(from, to, rawText);
  }

  // --- ally pings and session chat live in `roomSocial.ts`; the alliance test stays here ---
  /** Same player, the same static team, or a LIVE in-state alliance (the diplomacy
   *  relation this predicate was always meant to read). Evaluated at delivery time,
   *  so ally-only traffic (pings, coalition chat) follows the current stance map:
   *  a new ally starts seeing it, an ex-ally stops. */
  private areAllied(a: PlayerId, b: PlayerId): boolean {
    if (a === b) return true;
    const ta = this.teams[a];
    if (ta !== undefined && ta === this.teams[b]) return true;
    return this.projection.getStance(this.stateValue, a, b) === 'alliance';
  }

  private send(peer: RoomPeer, message: ServerMessage): void {
    if (message.type === 'rejection' || message.type === 'error') {
      const event = roomRejectionEvent(message.code);
      if (event) this.securityAudit?.record(event, message.code, this.id, this.securityAudit.context(peer));
    }
    if (!canSend(peer)) return;
    // Backpressure: a peer whose buffer is backing up isn't draining — keep queuing
    // and the server's memory grows without bound (a fast sender flooding a slow
    // receiver). Drop it; the client auto-reconnects and gets a fresh `welcome` (a
    // full resync), so it can't desync from the delta we skip here.
    // The cap comes on top of the last full snapshot: right after a join the welcome still
    // counts as unsent (just over 1 MiB on the 1675-province map; with socket compression it
    // waits in ws's queue uncompressed while zlib runs), and the chat back-log sent next
    // would otherwise drop every player joining there.
    const cap = MAX_BUFFERED_BYTES + (this.snapshotBytes.get(peer) ?? 0);
    if (peer.bufferedAmount !== undefined && peer.bufferedAmount > cap) {
      peer.close?.(1013, 'backpressure');
      return;
    }
    // A socket that went OPEN→CLOSING after `canSend` (TOCTOU) throws synchronously from
    // `ws.send`. Never let a dead peer throw into room logic — it would abort a broadcast
    // loop or, on the committed path, escape into the commit queue. Drop the peer instead.
    try {
      const data = serializeServerMessage(message);
      if (message.type === 'welcome' || message.type === 'state') {
        this.snapshotBytes.set(peer, Buffer.byteLength(data));
      }
      // The seat ticket is the one secret this socket carries, so the welcome holding it
      // goes out uncompressed: a compressed message's length must never depend on how well
      // the rest of it matches a secret (the CRIME family). A seat gets its ticket once,
      // so this costs one uncompressed welcome per seat.
      if (message.type === 'welcome' && message.seatTicket !== undefined) {
        peer.send(data, { compress: false });
      } else {
        peer.send(data);
      }
    } catch {
      peer.close?.();
    }
  }
}
