import { matchMapEdges, type MatchMap } from '../../packages/shared-core/src/index';
import { data } from './gameData';

/** Place features on the actual graph, before the generator accepts a candidate.
 * Large boards keep their published lane budget, starts and passability. */
export function explorationRegions(map: MatchMap, authored: boolean): void {
  const sectors = map.sectors;
  const ids = Object.keys(sectors);
  const fields = new Set(['nebula', 'dead_world', 'ion_storm', 'asteroid']);
  const starts = ids.filter(k => sectors[k]!.owner);
  const dist = (a: string, b: string) => {
    const p = sectors[a]!.position, q = sectors[b]!.position;
    return (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
  };
  const away = (id: string) => Math.min(...starts.map(k => dist(k, id)));
  const free = new Set(ids.filter(id => {
    const p = sectors[id]!;
    if (!fields.has(p.kind) || p.owner) return false;
    // On authored boards the deep void can hide a hand-picked dead world, the
    // ion storms are the spine of a region, and a typed world is always a prize.
    return !authored || (!p.planetType && p.kind !== 'ion_storm' && p.terrain !== 'deep_void' &&
      !p.buildings.length && !p.garrison.length && !p.traits.length);
  }));
  const graph = (paths: Array<[string,string]>) => {
    const links = new Map(ids.map(k => [k, [] as string[]]));
    for (const [a,b] of paths) {
      links.get(a)!.push(b);
      links.get(b)!.push(a);
    }
    return links;
  };
  const put = (id: string, kind: string) => {
    free.delete(id);
    sectors[id]!.kind = kind;
  };
  const far = [...free].map(id => ({ id, distance: away(id) }))
    .sort((a,b) => b.distance - a.distance).map(p => p.id);
  // Keep the names of the larger regions. Each formation has its own discovery point.
  const label = (at: string, labelKey: string) => {
    const region = map.regions.find(area => area.sectors.includes(at));
    if (region) (region.landmarks ??= []).push({ at, labelKey });
  };
  for (const p of Object.values(sectors)) {
    if (p.owner && map.players[p.owner]?.npc === 'swarm' && p.buildings.some(b => b.type === 'swarm_synapse'))
      p.planetType = 'infected_system';
  }
  let edges = matchMapEdges(map, data);
  if (!authored) {
    // Two pairs of impassable rifts on opposite sides of a pass. Open patches
    // and their immediate access lanes must survive the change in budgets.
    const near = graph([...edges.paths, ...edges.sealed]);
    const safe = (k: string) => free.has(k) && near.get(k)!.every(n =>
      !sectors[n]!.traits.includes('open_routes') && !sectors[n]!.owner);
    for (const pass of far) {
      const peers = near.get(pass)!.filter(safe);
      if (peers.length < 3) continue;
      const a = peers[0]!;
      const b = peers.sort((l,r) => dist(r,a) - dist(l,a))[0]!;
      const tip = (k: string) => near.get(k)!.filter(n => n !== pass && n !== a && n !== b && safe(n))
        .sort((l,r) => dist(r,pass) - dist(l,pass))[0];
      const l = tip(a), r = tip(b);
      if (!l || !r || l === r || dist(a,b) < dist(a,pass) * 2) continue;
      for (const id of [a,b,l,r]) {
        put(id, 'rift');
        delete sectors[id]!.terrain;
      }
      free.delete(pass);
      label(pass, 'data.spatial-scar');
      break;
    }
    edges = matchMapEdges(map, data);
  } else {
    // The large boards already have two impassable rifts framing a central
    // corridor. Keep their routes intact and mark the pass between the closest pair.
    const rifts = ids.filter(k => sectors[k]!.kind === 'rift');
    const pairs = rifts.flatMap((a,i) => rifts.slice(i+1).map(b => ({ a, b, d: dist(a,b) })));
    const pair = pairs.sort((a,b) => a.d - b.d)[0];
    if (pair) {
      const links = graph(edges.paths);
      const near = (k: string) => dist(k, pair.a) + dist(k, pair.b);
      const pass = far.filter(k => links.get(k)!.length >= 2).sort((a,b) => near(a) - near(b))[0];
      if (pass) {
        free.delete(pass);
        label(pass, 'data.spatial-scar');
      }
    }
  }
  const links = graph(edges.paths);
  const neighbours = (k: string) => links.get(k)!.filter(n => free.has(n));
  // On large boards place the crown on existing mining sites and preserve all
  // authored pockets. No new cluster is needed to mark an existing one.
  const belt = (k: string) => neighbours(k).filter(n => !authored || sectors[n]!.kind !== 'nebula');
  const next = (k: string) => belt(k).find(n => links.get(n)!.length >= 2);
  // A rich side arm, a shattered world on the through-road and its belt.
  const clusters = ids.filter(id => sectors[id]!.kind === 'asteroid_cluster');
  const ends = [...clusters, ...far.filter(k => free.has(k) && links.get(k)!.length === 1)];
  const mine = authored ? clusters.find(k => next(k))
    : ends.find(k => next(k)) ?? far.find(k => free.has(k) && next(k));
  if (mine) {
    const hub = next(mine)!;
    put(mine, 'asteroid_cluster');
    // A natural cul-de-sac can take the tight terrain without sealing a new lane.
    if (!authored && links.get(mine)!.length === 1) sectors[mine]!.terrain = 'asteroid_cluster';
    put(hub, 'dead_world');
    label(hub, 'data.shard-crown');
    for (const n of belt(hub).slice(0, 2)) put(n, 'asteroid');
  }
  // The other features get ordinary nebulae, never a site for a metal station.
  if (authored) for (const k of free) if (sectors[k]!.kind !== 'nebula') free.delete(k);
  // The veil follows a real continuous path. A ship can enter at one end and leave at another.
  const veil = far.find(k => free.has(k) && neighbours(k).length >= 2);
  if (veil) {
    const sides = neighbours(veil).slice(0, 2);
    for (const id of [veil, ...sides]) put(id, 'blind_veil');
    label(veil, 'data.blind-veil');
  }
  // Spread the two prizes out. Never reroll the terrain of a published connection.
  const pool = far.filter(id => free.has(id) && links.get(id)!.length);
  const crystal = pool[0];
  if (crystal) {
    put(crystal, 'crystal_field');
    const lens = pool.slice(1).sort((a,b) => dist(b,crystal) - dist(a,crystal))[0];
    if (lens) put(lens, 'gravity_lens');
  }
}
