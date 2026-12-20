import { describe, expect, it } from 'vitest';
import type { BuildingDef } from '../../packages/shared-core/src/index';
import { planetRadar, type RadarBuilding } from './sensorScale';

const здание = (radarRange: number, upgrades: number[] = []): BuildingDef =>
  ({
    radarRange,
    upgrades: upgrades.map((r) => ({ radarRange: r })),
  }) as unknown as BuildingDef;
const каталогЗданий =
  (m: Record<string, BuildingDef>) =>
  (t: string): BuildingDef | undefined =>
    m[t];

describe('радиус радара планеты', () => {
  it('неизвестное здание слышит на 0 (умолчание схемы), а не даёт дальность даром', () => {
    expect(planetRadar([{ type: 'из-будущего', level: 9 }], каталогЗданий({}))).toBe(0);
  });
  const кат = каталогЗданий({
    radar: здание(10, [20, 30]),
    dish: здание(15),
    mine: здание(0),
  });
  it('без построек мир глух', () => {
    expect(planetRadar([], кат)).toBe(0);
  });
  it('две антенны НЕ складываются — берётся лучшая', () => {
    const b: RadarBuilding[] = [
      { type: 'radar', level: 1 },
      { type: 'dish', level: 1 },
    ];
    expect(planetRadar(b, кат)).toBe(15);
  });
  it('три одинаковых антенны не дальше одной', () => {
    const одна = planetRadar([{ type: 'dish', level: 1 }], кат);
    const три = planetRadar(
      [
        { type: 'dish', level: 1 },
        { type: 'dish', level: 1 },
        { type: 'dish', level: 1 },
      ],
      кат,
    );
    expect(три).toBe(одна);
  });
  it('уровень учитывается: прокачанный радар слышит дальше', () => {
    expect(planetRadar([{ type: 'radar', level: 1 }], кат)).toBe(10);
    expect(planetRadar([{ type: 'radar', level: 2 }], кат)).toBe(20);
    expect(planetRadar([{ type: 'radar', level: 3 }], кат)).toBe(30);
  });
  it('прокачанный массив побеждает лучший по первому уровню', () => {
    const b: RadarBuilding[] = [
      { type: 'radar', level: 3 },
      { type: 'dish', level: 1 },
    ];
    expect(planetRadar(b, кат)).toBe(30);
  });
  it('нерадарное здание слух не портит', () => {
    const b: RadarBuilding[] = [
      { type: 'mine', level: 1 },
      { type: 'dish', level: 1 },
    ];
    expect(planetRadar(b, кат)).toBe(15);
  });
});
