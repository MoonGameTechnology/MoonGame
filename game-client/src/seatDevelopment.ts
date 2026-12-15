import type { MatchClock } from '../../packages/server/src/store/types';
import {
  buildingLevel,
  matchCost,
  type Action,
  type GameData,
  type GameState,
  type StewardPosture,
} from '../../packages/shared-core/src/index';
import type { CompletePayload } from '../../packages/shared-core/src/state/construction';
import { seatAiDecision } from './ai';

// Presence belongs to the host. A day here is always 24 real hours, even at ×24.
const ABSENCE_MS = 5 * 86_400_000;
type Absence = NonNullable<MatchClock['seatAbsences']>[string];

export class SeatDevelopment {
  private readonly online = new Set<string>();
  private readonly away = new Map<string, Absence>();

  constructor(state: GameState, clock: MatchClock | undefined, now: number) {
    for (const p of Object.values(state.players)) {
      if (!p.seated || p.npc || p.claimedAt === undefined) continue;
      const saved = clock?.seatAbsences?.[p.id];
      // An online seat at shutdown starts its grace at the last snapshot. Never
      // inherit the previous occupant's deadline after a kick and a new claim.
      const since =
        saved?.claimedAt === p.claimedAt && Number.isSafeInteger(saved.since)
          ? saved.since
          : saved
            ? now
            : (clock?.wallTime ?? now);
      this.away.set(p.id, { claimedAt: p.claimedAt, since });
    }
  }
  join(id: string) {
    this.online.add(id);
    this.away.delete(id);
  }
  leave(id: string, now: number, claimedAt?: number) {
    this.online.delete(id);
    if (claimedAt !== undefined) this.away.set(id, { since: now, claimedAt });
  }
  clock(clock: MatchClock | undefined, state: GameState): MatchClock | undefined {
    if (!clock) return undefined;
    const seatAbsences: NonNullable<MatchClock['seatAbsences']> = {};
    for (const [id, value] of this.away) {
      const p = state.players[id];
      if (p?.seated && p.claimedAt !== undefined && p.claimedAt === value.claimedAt)
        seatAbsences[id] = { since: value.since, claimedAt: p.claimedAt };
    }
    return { ...clock, seatAbsences };
  }
  policy(
    state: GameState,
    id: string,
    now: number,
    open: boolean,
    posture: StewardPosture | null = null,
  ) {
    const p = state.players[id];
    if (!p || p.npc || p.ai || p.status !== 'active') return null;
    const vacant = p.claimedAt === undefined && !p.seated;
    const away = this.away.get(id);
    const expired =
      !!p.seated && !!away && away.claimedAt === p.claimedAt && now >= away.since + ABSENCE_MS;
    const decision = seatAiDecision(this.online.has(id), posture, vacant ? open : expired);
    if (decision.kind === 'steward') return 'steward:' + decision.posture;
    if (decision.kind === 'none') return null;
    // Do not keep an empty room awake to poll already completed capitals.
    const base = state.capital?.[id];
    const home = base && state.planets[base];
    if (
      !home ||
      home.owner !== id ||
      facilities.every((type) => home.buildings.some((b) => b.type === type && b.level >= 2))
    )
      return null;
    return vacant ? 'vacant' : 'absent';
  }
  nextWake(state: GameState, now: number): number | undefined {
    let delay = Infinity;
    for (const [id, a] of this.away) {
      const ms = a.since + ABSENCE_MS - now;
      if (ms > 0 && state.players[id]?.seated && state.players[id]?.claimedAt === a.claimedAt)
        delay = Math.min(ms, delay);
    }
    return Number.isFinite(delay) ? delay : undefined;
  }
}

// One paid civilian order per existing planning cycle. Do not backlog orders,
// change identity/research/diplomacy, or spend the incoming player's last funds.
const facilities = ['mine', 'power_plant', 'farm', 'refinery', 'fabricator'];
export function developmentPlan(state: GameState, seat: string, data: GameData): Action[][] {
  const p = state.players[seat],
    base = state.capital?.[seat],
    home = base && state.planets[base];
  if (
    !p ||
    p.npc ||
    p.ai ||
    p.status !== 'active' ||
    !home ||
    home.owner !== seat ||
    home.pausedConstruction?.length ||
    home.buildQueue?.length
  )
    return [];
  if (
    state.scheduled.some((e) => {
      const job = e.payload as CompletePayload;
      return e.type === 'construction.complete' && job?.planetId === base && job.kind !== 'unit';
    })
  )
    return [];
  for (const level of [1, 2])
    for (const building of facilities) {
      const def = data.buildings[building];
      if (!def || def.upgrades.length + 1 < level) continue;
      const existing = home.buildings.find((b) => b.type === building);
      if ((existing?.level ?? 0) !== level - 1) continue;
      const cost = matchCost(state, buildingLevel(def, level).cost, 'building');
      if (Object.entries(cost).some(([res, amount]) => (p.resources[res] ?? 0) < amount * 2))
        continue;
      return [
        [
          {
            playerId: seat,
            type: existing ? 'building.upgrade' : 'building.construct',
            payload: { planetId: home.id, building },
            id: ['development', seat, state.time, building, level].join(':'),
            issuedAt: state.time,
          },
        ],
      ];
    }
  return [];
}
