import type { Fleet, GameState, Planet, PlanetId, ProvinceSurvey } from './gameState';
import { numberChart } from './worldNumbers';
import { mosaicCells } from './mosaic';
import type { SignatureContact } from './radarSignals';
import type { Coverage } from './sensorView';
import { isForkSite, isProvinceSite } from './forkSite';
import { fleetNodeAt } from './fleetPosition';
import { peek, peekValues } from '../util/draft';

// A partial Voronoi diagram would move every frontier each time an adjacent node appears.
// Compute the real cells once, in map coordinates, before the new room starts ticking.
export function pinChartCells(state: GameState): void {
  if (!state.match.darkFog) return;
  const seeds = Object.values(state.planets).filter(isProvinceSite)
    .map(p => ({ id: p.id, ...p.position, size: p.size ?? 1 }));
  for (const { index, poly, tags } of mosaicCells(seeds, state.mapEdge)) {
    state.planets[seeds[index]!.id]!.chartCell = { poly, peers: tags.map(i => seeds[i]?.id ?? null) };
  }
}

/** Stationary radar ships only. Moving into the lens doesn't grant an early pulse. */
export function lensFactor(state: GameState, fleet: Fleet): number {
  return fleet.location && !fleet.movement && !fleet.edge &&
    state.planets[fleet.location]?.kind === 'gravity_lens' ? 1.5 : 1;
}

/** Провинции карты — миры, которые проекция не прячет ни от кого (площадку крепости `fork`
 *  видит только тот, кто её уже видел), в порядке id: равные расстояния решает порядок. */
export function publicProvinces(state: GameState): PlanetId[] {
  return Object.keys(state.planets)
    .sort()
    .filter((id) => isProvinceSite(state.planets[id]!));
}

/** Ближайший к точке мир из `ids`; при равенстве — первый по порядку. */
export function nearestOf(
  ids: readonly PlanetId[],
  state: GameState,
  at: { x: number; y: number },
): PlanetId | null {
  let best: PlanetId | null = null;
  let bestD = Infinity;
  for (const id of ids) {
    const p = state.planets[id]!.position;
    const d = (p.x - at.x) ** 2 + (p.y - at.y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  return best;
}

/** Use the same province assignment as anonymous air contacts. */
export function pointInVeil(state: GameState, at: { x: number; y: number }): boolean {
  const id = nearestOf(publicProvinces(state), state, at);
  return id !== null && state.planets[id]?.kind === 'blind_veil';
}

export function inVeil(state: GameState, fleet: Fleet): boolean {
  const id = fleetNodeAt(state, fleet, state.time);
  return id !== null && state.planets[id]?.kind === 'blind_veil';
}

/** The presence of an object is independent of its garrison and the chart of exits. */
function observation(p: Planet, at: number, visited: boolean): ProvinceSurvey {
  return { at, ...(visited && { visited: true }),
    ...(p.kind && { kind: p.kind }), ...(p.terrain && { terrain: p.terrain }),
    ...(p.planetType && { planetType: p.planetType }) };
}

/** Only the sector label is available at the rim. A later pass must never erase a
 * radar observation or downgrade a visited node. Like provinceOwners this records
 * no tick timestamp, so a swept contact is independent of the advance interval. */
export function rememberBorder(state: GameState, owner: string, id: string): void {
  const kind = peek(state.planets, id)?.kind;
  const old = state.surveyed && peek(state.surveyed, owner)?.[id];
  if (!kind || (old && old.borderKind === undefined) || old?.borderKind === kind) return;
  ((state.surveyed ??= {})[owner] ??= {})[id] = { borderKind: kind };
}

export function rememberChart(state: GameState, owner: string, p: Planet, now: number, arrived: boolean): void {
  if (isForkSite(p)) return;
  const old = state.surveyed && peek(state.surveyed, owner)?.[p.id];
  if (old && (!arrived || old.visited) && old.kind === p.kind &&
      old.terrain === p.terrain && old.planetType === p.planetType) return;
  ((state.surveyed ??= {})[owner] ??= {})[p.id] = observation(p, now, arrived || !!old?.visited);
}

/** Shared by the authoritative route planner and the projection. */
export function chartedNodes(state: GameState, viewer: string): Set<string> {
  const result = new Set<string>();
  for (const [id, info] of Object.entries(state.surveyed?.[viewer] ?? {})) if (info.visited) result.add(id);
  for (const p of peekValues(state.planets)) if (p.owner === viewer && isProvinceSite(p)) result.add(p.id);
  return result;
}

function trimExits(p: Planet, allowed: (id: string) => boolean, observed?: ReadonlySet<string>): void {
  if (p.links) p.links = p.links.filter(allowed);
  if (p.transit) p.transit = p.transit.filter(([a,b]) => allowed(a) && allowed(b));
  // Visible ships need the physical bends of their current lane, even when it is
  // not on the viewer's navigation graph. No extra links or transit permissions.
  const keepGeometry = (id: string) => allowed(id) || observed?.has(id);
  // shareRoadNetwork freezes the original and deepClone deliberately shares it.
  // Leave whole networks alone and build a private subset at the exploration frontier.
  if (p.roads && Object.keys(p.roads.crossings).some(id => !keepGeometry(id))) {
    p.roads = {
      crossings: Object.fromEntries(Object.entries(p.roads.crossings).filter(([id]) => keepGeometry(id))),
      trails: p.roads.trails.flatMap(trail => {
        const exits = trail.exits.filter(keepGeometry);
        return exits.length ? [{ ...trail, exits }] : [];
      }),
    };
  }
}

/** Operates on an already redacted copy. Never copy a live owner, order or resource here. */
export function projectChart(state: GameState, view: GameState, viewer: string, coverage: Coverage, contacts: readonly SignatureContact[]): void {
  if (!state.match.darkFog || state.match.status === 'ended') return;
  const visited = chartedNodes(state, viewer);
  const survey = new Map<string, ProvinceSurvey>(Object.entries(view.surveyed?.[viewer] ?? {}));
  const known = new Set([...visited, ...Object.keys(state.fog?.[viewer] ?? {}),
    ...Object.keys(state.surveyed?.[viewer] ?? {}), ...coverage.identify]);
  for (const id of coverage.radar) {
    const p = state.planets[id];
    if (p?.kind && p.kind !== 'empty' && isProvinceSite(p)) known.add(id);
  }
  for (const id of visited) for (const next of view.planets[id]?.links ?? []) known.add(next);
  // A stationary signal needs an anchor even on an empty junction. It opens no exits.
  for (const contact of contacts) if (!contact.position) known.add(contact.location);
  // Transient geometry belongs to this view only, never to the saved chart.
  const observed = new Map<string, Set<string>>();
  const retain = (from: string, to: string) => {
    known.add(from);
    const exits = observed.get(from);
    if (exits) exits.add(to);
    else observed.set(from, new Set([to]));
  };
  for (const f of Object.values(view.fleets)) {
    if (f.location) known.add(f.location);
    const leg = f.movement ?? f.edge;
    if (leg) { retain(leg.from, leg.to); retain(leg.to, leg.from); }
  }
  for (const id of Object.keys(view.planets)) {
    const p = view.planets[id]!;
    if (isForkSite(p)) continue;
    if (!known.has(id)) { delete view.planets[id]; continue; }
    const arrived = visited.has(id);
    if (!arrived) delete p.chartCell;
    else if (p.chartCell) p.chartCell.peers = p.chartCell.peers.map(k => k && visited.has(k) ? k : null);
    const source = state.planets[id]!;
    if (arrived || (coverage.radar.has(id) && source.kind !== 'empty')) {
      const info = observation(coverage.radar.has(id) ? source : p, survey.get(id)?.at ?? state.time, arrived);
      survey.set(id, info);
      if (info.kind) p.kind = info.kind;
      if (info.terrain) p.terrain = info.terrain;
      if (info.planetType) p.planetType = info.planetType;
    }
    trimExits(p, target => known.has(target) && (arrived || visited.has(target)), observed.get(id));
    if (p.sealed) p.sealed = arrived ? p.sealed.filter(k => visited.has(k)) : [];
  }
  numberChart(state, view);
  if (view.mapGeography) {
    view.mapGeography.seed = '';
    view.mapGeography.regions = view.mapGeography.regions.map(r => ({
      ...r, sectors: r.sectors.filter(id => visited.has(id)),
      ...(r.landmarks && { landmarks: r.landmarks.filter(site => visited.has(site.at)) }),
    })).filter(r => r.sectors.length > 0);
  }
  if (view.match.capitalObjectives) for (const [seat, obj] of Object.entries(view.match.capitalObjectives))
    if (!visited.has(obj.planetId)) delete view.match.capitalObjectives[seat];
  if (survey.size) view.surveyed = { [viewer]: Object.fromEntries(survey) };
  const owners = Object.entries(view.provinceOwners?.[viewer] ?? {}).filter(([id]) => known.has(id));
  if (owners.length) view.provinceOwners = { [viewer]: Object.fromEntries(owners) };
  else delete view.provinceOwners;
}
