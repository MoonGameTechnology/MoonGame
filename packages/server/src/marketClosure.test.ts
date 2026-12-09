import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { MemoryArsenalStore, MemoryDropStore } from './store';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { MemoryMetaMarket } from './metaMarket';
import { registerMetaMarketApi } from './metaMarketApi';

const grant = (arsenal: MemoryArsenalStore, itemId: string): Promise<unknown> =>
  arsenal.grant({
    itemId,
    accountId: 'seller',
    kind: 'module',
    form: 'instance',
    defId: 'ion_engine',
    soulbound: false,
    origin: 'drop',
    acquiredAt: 1,
  });

describe('спрятанный аукцион (market.closed, резолюция 2026-12-09)', () => {
  it('возвращает выставленное владельцам и отбивает новые сделки, кошелёк читается', async () => {
    const arsenal = new MemoryArsenalStore();
    await grant(arsenal, 'fixed');
    await grant(arsenal, 'timed');
    const market = new MemoryMetaMarket(arsenal, () => 1, 500);
    const economy = new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), market);
    market.setEconomy(economy);
    await economy.transaction(['seller'], async (tx) => {
      tx.account('seller').materials.push({
        lotId: 'earned',
        materialId: 'ferroalloys',
        quantity: 20,
        soulbound: false,
        source: 'match',
        sourceId: 'match-1',
        acquiredAt: 1,
      });
    });
    // Рынок до закрытия: лот по цене, торги со ставкой, карточки и заказ на покупку.
    expect((await market.list('seller', 'seller', 'fixed', 100)).ok).toBe(true);
    const auctions = market.auctionHouse();
    const opened = await auctions.open('seller', 'seller', 'timed', 400, undefined, 12, 20);
    if (!opened.ok) throw new Error(opened.code);
    expect((await auctions.bid('bidder', 'bidder', opened.listing.id, 400, 't1')).ok).toBe(true);
    expect((await market.listMaterials('seller', 'seller', 'ferroalloys', 10, 20, 'm1')).ok).toBe(true);
    const placed = await market
      .orderBook()
      .place('buyer', 'buyer', 'module:blueprint:ion_engine', 30, 3, 'o1');
    expect(placed.ok).toBe(true);
    expect([await market.balance('bidder'), await market.balance('buyer')]).toEqual([100, 410]);

    const changed: string[] = [];
    const app = Fastify();
    registerMetaMarketApi(app, {
      market,
      closed: true,
      onChanged: (identity) => {
        changed.push(identity.accountId);
        return Promise.resolve();
      },
      identify: (r: FastifyRequest) => {
        const login = r.headers['x-user'];
        return Promise.resolve(typeof login === 'string' ? { accountId: login, login } : null);
      },
    });
    try {
      const view = await app.inject({ url: '/meta-market', headers: { 'x-user': 'bidder' } });
      expect(view.json()).toMatchObject({ balance: 500, listings: [], auctions: [], materialListings: [] });
      expect(await market.balance('buyer')).toBe(500);
      expect(await market.orderBook().all()).toEqual([]);
      const materials = await economy.transaction(['seller'], async (tx) =>
        tx.account('seller').materials.reduce((n, lot) => n + lot.quantity, 0),
      );
      expect(materials).toBe(20);
      expect((await arsenal.get('timed'))?.accountId).toBe('seller');
      expect(await market.hasListedItem('fixed')).toBe(false);
      expect(changed.sort()).toEqual(['bidder', 'buyer', 'seller']);

      const post = (url: string, payload: object) =>
        app.inject({ method: 'POST', url, headers: { 'x-user': 'seller' }, payload });
      for (const [url, payload] of [
        ['/meta-market/list', { itemId: 'fixed', price: 100 }],
        ['/meta-market/auction/open', { itemId: 'timed', start: 50, hours: 12 }],
        ['/meta-market/order', { key: 'module:instance:ion_engine', price: 1, quantity: 1, requestId: 'r' }],
        ['/meta-market/material/list', { materialId: 'ferroalloys', quantity: 1, price: 2, requestId: 'q' }],
      ] as const) {
        const refused = await post(url, payload);
        expect([url, refused.statusCode, refused.json()]).toEqual([url, 403, { error: 'E_MARKET_CLOSED' }]);
      }
    } finally {
      await app.close();
    }
  });
});
