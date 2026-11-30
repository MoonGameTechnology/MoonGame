export const TRAINING_BLOCKS = [
  ['navigation', 'mining'],
  ['science', 'shipyard'],
  ['combat', 'docking'],
  ['sortie', 'missile'],
  ['transport', 'assault'],
] as const;
export const GALACTIC_LESSONS = TRAINING_BLOCKS.flat();
export type GalacticLesson = (typeof GALACTIC_LESSONS)[number];
export const isGalacticLesson = (id: unknown): id is GalacticLesson =>
  GALACTIC_LESSONS.some((lesson) => lesson === id);

export function lessonForMap(mapId: string | undefined): GalacticLesson | undefined {
  const id = mapId?.startsWith('training-') ? mapId.slice(9) : undefined;
  return isGalacticLesson(id) ? id : undefined;
}
