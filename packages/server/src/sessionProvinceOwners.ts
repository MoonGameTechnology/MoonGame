import { provinceSight, sightRulesOf, type GameData, type GameState, type Player } from '@void/shared-core';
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
  /** A prospective save may fail. Build its ledger without changing the live room. */
  at(state: GameState, data: GameData): Ledger {
    if (state.provinceOwners || state.match.status === 'ended') return this.records;
    const viewers = new Set(Object.values(state.players).filter(p => !p.npc && p.status === 'active').map(p => p.id));
    const seen = provinceSight(state, data, sightRulesOf(state).fleet, viewers);
    let updated: Ledger;
    for (const [viewer, visible] of seen) {
      const key = seatKey(state.players[viewer]!);
      const prior = this.records?.[key];
      let changes: typeof prior;
      for (const [id, owner] of Object.entries(visible)) {
        const old = prior?.[id];
        if (old && old.at <= state.time && lastOwner(state, viewer, id, old) === owner) continue;
        (changes ??= { ...prior })[id] = { at: state.time, owner };
      }
      if (changes) (updated ??= { ...this.records })[key] = changes;
    }
    return updated ?? this.records;
  }
  commit(state: GameState, data: GameData): void {
    this.records = this.at(state, data);
  }
  project(state: GameState, view: GameState, viewer: string, data: GameData, live: boolean): void {
    const seat = state.players[viewer];
    if (state.provinceOwners || !seat || state.match.status === 'ended') return;
    const record = (live ? this.records : this.at(state, data))?.[seatKey(seat)];
    if (!record) return;
    const owners: Record<string, string | null> = {};
    for (const [id, obs] of Object.entries(record)) {
      if (obs.at <= state.time) owners[id] = lastOwner(state, viewer, id, obs);
    }
    if (Object.keys(owners).length) view.provinceOwners = { [viewer]: owners };
  }
}
