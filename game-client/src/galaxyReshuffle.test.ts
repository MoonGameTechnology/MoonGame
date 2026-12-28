import { describe, expect, it } from 'vitest';
import { matchMapEdges } from '../../packages/shared-core/src/index';
import { regionKey } from '../../decisions/regionName';
import { data } from './gameData';
import { MAPGEN } from './mapgenCatalog';
import { generateGalaxy, kitOf, reshuffleKit } from './galaxyGenerator';
import { makeReshuffleCandidate } from './galaxyReshuffle';
import { sessionSeatLayout } from './sessionSeats';
import { networkSeatPlan, newGame } from './matchSetup';

const lanes = (m: Parameters<typeof matchMapEdges>[0]) =>
  matchMapEdges(m, data)
    .paths.map(([a, b]) => (a < b ? a + '|' + b : b + '|' + a))
    .sort();

describe.each(['ffa-20', 'ffa-50'] as const)('reshuffled %s (owner 2026-12-03)', (id) => {
  it.each(['Vega', 'region-02'])('keeps the authored roads, renames regions and re-rolls fields on %s', (seed) => {
    const kit = reshuffleKit(id, seed);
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
    // Names move within a family. A singleton (graveyard, core) never moves.
    const names = kit.regions.map(r => regionKey(id, r.id));
    const shuffled = map.regions.map(r => r.labelKey);
    expect(shuffled).not.toEqual(names);
    expect(shuffled.map(name => name!.split('-').at(-1))).toEqual(names.map(name => name.split('-').at(-1)));
    expect(shuffled.sort()).toEqual(names.sort());
    // Include the exploration overlay: no typed world or metal site can be lost.
    const fields = new Set(Object.values(MAPGEN.fields).map((f) => f.kind));
    let changed = 0;
    let crystals = 0;
    for (const [key, was] of Object.entries(kit.sectors)) {
      const now = map.sectors[key]!;
      expect(now.terrain, key).toBe(was.terrain);
      if (!was.owner) expect(now.planetType, key).toBe(was.planetType);
      if (was.planetType === 'crystalline') {
        expect(now).toMatchObject({ kind: 'dead_world', terrain: 'dust_lane' });
        crystals++;
      }
      if (data.sectorKinds[was.kind]?.buildable) {
        expect(data.sectorKinds[now.kind]?.buildable, key).toBe(true);
        expect(data.sectorKinds[now.kind]?.allowedBuildings, key).toEqual(data.sectorKinds[was.kind]?.allowedBuildings);
      }
      if (was.owner || was.planetType || !fields.has(was.kind) || was.kind === 'debris_field' || was.kind === 'ion_storm') {
        expect(now.kind).toBe(was.kind);
        continue;
      }
      expect(data.sectorKinds[now.kind]?.capturable === true).toBe(
        data.sectorKinds[was.kind]?.capturable === true,
      );
      if (now.kind !== was.kind) changed++;
    }
    expect(crystals).toBe(id === 'ffa-20' ? 6 : 15);
    expect(changed).toBeGreaterThan(20);
  }, 30_000);

  it('keeps the economy and region cores independent of display names', () => {
    const seed = 'region-01';
    const kit = reshuffleKit(id, seed);
    const { map } = makeReshuffleCandidate(id, seed, kit);
    const renamed = {
      ...kit,
      regions: kit.regions.map((r, i) => ({
        ...r, labelKey: regionKey(id, kit.regions[(i + 1) % kit.regions.length]!.id),
      })),
    };
    expect(makeReshuffleCandidate(id, seed, renamed).map.sectors).toEqual(map.sectors);
    for (const [key, was] of Object.entries(kit.sectors)) {
      const now = map.sectors[key]!;
      if (was.kind === now.kind) continue;
      expect([was.kind, now.kind].sort()).toEqual(['asteroid', 'dead_world']);
      expect(was.planetType).toBeUndefined();
      expect(was.owner).toBeNull();
      expect(['empty_space', 'deep_void']).toContain(was.terrain);
      expect(data.sectorKinds[now.kind]?.scoreValue).toBe(data.sectorKinds[was.kind]?.scoreValue);
    }
  });

  it('a match starts on it, its regions named as reshuffled', () => {
    const kit = reshuffleKit(id, 'Altair');
    const seats = networkSeatPlan('ffa', id);
    const state = newGame({ mapId: id, seats, layoutSeed: 'Altair' });
    expect(Object.keys(state.planets)).toHaveLength(Object.keys(kit.sectors).length);
    expect(state.mapGeography?.regions.map((r) => r.labelKey)).toEqual(
      generateGalaxy(id, 'Altair').map.regions.map((r) => r.labelKey),
    );
    for (const seat of seats) expect(state.planets[seat.start]!.owner).toBe(seat.id);
  }, 30_000);
});

it('previews the original network and mirror for an existing FFA-20 without exposing a dark map', () => {
  const seats = networkSeatPlan('ffa', 'ffa-20');
  const state = newGame({ mapId: 'ffa-20', seats });
  const seed = 'existing-session';
  state.mapGeography = { version: 1, seed, regions: kitOf('ffa-20').regions };
  const expected = makeReshuffleCandidate('ffa-20', seed, kitOf('ffa-20')).map;
  const preview = () => sessionSeatLayout(state, 'ffa', new Map()).layoutSeed;
  const key = preview()!;
  const { map } = generateGalaxy('ffa-20', key);
  expect(map.seed).toBe(key);
  expect(lanes(map)).toEqual(lanes(expected));
  for (const [k,p] of Object.entries(expected.sectors))
    expect(map.sectors[k]!.position).toEqual(p.position);
  expect(state.mapGeography.seed).toBe(seed);
  state.match.darkFog = true;
  expect(preview()).toBeUndefined();
});
