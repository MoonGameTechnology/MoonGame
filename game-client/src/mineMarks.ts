import type { XY } from './fireEffects';

// An air strike can remove a mine from the snapshot before shuttle.hit reaches
// the renderer. The previous map frame is the only source of that gone marker.
const visibleMines = new Map<string, { owner: string; viewer: string; point: XY }>();

export function resetMineMarks(): void {
  visibleMines.clear();
}

export function rememberMineMark(id: string, owner: string, viewer: string, point: XY): void {
  visibleMines.set(id, { owner, viewer, point });
}

export function lastMineMark(id: string, owner: string | null | undefined, viewer: string): XY | undefined {
  const mark = visibleMines.get(id);
  return mark && mark.owner === owner && mark.viewer === viewer ? mark.point : undefined;
}
