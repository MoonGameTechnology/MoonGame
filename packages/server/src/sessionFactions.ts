import { projectSessionFactions, type GameData, type GameState } from '@void/shared-core';
import type { RulesetProjection } from './rulesets/projection';
import type { MatchSnapshot } from './store';

/** A pinned engine controls vision. Session identities follow the current UI across engine versions.
 * Historical reconstructions can read this ledger without teaching the live room new facts. */
export class SessionFactions {
  private readonly records: Record<string, string>;
  constructor(saved?: MatchSnapshot['sessionFactions']) {
    this.records = { ...saved };
  }
  snapshot(): MatchSnapshot['sessionFactions'] {
    return Object.keys(this.records).length ? { ...this.records } : undefined;
  }
  project(state: GameState, playerId: string, data: GameData, projection: RulesetProjection,
    hostFog: RulesetProjection['hostFog'] | undefined, remember: boolean) {
    const { view, identified } = projection.visibleView(state, playerId, data);
    const { signatures, remembered, ...core } = view;
    const base = hostFog ? hostFog(core as GameState, playerId) : (core as GameState);
    const viewer = base.players[playerId];
    if (viewer) {
      // A new occupant gets a fresh dossier. Old capsules can project sights but
      // have no session dossier, so retain their positively identified contacts here.
      const tenure = (id: string) => [id, state.players[id]?.claimedAt ?? null, state.players[id]?.freedAt ?? null];
      const viewerTenure = tenure(playerId);
      const previous: Record<string, string> = {};
      for (const rival of Object.values(base.players)) {
        if (rival.id === playerId || rival.npc) continue;
        const key = JSON.stringify([viewerTenure, tenure(rival.id)]);
        const saved = this.records[key];
        if (saved) previous[rival.id] = saved;
      }
      // Seed facts provable from an older save before its first new observation;
      // the remembered owner may differ from the current owner under the fog.
      if (!viewer.knownFactions) {
        for (const seen of Object.values(state.fog?.[playerId] ?? {})) {
          const rival = seen.owner ? state.players[seen.owner] : undefined;
          if (rival && !rival.npc && rival.id !== playerId && seen.at >= (viewer.claimedAt ?? 0) &&
              seen.at >= (rival.claimedAt ?? 0)) previous[rival.id] ??= rival.faction;
        }
      }
      const known = viewer.knownFactions
        ? { ...previous, ...viewer.knownFactions }
        : projectSessionFactions(base, playerId, data, remembered, previous).players[playerId]!.knownFactions!;
      viewer.knownFactions = known;
      for (const [id, faction] of Object.entries(known)) {
        if (base.players[id]) base.players[id]!.faction = faction;
        if (remember) this.records[JSON.stringify([viewerTenure, tenure(id)])] = faction;
      }
    }
    return { base, signatures, remembered, identified };
  }
}
