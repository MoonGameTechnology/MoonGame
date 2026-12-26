import { allowsRosterBots } from '@void/protocol';
import { isPrivateMatch } from '@void/protocol';
import { hasFixedSides, playablePlayerIds, type GameData, type GameState } from '@void/shared-core';
import { BOT_ROSTER_SIZE, type BotAssignment, type BotRosterStore } from './botRoster';
import { admitSeat, seatClaim, seatConfirmAction, type ClaimRoom } from './joinSeat';
import type { MatchRoom } from './matchRoom';
import { matchProfileProgress } from './profileCredit';
import { seatKickAction } from './seatKick';
import type { ProfileStore } from './profileStore';
import type { AccountStore, MatchSnapshot, MatchStore } from './store';

export interface BotPopulationConfig {
  fillPercent: number;
  activeLimit: number;
  joinMinMs: number;
  joinMaxMs: number;
}

/** Opt-in. FFA-14 has a five-seat quota at the maximum setting. */
export function botPopulationConfig(env: Record<string, string | undefined>): BotPopulationConfig {
  const count = (key: string, fallback: number, min: number, max: number): number => {
    const raw = env[key];
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max)
      throw new Error(`E_BOT_CONFIG:${key}`);
    return n;
  };
  const config = {
    fillPercent: count('BOT_FILL_PERCENT', 0, 0, 35),
    activeLimit: count('BOT_ACTIVE_LIMIT', BOT_ROSTER_SIZE, 0, BOT_ROSTER_SIZE),
    joinMinMs: count('BOT_JOIN_MIN_MS', 300_000, 1_000, 3_600_000),
    joinMaxMs: count('BOT_JOIN_MAX_MS', 900_000, 1_000, 3_600_000),
  };
  if (config.joinMaxMs < config.joinMinMs) throw new Error('E_BOT_CONFIG:BOT_JOIN_MAX_MS');
  return config;
}

export function botMatchLimit(state: GameState, fillPercent: number): number {
  if (!allowsRosterBots(state.mapId, 'rotation')) return 0;
  const capacity = playablePlayerIds(state).length;
  const percent = Math.max(0, Math.min(35, fillPercent));
  if (state.mapId === 'ffa-14' && capacity === 14 && percent === 35) return 5;
  return Math.floor((capacity * percent) / 100);
}

/** The first bot is eligible after the normal timer pause. Subsequent places
 * open across the entry window. If admission was delayed, spread the remaining
 * places over the time left instead of catching up on every retry. All three
 * timestamps (including persisted claimedAt) use the match's simulation clock. */
export function botArrivalDue(
  players: GameState['players'],
  seats: ReadonlySet<string>,
  limit: number,
  windowMs: number,
  now: number,
): boolean {
  const count = seats.size;
  if (count >= limit || !(now < windowMs)) return false;
  if (count === 0) return true;
  let latest = 0;
  for (const seat of seats) latest = Math.max(latest, players[seat]?.claimedAt ?? 0);
  const scheduled = (windowMs * count) / limit;
  const afterLast = latest + (windowMs - latest) / (limit - count + 1);
  return now >= Math.max(scheduled, afterLast);
}

interface ArrivalOptions {
  config: BotPopulationConfig;
  canJoin: () => boolean;
  join: () => Promise<unknown>;
  onError: (error: unknown) => void;
  random?: () => number;
}

export function startMatchBotArrivals(args: ArrivalOptions & {
  room: Pick<MatchRoom, 'state' | 'clockScale' | 'liveContext' | 'isStarted' | 'isClockRunning'>;
  botSeats: ReadonlySet<string>;
  entryWindowMs: number;
}) {
  const { room, botSeats } = args;
  const limit = botMatchLimit(room.state, args.config.fillPercent);
  if (!limit) return null;
  const windowMs = args.entryWindowMs * room.clockScale;
  return startBotArrivals({
    ...args,
    canJoin: () => botSeats.size < limit && args.canJoin(),
    join: async () => {
      // The persisted world clock also advances between ticks in an unwatched room.
      // A referee pause keeps isStarted true. Skip this attempt but keep the timer for resume.
      if (room.isStarted && room.isClockRunning && botArrivalDue(room.state.players, botSeats, limit, windowMs, room.liveContext().now))
        await args.join();
    },
  });
}

/** One opportunity per real-time interval, including the first. Re-arm only after the
 * attempt completes: no overlap, backlog or restart burst, even after an outage. */
export function startBotArrivals(args: ArrivalOptions): { stop(): void; drain(): Promise<void> } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const arm = (): void => {
    if (stopped || args.config.fillPercent === 0 || args.config.activeLimit === 0) return;
    const delay =
      args.config.joinMinMs +
      Math.floor(
        (args.random ?? Math.random)() * (args.config.joinMaxMs - args.config.joinMinMs + 1),
      );
    timer = setTimeout(() => {
      inFlight = arrive().catch(args.onError);
    }, delay);
  };
  const arrive = async (): Promise<void> => {
    if (stopped || !args.canJoin()) return;
    try {
      await args.join();
    } catch (error) {
      args.onError(error);
    }
    arm();
  };
  arm();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    // Stop first, then let an already reserved seat finish its durable admission.
    drain: () => inFlight,
  };
}

/** Ordinary PvP only; existing participants and NPC seats never count as free. */
export function botFillSeats(
  state: GameState,
  data: Pick<GameData, 'modes'>,
  taken: ReadonlySet<string>,
  fillPercent: number,
  assigned = 0,
  closedRotation = false,
): string[] {
  if (
    state.match.status === 'ended' ||
    state.pve ||
    hasFixedSides(state.modeId) ||
    Object.values(state.players).some((p) => p.team !== undefined) ||
    (state.modeId !== undefined && (!data.modes[state.modeId] || data.modes[state.modeId]!.pve))
  )
    return [];
  const playable = playablePlayerIds(state);
  // FFA-14 keeps its quota even when entry closes. Larger rotations can fill vacancies.
  const limit = closedRotation && state.mapId !== 'ffa-14' && allowsRosterBots(state.mapId)
    ? playable.length : botMatchLimit(state, fillPercent);
  const count = Math.max(0, limit - assigned);
  if (count <= 0) return [];
  return playable
    .filter((id) => {
      const p = state.players[id]!;
      return p.status === 'active' && p.claimedAt === undefined && !p.seated && !taken.has(id);
    })
    .reverse()
    .slice(0, count);
}

/** Runs before the restored room is published. Free the durable claim before releasing
 * its account-store binding, then remove the roster entry so neither seat is restored.
 * If the binding is already gone, retry only the roster step and leave any new owner alone. */
async function clearExcludedBots(
  matchId: string, room: ClaimRoom, assignments: readonly BotAssignment[], bots: BotRosterStore, accounts: AccountStore,
): Promise<void> {
  for (const assignment of assignments) {
    const seat = await accounts.seatOf(matchId, assignment.login);
    if (seat && seat !== assignment.playerId) throw new Error('E_BOT_SEAT_CONFLICT');
    if (seat) {
      const player = room.state.players[seat];
      if (!player || player.npc) throw new Error('E_BOT_SEAT_CONFLICT');
      const action = seatKickAction(matchId, seat, player.claimedAt, room.state.time);
      const kicked = await room.submitServerAction(seat, action);
      if (!kicked.ok && kicked.code !== 'E_SEAT_UNCLAIMED') throw new Error('E_BOT_SEAT_RELEASE');
      await accounts.releaseSeat(matchId, assignment.login);
    }
    await bots.cancelUnclaimedAssignment(matchId, assignment.botId);
  }
}

/* Restores existing assignments without adding players. A new FFA-14 roster
 * arrives as a batch. Other maps admit one bot per call. Claims and confirms
 * use the same durable authoritative actions as a human seat; no synthetic socket,
 * credentials, registration rewards or human leaderboard entry is created. */
export async function prepareBotPopulation(args: {
  matchId: string;
  room: ClaimRoom;
  bots: BotRosterStore;
  accounts: AccountStore;
  data: Pick<GameData, 'modes' | 'factions'>;
  config: BotPopulationConfig;
  restored: boolean;
  closedRotation?: boolean;
  now: number;
}): Promise<BotAssignment[]> {
  const { matchId, room, bots, accounts } = args;
  let assignments = await bots.assignments(matchId);
  if (room.state.match.status === 'ended') return assignments;
  if (assignments.length && !(await bots.activeMatchIds()).includes(matchId))
    throw new Error('E_BOT_ASSIGNMENT_INACTIVE');
  if (!allowsRosterBots(room.state.mapId, 'rotation')) {
    await clearExcludedBots(matchId, room, assignments, bots, accounts);
    return [];
  }
  const admit = async (assignment: BotAssignment): Promise<void> => {
    const player = room.state.players[assignment.playerId];
    if (!player || player.npc) throw new Error('E_BOT_SEAT_CONFLICT');
    // resolveSeat normally falls back to another free place. Restrict its candidate
    // set so a persisted bot cannot silently change sides after a partial restart.
    const resolved = await accounts.resolveSeat(
      matchId,
      assignment.login,
      [assignment.playerId],
      assignment.playerId,
    );
    if (resolved === null) {
      // A human won the account-store reservation after our free-seat read. This
      // bot never owned the seat; discard only its roster reservation, even after
      // a crash between allocation and resolveSeat. Never release the human's seat.
      await bots.cancelUnclaimedAssignment(matchId, assignment.botId);
      return;
    }
    if (resolved.playerId !== assignment.playerId) throw new Error('E_BOT_SEAT_CONFLICT');
    if (player.seated) return;
    const admitted = await admitSeat({
      matchId,
      room,
      reserved: resolved.isNew,
      release: () => accounts.releaseSeat(matchId, assignment.login),
      claim: seatClaim({
        resolved,
        claimed: player.claimedAt !== undefined,
        knownFactions: Object.keys(args.data.factions),
      }),
    });
    if (!admitted.ok) {
      if (
        room.state.players[assignment.playerId]?.claimedAt === undefined &&
        (await accounts.seatOf(matchId, assignment.login)) === null
      )
        await bots.cancelUnclaimedAssignment(matchId, assignment.botId);
      throw new Error(`E_BOT_ADMISSION:${admitted.error}`);
    }
    const action = seatConfirmAction(
      matchId,
      assignment.playerId,
      room.state.time,
      room.state.players[assignment.playerId]!.claimedAt,
    );
    const confirmed = await room.submitServerAction(assignment.playerId, action);
    if (!confirmed.ok || !room.state.players[assignment.playerId]?.seated)
      throw new Error('E_BOT_CONFIRMATION');
  };
  for (const assignment of assignments) await admit(assignment);
  assignments = await bots.assignments(matchId);
  if (!args.restored && (args.config.fillPercent > 0 || args.closedRotation)) {
    const taken = new Set((await accounts.seatedNicks(matchId)).map((s) => s.playerId));
    const seats = botFillSeats(
      room.state,
      args.data,
      taken,
      args.config.fillPercent,
      assignments.length,
      args.closedRotation,
    );
    if (seats.length) {
      const existing = new Set(assignments.map((a) => a.botId));
      assignments = await bots.assign(
        matchId,
        room.state.mapId === 'ffa-14' ? seats : seats.slice(0, 1),
        args.config.activeLimit,
        args.now,
      );
      for (const assignment of assignments)
        if (!existing.has(assignment.botId)) await admit(assignment);
    }
  }
  return bots.assignments(matchId);
}

/** Translate the authoritative end instant to UTC using the durable clock anchor.
 * Legacy snapshots without one use the observed time, never simulation milliseconds
 * displayed as a date in 1970. */
function endedWallTime(snapshot: MatchSnapshot, now: number): number {
  const { clock, state } = snapshot;
  if (clock && state.match.endedAt !== undefined && clock.timeScale > 0) {
    const at = Math.round(
      clock.wallTime + (state.match.endedAt - clock.gameTime) / clock.timeScale,
    );
    if (Number.isSafeInteger(at) && at >= 0 && at <= 8.64e15) return at;
  }
  return now;
}

/** Caller supplies a successfully persisted terminal snapshot. Progress commits
 * FIRST; XP/history/release commit together afterwards. Either operation can be
 * replayed after a crash without double credit. A bot whose admission never
 * confirmed cannot participate after this terminal snapshot: release it without
 * inventing XP, profile progress or history. Live snapshots never release it. */
export async function settleBotMatch(args: {
  snapshot: MatchSnapshot;
  bots: BotRosterStore;
  profiles: ProfileStore;
  accounts: Pick<AccountStore, 'seatOf'>;
  now: number;
}): Promise<void> {
  const { snapshot, bots, profiles, accounts, now } = args;
  const { matchId, state } = snapshot;
  if (isPrivateMatch(matchId) || state.match.status !== 'ended' || snapshot.status !== 'ended') return;
  if (!(await bots.activeMatchIds()).includes(matchId)) return;
  const assignments = await bots.assignments(matchId);
  if (assignments.some((a) => !state.players[a.playerId] || state.players[a.playerId]!.npc))
    throw new Error('E_BOT_RESULT_INCOMPLETE');
  const played: BotAssignment[] = [];
  const unplayedBotIds: string[] = [];
  for (const assignment of assignments) {
    // Allocation precedes account-store reservation. A human may have won that
    // seat and confirmed it while bot admission was still awaiting resolveSeat.
    // The terminal player's `seated` flag alone does not prove bot ownership.
    const ownedSeat = await accounts.seatOf(matchId, assignment.login);
    if (ownedSeat !== null && ownedSeat !== assignment.playerId)
      throw new Error('E_BOT_SEAT_CONFLICT');
    if (ownedSeat === assignment.playerId && state.players[assignment.playerId]!.seated)
      played.push(assignment);
    else unplayedBotIds.push(assignment.botId);
  }
  const progress = played.map((a) => ({
    accountId: a.botId,
    progress: matchProfileProgress(state, a.playerId),
  }));
  const winnerExists = !!state.match.winner || (state.match.winners?.length ?? 0) > 0;
  const endedAt = endedWallTime(snapshot, now);
  const results = played.map((a, index) => ({
    botId: a.botId,
    playerId: a.playerId,
    mapId: state.mapId ?? 'legacy',
    endedAt,
    outcome: progress[index]!.progress.wins
      ? ('win' as const)
      : winnerExists
        ? ('loss' as const)
        : ('draw' as const),
    xp: state.match.rewards?.[a.playerId]?.xp ?? 0,
    place: state.match.rewards?.[a.playerId]?.place ?? null,
  }));
  await profiles.credit(matchId, progress);
  await bots.finishMatch(matchId, results, now, unplayedBotIds);
}

/** Before admitting new matches: retain live assignments, finish committed results,
 * and release only reservations whose room provably has no durable snapshot. */
interface RecoveryDeps {
  bots: BotRosterStore;
  profiles: ProfileStore;
  accounts: AccountStore;
  matches: MatchStore;
  now: () => number;
}

export async function recoverBotPopulation(args: RecoveryDeps): Promise<void> {
  for (const matchId of await args.bots.activeMatchIds()) {
    await recoverBotMatch(args, matchId);
  }
}

/** Also used after a failed, unpublished creation; do not scan other rooms while
 * another request might still be creating them. A partial durable room stays pinned. */
export async function recoverBotMatch(args: RecoveryDeps, matchId: string): Promise<void> {
  const snapshot = await args.matches.load(matchId);
  if (snapshot) {
    await settleBotMatch({
      snapshot,
      bots: args.bots,
      profiles: args.profiles,
      accounts: args.accounts,
      now: args.now(),
    });
  } else {
    for (const assignment of await args.bots.assignments(matchId)) {
      const seat = await args.accounts.seatOf(matchId, assignment.login);
      if (seat !== null && seat !== assignment.playerId) throw new Error('E_BOT_SEAT_CONFLICT');
      await args.accounts.releaseSeat(matchId, assignment.login);
    }
    await args.bots.abandonMatch(matchId);
  }
}
