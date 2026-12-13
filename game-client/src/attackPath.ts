import { rgba } from '../../packages/client/src/holoDraw';
import { fxBreath } from './graphicsPrefs';
import { HOSTILE } from './mapPalette';

export function attackPathColor(now: number): string {
  return rgba(HOSTILE, fxBreath(now, { base: 0.77, amp: 0.14, period: 310 }));
}
