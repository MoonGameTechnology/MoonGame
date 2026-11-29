import { guideScenario, GUIDE_ASSAULT } from './firstMatchGuide';
import type { GameData, GameState } from '../packages/shared-core/src/index';

export const GALACTIC_LESSONS = ['outpost', 'research', 'repair', 'air', 'landing'] as const;
export type GalacticLesson = (typeof GALACTIC_LESSONS)[number];

export function lessonScenario(
  input: GameState,
  me: string,
  data: GameData,
  lesson: GalacticLesson,
): GameState {
  const state = guideScenario(input, me, data);
  const home = Object.values(state.planets).find((p) => p.owner === me && p.kind === 'planet')!;
  const fleet = Object.values(state.fleets).find((f) => f.owner === me && f.location === home.id)!;
  const target = state.planets[GUIDE_ASSAULT]!;
  // Each exercise starts a fresh simulation. Weapons need a visible target inside real range.
  if (lesson === 'air' || lesson === 'repair' || lesson === 'landing') {
    target.position = { x: home.position.x + 95, y: home.position.y + 25 };
  }
  fleet.units = [
    {
      unit: lesson === 'landing' ? 'shuttle_carrier' : 'frigate',
      count: lesson === 'repair' ? 4 : 1,
    },
  ];
  if (lesson === 'repair') {
    fleet.location = target.id;
    fleet.units[0]!.hp = (data.units.frigate!.stats.hp ?? 1) * 3;
    state.fleets.lesson_patrol = {
      id: 'lesson_patrol',
      owner: 'npc-guild',
      location: target.id,
      movement: null,
      traits: [],
      units: [{ unit: 'scout', count: 1 }],
    };
  }
  if (lesson === 'air') {
    home.buildings.push({ type: 'spaceport', level: 1, hp: data.buildings.spaceport!.hp });
    home.hangar = [
      { id: 'lesson-wing', units: [{ unit: 'bomber', count: 2 }] },
      { id: 'lesson-missile', units: [{ unit: 'cruise_missile', count: 2 }] },
    ];
    target.owner = 'npc-guild';
  }
  if (lesson === 'landing') home.garrison = [{ unit: 'militia', count: 12 }];
  const wallet = state.players[me]!.resources;
  for (const resource of ['credits', 'metal', 'energy', 'microelectronics']) {
    wallet[resource] = (wallet[resource] ?? 0) + 1800;
  }
  return state;
}

export function readQualifications(raw: string | null): GalacticLesson[] {
  try {
    const ids: unknown = JSON.parse(raw ?? '[]');
    return GALACTIC_LESSONS.filter((id) => Array.isArray(ids) && ids.includes(id));
  } catch {
    return [];
  }
}
