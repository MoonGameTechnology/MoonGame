/** Draw a compact flight in course-relative screen pixels. Each callback draws one
 * hull at the local origin, nose to the right. A single hull keeps its usual size. */
export function drawFlightFormation(
  ctx: CanvasRenderingContext2D, count: number, drawHull: (index: number) => void,
): void {
  if (count === 1) { drawHull(0); return; }
  const scale = count === 2 ? 0.8 : count <= 5 ? 0.62 : 0.52;
  const columns = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    let x: number;
    let y: number;
    if (count <= 5) {
      // Odd wings have a leader, even wings form pairs on either side.
      const offset = count % 2 ? Math.ceil(i / 2) : Math.floor(i / 2) + 0.5;
      x = (Math.floor(count / 2) / 2 - offset) * 9;
      y = (i % 2 ? -1 : 1) * offset * (count === 2 ? 11 : 7);
    } else {
      const row = Math.floor(i / columns);
      x = (i % columns - (Math.min(columns, count - row * columns) - 1) / 2) * 11;
      y = (row - (Math.ceil(count / columns) - 1) / 2) * 8;
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    drawHull(i);
    ctx.restore();
  }
}
