import { garrisonDefense, garrisonFloor } from '../../decisions/garrisonPolicy';
import type { MatchClock } from '../../packages/server/src/store/types';
import {
  buildingLevel,
  matchCost,
  matchResearchCost,
  matchUnitCost,
  technologyLock,
  type Planet,
  type ResourceBag,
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

  constructor(
    state: GameState,
    clock: MatchClock | undefined,
    now: number,
    private readonly data: GameData,
  ) {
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
      (facilities.every((type) => levelOf(home, type) >= 2) &&
        levelOf(home, 'fort') > 0 &&
        !needsGuard(home, this.data))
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

const facilities = ['mine', 'power_plant', 'farm', 'refinery', 'fabricator'];
function levelOf(home: Planet, type: string): number {
  return home.buildings.find((b) => b.type === type && b.hp > 0)?.level ?? 0;
}

// Count existing troops and the fort's own defenders, never ships. Bound the
// normal planet floor to the strength of seven to eight militia at the capital.
function needsGuard(home: Planet, data: GameData): boolean {
  const strength = data.units.militia?.stats.defense;
  return (
    !!strength &&
    garrisonDefense(home.garrison, data) <
      Math.min(8 * strength, Math.max(7 * strength, garrisonFloor(home)))
  );
}

// One paid order per planning cycle. Never append to the owner's queues.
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
    home.buildQueue?.length ||
    state.scheduled.some(
      (e) =>
        e.type === 'construction.complete' && (e.payload as CompletePayload)?.planetId === base,
    )
  )
    return [];

  const canSpend = (cost: ResourceBag) =>
    Object.entries(cost).every(([res, amount]) => (p.resources[res] ?? 0) >= amount * 2);
  const order = (type: string, item: string, payload: Action['payload']): Action[][] => [
    [
      {
        playerId: seat,
        type,
        payload,
        issuedAt: state.time,
        id: ['development', seat, state.time, type, item].join(':'),
      },
    ],
  ];
  const build = (building: string, level = 1): Action[][] | undefined => {
    const def = data.buildings[building];
    if (!def || def.upgrades.length + 1 < level || levelOf(home, building) !== level - 1) return;
    if (!canSpend(matchCost(state, buildingLevel(def, level).cost, 'building'))) return;
    return order(level === 1 ? 'building.construct' : 'building.upgrade', building, {
      planetId: base,
      building,
    });
  };

  const tech = p.technologies;
  const research = (technology: 'field_fortification' | 'militia_training') => {
    const def = data.technologies[technology];
    if (
      !def ||
      tech?.queue?.length ||
      tech?.active?.length ||
      technologyLock(def, state, seat, data, technology) ||
      !canSpend(matchResearchCost(state, def.cost) ?? {})
    )
      return;
    return order('technology.research', technology, { technology });
  };

  // Establish production before spending on defense. Missing research or funds
  // must not stall the other branch. All unlocks use normal research slots.
  const opening = build('mine') ?? build('power_plant') ?? build('farm');
  if (opening) return opening;
  if (!levelOf(home, 'fort')) {
    const fort = tech?.completed.includes('field_fortification')
      ? build('fort')
      : research('field_fortification');
    if (fort) return fort;
  }
  if (needsGuard(home, data) && !p.arrears?.length) {
    if (!tech?.completed.includes('militia_training')) {
      const training = research('militia_training');
      if (training) return training;
    } else if (!levelOf(home, 'barracks')) {
      const barracks = build('barracks');
      if (barracks) return barracks;
    } else if (canSpend(matchUnitCost(state, data.units.militia!))) {
      return order('unit.build', 'militia', { planetId: base, unit: 'militia', count: 1 });
    }
  }
  for (const level of [1, 2])
    for (const building of facilities) {
      const next = build(building, level);
      if (next) return next;
    }
  return [];
}
