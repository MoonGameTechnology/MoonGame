/** Session market. Use a single gross price for both sides, including the seller's fee. */
import {
  MARKET_COMMISSION,
  marketMinUnitPrice,
  botEmbargoes,
  type MarketSide,
  type Player,
} from '../../../packages/shared-core/src/index';
import { goodsBlocked } from '../../../packages/shared-core/src/state/treaties';
import { marketCancel, marketList, marketTake } from '../../../decisions/actions';
import { data } from '../gameData';
import type { AiTurn } from './turn';

const STOCK: Record<string, number> = { metal: 80, microelectronics: 40, food: 200, energy: 200 };
const CREDIT_RESERVE = 300;
const LISTING_PAUSE = 12 * 3_600_000;
const MIN_LOT = 20;
const MAX_SIMILAR = 2;

function quote(good: string) {
  const keep = Object.hasOwn(STOCK, good) ? STOCK[good] : undefined;
  if (keep === undefined) return;
  const floor = marketMinUnitPrice(data, good);
  // Never sell metal. For other goods keep at least the reference price after fees.
  const ask = good === 'metal' ? undefined : Math.ceil(floor / (1 - MARKET_COMMISSION));
  return { keep, ask, bid: ask ?? floor };
}

/** One market action per turn. Prefer a fill to adding another row to the public book. */
export function marketOrders(bot: AiTurn, pl: Player): void {
  const { state, ai, out, skilled } = bot;
  const lots = state.market ?? [];
  const stock = (good: string): number => pl.resources[good] ?? 0;
  const cash = stock('credits') - CREDIT_RESERVE;
  const own = lots.filter((lot) => lot.owner === ai);
  // The steward may be managing a human seat. Never cancel its owner's manual orders.
  if (pl.ai || pl.npc || bot.settling) {
    const stale = own.find((lot) => {
      const book = quote(lot.resource);
      if (!book) return false;
      const have = stock(lot.resource);
      return lot.side === 'buy' ? have >= book.keep : have < book.keep;
    });
    if (stale) {
      out.push(marketCancel(ai, stale.id));
      return;
    }
  }

  let best: { id: string; qty: number; gain: number } | undefined;
  for (const lot of skilled ? lots : []) {
    if (lot.owner === ai || state.players[lot.owner]?.status !== 'active' || lot.amount <= 0) continue;
    const book = quote(lot.resource);
    if (!book || botEmbargoes(state, lot.owner, ai)) continue;
    const buying = lot.side === 'sell';
    if (goodsBlocked(state, buying ? lot.owner : ai, buying ? ai : lot.owner, lot.resource)) continue;
    const have = stock(lot.resource);
    let qty: number;
    let gain: number;
    if (buying) {
      if (lot.price > book.bid) continue;
      qty = Math.floor(Math.min(lot.amount, book.keep - have, cash / lot.price));
      gain = (book.bid - lot.price) * qty;
    } else {
      if (book.ask === undefined || lot.price < book.ask) continue;
      qty = Math.floor(Math.min(lot.amount, have - book.keep));
      gain = (lot.price - book.ask) * (1 - MARKET_COMMISSION) * qty;
    }
    if (qty <= 0) continue;
    if (!best || gain > best.gain || (gain === best.gain && lot.id < best.id)) {
      best = { id: lot.id, qty, gain };
    }
  }
  if (best) {
    out.push(marketTake(ai, best.id, best.qty));
    return;
  }
  if (own.length || (pl.lastMarketListingAt !== undefined && state.time - pl.lastMarketListingAt < LISTING_PAUSE)) return;
  // History is chronological and survives a restart. No timer or hidden bot flag is needed.
  const history = state.marketHistory ?? [];
  const recent = new Set<string>();
  for (let i = history.length - 1; i >= 0; i--) {
    const fill = history[i]!;
    if (state.time - fill.at >= LISTING_PAUSE) break;
    if (fill.buyer === ai || fill.seller === ai) recent.add(fill.resource);
  }

  // Compete only for a material shortfall or surplus, never for a one-unit fluctuation.
  // Limit duplicate public offers across seats, including when humans already offer enough.
  let choice: { side: MarketSide; good: string; qty: number; price: number; urgency: number } | undefined;
  for (const good of Object.keys(STOCK)) {
    const { keep, bid, ask } = quote(good)!;
    const excess = stock(good) - keep;
    const side = excess < 0 ? 'buy' : 'sell';
    if (recent.has(good)) continue;
    const price = side === 'buy' ? (skilled || good === 'metal' ? bid : undefined) : ask;
    if (price === undefined) continue;
    const qty = Math.floor(side === 'buy' ? Math.min(-excess, 80, cash / price) : Math.min(excess / 2, 200));
    if (qty < MIN_LOT) continue;
    if (lots.filter((lot) => lot.resource === good && lot.side === side).length >= MAX_SIMILAR) continue;
    const urgency = Math.min(qty, 40) / keep;
    if (!choice || urgency > choice.urgency) choice = { side, good, qty, price, urgency };
  }
  if (choice) out.push(marketList(ai, choice.side, choice.good, choice.qty, choice.price));
}
