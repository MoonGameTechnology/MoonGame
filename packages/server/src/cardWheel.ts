import { randomInt } from 'node:crypto';
import { wheelResourceId, wheelSpeedId, type CardWheelView, type WheelKind } from '@void/protocol';

/** Weight intervals are half-open: a boundary belongs to the next tier. */
export function drawWheelCard(
  wheel: CardWheelView,
  kind: WheelKind,
  draw: (max: number) => number = randomInt,
): { cardId: string; quantity: number } {
  let index = draw(wheel.tiers.reduce((sum, tier) => sum + tier.weight, 0));
  for (const tier of wheel.tiers) {
    if (index < tier.weight) {
      const cardId =
        kind === 'speedup'
          ? wheelSpeedId(tier.minutes)
          : wheelResourceId(wheel.resources[draw(wheel.resources.length)]!, tier.minutes);
      return { cardId, quantity: tier.quantity };
    }
    index -= tier.weight;
  }
  throw new Error('E_META_WHEEL');
}
