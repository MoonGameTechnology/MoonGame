import {
  buildStateFromMap,
  parseMatchMap,
  planRoute,
  routeDistance,
  Rng,
  seedRng,
  type MatchMap,
  type MapSector,
  type GameState,
} from '../../packages/shared-core/src/index';
import { mosaicBorders } from '../../packages/shared-core/src/state/mosaic';
import { RING_OF } from '../../decisions/celestialRing';
import { data } from './gameData';
import ffaRules from '../../data/maps/ffa-4.json';

export type GeneratedFfa = 'ffa-4' | 'ffa-14';
export const isGeneratedFfa = (id: string | undefined): id is GeneratedFfa =>
  id === 'ffa-4' || id === 'ffa-14';
type Point = { x: number; y: number };
type GalacticRegion = { id: string; group: string; labelKey: string; sectors: string[] };
type Axial = readonly [number, number];
export interface RouteJunction {
  position: Point;
  exits: string[];
}
export interface FfaLayout {
  map: MatchMap;
  junctions: Record<string, RouteJunction>;
}

const TAU = 2 * Math.PI;
const OPEN: Axial[] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [-1, 1],
  [0, -1],
];
const DIRECTIONS: Axial[] = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];
const TERRAIN = [
  ['asteroid', 'asteroid_field'],
  ['nebula', 'nebula'],
  ['dead_world', 'depleted_system'],
  ['debris_field', 'derelict_graveyard'],
  ['empty', 'deep_void'],
  ['ion_storm', 'ion_storm'],
] as const;
const STARS = ['yellow_dwarf', 'red_giant', 'blue_giant', 'white_dwarf'];
const REGION_NAMES = [
  'orin-nebula',
  'vella-nebula',
  'talos-storm',
  'arvena-massif',
  'erim-wastes',
  'tessa-wastes',
  'solan-massif',
  'mirra-massif',
  'morven-expanse',
  'larna-massif',
  'expedition-graveyard',
  'ardan-nebula',
  'ormina-massif',
  'kestrel-nebula',
];
const polar = (r: number, a: number): Point => ({ x: r * Math.cos(a), y: r * Math.sin(a) });
const plus = (p: Point, d: Point): Point => ({ x: p.x + d.x, y: p.y + d.y });
const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const axialKey = (q: number, r: number): string => q + ',' + r;

/** Build the starting neighbourhoods first. The five-cell open-space patch and the
 * celestial clearings reserve real area before the rest of the disk is populated. */
function makeCandidate(id: GeneratedFfa, seed: string): FfaLayout | undefined {
  const count = id === 'ffa-4' ? 4 : 14;
  const rng = new Rng(seedRng('ffa-layout-v1/' + id + '/' + seed));
  const between = (lo: number, hi: number): number => lo + (hi - lo) * rng.nextFloat();
  const turn = between(0, TAU);
  const step = count === 4 ? 280 : 355;
  const radius = count === 4 ? 1600 : 2680;
  const outer = radius + 1.65 * step;
  const map = parseMatchMap({
    id,
    seed,
    edge: 'hull',
    sectors: {},
    pricing: ffaRules.pricing,
    techRules: ffaRules.techRules,
  });
  const put = (key: string, p: Point, kind: string, spec: Partial<MapSector> = {}): void => {
    const x = Math.round(p.x * Math.cos(turn) - p.y * Math.sin(turn)) || 0;
    const y = Math.round(p.x * Math.sin(turn) + p.y * Math.cos(turn)) || 0;
    map.sectors[key] = {
      position: { x, y },
      kind,
      size: between(0.78, 1.24),
      owner: null,
      buildings: [],
      garrison: [],
      traits: [],
      ...spec,
    };
  };
  const clearings: Array<{ p: Point; radius: number }> = [];
  const bodies: Array<{ key: string; p: Point; area: string; angle: number }> = [];
  const anchors: Record<string, string> = {};
  const regions = new Map<string, GalacticRegion>();
  const region = (key: string, group: string, labelKey: string) => {
    regions.set(key, { id: key, group, labelKey, sectors: [] });
  };
  region('core', 'inner', 'data.black-hole');
  region('open', 'inner', 'data.open-space');
  const body = (key: string, p: Point, terrain: string, area: string): void => {
    const hole = terrain === 'black_hole';
    put(key, p, hole ? terrain : 'star', { size: 1.15, ...(hole ? {} : { terrain }) });
    anchors[key] = area;
    const angle = between(0, TAU);
    bodies.push({ key, p, area, angle });
    for (let j = 0; j < 8; j++) {
      const ring = key + '_ring_' + j;
      put(ring, plus(p, polar(step * 0.48, angle + (TAU * j) / 8)), RING_OF[terrain]!, {
        size: 0.95,
      });
      anchors[ring] = area;
    }
    clearings.push({ p, radius: step * 1.05 });
  };
  body('core_hole', { x: 0, y: 0 }, 'black_hole', 'core');
  const names = [...REGION_NAMES];
  for (let i = names.length - 1; i > 0; i--) {
    const j = rng.nextInt(0, i + 1);
    [names[i], names[j]] = [names[j]!, names[i]!];
  }
  const homeOffset = Math.PI / count;
  const homePhase = between(-0.025, 0.025);
  const startKit = ffaRules.sectors.home_1;
  for (let i = 0; i < count; i++) {
    const angle = homeOffset + homePhase + (i * TAU) / count;
    const n = i + 1;
    const home = polar(radius, angle);
    const group = 'sector_' + Math.floor(i / 2);
    const area = 'system_' + n;
    region(area, group, 'region.ffa-20.' + names[i]);
    const homeKey = 'home_' + n;
    const slot = 'slot_' + n;
    map.slots[slot] = { ...ffaRules.slots.slot_1, team: slot, spawn: 'fixed' };
    put(homeKey, home, 'planet', {
      owner: slot,
      planetType: 'terran',
      size: 1,
      buildings: startKit.buildings.map((b) => ({ type: b.type, level: b.level ?? 1 })),
      garrison: startKit.garrison.map((g) => ({ ...g })),
    });
    anchors[homeKey] = area;
    map.fleets['fleet_' + n] = {
      owner: slot,
      location: homeKey,
      units: [{ unit: 'scout', count: 1 }],
      traits: [],
      landing: [],
      joinsOnArrival: false,
    };
    for (const [j, type] of ['barren', 'oceanic'].entries()) {
      const p = plus(home, polar(205 + j * 42, angle + (j ? 1 : -1) * 2.05));
      const key = 'world_' + (2 * i + j + 1);
      put(key, p, 'planet', {
        planetType: type,
        size: 1,
        garrison: [{ unit: 'militia', count: 2 }],
      });
      anchors[key] = area;
      clearings.push({ p, radius: step * 0.7 });
    }
    clearings.push({ p: home, radius: step * 1.02 });
    // A continuous orbital route gives every neighbour pair a comparable travel time.
    // Worlds or hazards further inland may still offer shorter routes.
    const spans = Math.ceil((radius * TAU) / count / step);
    for (let j = 1; j < spans; j++) {
      const p = polar(
        radius + step * 0.14 * Math.sin((Math.PI * j) / spans),
        angle + ((TAU / count) * j) / spans,
      );
      put('orbit_' + n + '_' + j, p, 'empty');
      clearings.push({ p, radius: step * 0.72 });
    }
    if (count === 4 || i % 2 === 0) {
      body('sun_' + n, polar(outer, angle), STARS[rng.nextInt(0, STARS.length)]!, area);
    }
  }

  const patch = new Map<string, string>();
  const patchPoints: Point[] = [];
  const at = (q: number, r: number): Point => ({
    x: radius * 0.52 + (q + r / 2 + between(-0.055, 0.055)) * step * 0.8,
    y: (r * 0.8660254 + between(-0.055, 0.055)) * step * 0.8,
  });
  const patchCell = (q: number, r: number, inner: boolean) => {
    const k = axialKey(q, r);
    if (patch.has(k)) return;
    const key = (inner ? 'open_' : 'approach_') + patch.size;
    const p = at(q, r);
    put(
      key,
      p,
      inner ? 'empty' : ['empty', 'nebula', 'asteroid', 'dead_world'][patch.size % 4]!,
      inner ? { terrain: 'empty_space', traits: ['open_routes'] } : {},
    );
    patch.set(k, key);
    patchPoints.push(p);
    anchors[key] = inner ? 'open' : 'core';
  };
  for (const [q, r] of OPEN) patchCell(q, r, true);
  for (const [q, r] of OPEN) for (const [dq, dr] of DIRECTIONS) patchCell(q + dq, r + dr, false);
  const junctions: Record<string, RouteJunction> = {};
  // Each centre touches three upward triangles and exactly one of three downward
  // triangles. A shared triangle has ONE three-way junction, independent of visit order.
  for (const [q, r] of OPEN)
    for (let j = 0; j < 6; j++) {
      const [a, b] = DIRECTIONS[j]!;
      const [c, d] = DIRECTIONS[(j + 1) % 6]!;
      const coords: Axial[] = [
        [q, r],
        [q + a, r + b],
        [q + c, r + d],
      ];
      const [left, low] = [
        Math.min(...coords.map((x) => x[0])),
        Math.min(...coords.map((x) => x[1])),
      ];
      if (j % 2 === 1 && (left - low) % 3 !== 0) continue;
      const exits = coords.map(([x, y]) => patch.get(axialKey(x, y))!).sort();
      const key = 'junction~' + exits.join('~');
      const ps = exits.map((k) => map.sectors[k]!.position);
      junctions[key] = {
        exits,
        position: {
          x: Math.round(ps.reduce((n, p) => n + p.x, 0) / 3),
          y: Math.round(ps.reduce((n, p) => n + p.y, 0) / 3),
        },
      };
    }

  // A few navigable provinces on the outer shore bound the footprint even on
  // the hull, where otherwise half a stellar ring would stretch to the map edge.
  for (const { key, p, area, angle } of bodies) {
    for (let j = 0; j < 8; j++) {
      const rim = plus(p, polar(step * 1.18, angle + ((j + 0.5) * TAU) / 8));
      if (
        clearings.some((c) => c.p !== p && dist(rim, c.p) < c.radius * 0.75) ||
        patchPoints.some((v) => dist(rim, v) < step * 0.7)
      )
        continue;
      const name = key + '_rim_' + j;
      put(name, rim, 'empty');
      anchors[name] = area;
      clearings.push({ p: rim, radius: step * 0.57 });
    }
  }
  const gridAngle = between(0, TAU);
  const reach = Math.ceil((outer / step) * 1.5) + 2;
  for (let r = -reach; r <= reach; r++)
    for (let q = -reach; q <= reach; q++) {
      const x = step * (q + r / 2 + between(-0.18, 0.18));
      const y = step * (r * 0.8660254 + between(-0.14, 0.14));
      const p = {
        x: x * Math.cos(gridAngle) - y * Math.sin(gridAngle),
        y: x * Math.sin(gridAngle) + y * Math.cos(gridAngle),
      };
      if (
        Math.hypot(x, y) > outer + between(-0.35, 0.5) * step ||
        clearings.some((c) => dist(p, c.p) < c.radius) ||
        patchPoints.some((v) => dist(p, v) < step * 0.78)
      )
        continue;
      const [kind, terrain] = TERRAIN[rng.nextInt(0, TERRAIN.length)]!;
      put('field_' + q + '_' + r, p, kind, { terrain });
    }

  if (!finishGeography(map, regions, anchors, patch, rng)) return;
  return { map, junctions };
}

function finishGeography(
  map: MatchMap,
  regions: Map<string, GalacticRegion>,
  anchors: Record<string, string>,
  patch: Map<string, string>,
  rng: Rng,
): boolean {
  // Grow contiguous regions along actual shared borders, including impassable terrain.
  const seeds = Object.entries(map.sectors).map(([k, s]) => ({
    id: k,
    ...s.position,
    size: s.size,
  }));
  const adj = new Map(seeds.map((s) => [s.id, [] as string[]]));
  for (const { a, b } of mosaicBorders(seeds, map.edge)) {
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  // Connect the accretion disk to the approaches on the same border graph before
  // the other regions expand. The five interior cells keep their own region.
  for (const [key, sector] of Object.entries(map.sectors)) {
    if (sector.kind !== 'black_hole' && sector.kind !== 'star') continue;
    const ring = adj.get(key)!;
    if (
      ring.length !== 8 ||
      ring.some(
        (k) =>
          !k.startsWith(key + '_ring_') || adj.get(k)!.filter((n) => ring.includes(n)).length !== 2,
      )
    )
      return false;
  }
  for (const [q, r] of OPEN) {
    const neighbours = adj.get(patch.get(axialKey(q, r))!)!;
    if (
      neighbours.length !== 6 ||
      DIRECTIONS.some(([x, y]) => !neighbours.includes(patch.get(axialKey(q + x, r + y))!))
    )
      return false;
  }
  const path = ['core_hole'];
  const parent = new Map<string, string>([['core_hole', '']]);
  for (let i = 0; i < path.length; i++) {
    const k = path[i]!;
    if (k.startsWith('approach_')) {
      for (let p = parent.get(k); p; p = parent.get(p)) anchors[p] = 'core';
      break;
    }
    for (const next of adj.get(k)!)
      if (!parent.has(next) && (!anchors[next] || anchors[next] === 'core')) {
        parent.set(next, k);
        path.push(next);
      }
  }
  const queue = Object.keys(anchors).filter((k) => anchors[k] !== 'open');
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    for (const to of adj.get(from)!)
      if (!anchors[to]) {
        anchors[to] = anchors[from]!;
        queue.push(to);
      }
  }
  for (const k of Object.keys(map.sectors)) {
    const area = regions.get(anchors[k]!);
    if (!area) return false;
    area.sectors.push(k);
  }
  const contiguous = (members: Set<string>) => {
    const reached = new Set([members.values().next().value!]);
    for (const k of reached) for (const n of adj.get(k)!) if (members.has(n)) reached.add(n);
    return reached.size === members.size;
  };
  const groups = new Map<string, Set<string>>();
  for (const area of regions.values()) {
    if (!contiguous(new Set(area.sectors))) return false;
    if (!groups.has(area.group)) groups.set(area.group, new Set());
    for (const k of area.sectors) groups.get(area.group)!.add(k);
  }
  if ([...groups.values()].some((group) => !contiguous(group))) return false;
  for (const area of regions.values()) {
    const name = area.labelKey;
    // Wastes, massifs, storm fronts and nebulae each have a recognisable
    // environment; the resource-identical starting worlds remain anchored.
    const biome = name.endsWith('nebula')
      ? 1
      : name.endsWith('massif')
        ? 0
        : name.endsWith('storm')
          ? 5
          : name.endsWith('graveyard')
            ? 3
            : name.endsWith('wastes')
              ? 2
              : 4;
    for (const k of area.sectors)
      if (k.startsWith('field_') && rng.nextFloat() < 0.52) {
        [map.sectors[k]!.kind, map.sectors[k]!.terrain] = TERRAIN[biome]!;
      }
  }
  map.regions = [...regions.values()];
  return true;
}

/** These nodes join lanes in the movement graph and never enter the province mosaic. */
export function attachJunctions(
  planets: GameState['planets'],
  junctions: Record<string, RouteJunction>,
): void {
  for (const [id, junction] of Object.entries(junctions)) {
    planets[id] = {
      id,
      kind: 'empty',
      owner: null,
      position: { ...junction.position },
      links: [...junction.exits],
      buildings: [],
      resources: {},
      garrison: [],
      traits: [],
    };
    for (const exit of junction.exits) planets[exit]!.links!.push(id);
  }
}

function addRegionalJunctions(layout: FfaLayout, state: GameState): void {
  const regions = new Map(
    layout.map.regions.flatMap((r) => r.sectors.map((k) => [k, r.id] as const)),
  );
  const useful = (id: string) => id.startsWith('field_') || id.includes('_rim_');
  const used = new Set<string>();
  for (const [id, sector] of Object.entries(state.planets)) {
    if (!useful(id) || used.has(id)) continue;
    const neighbours = (sector.links ?? []).filter((k) => useful(k) && !used.has(k));
    for (const a of neighbours) {
      const b = neighbours.find(
        (k) =>
          k > a &&
          state.planets[a]!.links?.includes(k) &&
          (id.includes('_rim_') || regions.get(id) !== regions.get(k)),
      );
      if (!b) continue;
      const exits = [id, a, b].sort();
      const p = exits.map((k) => state.planets[k]!.position);
      const sides = p.map((v, i) => dist(v, p[(i + 1) % 3]!));
      if (Math.max(...sides) > 1.65 * Math.min(...sides)) continue;
      const at = {
        x: Math.round(p.reduce((n, v) => n + v.x, 0) / 3),
        y: Math.round(p.reduce((n, v) => n + v.y, 0) / 3),
      };
      if (
        Object.values(layout.junctions).some((j) => dist(j.position, at) < Math.max(...sides) * 2)
      )
        continue;
      layout.junctions['junction~' + exits.join('~')] = { position: at, exits };
      for (const k of exits) used.add(k);
      break;
    }
  }
}

/** Measure opening routes on the same roads fleets actually fly, including forks.
 * Repeat with a derived seed on a bad roll. Both boards have a checked reference
 * layout for the bounded fallback, so an unlucky match can still start. */
export function generateFfa(id: GeneratedFfa, seed: string): FfaLayout {
  const candidates = [seed, seed + '/1', seed + '/2', seed + '/3', 'catalogue'];
  for (const candidate of candidates) {
    const layout = makeCandidate(id, candidate);
    if (!layout) continue;
    const { map } = layout;
    const slots = Object.fromEntries(
      Object.keys(map.slots).map((k) => [k, { playerId: k + '_pilot' }]),
    );
    let state: GameState;
    try {
      state = buildStateFromMap(map, data, { slots });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('E_INVALID_MAP:')) continue;
      throw error;
    }
    const open = map.regions.find((r) => r.id === 'open')!;
    if (open.sectors.some((k) => state.planets[k]!.links?.length !== 6)) continue;
    addRegionalJunctions(layout, state);
    attachJunctions(state.planets, layout.junctions);
    const starts = Object.keys(slots).map((_, i) => 'home_' + (i + 1));
    const distance = (from: string, to: string) => {
      const route = planRoute(state, from, to);
      return route?.length ? routeDistance(state, from, route) : Infinity;
    };
    const close = (values: number[], ratio: number) =>
      Number.isFinite(Math.max(...values)) && Math.max(...values) <= Math.min(...values) * ratio;
    const fairWorld = (offset: number) =>
      close(
        starts.map((k, i) => distance(k, 'world_' + (2 * i + offset))),
        1.02,
      );
    // Seats lie on one circumference; every other seat is farther by straight line
    // than either adjacent seat by road.
    const rivals = starts.map((k, i) =>
      Math.min(
        distance(k, starts[(i + 1) % starts.length]!),
        distance(k, starts[(i + starts.length - 1) % starts.length]!),
      ),
    );
    if (!fairWorld(1) || !fairWorld(2) || !close(rivals, 1.08)) continue;
    map.seed = seed;
    return layout;
  }
  throw new Error('E_INVALID_FFA_REFERENCE: ' + id);
}
