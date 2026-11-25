import { strikeAim } from './interaction';

// Only labels actually drawn in the current missile aim can receive a target tap.
const aimLabels: { id: string; x: number; y: number; width: number }[] = [];

export function drawWorldLabel(cx: CanvasRenderingContext2D, id: string, text: string, x: number, y: number): void {
  cx.fillText(text, x, y);
  if (strikeAim?.missile) aimLabels.push({ id, x, y, width: cx.measureText(text).width });
}

export function missileWorldLabelAt(x: number, y: number): string | undefined {
  for (let i = aimLabels.length - 1; i >= 0; i--) {
    const l = aimLabels[i]!;
    if (x >= l.x && x <= l.x + l.width && y >= l.y - 10 && y <= l.y + 5) return l.id;
  }
  return undefined;
}

export function clearWorldLabels(): void {
  aimLabels.length = 0;
}
