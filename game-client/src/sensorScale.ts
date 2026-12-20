// The shared core classifies fleet emissions. The client draws a planet's radar radius.
import { buildingLevel, type BuildingDef } from '../../packages/shared-core/src/index';

/** Одно построенное здание мира: чем оно является и какого уровня. */
export interface RadarBuilding {
  type: string;
  level: number;
}

/** Дальность, которую мир слышит: лучший из его массивов, 0 — ни одного. */
export function planetRadar(
  buildings: readonly RadarBuilding[],
  buildingDef: (type: string) => BuildingDef | undefined,
): number {
  let r = 0;
  for (const b of buildings) {
    const def = buildingDef(b.type);
    if (def) r = Math.max(r, buildingLevel(def, b.level).radarRange);
  }
  return r;
}
