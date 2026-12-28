/** Authoring only. The game loads the two checked networks, never runs a layout
 * search on the host. The original 20-star board supplies the localized name pools
 * and remains the map for the corporation cuts (data/avaFormats.json). */
import { dist, pos } from './ffa-provinces.mjs';
import { SYSTEMS } from './ffa-systems.mjs';

export const PAIRS = {
  a: { seed: 'twin-10-010', aspect: 1.32, radius: 645, omit: ['fringe_09'] },
  b: {
    seed: 'twin-10-156',
    aspect: 1,
    radius: 575,
    omit: ['fringe_01', 'fringe_13'],
    fringe: { spacing: 0.93, gap: 0.74 },
  },
};

export function pairedConfig(cfg, plan, catalogue) {
  const pools = {};
  for (const { id } of catalogue.regions) {
    const [noun, type] = id.split('_');
    (pools[type] ??= []).push(noun);
  }
  const names = {};
  for (const { name, npc } of Object.values(catalogue.players)) (names[npc] ??= []).push(name);
  const sys = SYSTEMS[cfg.id];
  return {
    ...cfg,
    ...plan,
    pools,
    npcNames: names,
    count: 436,
    systems: { ...sys, fringe: { ...sys.fringe, ...plan.fringe } },
  };
}

/** Minimum total squared distance perfect matching of the relaxed sites. The
 * midpoint needs clearance from the central disk. No diagonal across the board. */
export function pairStarts(homes, radius) {
  const memo = new Map();
  function solve(mask) {
    if (!mask) return { cost: 0, pairs: [] };
    if (memo.has(mask)) return memo.get(mask);
    const i = 31 - Math.clz32(mask & -mask);
    const [a, b] = homes[i];
    let best = { cost: Infinity };
    for (let j = i + 1; j < homes.length; j++) {
      if (!(mask & (1 << j))) continue;
      const d = dist(homes[i], homes[j]);
      const [u, v] = homes[j];
      const x = (a + u) / 2,
        y = (b + v) / 2;
      if (d > 3450 || Math.hypot(x, y) < 1620) continue;
      const rest = solve(mask ^ (1 << i) ^ (1 << j));
      const cost = d * d + rest.cost;
      if (cost < best.cost) best = { cost, pairs: [{ i, j, x, y }, ...rest.pairs] };
    }
    memo.set(mask, best);
    return best;
  }
  const { pairs } = solve((1 << homes.length) - 1);
  if (!pairs) throw new Error('No matching clear of the central disk');
  for (const { i, j, x, y } of pairs) {
    const [a, b] = homes[i],
      [u, v] = homes[j];
    const d = dist(homes[i], homes[j]);
    const dx = Math.round((radius * (a - u)) / d),
      dy = Math.round((radius * (b - v)) / d);
    homes[i] = [x + dx, y + dy];
    homes[j] = [x - dx, y - dy];
  }
  return pairs;
}

/** Grow each belt or cloud from one nucleus along actual shared borders, before
 * assigning terrain. Tangential stretch for storms; an offset for clouds and rock. */
export function shapeAreas(members, areas, sectors, neighbours, edge) {
  const tiles = { ...sectors };
  for (const p of members.flat()) {
    p[0] = Math.round(p[0]);
    p[1] = Math.round(p[1]);
    tiles[p] = { position: { x: p[0], y: p[1] } };
  }
  const links = neighbours({ sectors: tiles, edge });
  members.forEach((ps, i) => {
    const {
      template,
      at: [x, y],
    } = areas[i];
    if (!['storm', 'massif', 'nebula', 'graveyard'].includes(template)) return;
    const storm = template === 'storm';
    const dir = Math.atan2(y, x);
    const offset = template === 'graveyard' || storm ? 0 : i % 2 ? 190 : -190;
    const score = ([u, v]) => {
      const along = (u - x) * Math.sin(dir) - (v - y) * Math.cos(dir) - offset;
      const across = (u - x) * Math.cos(dir) + (v - y) * Math.sin(dir);
      return Math.hypot(along * (storm ? 0.36 : 1), across);
    };
    const pool = ps.splice(0).sort((a, b) => score(a) - score(b) || a[0] - b[0]);
    const front = new Set();
    while (pool.length) {
      const k = pool.findIndex((p) => front.has(String(p)));
      const [p] = pool.splice(Math.max(0, k), 1);
      ps.push(p);
      for (const q of links.get(String(p))) front.add(q);
    }
  });
  return links;
}

export function fieldEdge(links, sectors, shell, edge) {
  const rim = new Set(shell.flatMap((k) => links.get(String(pos(sectors[k])))));
  return edge.filter((k) => rim.has(String(pos(sectors[k]))));
}

/** The paired boards fill surplus rim space with free provinces. Drop only
 * explicitly selected redundant fringe cells before measuring the final lanes. */
export function finishPairs(content, omitted, pairs, laid, neighbours) {
  const { sectors, regions } = content;
  for (const id of omitted) {
    if (!id.startsWith('fringe_') || sectors[id]?.kind !== 'empty')
      throw new Error('Unexpected rim cell ' + id);
    delete sectors[id];
  }
  for (const region of regions)
    region.sectors = region.sectors.filter((id) => !omitted.includes(id));
  if (Object.keys(sectors).length !== 558 || regions.length !== 20)
    throw new Error('Unexpected paired board size');
  const near = neighbours(content);
  for (const [k, { i, j }] of pairs.entries()) {
    const id = 'home_sun_' + (k + 1);
    const seats = new Set(
      laid[id].ring.flatMap((t) => near.get(t)).filter((n) => /^home_\d+$/.test(n)),
    );
    if (seats.size !== 2 || !seats.has('home_' + (i + 1)) || !seats.has('home_' + (j + 1)))
      throw new Error('Wrong capitals at ' + id);
  }
  for (const { id, sectors: cells } of regions) {
    const connected = (ids) => {
      const all = new Set(ids);
      const reached = new Set(ids.slice(0, 1));
      for (const v of reached) for (const n of near.get(v)) if (all.has(n)) reached.add(n);
      return reached.size === ids.length;
    };
    if (!connected(cells)) throw new Error('Disconnected region ' + id);
    const land = cells.map((k) => sectors[k]);
    if (id.endsWith('_massif') || id.endsWith('_nebula')) {
      const belt = cells.filter((k) =>
        ['asteroid_cluster', 'asteroid_field', 'dust_lane', 'dense_nebula', 'nebula'].includes(
          sectors[k].terrain,
        ),
      );
      if (!connected(belt)) throw new Error('Detached belt ' + id);
      const prizes = id.endsWith('_massif')
        ? [
            (s) => s.kind === 'asteroid_cluster',
            (s) =>
              s.kind === 'dead_world' &&
              s.planetType === 'crystalline' &&
              s.terrain === 'dust_lane',
          ]
        : [(s) => s.planetType === 'energy_nexus'];
      if (prizes.some((prize) => land.filter(prize).length !== 1))
        throw new Error('Missing regional resource ' + id);
    }
  }
}
