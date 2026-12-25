import { describe, expect, it } from 'vitest';
import { matchMapEdges } from '../../packages/shared-core/src/index';
import { data } from './gameData';
import { MAPGEN } from './mapgenCatalog';
import { generateGalaxy, kitOf } from './galaxyGenerator';
import { networkSeatPlan, newGame } from './matchSetup';

const lanes = (m: Parameters<typeof matchMapEdges>[0]) =>
  matchMapEdges(m, data)
    .paths.map(([a, b]) => (a < b ? a + '|' + b : b + '|' + a))
    .sort();

describe.each(['ffa-20', 'ffa-50'] as const)('reshuffled %s (owner 2026-12-03)', (id) => {
  const kit = kitOf(id);

  it.each(['Vega', 'Lyra'])('keeps the authored roads, renames regions and re-rolls fields on %s', (seed) => {
    const { map } = generateGalaxy(id, seed);
    expect(generateGalaxy(id, seed).map).toEqual(map); // the seed replays
    // The roads are the published map's own: the authored fairness holds as published.
    expect(lanes(map)).toEqual(lanes(kit));
    expect(map.regions.flatMap(r => r.landmarks?.map(l => l.labelKey) ?? []).sort()).toEqual(
      ['data.blind-veil', 'data.shard-crown', 'data.spatial-scar'],
    );
    for (const kind of ['blind_veil', 'rift', 'crystal_field', 'gravity_lens', 'asteroid_cluster'])
      expect(Object.values(map.sectors).some(s => s.kind === kind), kind).toBe(true);
    expect(Object.values(map.sectors).some(s => s.planetType === 'infected_system')).toBe(true);
    expect(Object.keys(map.sectors).sort()).toEqual(Object.keys(kit.sectors).sort());
    // Mirrored: every place moved by the same reflection.
    const k = Object.keys(kit.sectors).find((key) => kit.sectors[key]!.position.x && kit.sectors[key]!.position.y)!;
    const [a, b] = [kit.sectors[k]!.position, map.sectors[k]!.position];
    expect(Math.abs(a.x)).toBe(Math.abs(b.x));
    expect(Math.abs(a.y)).toBe(Math.abs(b.y));
    // Region names dealt anew from the same set.
    const names = map.regions.map((r) => r.labelKey).sort();
    expect(names).toEqual(kit.regions.map((r) => 'region.' + id + '.' + r.id.replace(/_/g, '-')).sort());
    // Fields re-rolled, each as capturable as before; owned places untouched.
    const fields = new Set(Object.values(MAPGEN.fields).map((f) => f.kind));
    let changed = 0;
    for (const [key, was] of Object.entries(kit.sectors)) {
      const now = map.sectors[key]!;
      if (was.owner || !fields.has(was.kind)) {
        expect(now.kind).toBe(was.kind);
        continue;
      }
      expect(data.sectorKinds[now.kind]?.capturable === true).toBe(
        data.sectorKinds[was.kind]?.capturable === true,
      );
      if (now.kind !== was.kind) changed++;
    }
    expect(changed).toBeGreaterThan(20);
  }, 30_000);

  it('a match starts on it, its regions named as reshuffled', () => {
    const seats = networkSeatPlan('ffa', id);
    const state = newGame({ mapId: id, seats, layoutSeed: 'Altair' });
    expect(Object.keys(state.planets)).toHaveLength(Object.keys(kit.sectors).length);
    expect(state.mapGeography?.regions.map((r) => r.labelKey)).toEqual(
      generateGalaxy(id, 'Altair').map.regions.map((r) => r.labelKey),
    );
    for (const seat of seats) expect(state.planets[seat.start]!.owner).toBe(seat.id);
  }, 30_000);
});
