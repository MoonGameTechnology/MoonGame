/**
 * Price corridor of a card on the market (TEC-9, `docs/time-economy-roadmap.md`): an earned
 * card sells for 50–150% of its face value in Warrants ⌖, so value is not moved between accounts
 * at absurd prices. Face value = hours × ⌖ per reference hour × quantity. Bought and advertised
 * cards never reach the market (soulbound), so only earned ones meet this rule.
 */
export const CARD_PRICE_FLOOR = 0.5;
export const CARD_PRICE_CEILING = 1.5;

/** The allowed total price for `quantity` cards, or `null` when the material is not a card. */
export function cardPriceBand(
  card: { hours: number } | undefined,
  quantity: number,
  warrantsPerHour: number,
): { min: number; max: number } | null {
  if (!card) return null;
  const face = card.hours * warrantsPerHour * quantity;
  const min = Math.max(1, Math.ceil(face * CARD_PRICE_FLOOR - 1e-9));
  return { min, max: Math.max(min, Math.floor(face * CARD_PRICE_CEILING + 1e-9)) };
}
