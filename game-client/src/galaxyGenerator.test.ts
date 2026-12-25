import { describe, expect, it } from 'vitest';
import { RING_OF } from '../../decisions/celestialRing';
import { forkMarks } from '../../decisions/roadNetwork';
import {
  isProvinceSite,
  isRouteJunction,
  planRoute,
  routeDistance,
} from '../../packages/shared-core/src/index';
import { mosaicBorderSegments, mosaicCells } from '../../packages/shared-core/src/state/mosaic';
import { data } from './gameData';
import { mapNodesFromState, mapPreset } from './mapCatalog';
import { networkSeatPlan, newGame } from './matchSetup';
import { generateGalaxy, OPEN_SPREAD } from './galaxyGenerator';
import { MAPGEN } from './mapgenCatalog';

describe.each(['duel-1', 'ffa-4', 'ffa-14', 'team-2v2', 'team-3v3'] as const)('generated %s', (id) => {
  it('replays the layout seed independently of the battle seed and survives a save round-trip', () => {
    const first = generateGalaxy(id, 'Averion');
    expect(generateGalaxy(id, 'Averion')).toEqual(first);
    const second = generateGalaxy(id, 'Pioneer');
    expect(second.map.sectors).not.toEqual(first.map.sectors);
    expect(second.map.regions).not.toEqual(first.map.regions);
    const seats = networkSeatPlan('ffa', id);
    const state = newGame({ mapId: id, seats, layoutSeed: 'Averion', seed: 'battle' });
    const saved = JSON.parse(JSON.stringify(state));
    expect(mapNodesFromState(saved)).toEqual(mapNodesFromState(state));
    expect(saved.mapGeography).toEqual({ version: 1, seed: 'Averion', regions: first.map.regions });
    expect(saved.planets.home_1.position).toEqual(
      mapPreset(id, 'Averion').map!.sectors.home_1!.position,
    );
    for (const seat of seats) expect(saved.planets[seat.start].owner).toBe(seat.id);
  }, 30_000); // four generations of the largest ring board

  it.each(['catalogue', 'survey', 'Deep Sky'])(
    'has fair openings and playable geography on %s',
    (seed) => {
      const seats = networkSeatPlan('ffa', id);
      const state = newGame({ mapId: id, seats, layoutSeed: seed });
      const regions = state.mapGeography!.regions;
      const planets = Object.values(state.planets).filter(isProvinceSite);
      expect(regions.flatMap(r => r.landmarks?.map(l => l.labelKey) ?? []).sort()).toEqual(
        ['data.blind-veil', 'data.shard-crown', 'data.spatial-scar'],
      );
      for (const kind of ['blind_veil', 'rift', 'crystal_field', 'gravity_lens', 'asteroid_cluster'])
        expect(planets.some(p => p.kind === kind), kind).toBe(true);
      expect(planets.some(p => p.planetType === 'infected_system')).toBe(id.startsWith('team-'));
      const sites = planets.map((p) => ({ id: p.id, ...p.position, size: p.size ?? 1 }));
      const cells = new Map(
        Array.from(mosaicCells(sites, state.mapEdge), ({ index, poly }) => {
          const area =
            Math.abs(
              poly.reduce((n, [x, y], i) => {
                const [u, v] = poly[(i + 1) % poly.length]!;
                return n + x * v - y * u;
              }, 0),
            ) / 2;
          return [sites[index]!.id, area] as const;
        }),
      );
      const byProvince = new Map(planets.map((p) => [p.id, [] as string[]]));
      for (const { a, b } of mosaicBorderSegments(sites, state.mapEdge)) {
        byProvince.get(a)!.push(b);
        byProvince.get(b)!.push(a);
      }
      const contiguous = (ids: string[]) => {
        const members = new Set(ids);
        const reached = new Set([ids[0]!]);
        for (const at of reached)
          for (const to of byProvince.get(at)!) if (members.has(to)) reached.add(to);
        return reached.size === members.size;
      };
      expect(regions.flatMap((r) => r.sectors).sort()).toEqual(planets.map((p) => p.id).sort());
      for (const r of regions) expect(contiguous(r.sectors), r.id).toBe(true);
      for (const g of new Set(regions.map((r) => r.group))) {
        expect(contiguous(regions.filter((r) => r.group === g).flatMap((r) => r.sectors)), g).toBe(
          true,
        );
      }
      const passable = planets
        .filter((p) => data.sectorKinds[p.kind!]!.traversable !== false)
        .map((p) => cells.get(p.id)!)
        .sort((a, b) => a - b);
      const median = passable[passable.length >> 1]!;
      expect(state.planets.core_hole!.position).toEqual({ x: 0, y: 0 });
      // Provinces fill the whole frame (owner 2026-12-02), edged tight to the rim.
      expect(state.mapEdge).toBe('frame');
      for (const p of planets.filter((p) => p.kind === 'star' || p.kind === 'black_hole')) {
        const ring = byProvince.get(p.id)!;
        expect(ring).toHaveLength(8);
        for (const k of ring) {
          expect(state.planets[k]!.kind).toBe(RING_OF[p.terrain ?? 'black_hole']);
          expect(byProvince.get(k)!.filter((v) => ring.includes(v))).toHaveLength(2);
          expect(state.planets[k]!.links).toHaveLength(0);
          expect(data.sectorKinds[state.planets[k]!.kind!]!.overflight).toBe(false);
        }
        const footprint = [p.id, ...ring].reduce((n, k) => n + cells.get(k)!, 0) / median;
        expect(footprint).toBeGreaterThan(2.2);
        expect(footprint).toBeLessThan(3.8);
      }
      const marks = forkMarks(state.planets);
      // Open space (owner 2026-12-02): a patch per seat, or per pair of neighbours on a
      // big board, of 1–5 cells; every seat reaches its nearest patch on a comparable road.
      const patches = regions.filter((r) => r.labelKey === 'data.open-space');
      const sideCount = new Set(seats.map((s) => s.team ?? s.id)).size;
      expect([seats.length > 6 ? seats.length / 2 : seats.length, sideCount]).toContain(patches.length);
      for (const r of patches) expect(r.sectors.length).toBeGreaterThanOrEqual(1);
      for (const r of patches) expect(r.sectors.length).toBeLessThanOrEqual(5);
      const open = patches.flatMap((r) => r.sectors);
      for (const k of open) {
        const p = state.planets[k]!;
        expect(p.kind).toBe('empty');
        expect(p.links!.filter((x) => !isRouteJunction(x))).toHaveLength(6);
        const forks = p.links!.filter(isRouteJunction);
        expect(forks).toHaveLength(4);
        for (const j of forks) {
          expect(marks.some((m) => m.province === j)).toBe(true);
          expect(planRoute(state, k, j)).toEqual([j]);
          expect(state.planets[j]!.links).toHaveLength(3);
        }
      }
      const distance = (a: string, b: string) => {
        const route = planRoute(state, a, b);
        expect(route).not.toBeNull();
        return routeDistance(state, a, route!);
      };
      for (const offset of [1, 2]) {
        const values = seats.map((s, i) => distance(s.start, 'world_' + (i * 2 + offset)));
        expect(Math.max(...values) / Math.min(...values)).toBeLessThanOrEqual(1.02);
      }
      const rivals = seats.map((s, i) =>
        Math.min(
          distance(s.start, seats[(i + 1) % seats.length]!.start),
          distance(s.start, seats[(i + seats.length - 1) % seats.length]!.start),
        ),
      );
      expect(Math.max(...rivals) / Math.min(...rivals)).toBeLessThanOrEqual(1.08);
      // Side against side: each side's k-th nearest road to open space is within the spread.
      const toOpen = seats.map((s) => Math.min(...patches.map((r) => distance(s.start, r.sectors[0]!))));
      const bySide = new Map<string, number[]>();
      seats.forEach((s, i) => bySide.set(s.team ?? s.id, [...(bySide.get(s.team ?? s.id) ?? []), toOpen[i]!]));
      const ranked = [...bySide.values()].map((v) => v.sort((a, b) => a - b));
      for (const [rank] of ranked[0]!.entries()) {
        const at = ranked.map((r) => r[rank]!);
        expect(Math.max(...at) / Math.min(...at)).toBeLessThanOrEqual(OPEN_SPREAD);
      }
      // Inhabitants and sides come from the published map (its kit): the same set, and allies
      // stand next to each other on the ring.
      const kit = mapPreset(id).map!;
      const npcOf = (m: { sectors: Record<string, { owner: string | null }>; players: Record<string, { npc?: string }> }) =>
        Object.values(m.sectors)
          .map((sec) => (sec.owner ? m.players[sec.owner]?.npc : undefined))
          .filter((n): n is NonNullable<typeof n> => !!n)
          .sort();
      expect(npcOf({ sectors: state.planets, players: state.players })).toEqual(npcOf(kit));
      const teams = seats.map((s) => s.team);
      if (teams.some((t) => t !== undefined))
        expect(teams.filter((t, i) => t !== teams[(i + 1) % teams.length]).length).toBe(2);
      // Every seat has the same rear: a star behind each start.
      // A side standing close shares one star (owner 2026-12-03).
      const sides = new Set(seats.map((s) => s.team ?? s.id)).size;
      expect([seats.length, sides]).toContain(planets.filter((p) => p.kind === 'star').length);
      const [min, max] = MAPGEN.boards[id]!.provinces;
      expect(planets.length).toBeGreaterThanOrEqual(min);
      expect(planets.length).toBeLessThanOrEqual(max);
    },
  );
});
