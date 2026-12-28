import { isPrivateMatch } from '@void/protocol';
import { createHash } from 'node:crypto';
import type { GameState } from '@void/shared-core';
import type { EconomyObservation } from './store/types';
import {
  captureEconomyObservations,
  economyObservation as observation,
  economyObservationKey,
} from './metaEconomyObservation';
import type { MatchRewardFacts } from './metaEconomy';
import type { MetaEconomyStore } from './metaEconomyStore';
import type { CommanderStore, MatchSnapshot, MatchStore } from './store';
import { commitMatch } from './matchCommit';
import { creditCommanderXp, type SeatAccounts } from './commanderCredit';
import { creditProfileMatch } from './profileCredit';
import type { ProfileStore } from './profileStore';
import type { MetaEconomyCatalog } from './metaEconomyCatalog';
import { finalRewardFacts, finalRewardReason } from './matchRewardFacts';
import { currentSeatAccount } from './playerCareer';
import { rewardPlayerKey, type MatchRewardPlayer } from './matchRewardProgress';

function contributionPoints(points: number, row?: MatchRewardPlayer): number {
  return Math.max(points, row?.battles.length ?? 0, (row?.kills ?? 0) > 0 ? 1 : 0);
}

type Metrics = Record<'recon' | 'logistics' | 'defense' | 'objectives', number>;
type Participation = MetaEconomyCatalog['rewards']['participation'];
type ParticipationThresholds = Omit<Participation, 'stageDays' | 'finalPresence'> &
  Partial<Participation>;
const DAY = 86_400_000;
const fingerprint = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Conservative facts from a committed server snapshot. Initial visibility,
 *  starting buildings, passive score and participation XP grant nothing. */
export function operationProgress(
  state: GameState,
  player: string,
  baseline: EconomyObservation,
  verified: Partial<Metrics> = {},
): Metrics {
  const current = observation(state, player);
  const since = state.players[player]?.claimedAt ?? state.startedAt ?? 0;
  const captured = Object.values(state.missionFacts?.held ?? {}).filter(
    (held) => held.owner === player && held.since >= since,
  ).length;
  return {
    recon: current.known.filter((world) => !baseline.known.includes(world)).length,
    logistics:
      Math.max(0, current.evacuated - baseline.evacuated) +
      Math.max(0, current.rescued - baseline.rescued) +
      Math.max(
        current.buildings.filter((building) => !baseline.buildings.includes(building)).length,
        verified.logistics ?? 0,
      ),
    defense: Math.max(0, current.battles - baseline.battles, verified.defense ?? 0),
    objectives: Math.max(captured, verified.objectives ?? 0),
  };
}

/** Half-open intervals require positive common time. Count an account once across seats. */
function peakRewardHumans(intervals: { account: string; start: number; end: number }[]): number {
  let peak = 0;
  for (const { start } of intervals) {
    const active = new Set(intervals.filter(i => i.start <= start && start < i.end).map(i => i.account));
    peak = Math.max(peak, active.size);
  }
  return peak;
}

/** One seat's own facts from a snapshot: progress since its baseline, the points that
 *  progress earns and the game days on which the seat gave its own orders. */
function seatMetrics(
  snapshot: MatchSnapshot,
  player: string,
  baseline: EconomyObservation,
  thresholds: ParticipationThresholds,
) {
  const state = snapshot.state;
  const claimedAt = state.players[player]!.claimedAt ?? 0;
  const activity = (role: string) =>
    snapshot.economyActivity?.[JSON.stringify([player, claimedAt, role])] ?? [];
  const orderDays = [...new Set(activity('orders'))].map(Number).filter(Number.isSafeInteger);
  const progress = operationProgress(state, player, baseline, {
    logistics: activity('logistics').length,
    defense: activity('defense').length,
    objectives: activity('objectives').length,
  });
  const points = () =>
    Math.floor(progress.recon / thresholds.reconPerPoint) +
    Math.floor(progress.logistics / thresholds.logisticsPerPoint) +
    Math.floor(progress.defense / thresholds.defensePerPoint) +
    Math.floor(progress.objectives / thresholds.objectivesPerPoint);
  return { progress, points, orderDays, activity };
}

export interface MetaRewardDeliveryDeps {
  store: MetaEconomyStore;
  matches: MatchStore;
  seats(matchId: string): SeatAccounts;
  settle(facts: MatchRewardFacts): Promise<{ ok: boolean; code?: string }>;
  rewardCorpAt?(accountId: string, at: number): Promise<MatchRewardFacts['treasury']>;
  stageCount: number;
  /** Independent idempotent career projection, retried by the same bounded sweep. */
  career?(snapshot: MatchSnapshot): Promise<void>;
  /** Retry independent durable credits after a crash between save and settlement. */
  progression?: { commanderStore: Pick<CommanderStore, 'creditMatch'>; profileStore: ProfileStore };
  participation?: Participation;
  /** Season XP for one UTC day of the account's own orders (idempotent per account+day). */
  activeDay?(accountId: string, day: number, matchId: string): Promise<{ ok: boolean; code?: string }>;
  now?: () => number;
  onError(error: unknown): void;
}

// Without a catalog (tests, older wiring) presence is not required.
const defaultThresholds: ParticipationThresholds = {
  reconPerPoint: 3,
  logisticsPerPoint: 2,
  defensePerPoint: 1,
  objectivesPerPoint: 1,
  stagePoints: [1, 3],
};

async function canRewardLike(
  store: MetaEconomyStore, thresholds: ParticipationThresholds,
  snapshot: MatchSnapshot, player: string, accountId: string,
): Promise<boolean> {
  const { state, matchId, matchRewardProgress: ledger } = snapshot;
  const seat = state.players[player];
  if (!ledger || isPrivateMatch(matchId) || state.match.status !== 'ended' ||
      !state.match.rewards?.[player] || !seat?.seated || seat.ai || seat.npc) return false;
  const key = rewardPlayerKey(player, seat.claimedAt ?? 0);
  const row = ledger.players[key];
  if (!row || row.accountId !== accountId) return false;
  // The results screen can open before the asynchronous delivery job finishes.
  // Prefer the sealed facts, otherwise evaluate the same contribution and presence.
  const saved = await store.receipt(`reward-facts:${JSON.stringify([matchId, accountId])}:final`);
  if (saved) return (saved.response as MatchRewardFacts).participation === true;
  const scope = JSON.stringify([matchId, accountId, player, seat.claimedAt ?? 0]);
  const baseline = snapshot.economyObservations?.[key] ??
    (await store.receipt(`observation:${scope}`))?.response as EconomyObservation | undefined;
  const { points } = seatMetrics(snapshot, player, baseline ?? observation(state, player), thresholds);
  const reason = finalRewardReason(ledger, row, contributionPoints(points(), row),
    snapshot.clock?.timeScale ?? 1, state.match.endedAt ?? state.time);
  return reason === 'active' || reason === 'eliminated';
}

// Live hosts already credit on completion. On restart only the bounded sweep
// sees ended rooms. Both credits have independent, transactional receipts.
async function recoverProgression(
  snapshot: MatchSnapshot,
  seats: Record<string, string>,
  stores: NonNullable<MetaRewardDeliveryDeps['progression']>,
  onError: MetaRewardDeliveryDeps['onError'],
): Promise<void> {
  const { matchId, state } = snapshot;
  const owners = snapshot.career?.owners;
  // A reused login must not inherit another pilot's recorded tenure. Older
  // snapshots without career tracking still use the host's durable seat resolver.
  const verified = Object.fromEntries(Object.entries(seats).filter(([id, account]) => {
    const seat = state.players[id];
    return seat?.seated && !seat.npc &&
      (!owners?.[id] || currentSeatAccount(state, owners, id) === account);
  }));
  const resolve = async () => verified;
  const results = await Promise.allSettled([
    creditCommanderXp(stores.commanderStore, resolve, matchId, state.match.rewards),
    creditProfileMatch(stores.profileStore, resolve, matchId, state),
  ]);
  for (const result of results) if (result.status === 'rejected') onError(result.reason);
}

/** Saved snapshots are the durable delivery source. Baselines and issued fact
 *  envelopes are persisted before settlement: a crash in between leaves retryable
 *  facts, never an already-consumed reward claim. Nothing is sent by the client. */
export function createMetaRewardDelivery(deps: MetaRewardDeliveryDeps): {
  matches: MatchStore;
  deliver(snapshot: MatchSnapshot): Promise<void>;
  canRewardLike(snapshot: MatchSnapshot, player: string, accountId: string): Promise<boolean>;
  sweep(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
} {
  const now = deps.now ?? Date.now;
  const thresholds = deps.participation ?? defaultThresholds;
  // Days already credited by this process; the command receipt is the durable guard.
  const creditedDays = new Set<string>();
  let cursor = '';
  let timer: ReturnType<typeof setInterval> | undefined;
  let scanning: Promise<void> | undefined;
  const inflight = new Map<string, Promise<void>>();
  const deliver = async (snapshot: MatchSnapshot, recovering = false): Promise<void> => {
    const { state, matchId } = snapshot;
    if (isPrivateMatch(matchId)) return;
    // Sector Zero runs are client-local and never delivered by either host.
    // This additional guard also keeps imported run snapshots out of main economy.
    if (state.modeId === 'sector-zero' || state.modeId === 'sector_zero') return;
    if (state.match.status === 'ended' && snapshot.career && deps.career) {
      try { await deps.career(snapshot); } catch (error) { deps.onError(error); }
    }
    const seats = await deps.seats(matchId)();
    if (recovering && deps.progression && snapshot.status === 'ended' &&
        state.match.status === 'ended' && state.match.rewards)
      await recoverProgression(snapshot, seats, deps.progression, deps.onError);
    const metrics = (player: string, baseline?: EconomyObservation) =>
      seatMetrics(snapshot, player, baseline ?? observation(state, player), thresholds);
    const ledger = snapshot.matchRewardProgress;
    const intervals: { account: string; start: number; end: number }[] = [];
    if (state.match.status === 'ended' && ledger?.policy.formatTempo) {
      const owners = snapshot.career?.owners ?? {};
      for (const player of Object.keys(owners)) {
        const account = currentSeatAccount(state, owners, player);
        if (!account) continue;
        const seat = state.players[player];
        if (!seat?.seated || seat.npc || seat.ai || !state.match.rewards?.[player]) continue;
        const key = rewardPlayerKey(player, seat.claimedAt ?? 0);
        const row = ledger.players[key];
        if (!row || row.accountId !== account || row.previousOrderAt === undefined || row.lastOrderAt === undefined) continue;
        const { points } = metrics(player, snapshot.economyObservations?.[key]);
        const scale = snapshot.clock?.timeScale ?? 1;
        const reason = finalRewardReason(ledger, row, contributionPoints(points(), row),
          scale, state.match.endedAt ?? state.time);
        if ((reason === 'active' || reason === 'eliminated') && row.previousOrderAt >= row.startedAt &&
          row.lastOrderAt - row.previousOrderAt <= ledger.policy.maxAbsenceMs * scale)
          intervals.push({ account, start: row.previousOrderAt, end: row.lastOrderAt });
      }
    }
    const humans = peakRewardHumans(intervals);
    // One seat's failure must not hold back the seats after it: the sweep repeats the
    // same match in the same order, so an account that cannot be settled would block
    // their rewards until it is fixed. Every seat is tried; the first failure is
    // rethrown for the caller (which reports it), the rest go to onError here.
    const deliverSeat = async (player: string, accountId: string): Promise<void> => {
      const seat = state.players[player];
      if (!seat?.seated || seat.npc || seat.ai) return;
      const scope = JSON.stringify([matchId, accountId, player, seat.claimedAt ?? 0]);
      // Settlement identity is account+match; reclaiming a seat must replay the
      // same immutable facts instead of issuing a different envelope for its key.
      const rewardScope = JSON.stringify([matchId, accountId]);
      // Do the private Corp lookup outside the economy transaction and only
      // for an unsealed final. A retry uses the immutable envelope below.
      const endedAt = snapshot.endedAt ?? snapshot.clock?.wallTime ?? now();
      const routing = !deps.rewardCorpAt || state.match.status !== 'ended' || !state.match.rewards?.[player] ||
        await deps.store.receipt(`reward-facts:${rewardScope}:final`) ? {} :
        { treasury: await deps.rewardCorpAt(accountId, endedAt) };
      const facts = await deps.store.transaction([accountId], async (tx) => {
        const baselineKey = `observation:${scope}`;
        const saved = await tx.receipt(baselineKey);
        const baseline =
          snapshot.economyObservations?.[economyObservationKey(player, seat.claimedAt ?? 0)] ??
          (saved?.response as EconomyObservation | undefined);
        if (!baseline)
          await tx.saveReceipt(baselineKey, 'observation-v1', observation(state, player));
        const { progress, points, orderDays, activity } = metrics(player, baseline);
        const output: MatchRewardFacts[] = [];
        // New matches settle exactly once after the whole match ends. A player who
        // fought until elimination retains the same entitlement while waiting offline.
        if (snapshot.matchRewardProgress) {
          const reward = state.match.rewards?.[player];
          if (state.match.status !== 'ended' || !reward) return output;
          const key = `reward-facts:${rewardScope}:final`;
          const existing = await tx.receipt(key);
          if (existing) return [existing.response as MatchRewardFacts];
          const ledger = snapshot.matchRewardProgress;
          const row = ledger.players[rewardPlayerKey(player, seat.claimedAt ?? 0)];
          const owned = row?.accountId === accountId ? row : undefined;
          const contribution = contributionPoints(points(), owned);
          const finalReward = finalRewardFacts(ledger, owned, contribution,
            snapshot.clock?.timeScale ?? 1, state.match.endedAt ?? state.time, humans);
          if (Object.values(state.heroes ?? {}).some(hero => hero.stars !== undefined)) {
            finalReward.heroTokenCount = state.match.winner === player || state.match.winners?.includes(player) ? 3 : 1;
          }
          const final: MatchRewardFacts = { matchId, accountId, kind: 'final', place: reward.place,
            participation: finalReward.reason === 'active' || finalReward.reason === 'eliminated',
            seasonFacts: { ...progress }, finalReward, occurredAt: endedAt, ...routing };
          await tx.saveReceipt(key, fingerprint(final), final);
          return [final];
        }
        // A role may qualify on its own. Natural async pauses and the Steward do
        // not erase a verified accomplishment; previous stage facts retain it.
        // Each stage also needs that many distinct days of the player's own orders,
        // so taking a seat, scoring a stage in minutes and leaving pays nothing.
        for (let stage = 1; stage <= deps.stageCount; stage++) {
          const key = `reward-facts:${rewardScope}:stage:${stage}`;
          const previous = await tx.receipt(key);
          if (previous) {
            const stored = previous.response as MatchRewardFacts;
            for (const metric of Object.keys(progress) as Array<keyof Metrics>)
              progress[metric] = Math.max(progress[metric], stored.seasonFacts?.[metric] ?? 0);
            output.push(stored);
            continue;
          }
          if (
            points() < (thresholds.stagePoints[stage - 1] ?? Infinity) ||
            orderDays.length < (thresholds.stageDays?.[stage - 1] ?? 0)
          )
            continue;
          const entry: MatchRewardFacts = {
            matchId,
            accountId,
            kind: 'stage',
            ...(deps.rewardCorpAt ? { treasury: null } : {}),
            stage,
            participation: true,
            seasonFacts: { ...progress },
            occurredAt: snapshot.clock?.wallTime ?? now(),
          };
          await tx.saveReceipt(key, fingerprint(entry), entry);
          output.push(entry);
        }
        // The final needs a verified accomplishment and the player's own orders in the
        // closing share of their tenure (claim → elimination or match end): a seat left
        // to the bots does not collect the full budget when the match ends.
        const present = (): boolean => {
          if (thresholds.finalPresence === undefined) return true;
          const start = seat.claimedAt ?? state.startedAt ?? 0;
          const eliminated = activity('eliminated').map(Number).filter(Number.isFinite);
          const end =
            eliminated.length > 0 ? Math.min(...eliminated) : (state.match.endedAt ?? state.time);
          const from = end - Math.max(0, end - start) * thresholds.finalPresence;
          return orderDays.some((day) => (day + 1) * DAY > from);
        };
        const reward = state.match.rewards?.[player];
        if (state.match.status === 'ended' && reward) {
          const key = `reward-facts:${rewardScope}:final`;
          const existing = await tx.receipt(key);
          if (existing) output.push(existing.response as MatchRewardFacts);
          else if (points() >= (thresholds.stagePoints[0] ?? Infinity) && present()) {
            const final: MatchRewardFacts = {
              matchId,
              accountId,
              kind: 'final',
              place: reward.place,
              participation: true,
              seasonFacts: { ...progress },
              occurredAt: endedAt, ...routing,
            };
            await tx.saveReceipt(key, fingerprint(final), final);
            output.push(final);
          }
        }
        return output;
      });
      for (const fact of facts) {
        const result = await deps.settle(fact);
        if (!result.ok) throw new Error(result.code ?? 'E_META_SETTLEMENT');
      }
      if (!deps.activeDay) return;
      const utcDays =
        snapshot.economyActivity?.[JSON.stringify([player, seat.claimedAt ?? 0, 'ordersUtc'])];
      for (const day of (utcDays ?? []).map(Number).filter(Number.isSafeInteger)) {
        const credited = JSON.stringify([accountId, day]);
        if (creditedDays.has(credited)) continue;
        const result = await deps.activeDay(accountId, day, snapshot.matchId);
        if (!result.ok) throw new Error(result.code ?? 'E_META_SETTLEMENT');
        if (creditedDays.size >= 100_000) creditedDays.clear();
        creditedDays.add(credited);
      }
    };
    let failed = false;
    let failure: unknown;
    for (const [player, accountId] of Object.entries(seats)) {
      try {
        await deliverSeat(player, accountId);
      } catch (error) {
        if (failed) deps.onError(error);
        else {
          failed = true;
          failure = error;
        }
      }
    }
    if (failed) throw failure;
  };
  const schedule = (matchId: string): void => {
    if (inflight.has(matchId) || inflight.size >= 256) return; // sweep recovers coalesced work
    const job = (async () => {
      const committed = await deps.matches.load(matchId);
      if (committed) await deliver(committed);
    })()
      .catch(deps.onError)
      .finally(() => {
        inflight.delete(matchId);
      });
    inflight.set(matchId, job);
  };
  const sweep = (): Promise<void> => {
    if (scanning) return scanning;
    scanning = (async () => {
      const ids = (await deps.matches.economyMatchIds?.(cursor, 100)) ?? [];
      if (ids.length === 0) {
        cursor = '';
        return;
      }
      for (const matchId of ids) {
        try {
          const snapshot = await deps.matches.load(matchId);
          if (snapshot) await deliver(snapshot, true);
        } catch (error) {
          deps.onError(error);
        }
        cursor = matchId;
      }
      if (ids.length < 100) cursor = '';
    })().finally(() => {
      scanning = undefined;
    });
    return scanning;
  };
  const withObservations = (snapshot: MatchSnapshot): MatchSnapshot => {
    const economyObservations = {
      ...captureEconomyObservations(snapshot.state),
      ...snapshot.economyObservations,
    };
    return {
      ...snapshot,
      ...(Object.keys(economyObservations).length ? { economyObservations } : {}),
    };
  };
  const matches: MatchStore = {
    ...(deps.matches.hasPinnedMatches ? { hasPinnedMatches: () => deps.matches.hasPinnedMatches!() } : {}),
    load: (id) => deps.matches.load(id),
    save: async (snapshot, mode) => {
      await deps.matches.save(withObservations(snapshot), mode);
      schedule(snapshot.matchId);
    },
    saveWithReceipt: async (snapshot, receipt, receipts) => {
      await commitMatch(deps.matches, receipts, withObservations(snapshot), receipt);
      schedule(snapshot.matchId);
    },
    ongoingMatchIds: creatorAccountId => deps.matches.ongoingMatchIds(creatorAccountId),
    ...(deps.matches.pressMatchListings ? { pressMatchListings: (id?: string) => deps.matches.pressMatchListings!(id) } : {}),
    ...(deps.matches.ongoingMatchListings ? { ongoingMatchListings: () => deps.matches.ongoingMatchListings!() } : {}),
    ...(deps.matches.loadArchive ? { loadArchive: (id: string, since: number, maxBytes: number) =>
      deps.matches.loadArchive!(id, since, maxBytes) } : {}),
    ...(deps.matches.archiveMetadata ? { archiveMetadata: (ids: readonly string[], since: number) =>
      deps.matches.archiveMetadata!(ids, since) } : {}),
    ...(deps.matches.endedMatchIds
      ? { endedMatchIds: (since: number) => deps.matches.endedMatchIds!(since) }
      : {}),
    ...(deps.matches.economyMatchIds
      ? {
          economyMatchIds: (after?: string, limit?: number) =>
            deps.matches.economyMatchIds!(after, limit),
        }
      : {}),
    ...(deps.matches.ping ? { ping: () => deps.matches.ping!() } : {}),
    ...(deps.matches.close ? { close: () => deps.matches.close!() } : {}),
  };
  return {
    matches,
    deliver,
    canRewardLike: (snapshot, player, accountId) => canRewardLike(deps.store, thresholds, snapshot, player, accountId),
    sweep,
    start: () => {
      if (timer) return;
      void sweep().catch(deps.onError);
      timer = setInterval(() => {
        void sweep().catch(deps.onError);
      }, 30_000);
      timer.unref();
    },
    stop: async () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      await scanning;
      await Promise.all(inflight.values());
    },
  };
}
