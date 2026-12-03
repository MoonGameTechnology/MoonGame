import { describe, expect, it } from 'vitest';
import { generateGalaxy } from './galaxyGenerator';
import { mapPreset, primeLayout } from './mapCatalog';
import { serverLayout } from './serverLayout';

// M5.3: the seat preview takes the layout the server drew, checked, instead of redrawing it.
const drawn = generateGalaxy('ffa-4', 'match-7');
const wire = (): unknown => JSON.parse(JSON.stringify(drawn));

describe('serverLayout — the server-drawn board, checked', () => {
  it('takes the board asked for, as it travelled', () => {
    expect(serverLayout(wire(), 'ffa-4', drawn.map.seed)).toEqual(drawn);
  });

  it('refuses another board or seed, a broken map, or a junction to nowhere', () => {
    expect(serverLayout(wire(), 'ffa-14', drawn.map.seed)).toBeNull();
    expect(serverLayout(wire(), 'ffa-4', 'other')).toBeNull();
    expect(serverLayout({ map: { id: 'ffa-4' }, junctions: {} }, 'ffa-4', drawn.map.seed)).toBeNull();
    expect(serverLayout('nope', 'ffa-4', drawn.map.seed)).toBeNull();
    const lost = wire() as { junctions: Record<string, { exits: string[] }> };
    const first = Object.values(lost.junctions)[0];
    if (first) {
      first.exits = ['nowhere'];
      expect(serverLayout(lost, 'ffa-4', drawn.map.seed)).toBeNull();
    }
    expect(serverLayout({ map: wire() && drawn.map, junctions: null }, 'ffa-4', drawn.map.seed)).toBeNull();
  });
});

describe('primeLayout — a layout drawn elsewhere is the preview\'s', () => {
  it('mapPreset answers with it, under the seed asked for and the seed it carries', () => {
    const fake = { map: { ...drawn.map, seed: 'derived/2' }, junctions: drawn.junctions };
    const preset = primeLayout('ffa-4', 'asked', fake);
    expect(mapPreset('ffa-4', 'asked')).toBe(preset);
    expect(mapPreset('ffa-4', 'derived/2')).toBe(preset);
    expect(preset.map).toBe(fake.map);
    expect(preset.nodes.filter((n) => n.id.startsWith('junction~'))).toHaveLength(Object.keys(drawn.junctions).length);
  });
});
