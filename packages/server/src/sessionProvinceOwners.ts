import { provinceSight, sightRulesOf, type DomainEvent, type GameData, type GameState, type Player } from '@void/shared-core';
import type { MatchSnapshot } from './store';

type Ledger = MatchSnapshot['sessionProvinceOwners'];

function seatKey(seat: Player): string {
  return JSON.stringify([seat.id, seat.claimedAt ?? null, seat.freedAt ?? null]);
}

function lastOwner(state: GameState, viewer: string, id: string, observation: { at: number; owner: string | null }) {
  const scan = state.fog?.[viewer]?.[id];
  return scan && scan.at > observation.at ? scan.owner : observation.owner;
}

/** Older capsules do not record border sightings. Keep them at committed world updates,
 * independent of who has a socket open, outside the pinned simulation. */
export class SessionProvinceOwners {
  constructor(private records: Ledger) {}

  snapshot(): Ledger {
    return this.records;
  }
  /** Older saves may predate the loss notification. Only recover a direct transfer
   * when this seat was the only side ever dispossessed on this world and its last
   * full scan shows it still owned the world at the transfer instant. */
  restore(state: GameState, data: GameData): void {
    const losers = new Map<string, string | null>();
    for (const [viewer, ids] of Object.entries(state.missionFacts?.fallen ?? {}))
      for (const id of ids) losers.set(id, losers.has(id) ? null : viewer);
    let recovered: Ledger;
    for (const [id, from] of losers) {
      if (!from) continue;
      const held = state.missionFacts?.held?.[id];
      const scan = state.fog?.[from]?.[id];
      const seat = state.players[from];
      if (!held || !seat || held.owner === from || state.planets[id]?.owner !== held.owner ||
          scan?.owner !== from || scan.at !== held.since ||
          held.since < Math.max(seat.claimedAt ?? 0, seat.freedAt ?? 0)) continue;
      const key = seatKey(seat);
      const prior = this.records?.[key]?.[id];
      if (prior && (prior.at > held.since || (prior.at === held.since && prior.owner !== from))) continue;
      recovered ??= { ...this.records };
      recovered[key] = { ...recovered[key], [id]: { owner: held.owner, at: held.since } };
    }
    this.records = recovered ?? this.records;
    this.commit(state, data);
  }
  /** A prospective save may fail. Build its ledger without changing the live room. */
  at(state: GameState, data: GameData, events: readonly DomainEvent[] = []): Ledger {
    if (state.match.status === 'ended') return this.records;
    let losses: Ledger;
    for (const event of events) {
      if (event.type !== 'planet.captured') continue;
      const { from, owner, planetId } = (event.payload ?? {}) as Record<string, unknown>;
      if (typeof from !== 'string' || typeof owner !== 'string' || typeof planetId !== 'string' ||
          from === owner) continue;
      const seat = state.players[from];
      if (!seat || seat.npc) continue;
      if (state.provinceOwners?.[from]?.[planetId] === owner && state.fog?.[from]?.[planetId]?.owner !== from)
        continue; // The simulation already remembers this transfer.
      const key = seatKey(seat);
      losses ??= { ...this.records };
      losses[key] = { ...losses[key], [planetId]: { at: state.time, owner } };
    }
    const records = losses ?? this.records;
    if (state.provinceOwners) return records;
    const viewers = new Set(Object.values(state.players).filter(p => !p.npc && p.status === 'active').map(p => p.id));
    const seen = provinceSight(state, data, sightRulesOf(state).fleet, viewers);
    let updated: Ledger;
    for (const [viewer, visible] of seen) {
      const key = seatKey(state.players[viewer]!);
      const prior = records?.[key];
      let changes: typeof prior;
      for (const [id, owner] of Object.entries(visible)) {
        const old = prior?.[id];
        if (old && old.at <= state.time && lastOwner(state, viewer, id, old) === owner) continue;
        (changes ??= { ...prior })[id] = { at: state.time, owner };
      }
      if (changes) (updated ??= { ...records })[key] = changes;
    }
    return updated ?? records;
  }
  commit(state: GameState, data: GameData, events: readonly DomainEvent[] = []): void {
    this.records = this.at(state, data, events);
  }
  project(state: GameState, view: GameState, viewer: string, data: GameData, live: boolean): void {
    const seat = state.players[viewer];
    if (!seat || state.match.status === 'ended') return;
    const record = (live ? this.records : this.at(state, data))?.[seatKey(seat)];
    if (!record) return;
    const owners: Record<string, string | null> = {};
    for (const [id, obs] of Object.entries(record)) {
      if (obs.at > state.time) continue;
      const native = view.provinceOwners?.[viewer];
      // A pinned kernel may still identify its last scan as self-owned. Later
      // border sightings (including neutral) and a real reconquest take priority.
      const owner = native && Object.hasOwn(native, id) && native[id] !== viewer
        ? native[id]! : lastOwner(state, viewer, id, obs);
      if (state.planets[id]?.owner === viewer) {
        if (!state.provinceOwners) owners[id] = viewer;
        continue;
      }
      if (view.planets[id]?.owner === viewer) view.planets[id]!.owner = owner;
      owners[id] = owner;
    }
    if (Object.keys(owners).length) view.provinceOwners = { [viewer]: { ...view.provinceOwners?.[viewer], ...owners } };
  }
}
