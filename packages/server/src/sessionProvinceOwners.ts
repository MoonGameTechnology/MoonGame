import { provinceSight, sightRulesOf, type GameData, type GameState } from '@void/shared-core';
import type { MatchSnapshot } from './store';

/** Older capsules do not record border sightings. Keep what their viewers actually saw
 * outside the pinned simulation, including across reconnects and room reloads. */
export class SessionProvinceOwners {
  private records: NonNullable<MatchSnapshot['sessionProvinceOwners']>;
  constructor(saved?: MatchSnapshot['sessionProvinceOwners']) {
    this.records = saved ?? {};
  }
  snapshot(): MatchSnapshot['sessionProvinceOwners'] {
    return Object.keys(this.records).length ? this.records : undefined;
  }
  project(state: GameState, view: GameState, viewer: string, data: GameData, remember: boolean): void {
    const seat = state.players[viewer];
    if (state.provinceOwners || seat?.status !== 'active' || state.match.status === 'ended') return;
    const key = JSON.stringify([viewer, seat.claimedAt ?? null, seat.freedAt ?? null]);
    const previous = this.records[key] ?? {};
    const visible = provinceSight(state, data, sightRulesOf(state).fleet, new Set([viewer])).get(viewer);
    const owners: Record<string, string | null> = {};
    const scans = state.fog?.[viewer];
    for (const [id, obs] of Object.entries(previous)) {
      if (obs.at > state.time) continue;
      const scan = scans?.[id];
      owners[id] = scan && scan.at > obs.at ? scan.owner : obs.owner;
    }
    let next: typeof previous | undefined;
    for (const [id, owner] of Object.entries(visible ?? {})) {
      if (remember && owners[id] !== owner) {
        (next ??= { ...previous })[id] = { at: state.time, owner };
      }
      owners[id] = owner;
    }
    if (next) this.records = { ...this.records, [key]: next };
    if (Object.keys(owners).length) view.provinceOwners = { [viewer]: owners };
  }
}
