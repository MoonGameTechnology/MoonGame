import { describe, expect, it } from 'vitest';
import { MAPGEN, biomeOf, parseMapgenCatalog, pickField, type MapgenCatalog } from './mapgenCatalog';

const copy = (): MapgenCatalog => JSON.parse(JSON.stringify(MAPGEN)) as MapgenCatalog;

describe('каталог генератора (data/mapgen.json)', () => {
  it('каждый вид и тип местности есть в игровых данных', () => {
    expect(() => parseMapgenCatalog(copy())).not.toThrow();
  });

  it('опечатка в виде падает сразу, а не посреди матча', () => {
    const bad = copy();
    bad.fields.nebula!.kind = 'nebulla';
    expect(() => parseMapgenCatalog(bad)).toThrow('E_MAPGEN');
    const noStars = copy();
    noStars.stars = [];
    expect(() => parseMapgenCatalog(noStars)).toThrow('E_MAPGEN');
  });

  it('удалённый тип не выпадает, вес меняет частоту', () => {
    const c = copy();
    delete c.fields.ion_storm;
    const picks = Array.from({ length: 200 }, (_, i) => pickField(c, i / 200).kind);
    expect(picks).not.toContain('ion_storm');
    const heavy = copy();
    heavy.fields = { void: { ...heavy.fields.void!, weight: 3 }, nebula: { ...heavy.fields.nebula!, weight: 1 } };
    const share = Array.from({ length: 400 }, (_, i) => pickField(heavy, i / 400).kind).filter((k) => k === 'empty').length;
    expect(share).toBe(300);
  });

  it('среда области — по окончанию имени; убранный тип среды — область без своей среды', () => {
    expect(biomeOf(MAPGEN, 'region.ffa-20.orin-nebula')?.kind).toBe('nebula');
    expect(biomeOf(MAPGEN, 'region.ffa-20.morven-expanse')?.kind).toBe('empty');
    const c = copy();
    delete c.fields.nebula;
    expect(biomeOf(c, 'region.ffa-20.orin-nebula')).toBeUndefined();
  });
});
