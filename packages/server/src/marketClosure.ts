import type { FastifyBaseLogger } from 'fastify';
import type { Identity } from './matchApi';
import type { MetaMarket } from './metaMarket';

/**
 * Аукцион спрятан (резолюция владельца 2026-12-09, `economy-roadmap.md` §«Аукцион спрятан»):
 * всё, что лежало на рынке, возвращается владельцам, чтобы ничего не висело невидимым.
 *
 * - лот по цене: снимается, предмет и так в арсенале продавца (на рынке он только помечен);
 * - карточки-материалы: зарезервированные штуки возвращаются продавцу;
 * - торги: ставка лидера возвращается ему, предмет остаётся у продавца;
 * - заказ на покупку: замороженный остаток Варрантов возвращается заказчику.
 *
 * Каждый шаг — существующая транзакция рынка, поэтому проход идемпотентен: второй запуск
 * находит пустую книгу. Ошибка одного лота не останавливает остальные. Возвращает игроков,
 * чей арсенал или кошелёк изменился, — их игровой арсенал пересобирается.
 */
export async function returnMarketHoldings(
  market: MetaMarket,
): Promise<{ touched: Identity[]; failed: number }> {
  const touched = new Map<string, Identity>();
  const touch = (who: Identity): void => void touched.set(who.accountId, who);
  let failed = 0;
  const attempt = async (who: Identity, step: () => Promise<{ ok: boolean }>): Promise<void> => {
    try {
      if ((await step()).ok) touch(who);
      else failed++;
    } catch {
      failed++;
    }
  };

  const auctions = market.auctionHouse();
  for (const lot of await auctions.lots()) {
    const done = await auctions.withdraw(lot.id).catch(() => {
      failed++;
      return null;
    });
    if (!done) continue;
    touch({ accountId: done.sellerId, login: done.sellerLogin });
    if (done.bidder) touch(done.bidder);
  }
  for (const lot of await market.listings()) {
    const seller = { accountId: lot.sellerId, login: lot.sellerLogin };
    await attempt(seller, () => market.cancel(lot.sellerId, lot.id));
  }
  for (const lot of await market.materialListings()) {
    const seller = { accountId: lot.sellerId, login: lot.sellerLogin };
    await attempt(seller, () => market.cancelMaterial(lot.sellerId, lot.id));
  }
  const orders = market.orderBook();
  for (const order of await orders.all()) {
    const buyer = { accountId: order.accountId, login: order.login };
    await attempt(buyer, () => orders.cancel(order.accountId, order.id));
  }
  return { touched: [...touched.values()], failed };
}

/** Один проход возврата при старте закрытого рынка: сбой — в журнал (без деталей наружу),
 *  тронутым игрокам пересобирается игровой арсенал. Никогда не отклоняется. */
export function closeMarket(
  market: MetaMarket,
  log: Pick<FastifyBaseLogger, 'error'>,
  onChanged?: (identity: Identity) => Promise<void>,
): Promise<void> {
  return returnMarketHoldings(market).then(
    async ({ touched, failed }) => {
      if (failed) log.error({ code: 'E_MARKET_CLOSE', failed }, 'meta-market return incomplete');
      for (const identity of touched) await onChanged?.(identity).catch(() => undefined);
    },
    () => void log.error({ code: 'E_MARKET_CLOSE' }, 'meta-market return failed'),
  );
}
