/**
 * Large FFA maps keep the geography of the selected authored board. A mirror preserves
 * its borders. Never re-roll terrain: even if a different terrain has the same lane
 * budget, it can change travel times, production and the shape of the region's core.
 */
import { Rng, seedRng, type MatchMap } from '../../packages/shared-core/src/index';
import { regionKey } from '../../decisions/regionName';
import { MAPGEN, pickField } from './mapgenCatalog';
import { kitOf, type FfaLayout, type GeneratedMap } from './galaxyGenerator';

/** Authored area IDs end in the template key (scripts/generate-ffa.mjs).
 * Unique and unknown areas, e.g. the central black hole, keep their own names. */
function dealNames(map: MatchMap, rng: Rng): void {
  const pools = new Map<string, MatchMap['regions']>();
  for (const region of map.regions) {
    region.labelKey ??= regionKey(map.id, region.id);
    const template = region.id.split('_').at(-1)!;
    if (!Object.hasOwn(MAPGEN.biomes, template)) continue;
    const pool = pools.get(template) ?? [];
    pool.push(region);
    pools.set(template, pool);
  }
  for (const pool of pools.values()) {
    for (let i = pool.length - 1; i > 0; i--) {
      const a = pool[i]!;
      const b = pool[rng.nextInt(0, i + 1)]!;
      [a.labelKey, b.labelKey] = [b.labelKey!, a.labelKey!];
    }
  }
}

/** Only interchangeable metal sites on the outskirts. Asteroids and ordinary dead
 * worlds share the same score, construction roster and passability. The deep void of
 * an expanse or the hub holds a hand-placed world, unlike the outskirts of wastes. */
function rollOutskirts(map: MatchMap, rng: Rng): void {
  const fields = Object.fromEntries(
    Object.entries(MAPGEN.fields).filter(([, f]) => f.kind === 'asteroid' || f.kind === 'dead_world'),
  );
  if (Object.keys(fields).length < 2) return;
  const catalog = { ...MAPGEN, fields };
  for (const region of map.regions) {
    const wastes = region.id.endsWith('_wastes');
    for (const key of region.sectors) {
      const p = map.sectors[key]!;
      if (p.owner || p.planetType || p.buildings.length || p.garrison.length || p.traits.length) continue;
      if (p.kind !== 'asteroid' && p.kind !== 'dead_world') continue;
      if (p.terrain !== 'empty_space' && !(wastes && p.terrain === 'deep_void')) continue;
      p.kind = pickField(catalog, rng.nextFloat()).kind;
    }
  }
}

export function makeReshuffleCandidate(
  id: GeneratedMap,
  seed: string,
  kit: MatchMap = kitOf(MAPGEN.boards[id]!.kit),
): FfaLayout {
  const map = JSON.parse(JSON.stringify(kit)) as MatchMap;
  map.id = id;
  map.seed = seed;
  if (seed === 'catalogue') return { map, junctions: {} };
  const rng = new Rng(seedRng('ffa-reshuffle-v1/' + id + '/' + seed));

  // One of four mirrors: the board keeps its outline, every place moves.
  const [sx, sy] = (
    [
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ] as const
  )[rng.nextInt(0, 4)]!;
  for (const sector of Object.values(map.sectors))
    sector.position = { x: sector.position.x * sx || 0, y: sector.position.y * sy || 0 };

  rollOutskirts(map, rng);
  dealNames(map, new Rng(seedRng('ffa-names/' + id + '/' + seed)));
  return { map, junctions: {} };
}
