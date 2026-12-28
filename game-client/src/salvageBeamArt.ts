import type { RoadPoint } from '../../packages/shared-core/src/index';
import { smooth } from './roadClash';

const gold = '#ffca70';

// Only screen-space flecks. They are neither new targets nor persistent objects on the map.
export function paintSalvage(g: CanvasRenderingContext2D, from: RoadPoint, to: RoadPoint, t: number, label: string): void {
  const x = from.x - to.x, y = from.y - to.y;
  const distance = Math.hypot(x, y);
  // Don't stretch a beam across the map after a jump, a long catch-up or a zoom.
  if (distance > 172) return;
  const alpha = smooth(t / 0.1) * smooth((1 - t) / 0.18);
  const reach = Math.max(34, distance);
  g.save();
  g.translate(to.x, to.y);
  g.save();
  g.rotate(distance > 2 ? Math.atan2(y, x) : -0.5);
  const light = g.createLinearGradient(6, 0, reach + 9, 0);
  light.addColorStop(0, '#ffbe5959');
  light.addColorStop(1, '#ffbe5900');
  g.fillStyle = light;
  g.globalAlpha = alpha * smooth((0.79 - t) / 0.2);
  g.beginPath();
  g.moveTo(6, 0);
  g.lineTo(reach + 9, -17);
  g.lineTo(reach + 9, 17);
  g.fill();
  g.strokeStyle = gold;
  g.lineWidth = 0.85;
  for (let i = 0; i < 3; i++) {
    const u = (t * 1.8 + i / 3) % 1;
    const r = 16 * (1 - u), dx = 6 + (reach - 6) * (1 - u);
    g.globalAlpha = 0.8 * alpha * Math.sin(Math.PI * u) * smooth((0.8 - t) / 0.22);
    g.beginPath();
    g.moveTo(dx, -r);
    g.quadraticCurveTo(dx - r * 0.72, 0, dx, r);
    g.stroke();
  }
  for (let i = 0; i < 17; i++) {
    const u = Math.max(0, (t - (i * 13 % 17) / 48) / 0.42);
    if (u >= 1) continue;
    const angle = 2.4 * i + t * 0.2;
    const r = 6 + (i * 7 % 13);
    const dx = (reach + r * Math.cos(angle)) * (1 - u * u);
    const dy = r * Math.sin(angle) * (1 - u * u);
    g.globalAlpha = alpha * smooth((1 - u) * 5);
    g.fillStyle = u > 0 ? gold : '#9db8c8';
    g.beginPath();
    g.moveTo(dx + i % 3 + u * 5, dy - 1);
    g.lineTo(dx - 1.6, dy);
    g.lineTo(dx + 0.8, dy + 1.5);
    g.fill();
  }
  g.restore();
  if (t > 0.56) {
    g.globalAlpha = alpha * smooth((t - 0.56) / 0.13);
    g.font = 'bold 12px system-ui';
    g.textAlign = 'center';
    g.lineWidth = 3;
    g.strokeStyle = '#061019';
    g.fillStyle = gold;
    g.strokeText(label, 0, -22 - t * 8, 118);
    g.fillText(label, 0, -22 - t * 8, 118);
  }
  g.restore();
}
