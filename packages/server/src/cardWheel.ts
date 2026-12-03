import { randomInt } from 'node:crypto';
import { wheelResourceId, wheelSpeedId, wheelUniversalId, wheelCurrencies, WHEEL_ODDS_BASE, type WheelWalletPrize, type CardWheelView, type WheelKind } from '@void/protocol';

/** Weight intervals are half-open: a boundary belongs to the next tier. */
export function drawWheelCard(
  wheel: CardWheelView,
  kind: WheelKind,
  draw: (max: number) => number = randomInt,
): { cardId: string; quantity: number } | WheelWalletPrize {
  if (wheel.currencyPrizes?.length) {
    let roll = draw(WHEEL_ODDS_BASE);
    for (const currency of wheelCurrencies) for (const prize of wheel.currencyPrizes) {
      if (roll < prize.basisPoints) return { currency, amount: prize.amount };
      roll -= prize.basisPoints;
    }
  }
  let index = draw(wheel.tiers.reduce((sum, tier) => sum + tier.weight, 0));
  for (const tier of wheel.tiers) {
    if (index < tier.weight) {
      if (kind === 'speedup') return { cardId: wheelSpeedId(tier.minutes), quantity: tier.quantity };
      const resource = wheel.resources[draw(wheel.resources.length + (wheel.universal ? 1 : 0))];
      return { cardId: resource ? wheelResourceId(resource, tier.minutes) : wheelUniversalId(tier.minutes), quantity: tier.quantity };
    }
    index -= tier.weight;
  }
  throw new Error('E_META_WHEEL');
}
