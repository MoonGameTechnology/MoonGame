export const TRAINING_BLOCKS = [
  ['navigation', 'mining'],
  ['science', 'shipyard'],
  ['combat', 'docking'],
  ['sortie', 'missile'],
  ['transport', 'assault'],
] as const;
export const PRACTICE_LESSONS = TRAINING_BLOCKS.flat();
export const ACADEMY_ACTS = ['first-landing', 'hold-yard', 'flagship-support'] as const;
export type AcademyAct = (typeof ACADEMY_ACTS)[number];
export const isAcademyAct = (id: unknown): id is AcademyAct =>
  ACADEMY_ACTS.some((act) => act === id);
export const GALACTIC_LESSONS = [...ACADEMY_ACTS, ...PRACTICE_LESSONS] as const;
export const academyComplete = (done: (id: GalacticLesson) => boolean) =>
  PRACTICE_LESSONS.every(done);
export type GalacticLesson = (typeof GALACTIC_LESSONS)[number];
export const isGalacticLesson = (id: unknown): id is GalacticLesson =>
  GALACTIC_LESSONS.some((lesson) => lesson === id);

export function lessonForMap(mapId: string | undefined): GalacticLesson | undefined {
  const id = mapId?.startsWith('training-') ? mapId.slice(9) : undefined;
  return isGalacticLesson(id) ? id : undefined;
}
