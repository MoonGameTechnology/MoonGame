import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { commerceOffers, registerCommerceOffersRoute } from './commerceCatalog';
import { loadMetaEconomyCatalog, withoutConsumableCards } from './metaEconomyCatalog';
import { loadShippedData } from './scenario';

describe('published Commerce content contract', () => {
  it('matches the independent Meta entitlement allowlist and disclosed rewarded limit', () => {
    const meta = withoutConsumableCards(loadMetaEconomyCatalog(loadShippedData()));
    const offers = commerceOffers();
    expect(offers.map((offer) => offer.productId).sort()).toEqual(
      Object.keys(meta.commerce.products).sort(),
    );
    for (const offer of offers) {
      const product = meta.commerce.products[offer.productId]!;
      expect(offer.catalogVersion).toBe(meta.version);
      expect(offer.source).toBe(product.source);
      expect(offer.contents).toEqual({
        soulbound: true,
        ...(product.materials ? { materials: product.materials } : {}),
        ...(product.module ? { moduleId: product.module } : {}),
        ...(product.premiumSeason ? { seasonId: product.premiumSeason } : {}),
        ...(product.sovereigns ? { sovereigns: product.sovereigns } : {}),
        ...(product.bonusSovereigns ? { bonusSovereigns: product.bonusSovereigns } : {}),
      });
      // A rewarded product with its own count discloses its own limit (TEC-8).
      expect(offer.dailyLimit).toBe(
        offer.source === 'rewarded_ad' ? (product.dailyAdLimit ?? meta.commerce.dailyAdLimit) : undefined,
      );
      expect(offer.available).toBe(false);
      expect(offer.price).toBeUndefined();
    }
  });
});

describe('pack list prices (TEC-10)', () => {
  it('every Sovereign pack lists RUB, USD and EUR, and a bigger pack is never dearer per ◆', () => {
    const packs = commerceOffers().filter((o) => o.contents.sovereigns);
    expect(packs).toHaveLength(6);
    for (const currency of ['RUB', 'USD', 'EUR'] as const) {
      const perSovereign = packs.map((o) => {
        const price = o.listPrices!.find((p) => p.currency === currency)!.amountMinor;
        return price / (o.contents.sovereigns! + (o.contents.bonusSovereigns ?? 0));
      });
      expect([...perSovereign].sort((a, b) => b - a)).toEqual(perSovereign);
    }
    expect(packs[0]!.listPrices).toEqual([
      { amountMinor: 9900, currency: 'RUB' },
      { amountMinor: 99, currency: 'USD' },
      { amountMinor: 99, currency: 'EUR' },
    ]);
    // A list price is a reference: nothing is for sale until a provider is configured.
    expect(packs.every((o) => o.price === undefined && !o.available)).toBe(true);
  });
});

describe('GET /commerce/offers', () => {
  it('serves the catalog uncached', async () => {
    const app = Fastify();
    registerCommerceOffersRoute(app);
    const res = await app.inject({ method: 'GET', url: '/commerce/offers' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ offers: commerceOffers() });
    await app.close();
  });
});
