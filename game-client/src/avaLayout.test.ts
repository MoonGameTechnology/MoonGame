import { describe, expect, it } from 'vitest';
import { avaShape, buildStateFromMap } from '../../packages/shared-core/src/index';
import { reseatAvaView } from '../../packages/server/src/avaMapPool';
import { loadAvaMaps, loadShippedData } from '../../packages/server/src/scenario';
import { avaLayout } from './avaLayout';
import { mapPreset } from './mapCatalog';

// M5 (owner 2026-12-03): every format of the corp-battle catalog plays a board the generator
// draws afresh for the battle, with the format's starts and sides; the client's preview
// redraws the same layout from the battle's seed.
const data = loadShippedData();
const { pool } = loadAvaMaps(data);

describe('avaLayout — corp battles on generated boards', () => {
  it('an authored board stays authored', () => {
    expect(avaLayout('ava-duel-1', 'ava:x')).toBeNull();
    expect(avaLayout('nexus', 'ava:x')).toBeNull();
  });

  it.each(
    pool.map(
      (view) =>
        [
          `${view.id} ${avaShape(view)!.slotsPerSide} на ${avaShape(view)!.slotsPerSide}`,
          view,
        ] as const,
    ),
  )(
    '%s: a fresh layout seats the format and replays in the preview',
    (_, view) => {
      const seed = `ava:mu-${Object.keys(view.slots).length}`;
      const fresh = avaLayout(view.id, seed)!;
      const map = reseatAvaView(view, fresh.map, data);
      expect(map).not.toBeNull();
      for (const [slot, { team }] of Object.entries(view.slots))
        expect(map!.slots[slot]!.team).toBe(team);
      const slots = Object.fromEntries(Object.keys(map!.slots).map((k) => [k, { playerId: k }]));
      const state = fresh.dress(buildStateFromMap(map!, data, { slots }));
      expect(state.mapGeography?.seed).toBe(fresh.map.seed);
      // The battle's own map, not the authored one (a reshuffle may keep the places and
      // deal only names and fields)…
      expect(map!.sectors).not.toEqual(view.sectors);
      // …and the preview the players see redraws exactly it.
      const preview = mapPreset(view.id, state.mapGeography!.seed);
      for (const [id, planet] of Object.entries(state.planets))
        expect(
          preview.nodes.find((n) => n.id === id),
          id,
        ).toMatchObject(planet.position);
    },
    30_000,
  );
});
