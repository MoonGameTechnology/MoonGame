import type { FastifyInstance } from 'fastify';
import { CONSUMABLE_CARDS_ENABLED, type CommerceOffer } from '@void/protocol';

export const COMMERCE_CATALOG_VERSION = 'meta-v0.3';
const PRODUCTS = [
  'supply_personal',
  'module_shield_booster',
  'frontier_fleet_premium',
  'rewarded_supply',
  'rewarded_speedup',
  'sovereigns_100',
  'sovereigns_330',
  'sovereigns_690',
  'sovereigns_1440',
  'sovereigns_3125',
  'sovereigns_7800',
] as const;
export type CommerceProductId = (typeof PRODUCTS)[number];
export const commerceProductEnabled = (id: string): boolean =>
  CONSUMABLE_CARDS_ENABLED || id !== 'rewarded_speedup';
export const COMMERCE_PRODUCTS = PRODUCTS.filter(commerceProductEnabled);

/** Sovereign packs ◆: base amount and the gift on top (`data/metaEconomy.json` mirrors it). */
const SOVEREIGN_PACKS: Partial<Record<CommerceProductId, [number, number]>> = {
  sovereigns_100: [100, 0],
  sovereigns_330: [300, 30],
  sovereigns_690: [600, 90],
  sovereigns_1440: [1200, 240],
  sovereigns_3125: [2500, 625],
  sovereigns_7800: [6000, 1800],
};

/** List prices of the packs in RUB / USD / EUR minor units (TEC-10, roadmap §0: the owner left
 *  the choice to us — 100 ◆ = 99 ₽ = $0.99 = €0.99, bigger packs cheaper per ◆ by their gift). */
const LIST_PRICES: Partial<Record<CommerceProductId, [number, number, number]>> = {
  sovereigns_100: [9900, 99, 99],
  sovereigns_330: [29900, 299, 299],
  sovereigns_690: [59900, 599, 599],
  sovereigns_1440: [119000, 1199, 1199],
  sovereigns_3125: [249000, 2499, 2499],
  sovereigns_7800: [599000, 5999, 5999],
};

/** No invented real-money prices: unconfigured products remain unavailable. */
export function commerceOffers(): CommerceOffer[] {
  return COMMERCE_PRODUCTS.map((productId) => {
    const pack = SOVEREIGN_PACKS[productId];
    return {
      productId,
      catalogVersion: COMMERCE_CATALOG_VERSION,
      source: productId.startsWith('rewarded_') ? 'rewarded_ad' : 'payment',
      nameKey: `commerce.offer.${productId}.name`,
      contentsKey: `commerce.offer.${productId}.contents`,
      contents: {
        soulbound: true,
        ...(productId === 'supply_personal'
          ? {
              materials: {
                ferroalloys: 5,
                technical_composites: 3,
                control_circuits: 3,
                energy_cells: 2,
              },
            }
          : {}),
        ...(productId === 'rewarded_supply'
          ? {
              materials: {
                ferroalloys: 2,
                technical_composites: 2,
                control_circuits: 1,
                energy_cells: 1,
              },
            }
          : {}),
        ...(productId === 'rewarded_speedup'
          ? { materials: { card_speed_15m: 1 } as Record<string, number> }
          : {}),
        ...(productId === 'module_shield_booster' ? { moduleId: 'shield_booster' } : {}),
        ...(productId === 'frontier_fleet_premium' ? { seasonId: 'frontier_fleet_2026' } : {}),
        ...(pack ? { sovereigns: pack[0], ...(pack[1] ? { bonusSovereigns: pack[1] } : {}) } : {}),
      },
      ...(productId === 'rewarded_supply' ? { dailyLimit: 2 } : {}),
      ...(productId === 'rewarded_speedup' ? { dailyLimit: 3 } : {}),
      ...(LIST_PRICES[productId]
        ? {
            listPrices: (['RUB', 'USD', 'EUR'] as const).map((currency, i) => ({
              amountMinor: LIST_PRICES[productId]![i]!,
              currency,
            })),
          }
        : {}),
      available: false,
      unavailableReason: 'E_COMMERCE_UNAVAILABLE',
    };
  });
}

/** The public offer list both hosts serve to the store screen. */
export function registerCommerceOffersRoute(app: FastifyInstance): void {
  app.get('/commerce/offers', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return { offers: commerceOffers() };
  });
}
