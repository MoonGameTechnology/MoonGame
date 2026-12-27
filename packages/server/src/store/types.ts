import type { CorpBuildOrder, CorpRecruitment, CorpEmblemId, CorpInfrastructureResult, CorpPublicFacilities, CorpShowcaseResult, NewsAnnouncement } from '@void/protocol';
import type { ArsenalItem, CoalitionClock, GameState, PlayerId } from '@void/shared-core';

/** A durable snapshot of a match — enough to resume it byte-for-byte after a
 *  server restart. `state` is the JSON-serializable `GameState` (the core invariant
 *  that makes JSONB storage trivial); `seq` is the room's action counter, used for
 *  optimistic concurrency (never overwrite a newer snapshot with an older one). */
export interface MatchClock {
  referee?: import('@void/protocol').RefereeEvent[];
  /** Server-only wall time of last disconnect, tied to this seat tenure. */
  seatAbsences?: Record<string, { since: number; claimedAt: number }>;
  wallTime: number;
  gameTime: number;
  timeScale: number;
  running: boolean;
  /** Real Unix milliseconds when a prepared match begins advancing. */
  startsAt?: number;
  /** Unapplied rate boundaries, oldest first. A snapshot may precede the first
   * catch-up after a restart; retain every segment needed by real-time deadlines. */
  coalitionTransitions?: CoalitionClock[];
}

/** Server-only observation captured with the first confirmed-seat snapshot. */
export interface EconomyObservation {
  known: string[];
  buildings: string[];
  evacuated: number;
  rescued: number;
  battles: number;
}

export interface MatchSnapshot {
  /** Immutable lobby metadata, outside the simulation and public world projection. */
  name?: string;
  creatorAccountId?: string;
  allowPress?: true;
  rosterBots?: true;
  /** Authenticated engine/data/config pin, independent of mutable host software. */
  ruleset?: import('../rulesets/types').MatchRulesetBinding;
  matchRewardProgress?: import('../matchRewardProgress').MatchRewardProgress;
  career?: import('../playerCareer').CareerLedger;
  matchId: string;
  dataVersion: string;
  seq: number;
  status: 'ongoing' | 'ended';
  state: GameState;
  /** Real UTC milliseconds, outside the deterministic world clock. */
  createdAt?: number;
  /** First committed finish, immutable across saves and server restarts. */
  endedAt?: number;
  /** Absent on legacy snapshots and rooms using absolute wall time. */
  clock?: MatchClock;
  /** Immutable first observation per [playerId, claimedAt], outside GameState. */
  economyObservations?: Record<string, EconomyObservation>;
  /** Viewer/subject seat tenures to the faction learned by that viewer. Outside replay state. */
  sessionFactions?: Record<string, string>;
  /** Seat-scoped border sightings and witnessed losses missing from pinned simulation memory. */
  sessionProvinceOwners?: Record<string, Record<string, { owner: string | null; at: number }>>;
  /** Bounded verified activity IDs per [playerId, claimedAt, role], outside GameState. */
  economyActivity?: Record<string, string[]>;
}

/** Persistence for match state. Adapters: in-memory (dev/test) and Postgres (prod).
 *  All methods are async so the same interface fits a real database. */
export interface MatchStore {
  /** Required before creating a new signing key for durable storage. */
  hasPinnedMatches?(): Promise<boolean>;
  /** Enforce archive status, real-time retention and byte budget before loading JSON. */
  loadArchive?(matchId: string, since: number, maxBytes: number): Promise<MatchSnapshot | null>;
  /** Lightweight catalog metadata, without retaining/cloning full worlds. */
  archiveMetadata?(ids: readonly string[], since: number): Promise<import('../matchArchiveMetadata').ArchiveSummaryMetadata[]>;
  /** Durable reward delivery scans committed matches in bounded, stable pages. */
  economyMatchIds?(after?: string, limit?: number): Promise<string[]>;
  load(matchId: string): Promise<MatchSnapshot | null>;
  /** Upsert the snapshot. Optimistic by `seq`: a save with an older `seq` than the
   *  stored one is a no-op, so a late write can't clobber fresher state.
   *  "if-absent" publishes a starting world once, including across competing hosts. */
  save(snapshot: MatchSnapshot, mode?: 'if-absent'): Promise<void>;
  /** Atomically commit a command's state and receipt. Both adapters must belong to
   * the same backend; unsupported custom stores fail closed at the host boundary. */
  saveWithReceipt?(
    snapshot: MatchSnapshot,
    receipt: StoredReceipt,
    receipts: ReceiptStore,
  ): Promise<void>;
  /** Ids of every match still `ongoing` (not ended). Cheap — reads the normalized
   *  `status` column (never the JSONB blob), so the match factory and the open-matches
   *  feed can enumerate joinable matches without loading each snapshot. Restart-safe:
   *  it reflects what is durably in the store, not just the rooms live in memory. */
  ongoingMatchIds(creatorAccountId?: string): Promise<string[]>;
  pressMatchListings?(id?: string): Promise<Array<{ matchId: string; name?: string }>>;
  ongoingMatchListings?(): Promise<Array<{ matchId: string; name?: string }>>;
  /** Finished snapshots still within a real-time archive window. */
  endedMatchIds?(since: number): Promise<string[]>;
  /** Cheap reachability check for the `/ready` probe (SV-0.1): true if the backing
   *  store is reachable (a `SELECT 1` for Postgres). Absent ⇒ assumed reachable
   *  (in-memory has no dependency to be down). */
  ping?(): Promise<boolean>;
  close?(): Promise<void>;
}

export interface SeatAssignment {
  playerId: PlayerId;
  /** True if this nick was just assigned the seat (first join), false on return. */
  isNew: boolean;
}

/** Identity for the lightweight nick-login: maps a (room, nick) to a fixed side, so
 *  a returning player resumes their own seat. The full account model (email/JWT) is
 *  in docs/persistence-accounts-roadmap.md; this is the prototype-grade first step. */
export interface AccountStore {
  /** Personal archive is durable seat metadata, shared across sessions/hosts. */
  archivedMatches(nick: string, rooms: readonly string[]): Promise<string[]>;
  /** Return false if the participant's seat disappeared before the write. */
  setMatchArchived(room: string, nick: string, archived: boolean): Promise<boolean>;
  /** Resolve a nick to a seat in a room: the SAME seat on return, a free seat from
   *  `seats` on first join (or the `preferred` slot if given and free), or null when
   *  every seat is taken by another nick. */
  resolveSeat(
    room: string,
    nick: string,
    seats: readonly PlayerId[],
    preferred?: PlayerId,
  ): Promise<SeatAssignment | null>;
  /** Read-only: the seat this nick already holds in a room, or null if it holds none.
   *  Unlike `resolveSeat` this never assigns — it answers "is this nick a participant
   *  of this match?" for the match-browser read-model and archive authorization. */
  seatOf(room: string, nick: string): Promise<PlayerId | null>;
  /** Seat lock (REL-5): bind `ticketHash` to (room, nick) — but only if no hash is
   *  bound yet — and return the hash that is durably bound AFTER the call (ours when
   *  we won, the pre-existing one when we lost a concurrent bind). Returns null when
   *  the nick holds no seat in the room (nothing to lock — fail-secure: refuse).
   *  Only the HASH ever reaches the store; the plaintext ticket lives on the client. */
  bindSeatTicket(room: string, nick: string, ticketHash: string): Promise<string | null>;
  /** The bound ticket hash for (room, nick), or null when none was ever bound
   *  (first join, or a seat claimed before the lock existed). */
  seatTicket(room: string, nick: string): Promise<string | null>;
  /** NETA2-10: clear a bound ticket hash so the seat's next join re-mints fresh —
   *  the recovery path for a lost ticket (site-data wipe / new device). No self-
   *  service network route calls this (nick+ticket is the SOLE identity on the
   *  lock's dev/LAN path — anyone could name any nick, so an unauthenticated
   *  "reset my ticket" endpoint would let an attacker steal any seat, defeating
   *  the lock). It is an operator action instead — see `deploy/README.md`'s seat-
   *  lock recovery runbook. A nick holding no seat, or already unbound, is a
   *  no-op (idempotent; nothing to fail on twice). */
  resetSeatTicket(room: string, nick: string): Promise<void>;
  /** ADM-1: unbind (room, nick) — the seat returns to the pool and its ticket goes
   *  with it, so the next player to take that chair mints a fresh lock. This is the
   *  ADMIN kick's store half; there is deliberately no self-service route to it (a
   *  player must not be able to evict anyone, themselves included — the seat is the
   *  identity, and releasing your own would hand it to the next comer mid-match).
   *  Returns the seat that was freed, or null when the nick held none — so the
   *  caller can tell "kicked" from "already gone" instead of reporting success for
   *  a stale roster. Idempotent: a second call on the same nick returns null. */
  releaseSeat(room: string, nick: string): Promise<PlayerId | null>;
  /** Read-only: how many seats are currently claimed in a room (occupied count), for
   *  the browser's "players X/Y" status line. */
  occupiedSeats(room: string): Promise<number>;
  /** Read-only: every claimed seat in a room as `(playerId, nick)`. Used at match end
   *  to credit each seated commander's account (nick → account via `UserStore`), so
   *  the reward table the core computed reaches durable per-account XP. */
  seatedNicks(room: string): Promise<Array<{ playerId: PlayerId; nick: string }>>;
  close?(): Promise<void>;
}

/** Durable commander progression (EC-*): per-account XP earned by finishing matches.
 *  The core computes the per-player reward table (`match.rewards`, deterministic); this
 *  store is the account-crediting layer the core comment points to — so a commander's
 *  level survives a new device, unlike the prototype's per-callsign localStorage. */
export interface CommanderStore {
  hasCredit(matchId: string): Promise<boolean>;
  /** Credit a finished match's rewards to accounts, EXACTLY ONCE per matchId (a
   *  durable idempotency marker guards a server restart re-observing the same end).
   *  Returns true if this call performed the credit, false if the match was already
   *  credited. The whole (mark + increments) is one atomic operation. */
  creditMatch(
    matchId: string,
    rows: ReadonlyArray<{ accountId: string; xp: number }>,
  ): Promise<boolean>;
  /** Accumulated lifetime XP for an account (0 when it never finished a match). */
  xpOf(accountId: string): Promise<number>;
  /** Leaderboard page (RANK-1): the `limit` accounts with the most lifetime XP,
   *  highest first. Ties break by `accountId` so two calls give the same order —
   *  a board whose equal rows shuffle between refreshes reads as broken. */
  topXp(limit: number): Promise<Array<{ accountId: string; xp: number }>>;
  /** Where ONE account stands among all of them (RANK-1). `rank` is 1-based and
   *  ties SHARE it (rank = how many accounts have strictly more XP, +1), so the
   *  number means «выше меня столько-то», not «я такой-то по счёту в выборке».
   *  `rank` is null when the account has no XP row at all: never finished a match
   *  is «нет места», not «последнее место». `total` counts the ranked accounts. */
  standingOf(accountId: string): Promise<{ rank: number | null; xp: number; total: number }>;
  close?(): Promise<void>;
}

/** A stored account: identity for the login+password authentication (SE-1.x). */
export interface UserRecord {
  /** Assigned to this account ID, independently of premium and organizer rights. */
  press?: true;
  userId: string;
  /** Durable eligibility; absent/false for accounts predating the registration reward. */
  registrationReward?: boolean;
  termsAcceptance?: { revision: string; sha256: string; acceptedAt: string };
  /** The login as the user typed it at registration (display form). Uniqueness is
   *  CASE-INSENSITIVE — `Vasya` and `vasya` are the same account. */
  login: string;
  /** The issuer hydrated a credential reference from the isolated database. */
  vaulted?: true;
  /** Self-describing password hash or opaque game-side reference. */
  passHash: string;
  /** Durable logout-all nonce. Empty on accounts predating revocation. */
  sessionNonce?: string;
  /** Account is disabled while its durable erasure request is being processed. */
  deletionRequestedAt?: string;
  /** Optional recovery email (lower-cased on store, unique when present). Absent on
   *  accounts created before recovery shipped, and on any registration that skipped it —
   *  such an account simply has no self-service password reset. */
  email?: string;
  /** Discord user id (OAuth2 `identify` subject, AC-1.1). Unique when present; absent
   *  on password-only accounts. Login comes from the Discord username at creation. */
  discordId?: string;
  vkId?: string;
}

/** Accounts for login+password auth. Lookup is case-insensitive on `login` (and on
 *  `email` for recovery). */
export interface UserStore {
  /** Atomically disable the account and queue erasure, guarded against password/session races. */
  deletionStatus?(accountId: string, requestId: string): Promise<boolean>;
  requestDeletion?(user: UserRecord, requestId?: string): Promise<string | null>;
  /** Create an account; fail-secure duplicate handling: an existing login (any case)
   *  → `E_LOGIN_TAKEN`, never an overwrite. `email` (optional) enables password recovery;
   *  it is stored lower-cased and rejected as `E_EMAIL_TAKEN` if already in use. */
  createUser(
    login: string,
    passHash: string,
    email?: string,
    receipt?: UserRecord['termsAcceptance'],
    external?: { discordId?: string; vkId?: string; portrait?: number },
  ): Promise<{ ok: true; userId: string } | { ok: false; code: 'E_LOGIN_TAKEN' | 'E_EMAIL_TAKEN' }>;
  findUser(login: string): Promise<UserRecord | null>;
  /** Look up by Discord OAuth subject (AC-1.1). Null when no account carries it — the
   *  callback treats null as "create the account". */
  findByDiscordId(discordId: string): Promise<UserRecord | null>;
  findByVkId(vkId: string): Promise<UserRecord | null>;
  /** Look up by recovery email (case-insensitive). Null when no account carries it — the
   *  recover route treats null and found identically (anti-enumeration). */
  findUserByEmail(email: string): Promise<UserRecord | null>;
  /** Look up by account id — the reset route re-fetches the current hash to re-check a
   *  reset token's password fingerprint (single-use). Null when the account is gone. */
  findById(userId: string): Promise<UserRecord | null>;
  /** Display logins for a batch of account ids (RANK-1) — one round-trip instead of
   *  one per leaderboard row. Ids with no account are simply absent from the result;
   *  the caller decides what an orphan row means (the board drops it). */
  loginsOf(userIds: readonly string[]): Promise<Record<string, string>>;
  /** Set a new password hash (the /auth/reset endpoint). No-op if the account is gone. */
  setPassword(userId: string, passHash: string): Promise<void>;
  /** Atomically revoke every session and join token without changing the password. */
  revokeSessions(userId: string): Promise<void>;
  /** Update against the verified hash and, for authenticated changes, the session nonce. */
  setPasswordIfCurrent(userId: string, expectedHash: string, passHash: string, session?: {
    nonce: UserRecord['sessionNonce'];
  }): Promise<boolean>;
  close?(): Promise<void>;
}

/** Corporation roles — the fixed RBAC set from docs/corporations.md §2. A `recruit`
 *  row IS the pending application: accept promotes it to `member`, decline (or the
 *  player's cancel) removes it. Because membership is unique per account, this also
 *  caps a player at one application at a time. */
export type CorpRole = 'head' | 'officer' | 'member' | 'recruit';

export interface CorpRecord extends CorpPublicFacilities {
  recruitment?: CorpRecruitment;
  corpId: string;
  name: string;
  /** Absent on legacy records; clients derive a stable default from corpId. */
  emblemId?: CorpEmblemId;
  /** AvA influence points (AVA-2) — the corp's inter-match currency: spent on a
   *  challenge, earned by a war victory. Never negative (spend is atomic+guarded). */
  influence: number;
  /** CORP-19: battle rating (Elo). Absent until the corp's first battle: it reads as the
   *  catalog's `ratingStart`. */
  rating?: number;
}

/** One membership row. An account belongs to AT MOST one corporation (recruit rows
 *  included). `login` is denormalized for member lists — logins never change. */
export interface CorpMembership {
  corpId: string;
  accountId: string;
  login: string;
  role: CorpRole;
}

/** A corp as the browse list reports it — `members` counts accepted members only
 *  (recruits are pending applications, not headcount). */
export interface CorpSummary extends CorpRecord {
  members: number;
}

/** An audit-log entry for a sensitive corp action (A01): who did what to whom.
 *  `at` is the service clock in ms — injectable for deterministic tests. Audit rows
 *  outlive the corp (they survive a disband — the record is the point). */
export interface CorpAuditEntry {
  /** Stable delivery id: retries across services append this event at most once. */
  eventId?: string;
  corpId: string;
  at: number;
  /** Acting account id. */
  actor: string;
  action:
    | 'create'
    | 'emblem'
    | 'showcase'
    | 'accept'
    | 'decline'
    | 'kick'
    | 'role'
    | 'transfer'
    | 'leave'
    | 'disband'
    | 'influence'
    | 'ready'
    | 'medal'
    | 'rent'
    | 'rent_return'
    | 'building_start'
    | 'building_complete'
    | 'building_income';
  /** Subject account id, when the action has one. */
  target?: string;
  /** Extra context, e.g. the new role for `role`. */
  detail?: string;
}

/** Persistence for corporations (CORP-0). Deliberately dumb CRUD — the rights matrix
 *  lives in `CorpService`; the store guards only the STRUCTURAL invariants that need
 *  storage-level atomicity: unique corp name (case-insensitive) and one corp per
 *  account. */
/** Default page sizes for the bounded list reads — part of the store CONTRACT
 *  (both adapters import these), so memory and Postgres can't silently diverge. */
export const DEFAULT_AUDIT_LIMIT = 50;
export const DEFAULT_CHALLENGES_LIMIT = 50;
export const DEFAULT_LOCKED_MATCHUPS_LIMIT = 100;
export const DEFAULT_RESULTS_LIMIT = 50;
export const DEFAULT_FEED_LIMIT = 50;
/** CORP-1: most announcements shown at once (the active ones are few; this bounds a mistake). */
export const ACTIVE_ANNOUNCEMENTS_MAX = 50;

/** Compare the observed role and record the transition in the same commit.
 * Withdrawing a pending application does not create an audit event. */
export type CorpMemberChange<A extends CorpAuditEntry['action'] | 'cancel'> = {
  from: CorpRole;
  actor: string;
  at: number;
  action: A;
};

export interface CorpStore {
  prepareBuild(corpId: string, actor: string, now: number, order: CorpBuildOrder): Promise<import('@void/protocol').CorpBuildPreparation>;
  commitBuild(ticketId: string, now: number): Promise<import('@void/protocol').CorpBuildSettlement>;
  /** Public affiliations only. Pending applications are private. */
  affiliationsOf(ids: readonly string[]): Promise<Array<{ accountId: string; corpId: string }>>;
  monumentsOf(corpIds: readonly string[]): Promise<string[]>;
  /** Settle elapsed construction/income, optionally order a level. Membership,
   * debit, queue and audit commit together; only the head may spend influence. A settled
   * headquarters of level 2+ also goes to the public feed in that commit (CORP-1). */
  infrastructure(
    corpId: string,
    actor: string,
    now: number,
    order?: CorpBuildOrder,
  ): Promise<CorpInfrastructureResult>;
  /** Create a corp with `head` as its Глава — atomic, so a duplicate name or an
   *  already-membered founder can't slip in between check and insert. The public feed's
   *  «founded» row (CORP-1) and membership history commit with it, stamped `at` (default: now). */
  createCorp(
    name: string,
    headAccountId: string,
    headLogin: string,
    at?: number,
    emblemId?: CorpEmblemId,
  ): Promise<{ ok: true; corpId: string } | { ok: false; code: 'E_NAME_TAKEN' | 'E_IN_CORP' }>;
  /** Only the current head can publish a recruitment notice. */
  setRecruitment(corpId: string, actor: string, value: CorpRecruitment): Promise<boolean>;
  /** Head authorization, appearance and audit commit atomically. */
  setEmblem(corpId: string, actor: string, emblemId: CorpEmblemId, at: number, ownedStyles?: readonly string[]): Promise<{ ok: true } | { ok: false; code: 'E_FORBIDDEN' }>;
  /** Head-only, with hall capacity and earned medals rechecked under the corp lock. */
  setShowcase(corpId: string, actor: string, medalIds: readonly string[], at: number): Promise<CorpShowcaseResult>;
  /** Current names, falling back to the public founding record of a disbanded rival. */
  battleNames(ids: readonly string[]): Promise<Map<string, string>>;
  getCorp(corpId: string): Promise<CorpRecord | null>;
  /** Every corp with its accepted-member count, ordered by name (case-insensitive). */
  listCorps(): Promise<CorpSummary[]>;
  /** Accepted membership at the authoritative end of a match, excluding applications. */
  rewardCorpAt(accountId: string, at: number): Promise<{ corpId: string; name: string } | null>;
  /** The one membership row for an account (any role, recruit included), or null. */
  membershipOf(accountId: string): Promise<CorpMembership | null>;
  membersOf(corpId: string): Promise<CorpMembership[]>;
  /** Atomic one-corp-per-account claim — the application insert. */
  addMember(
    corpId: string,
    accountId: string,
    login: string,
    role: CorpRole,
  ): Promise<{ ok: true } | { ok: false; code: 'E_IN_CORP' }>;
  setRole(corpId: string, accountId: string, role: CorpRole,
    change?: CorpMemberChange<'accept' | 'role'>): Promise<boolean>;
  removeMember(corpId: string, accountId: string,
    change?: CorpMemberChange<'kick' | 'leave' | 'decline' | 'cancel'>): Promise<boolean>;
  /** Transfer headship atomically: `from` (the head) → officer, `to` → head — never
   *  a window with zero or two heads. */
  swapHead(corpId: string, fromAccountId: string, toAccountId: string): Promise<void>;
  /** Disband: delete the corp and every membership row (audit history stays);
   *  AvA readiness flags of the corp and its players are cleared with it. */
  removeCorp(corpId: string): Promise<void>;
  /** Credit influence (AVA-2). `delta` must be positive — earning only; spending
   *  goes through the guarded `spendInfluence`. */
  addInfluence(corpId: string, delta: number): Promise<void>;
  /** CORP-19: move the battle rating by `delta`, from `start` when the corp has none yet. */
  adjustRating(corpId: string, delta: number, start: number): Promise<void>;
  /** Debit influence atomically (AVA-2): the check and the subtraction are one
   *  storage-level operation, so two racing spends can't overdraw the balance. */
  spendInfluence(
    corpId: string,
    cost: number,
  ): Promise<{ ok: true } | { ok: false; code: 'E_INSUFFICIENT' }>;
  /** AvA readiness (AVA-3): the head's corp-flag puts the corp into the ready pool, ready
   *  for `formats` (CORP-7: players per side, ascending). A corp already in the pool only
   *  changes its formats: `since` stays. */
  setCorpReady(corpId: string, since: number, formats: readonly number[]): Promise<void>;
  clearCorpReady(corpId: string): Promise<void>;
  /** Ready-pool read-model: every corp-flagged corp (name + influence + formats ride along). */
  listReadyCorps(): Promise<Array<CorpSummary & { readySince: number; formats: number[] }>>;
  /** The formats a corp in the ready pool plays (CORP-7); null when it is not in the pool. */
  readyFormatsOf(corpId: string): Promise<number[] | null>;
  /** AvA readiness (AVA-3): a player's standing consent to offline deployment,
   *  bound to their CURRENT corp — leaving/kick/disband clears it. */
  setPlayerReady(accountId: string, corpId: string, since: number): Promise<void>;
  clearPlayerReady(accountId: string): Promise<void>;
  /** The corp's ready players (account ids), sorted for determinism. */
  readyPlayersOf(corpId: string): Promise<string[]>;
  appendAudit(entry: CorpAuditEntry): Promise<void>;
  /** Newest-first audit page. */
  auditOf(corpId: string, limit?: number): Promise<CorpAuditEntry[]>;
  close?(): Promise<void>;
}

/** AvA challenge statuses. AVA-4: `pending` → `accepted` (S2 matchup) / `declined` /
 *  `expired` — the pending→terminal transition happens exactly once (atomic close).
 *  AVA-6 extends the machine past S2: an `accepted` matchup runs its roster window and
 *  transitions exactly once to `locked` (roster frozen — the orchestrator's S4 input)
 *  or `cancelled` (a side came up short — challenge cost refunded). AVA-8 closes the
 *  lifecycle: a `locked` matchup whose war has ended transitions exactly once to
 *  `ended` (S7 archive — the outcome is recorded and influence awarded). */
export type AvaChallengeStatus =
  'pending' | 'accepted' | 'declined' | 'expired' | 'locked' | 'cancelled' | 'ended';

/** One S0→S2 challenge row (AVA-4). An ACCEPTED row IS the S2 matchup contract —
 *  the roster phase (AVA-6) builds on it. */
export interface AvaChallenge {
  id: string;
  challengerCorp: string;
  targetCorp: string;
  /** Players per side (CORP-7): sets the roster cap, the lock minimum and the win reward.
   *  Rows written before the formats read as 2 на 2. */
  format: number;
  /** Influence spent by the challenger — refunded on decline/expiry. */
  cost: number;
  status: AvaChallengeStatus;
  createdAt: number;
  expiresAt: number;
  /** Roster window deadline (AVA-6), stamped when the challenge is ACCEPTED: both
   *  sides gather their roster until this instant, then the sweep locks or cancels.
   *  Absent on rows accepted before AVA-6 — treated as a closed window (fail-secure). */
  pauseEndsAt?: number;
  /** CORP-19: both sides' battle ratings, stamped on accept — the settlement reckons the
   *  win bonus from them. Absent on matchups accepted before it: the current ratings. */
  ratings?: Record<AvaSide, number>;
}

/** Which party of a matchup an account fights for (AVA-6). */
export type AvaSide = 'challenger' | 'target';

/** One roster row (AVA-6): an account committed to a side of a matchup. `source`
 *  records HOW they got in — curated from the flagged pool (`flagged`, set by the
 *  head/officer) or self-enrolled during the pause window (`self`). */
export interface AvaRosterEntry {
  matchupId: string;
  accountId: string;
  side: AvaSide;
  source: 'flagged' | 'self';
  at: number;
}

/** Persistence for AvA challenges (AVA-4). Like CorpStore, deliberately dumb: the
 *  state machine lives in AvaService; the store guards the two invariants that need
 *  storage-level atomicity — ONE pending challenge per challenger→target pair, and
 *  exactly-once status transitions (the double-accept race). */
export interface AvaChallengeStore {
  /** Insert a pending challenge; fails atomically when the pair already has one. */
  createChallenge(
    challenge: AvaChallenge,
  ): Promise<{ ok: true } | { ok: false; code: 'E_ALREADY_CHALLENGED' }>;
  getChallenge(id: string): Promise<AvaChallenge | null>;
  /** Every challenge the corp is a party to (either side), newest first. */
  challengesOf(corpId: string, limit?: number): Promise<AvaChallenge[]>;
  /** Atomic pending→terminal transition. False = the row was NOT pending (already
   *  closed, or missing) and NOTHING changed — the caller must not refund twice. */
  closeChallenge(id: string, status: 'accepted' | 'declined' | 'expired' | 'cancelled'): Promise<boolean>;
  /** Pending challenges whose expiry is due at `now` (for the sweep). */
  duePending(now: number): Promise<AvaChallenge[]>;
  /** AVA-6: stamp the roster window deadline on an ACCEPTED matchup (right after the
   *  accept wins its close race — S3 opens at S2). No-op on any other status. */
  openRosterWindow(id: string, pauseEndsAt: number, ratings?: Record<AvaSide, number>): Promise<void>;
  /** AVA-6: atomic accepted→terminal transition of the roster phase (`locked` /
   *  `cancelled`). False = the row was NOT accepted and NOTHING changed — the same
   *  exactly-once contract as `closeChallenge` (the caller must not refund twice). */
  closeMatchup(id: string, status: 'locked' | 'cancelled'): Promise<boolean>;
  /** Accepted matchups whose roster window is due at `now` (for the roster sweep). */
  dueRosters(now: number): Promise<AvaChallenge[]>;
  /** AVA-7: every LOCKED matchup (roster frozen), newest first — the orchestrator sweep
   *  reads these and raises a session for each one that has none yet. */
  lockedMatchups(limit?: number): Promise<AvaChallenge[]>;
  /** AVA-8: atomic locked→ended transition (S7 archive); CORP-4: locked→cancelled when
   *  no map fits the locked roster. False = the row was NOT locked and NOTHING changed —
   *  the exactly-once gate for settlement, so a replayed `match.ended` can't award
   *  influence twice, and a cancellation can't refund twice. */
  endMatchup(id: string, status?: 'ended' | 'cancelled'): Promise<boolean>;
  close?(): Promise<void>;
}

/** One recorded AvA outcome (AVA-8, MM-3.1 minimum: who fought whom, who won, when).
 *  The foundation the public feed (AVA-9), medal conditions (corporations.md §3) and
 *  rating read from. `winnerCorp` is null for a draw / no winner. */
export interface AvaResult {
  matchupId: string;
  challengerCorp: string;
  targetCorp: string;
  winnerCorp: string | null;
  at: number;
  /** Players per side (CORP-9 records it; an earlier result takes its challenge's format). */
  format?: number;
  /** CORP-9: how the battle went; absent on results recorded before it. */
  report?: AvaBattleReport;
  /** CORP-19: influence minted for the winner; absent on results recorded before it. */
  bonus?: number;
}

/** CORP-9: one seat of a corporations battle in its breakdown. The login is taken at the
 *  end, like the corp names in the feed, so the breakdown reads on its own later. */
export interface AvaSeatReport {
  side: AvaSide;
  /** null: a bot played the seat. */
  accountId: string | null;
  login: string | null;
  score: number;
  /** Capturable provinces the seat held at the end. */
  provinces: number;
  /** The seat lost its last province. */
  out: boolean;
}

/** CORP-9: the breakdown of a corporations battle, recorded with its result by the host
 *  that ran it: how it ended, both sides' score and provinces, every seat's score. */
export interface AvaBattleReport {
  /** The match's end reason; null when the state names none of the four. */
  reason: 'domination' | 'elimination' | 'score' | 'timeout' | 'capital-capture' | null;
  /** When the war opened (wall clock); absent when the battle ended before it. */
  warAt?: number;
  /** Capturable provinces of the map: the share a domination win counts against. */
  provinces: number;
  sides: Record<AvaSide, { score: number; provinces: number }>;
  seats: AvaSeatReport[];
}

/** CORP-9: a corp's record against one opponent in one format. */
export interface AvaTally {
  opponent: string;
  format: number;
  wins: number;
  losses: number;
  draws: number;
}

/** Persistence for AvA results (AVA-8). One row per matchup — the matchup's exactly-once
 *  locked→ended transition is the primary write gate, so `record` is a plain append;
 *  the PK makes it idempotent belt-and-braces. Newest-first reads feed history/rating. */
export interface AvaResultStore {
  record(result: AvaResult): Promise<void>;
  get(matchupId: string): Promise<AvaResult | null>;
  /** Recorded outcomes, newest first (bounded by `limit`). */
  recent(limit?: number): Promise<AvaResult[]>;
  /** AVA / medals (MED-1): a corp's aggregate AvA record — matches it fought (as either
   *  side) and matches it won. The objective source medal conditions (corporations.md §3)
   *  are checked against — server-side, never in the deterministic core. */
  statsForCorp(corpId: string): Promise<{ matches: number; wins: number }>;
  /** CORP-9: the corp's battles (either side), newest first, each with its format: 2 на 2
   *  when no format is known, like a challenge written before the formats. */
  resultsOf(corpId: string, limit?: number, after?: import('@void/protocol').CorpBattleCursor): Promise<Array<AvaResult & { format: number }>>;
  /** CORP-9: the corp's whole record, per opponent and format. */
  tallyOf(corpId: string): Promise<AvaTally[]>;
  close?(): Promise<void>;
}

/** One earned medal/achievement (corporations.md §3, MED-1) — a PERMANENT account record.
 *  Corp medals snapshot the corp they were earned with (`corpId`) so a medal still reads
 *  "earned with X" after the player leaves. In MVP medals are never revoked, and a grant is
 *  idempotent (one row per (account, medal)). */
export interface Medal {
  accountId: string;
  medalId: string;
  corpId: string | null;
  at: number;
}

/** Persistence for earned medals (MED-1). The PK (account, medal) is the idempotency +
 *  permanence invariant: one row per (account, medal), never a duplicate, never removed. */
export interface MedalStore {
  /** Idempotent grant: false = the account already holds this medal (nothing changed). */
  grant(medal: Medal): Promise<boolean>;
  grantWithAudit?(medal: Medal, actor: string): Promise<boolean>;
  has(accountId: string, medalId: string): Promise<boolean>;
  /** Every medal an account has earned, newest first. */
  medalsOf(accountId: string): Promise<Medal[]>;
  close?(): Promise<void>;
}

/** One public AvA feed entry (AVA-9): a confirmed matchup (S2, on accept) or its result
 *  (S7, on settlement). PUBLIC facts only — corp names + winner, NEVER the private roster.
 *  Corp names are snapshotted at publish so the feed reads standalone (a later rename or
 *  disband doesn't rewrite history). `winnerCorp` is set on a `result` (null = draw). */
export type AvaFeedKind = 'matchup' | 'result';
export interface AvaFeedEntry {
  id: string;
  at: number;
  kind: AvaFeedKind;
  challengerCorp: string;
  challengerName: string;
  targetCorp: string;
  targetName: string;
  /** `result` only: winning corp id, or null for a draw. */
  winnerCorp?: string | null;
}

/** CORP-1 — a corporation's own public fact in the same feed: it was founded, reached a
 *  level (= its headquarters level), or its AvA record reached a corp medal's condition.
 *  The id is derived from the fact (`founded:<corp>`, `level:<corp>:<n>`,
 *  `medal:<corp>:<medal>`), so a replayed write lands once. The name is snapshotted at
 *  publish, like on the AvA rows. */
export type CorpFeedKind = 'founded' | 'level' | 'medal';
export interface CorpFeedEntry {
  id: string;
  at: number;
  kind: CorpFeedKind;
  corpId: string;
  corpName: string;
  /** `level` only. */
  level?: number;
  /** `medal` only: the catalog id (`data/medals.json`). */
  medalId?: string;
}

/** Any row of the public corporation feed (AVA-9 + CORP-1). */
export type FeedEntry = AvaFeedEntry | CorpFeedEntry;
export type FeedKind = FeedEntry['kind'];
export const AVA_FEED_KINDS: readonly AvaFeedKind[] = ['matchup', 'result'];

export function isAvaFeedEntry(entry: FeedEntry): entry is AvaFeedEntry {
  return entry.kind === 'matchup' || entry.kind === 'result';
}

/** Persistence for the public corporation feed (AVA-9, widened by CORP-1). Append-only,
 *  idempotent by id; read newest-first with a simple `before`-`at` cursor for pagination.
 *  No private data ever enters it. */
export interface AvaFeedStore {
  /** A second append with an id already stored changes nothing. */
  append(entry: FeedEntry): Promise<void>;
  /** Newest-first page (bounded by `limit`); `before` = an `at` cursor (exclusive);
   *  `kinds` narrows the page (the AvA route reads only the AvA kinds). */
  recent(limit?: number, before?: number, kinds?: readonly FeedKind[]): Promise<FeedEntry[]>;
  close?(): Promise<void>;
}

/** CORP-1 — an admin announcement in the news feed (shape: `NewsAnnouncement`). */
export interface AnnouncementStore {
  add(announcement: NewsAnnouncement): Promise<void>;
  /** Not removed and not expired at `now`, newest first. */
  active(now: number): Promise<NewsAnnouncement[]>;
  /** The latest not removed, expired included (the admin's list), newest first. */
  recent(limit: number): Promise<NewsAnnouncement[]>;
  /** false = no such announcement, or it was already removed. */
  remove(id: string, at: number): Promise<boolean>;
}

/** One raised AvA session (AVA-7) — the link a locked matchup gets once the orchestrator
 *  builds a live match from its roster: which match instance runs it (`matchId`), on which
 *  map, and the fixed seating (`seats`: accountId → the concrete `playerId`/slot the account
 *  plays). `seats` is what `resolveAvaSeat` reads to sit each account in THEIR slot (not a
 *  first-free seat); bot-filled empty slots are not in it. */
export interface AvaSession {
  matchId: string;
  matchupId: string;
  mapId: string;
  seats: Record<string, string>;
  at: number;
  /** When the S5 peace period ends and the orchestrator declares the war (AVA-8, S6).
   *  Stamped at session creation (`at + peaceMs`); absent on pre-S6 rows — such a
   *  session never enters the war queue (fail-secure: no surprise escalation). */
  warAt?: number;
  /** When the war was actually declared — the exactly-once marker the war sweep sets
   *  (`markWarDeclared`); absent = still at peace. */
  warDeclaredAt?: number;
}

/** Persistence for AvA sessions (AVA-7). One row per matchup (unique `matchupId`) and per
 *  instance (PK `matchId`) — the orchestrator raises exactly one session per locked matchup;
 *  `create` fails atomically if either already exists so a re-run never double-builds. */
export interface AvaSessionStore {
  /** Durable ended snapshots are the outbox: a crash before enqueue cannot lose a result. */
  pendingResults?(
    limit?: number,
  ): Promise<Array<{ matchId: string; matchupId: string; winner: string | null }>>;
  markResultDelivered?(matchId: string): Promise<void>;
  markResultRetry?(matchId: string): Promise<void>;
  create(session: AvaSession): Promise<{ ok: true } | { ok: false; code: 'E_SESSION_EXISTS' }>;
  byMatch(matchId: string): Promise<AvaSession | null>;
  byMatchup(matchupId: string): Promise<AvaSession | null>;
  /** AVA-8 (S6): sessions whose peace period is over (`warAt` ≤ now) and whose war has
   *  not been declared yet — the war sweep's queue. Rows without `warAt` never appear. */
  dueWar(now: number): Promise<AvaSession[]>;
  /** AVA-8 (S6): stamp the war as declared — exactly once (false when already stamped
   *  or the session has no war schedule; nothing changes on a lost race). */
  markWarDeclared(matchId: string, at: number): Promise<boolean>;
  close?(): Promise<void>;
}

/** Persistence for AvA rosters (AVA-6). The store guards the two invariants that need
 *  storage-level atomicity: one roster row per (matchup, account), and the per-side
 *  cap — a guarded insert can never push a side past `capPerSide` (two racing joins
 *  must not overfill the last slot). The window/lock rules live in `AvaService`. */
export interface AvaRosterStore {
  /** Guarded insert: fails when the account is already rostered in this matchup or
   *  the side is at `capPerSide`. Atomic — the count check and the insert are one
   *  storage-level operation. */
  addEntry(
    entry: AvaRosterEntry,
    capPerSide: number,
  ): Promise<{ ok: true } | { ok: false; code: 'E_ALREADY_ROSTERED' | 'E_ROSTER_FULL' }>;
  /** Replace one side's roster wholesale (the head/officer's curated list). The new
   *  list must already be validated by the service (flagged + within the cap). */
  replaceSide(matchupId: string, side: AvaSide, entries: AvaRosterEntry[]): Promise<void>;
  /** Every roster row of a matchup, sorted (side, then account) for determinism. */
  rosterOf(matchupId: string): Promise<AvaRosterEntry[]>;
  close?(): Promise<void>;
}

/** An action receipt as stored for idempotency — structurally an `ActionReceipt`. */
export interface StoredReceipt {
  actionId: string;
  playerId: PlayerId;
  seq: number;
  ok: boolean;
  code?: string;
}

/** Durable idempotency: action receipts persisted so a retried action isn't applied
 *  twice across a restart. The room keeps an in-memory map for the synchronous dedup
 *  check; this store rehydrates it on boot and records each new receipt. */
export interface ReceiptStore {
  loadAll(matchId: string): Promise<StoredReceipt[]>;
  save(matchId: string, receipt: StoredReceipt): Promise<void>;
  close?(): Promise<void>;
}

/** One owned arsenal row (ARS-2): the shared `ArsenalItem` contract (ARS-1,
 *  `shared-core/data/arsenalSchema.ts`) plus its owner. */
export interface OwnedArsenalItem extends ArsenalItem {
  accountId: string;
}

/** Persistence for the personal arsenal (ARS-2, `arsenal-roadmap.md`) — what an
 *  account owns BETWEEN sessions. Deliberately dumb like the other stores: policy
 *  (starter set, trade rules, snapshots) lives above; the store guards only the
 *  invariants that need storage-level atomicity:
 *   - `grant` is idempotent by `itemId` (first write wins — a replayed grant, e.g.
 *     a re-registration or a retried drop batch, can never duplicate an item);
 *   - `transfer`/`consume` are owner-guarded conditional writes — two racing buyers
 *     of one instance cannot both win (double-sell impossible), and a SOULBOUND
 *     item never transfers (anti-RMT, GDD §4.4 — enforced structurally, not just
 *     by the trade service). */
export interface ArsenalStore {
  /** Insert the item unless its `itemId` already exists (idempotent, first wins). */
  grant(item: OwnedArsenalItem): Promise<void>;
  get(itemId: string): Promise<OwnedArsenalItem | null>;
  /** Owner-guarded progression write; call within the economy transaction. */
  update(item: OwnedArsenalItem): Promise<boolean>;
  /** Match lists omit unconfirmed versions before grouping. Notify once per
   *  snapshot so an open room can refresh after the host signs new grants. */
  listOf(accountId: string, purpose?: 'match', onPending?: () => void): Promise<ArsenalItem[]>;
  /** Atomic ownership move: succeeds only while `from` CURRENTLY owns the item and
   *  it is not soulbound. A lost race / wrong owner / soulbound changes nothing. */
  transfer(
    itemId: string,
    from: string,
    to: string,
  ): Promise<{ ok: true } | { ok: false; code: 'E_NOT_OWNER' | 'E_SOULBOUND' }>;
  /** Atomic removal (craft input / burn): only the current owner's item goes;
   *  false = not owned (nothing changed). */
  consume(itemId: string, accountId: string): Promise<boolean>;
  /** Atomic wear: decrements an INSTANCE's `durability` by `by` (clamped at 0). A
   *  no-op returning the item's current (unchanged) durability for a blueprint (no
   *  durability field — ARS-0.1) or an item with none set. `null` only if the item
   *  doesn't exist. The corp-rental return sink (ARS-6) is the first caller; any
   *  future repair/wear mechanic shares this one guarded write. */
  wear(itemId: string, by: number): Promise<{ durability?: number } | null>;
  close?(): Promise<void>;
}

/** One active corp-warehouse rental (ARS-6): a corp-owned item (`corp_arsenal` —
 *  literally the same `ArsenalStore`, keyed by `corpId` as the "owner") lent to a
 *  ROSTERED fighter for exactly one war. Ownership never moves (no `transfer`) —
 *  this row is the only record that it's currently in someone's hands; the item
 *  reverts to the corp automatically once the row closes (war end). */
export interface CorpRent {
  itemId: string;
  corpId: string;
  matchupId: string;
  accountId: string;
  rentedAt: number;
  /** Warehouse benefit fixed when handed out; old rentals retain their old wear rule. */
  unworn?: true;
}

/** Persistence for corp-arsenal rentals (ARS-6). Deliberately dumb like the other
 *  stores: RBAC (head/officer), roster membership and the ARS-3 snapshot merge live
 *  in the service; the store guards the two invariants that need storage-level
 *  atomicity — an item is on rent to AT MOST ONE war at a time, and a war's return
 *  sweep closes each rental EXACTLY ONCE (the same exactly-once contract as
 *  `AvaChallengeStore.endMatchup` — the caller must not apply the durability sink
 *  twice on a replayed match-end). */
export interface CorpRentStore {
  /** Production return: close, wear (0 for a battle that never ran) and queue audit in
   *  one inventory transaction. */
  completeReturn?(matchupId: string, itemId: string, at: number, wear: number): Promise<boolean>;
  pendingReturnAudits?(matchupId: string): Promise<CorpAuditEntry[]>;
  markReturnAudited?(eventId: string): Promise<void>;
  /** Every matchup that still holds an active rental or an undelivered return audit —
   *  what the cancelled-battle return sweep (CORP-5) walks. */
  pendingMatchups(): Promise<string[]>;
  /** Atomic: creates the row only if this item has no currently-active rental
   *  anywhere (including other matchups) — false = already on rent, nothing
   *  changed. */
  rent(entry: CorpRent): Promise<boolean>;
  rentWithLimit(entry: CorpRent, limit: number): Promise<'ok' | 'limit' | 'rented'>;
  activeForCorp(corpId: string): Promise<CorpRent[]>;
  /** Every still-active rental for a matchup (war-end return-all sweep reads this). */
  activeForMatchup(matchupId: string): Promise<CorpRent[]>;
  /** This account's active rentals for a matchup (the ARS-3 snapshot merge point). */
  activeForAccount(matchupId: string, accountId: string): Promise<CorpRent[]>;
  /** Atomic active→closed transition for one (matchupId, itemId). False = it was NOT
   *  active (already closed, or never rented) — nothing changed, so the caller must
   *  not apply the durability sink. */
  closeRent(matchupId: string, itemId: string): Promise<boolean>;
  close?(): Promise<void>;
}

/** Persistence for the F2P drop loop (ARS-4): the per-account pity counter (drop
 *  guaranteed within K dry matches — no black streaks) and the salvage-shard balance
 *  (the EC-2.2 craft input). Like the other stores, policy (roll chances, tables)
 *  lives above; the store guards the invariants that need storage-level atomicity:
 *   - `claim` is the exactly-once gate per (match, account) — a replayed match end
 *     can never roll (or bump pity for) the same account twice;
 *   - `stepPity` is one atomic read-and-advance of the dry streak — two matches of
 *     one account ending together cannot both read the same streak;
 *   - `addShards` is an atomic increment (concurrent battle credits both land). */
export interface DropStore {
  /** First-writer-wins marker for one account's roll in one match: true = this call
   *  claimed it (proceed to roll), false = already claimed (a replay — do nothing). */
  claim(matchId: string, accountId: string): Promise<boolean>;
  /** The account's current dry streak (matches since the last drop). 0 when unknown. */
  pityOf(accountId: string): Promise<number>;
  setPity(accountId: string, value: number): Promise<void>;
  /** Advance the dry streak for ONE roll, atomically: the streak resets to 0 when the
   *  roll dropped (`hit`, or the streak reached `pityAfter`), otherwise grows by one.
   *  Returns the streak BEFORE this roll. A separate read + write let two concurrent
   *  award passes both see a streak of `pityAfter - 1` and both force a drop. */
  stepPity(accountId: string, hit: boolean, pityAfter: number): Promise<number>;
  /** Credit salvage shards — `delta` must be positive (earning only). */
  addShards(accountId: string, delta: number): Promise<void>;
  shardsOf(accountId: string): Promise<number>;
  close?(): Promise<void>;
}

/** A Web Push subscription (the standard PushSubscription.toJSON() shape a browser
 *  hands back from `PushManager.subscribe()`). Opaque to us — only `web-push` reads
 *  `endpoint`/`keys` to address and encrypt a message. */
export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** UIX-4.4: which kinds of push the player allowed (settings switches). Absent ⇒
   *  every kind — a subscription stored before the switches existed keeps working. */
  kinds?: PushKind[];
}

/** The kinds of push a player can switch off one by one (UIX-4.4). A browser must show
 *  every push it receives, so the filter lives HERE, before sending — not in the client. */
export const PUSH_KINDS = ['attacked', 'battle', 'built', 'researched'] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

/** ONB-5 · Push subscriptions (one active endpoint per account — a fresh subscribe
 *  from a new device/browser replaces the old one; multi-device fan-out is a later
 *  brick, not this one). Durable so a subscription survives a server restart; the
 *  send path itself (`push.ts`) lives above the store, same split as the other
 *  policy-vs-storage stores here. */
/** An account as the friend list shows it: id for the wire, login for the eyes. */
export interface FriendParty {
  accountId: string;
  login: string;
}

/** One social edge, ALWAYS from the asking viewer's point of view: who the other
 *  account is, and what stands between us right now. */
export interface FriendEdge extends FriendParty {
  /** `friend` — accepted; `incoming` — they asked me; `outgoing` — I asked them. */
  kind: 'friend' | 'incoming' | 'outgoing';
  /** Wall-clock ms of the last change to this edge (request, or acceptance). */
  at: number;
}

/**
 * FRIENDS-1 · The social graph: ONE row per pair, never two.
 *
 * A pending request and a friendship are the SAME row with a different status, which
 * is what makes the whole store four methods: «отклонить», «отозвать заявку» and
 * «удалить из друзей» are one operation (`drop`) because all three mean exactly «между
 * нами больше нет ребра». Two tables (requests + friendships) would have needed a
 * transaction to keep them consistent on accept, and a rule about what a pair that
 * appears in both means.
 *
 * Direction lives in the row (who asked whom), so `edgesOf` can present the same row
 * as `incoming` to one side and `outgoing` to the other without storing it twice.
 */
export interface FriendStore {
  /** Every edge touching this account, presented from ITS side. */
  edgesOf(accountId: string, now?: number): Promise<FriendEdge[]>;
  /** Remove invitations whose real-time auto-decline deadline has passed. */
  expireRequests(now: number): Promise<void>;
  /** Open a pending edge. Fail-secure: a pair that already has ANY row (pending
   *  either way, or accepted) is `E_EXISTS` — never a second row, never an overwrite. */
  request(
    from: FriendParty,
    to: FriendParty,
    at: number,
    declineAt?: number,
  ): Promise<{ ok: true } | { ok: false; code: 'E_EXISTS' }>;
  /** Accept the pending edge addressed TO `accountId`. Only the ASKED side may accept
   *  — accepting your own request would be a self-serve friendship. */
  accept(
    accountId: string,
    otherId: string,
    at: number,
  ): Promise<{ ok: true } | { ok: false; code: 'E_NO_EDGE' }>;
  /** Remove the edge whatever it is: decline, withdraw, or unfriend. Either side may. */
  drop(
    accountId: string,
    otherId: string,
    now?: number,
  ): Promise<{ ok: true } | { ok: false; code: 'E_NO_EDGE' }>;
  /** FRIENDS-2 · Does this account hide WHICH matches it plays from its friends?
   *  Default (no row) is false: presence shows the match and offers «Войти». */
  hidesMatches(accountId: string): Promise<boolean>;
  setHidesMatches(accountId: string, hide: boolean): Promise<void>;
  close?(): Promise<void>;
}

export interface AndroidPushSubscription {
  projectId: string;
  installation: string;
  token: string;
  binding: string;
  kinds: PushKind[];
}

export interface PushStore {
  saveAndroid(accountId: string, sub: AndroidPushSubscription): Promise<void>;
  androidFor(accountId: string): Promise<AndroidPushSubscription[]>;
  removeAndroid(accountId: string, installation: string, binding: string, token?: string): Promise<void>;
  rotateAndroid(installation: string, binding: string, token: string): Promise<void>;
  revokeAndroid(accountId: string): Promise<void>;
  save(accountId: string, sub: PushSubscriptionRecord): Promise<void>;
  /** Drop the subscription — an explicit unsubscribe, or the push service reported
   *  the endpoint gone (410/404) on a send attempt. */
  remove(accountId: string): Promise<void>;
  of(accountId: string): Promise<PushSubscriptionRecord | undefined>;
  close?(): Promise<void>;
}
