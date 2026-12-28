/**
 * The free provinces of the large free-for-all maps (`generate-ffa.mjs`): an unsaturated
 * Poisson sample of the board, and the accretion disk laid round a black hole that has one.
 * Author tool, split out of the generator so neither outgrows the size guard (SLIM-1).
 */

// Spacing of the team maps (`generate-team-3v3.py`): pace per hop stays the same.
export const MIN_GAP = 355;
export const HOME_CLEAR = 480;
/** World area per province — the density of the 3v3 map (121 provinces in its ellipse). */
export const CELL_AREA = 252_000;
/** The black hole of a map with an accretion disk, in average provinces of area. */
const HEART_PROVINCES = 2;

export function rngFrom(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const pos = (s) => [s.position.x, s.position.y];

/**
 * The provinces the generator places freely, around the authored ones already in `sectors`:
 * an unsaturated Poisson sample drawn from the map's main stream `rnd`, varied sizes and
 * degrees, then — with `cfg.disk` — the accretion disk round the hole ({@link layDisk}).
 */
export function freeCells(cfg, total, rnd, board) {
  const { sectors, homes, inside, rx, ry } = board;
  const taken = Object.values(sectors).map(pos);
  const cells = [];
  for (let attempt = 0; attempt < total * 400 && taken.length < total; attempt++) {
    const p = [(rnd() * 2 - 1) * rx * 1.05, (rnd() * 2 - 1) * ry * 1.05];
    if (!inside(p, MIN_GAP * 0.35)) continue;
    if (homes.some((h) => dist(h, p) < HOME_CLEAR)) continue;
    if (taken.some((q) => dist(q, p) < MIN_GAP)) continue;
    taken.push(p);
    cells.push(p);
  }
  if (taken.length !== total)
    throw new Error(`${cfg.id}: layout search exhausted at ${taken.length}/${total}`);

  return cfg.disk ? layDisk(cfg, total, { ...board, cells }) : cells;
}

/**
 * The accretion disk (`cfg.disk`): that many provinces evenly round the hole. Equal sites at
 * radius R cut the hole a regular polygon of apothem R/2, so R is chosen for an area of
 * HEART_PROVINCES average provinces. Free provinces keep clear of the ring's outer half, so
 * none of them reaches the hole: the disk closes it on every side.
 *
 * The disk is laid over the finished sample and the provinces it displaced are placed again
 * from a stream of its own, so the main stream — and every area, name and inhabitant dealt
 * from it — stays as it was without the disk. Returns the free provinces.
 */
function layDisk(cfg, total, { hole, cells, sectors, homes, add, FIXED, inside, rx, ry }) {
  const k = cfg.disk;
  const ring = 2 * Math.sqrt((HEART_PROVINCES * CELL_AREA) / (k * Math.tan(Math.PI / k)));
  const clear = ring + MIN_GAP * 1.1;
  const kept = cells.filter((p) => dist(hole, p) >= clear);
  const displaced = cells.length - kept.length - k;
  if (displaced < 0) throw new Error(`${cfg.id}: the disk displaced fewer provinces than it adds`);
  for (let i = 0; i < k; i++) {
    const a = (i * 2 * Math.PI) / k;
    add(
      `disk_${i + 1}`,
      [hole[0] + ring * Math.cos(a), hole[1] + ring * Math.sin(a)],
      'accretion_disk',
    );
    FIXED.add(`disk_${i + 1}`);
  }
  const spare = rngFrom(`${cfg.seed}:disk`);
  const placed = [...Object.values(sectors).map(pos), ...kept];
  let left = displaced;
  for (let attempt = 0; attempt < total * 400 && left > 0; attempt++) {
    const p = [(spare() * 2 - 1) * rx * 1.05, (spare() * 2 - 1) * ry * 1.05];
    if (!inside(p, MIN_GAP * 0.35)) continue;
    if (homes.some((h) => dist(h, p) < HOME_CLEAR)) continue;
    if (dist(hole, p) < clear) continue;
    if (placed.some((q) => dist(q, p) < MIN_GAP)) continue;
    placed.push(p);
    kept.push(p);
    left--;
  }
  if (left) throw new Error(`${cfg.id}: no room for ${left} provinces the disk displaced`);
  return kept;
}

/**
 * The board's outline. `ellipse` (default): an ellipse with a wavy rim — space has no straight
 * edges (M2.9). `square`: a square of the same area, filled to its corners, so the rectangle
 * the province mosaic is clipped by (`mosaicFrame`) is the board itself and no rim province
 * runs out into an empty corner. `reach` is how far out a point is (1 on the rim), `rimDepth`
 * how far in from the rim (0 on it).
 */
export function boardShape(shape, total, rnd, aspect = 1.25) {
  if (shape === 'square') {
    const half = Math.sqrt(total * CELL_AREA) / 2;
    const reach = ([x, y]) => Math.max(Math.abs(x), Math.abs(y)) / half;
    return {
      rx: half,
      ry: half,
      area: 4 * half * half,
      // A province may stand right at the edge: the rim row fills the board to its frame.
      inside: (p, margin = 0) => reach(p) <= 1 - margin / half,
      reach,
      rimDepth: (p) => 1 - reach(p),
    };
  }
  const ry = Math.sqrt((total * CELL_AREA) / (Math.PI * aspect));
  const rx = ry * aspect;
  const waves = [0, 1, 2].map(() => rnd() * Math.PI * 2);
  const rimAt = (theta) =>
    1 +
    0.05 * Math.sin(3 * theta + waves[0]) +
    0.035 * Math.sin(5 * theta + waves[1]) +
    0.02 * Math.sin(7 * theta + waves[2]);
  const reach = ([x, y]) => Math.hypot(x / rx, y / ry);
  return {
    rx,
    ry,
    area: Math.PI * rx * ry,
    inside: ([x, y], margin = 0) =>
      reach([x, y]) <= rimAt(Math.atan2(y / ry, x / rx)) - margin / ry,
    reach,
    rimDepth: ([x, y]) => rimAt(Math.atan2(y / ry, x / rx)) - reach([x, y]),
  };
}

/** Initial seat tessellation. Keep the unrounded sites for the original boards. */
export function relaxedStarts(seats, rnd, { rx, ry, area, inside, reach }) {
  // ── starts: Lloyd's relaxation with the centre held by the black hole ──
  const step = Math.sqrt(area / 40000);
  const grid = [];
  for (let y = -ry * 1.1; y <= ry * 1.1; y += step)
    for (let x = -rx * 1.1; x <= rx * 1.1; x += step) if (inside([x, y])) grid.push([x, y]);
  const sites = [[0, 0]];
  // Best-candidate seeding spreads the first guess; Lloyd then evens out the cells.
  while (sites.length < seats + 1) {
    let best = null,
      bestD = -1;
    for (let k = 0; k < 30; k++) {
      const p = grid[Math.floor(rnd() * grid.length)];
      const d = Math.min(...sites.map((s) => dist(s, p)));
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    sites.push([...best]);
  }
  for (let it = 0; it < 80; it++) {
    const sum = sites.map(() => [0, 0, 0]);
    for (const p of grid) {
      let k = 0,
        kd = Infinity;
      for (let i = 0; i < sites.length; i++) {
        const d = (sites[i][0] - p[0]) ** 2 + (sites[i][1] - p[1]) ** 2;
        if (d < kd) {
          kd = d;
          k = i;
        }
      }
      sum[k][0] += p[0];
      sum[k][1] += p[1];
      sum[k][2]++;
    }
    for (let i = 1; i < sites.length; i++)
      sites[i] = [sum[i][0] / sum[i][2], sum[i][1] / sum[i][2]];
  }
  const homes = sites.slice(1).map(([x, y]) => [Math.round(x / 10) * 10, Math.round(y / 10) * 10]);
  // Seats are numbered around the map, outer ring first, so neighbouring slots are
  // neighbouring places on the map and the order reads naturally on the setup screen.
  homes.sort((a, b) => {
    const ra = reach(a) > 0.62,
      rb = reach(b) > 0.62;
    return ra !== rb ? (ra ? -1 : 1) : Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]);
  });
  return { sites, homes };
}
