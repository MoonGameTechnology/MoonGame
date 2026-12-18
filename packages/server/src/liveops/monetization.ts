import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { loadGameData } from '@void/shared-core';
import { CommerceService } from '../commerceService';
import { MemoryCommerceStore, type CommerceOrder } from '../commerceStore';
import { MetaEconomy } from '../metaEconomy';
import { loadMetaEconomyCatalog } from '../metaEconomyCatalog';
import { MemoryMetaEconomyStore } from '../metaEconomyStore';
import { MemoryMetaMarket } from '../metaMarket';
import { MemoryArsenalStore, MemoryDropStore } from '../store';
import { validateDropTables, type DropTables } from '../dropRoller';
import { bill, contract, fixture, packs, subscriptionSku } from './fixture';
import { providerId, type ReceiptStatus } from './rustore';
import { hash, requireThat, testers, verified, type World } from './model';

const read = (name: string) => JSON.parse(readFileSync('data/' + name, 'utf8'));
function content() {
  const data = loadGameData(read);
  const dropTables = read('dropTables.json') as DropTables;
  requireThat(!validateDropTables(dropTables, data).length);
  const catalog = loadMetaEconomyCatalog(data);
  return { dropTables, catalog, digest: hash([catalog.commerce, catalog.store.offers.premium_7]) };
}
let cached: ReturnType<typeof content> | undefined;
export const exercise = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('buy'),
    account: z.enum(testers),
    sku: z.enum(packs.map((p) => p.productId)),
    scenario: z.enum(['CONFIRMED', 'PAID', 'CANCELLED', 'MISMATCH']),
  }),
  z.strictObject({
    action: z.literal('update'),
    orderId: z.string().regex(/^order:[a-f0-9-]{36}$/),
    scenario: z.enum(['CONFIRMED', 'REFUNDED', 'REVERSED', 'SPEND']),
  }),
]);
type Input = z.infer<typeof exercise>;
type Snapshot = {
  order: CommerceOrder;
  invoiceId: number;
  purchaseId: string;
  orderId: string;
  sku: string;
  account: string;
  amount: number;
  extra: number;
  campaign?: string;
  dependencies: string[];
  at: number;
};
type Step = { at: number; orderId: string; status: Input['scenario']; created?: Snapshot };
export interface Simulation {
  edition: string;
  events: Step[];
  signature: string;
}
type Row = Snapshot & {
  state: ReceiptStatus;
  credited: number;
  spent?: boolean;
  disputed: boolean;
  changed: number;
};
function active(world: World, key: Buffer, now: number) {
  return world.plans.filter((p) => {
    const c = p.config;
    if (
      !['promotion', 'listing'].includes(c.kind) ||
      !['running', 'scheduled'].includes(p.state) ||
      now < Date.parse(c.startsAt) ||
      now >= Date.parse(c.endsAt)
    )
      return false;
    requireThat(verified(p, key), 'E_SIGNATURE', 409);
    return true;
  });
}
function promotion(plans: World['plans'], rows: Row[], account: string, sku: string) {
  const past = rows.filter((r) => r.account === account);
  const paid = past.filter((r) => r.state === 'confirmed');
  for (const p of plans) {
    const c = p.config;
    if (c.kind !== 'promotion' || c.sku !== sku || !p.targets.includes(account)) continue;
    if ((c.segment === 'buyers' && !paid.length) || (c.segment === 'new_buyers' && paid.length))
      continue;
    // A held purchase reserves its bonus. A refunded award cannot be farmed again.
    if (past.some((r) => r.campaign === p.id && !['cancelled', 'review'].includes(r.state)))
      continue;
    const eligible = paid.filter((r) => r.sku === sku && r.changed >= Date.parse(c.startsAt));
    if (eligible.length + 1 < c.threshold) continue;
    const dependencies = eligible.slice(0, c.threshold - 1).map((r) => r.orderId);
    if (c.segment === 'buyers' && !dependencies.length) dependencies.push(paid[0]!.orderId);
    return { campaign: p.id, extra: c.extra, dependencies };
  }
  return { extra: 0, dependencies: [] };
}
export async function offers(world: World, key: Buffer, now: number) {
  const { api, catalog: reader } = fixture(() => now);
  const [products, subscriptions, subscription] = await Promise.all([
    reader.catalog('products'),
    reader.catalog('subscriptions'),
    api.subscription(subscriptionSku, contract, 'pilot_01', 19900),
  ]);
  const plans = active(world, key, now);
  const catalog = packs.map(({ productId, price }) => {
    const item = products.find((p) => p.productCode === productId);
    const tariff = item?.tariffs.find((t) => t.tariffCode === 'standard');
    const listing = plans
      .map((p) => p.config)
      .find((c) => c.kind === 'listing' && c.sku === productId);
    const expected = listing?.kind === 'listing' ? listing.priceMinor : price.amountMinor;
    const matches =
      item?.status === 'active' &&
      tariff?.priceValue === expected &&
      tariff.priceCurrency === price.currency;
    return {
      productId,
      expected,
      external: tariff?.priceValue,
      enabled: !world.safety.frozen && matches && (listing?.kind !== 'listing' || listing.enabled),
    };
  });
  return { catalog, subscription, subscriptions };
}

// Replay a bounded, local scenario into the real Commerce and Meta in-memory adapters.
// There is no separate wallet. A changed content edition must never reprice old grants.
export async function simulate(world: World, key: Buffer, now: number, input?: Input) {
  if (input) exercise.parse(input);
  const { catalog, dropTables, digest } = (cached ??= content());
  const seal = (events: Step[]) =>
    createHmac('sha256', key)
      .update(hash(['pilot:orders:v1', digest, events]))
      .digest('hex');
  const shop: Simulation = world.shop
    ? structuredClone(world.shop)
    : { edition: digest, events: [], signature: seal([]) };
  requireThat(shop.signature === seal(shop.events), 'E_SIGNATURE', 409);
  requireThat(shop.edition === digest, 'E_EDITION', 409);
  const { api, bills } = fixture(() => now);
  let stamp = now;
  const clock = () => stamp;
  const arsenal = new MemoryArsenalStore(),
    market = new MemoryMetaMarket(arsenal, clock);
  const store = new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), market);
  market.setEconomy(store);
  const orders = new MemoryCommerceStore();
  const history = new Map<string, Row>();
  let result: ReceiptStatus | undefined;
  const provider = api.provider(
    orders,
    packs,
    (id) => history.get(id),
    (s) => {
      result = s;
    },
  );
  const economy = (snapshot?: Snapshot) => {
    const edition = structuredClone(catalog);
    if (snapshot?.extra) {
      const pack = edition.commerce.products[snapshot.sku]!;
      pack.bonusSovereigns = (pack.bonusSovereigns ?? 0) + snapshot.extra;
    }
    return new MetaEconomy({ catalog: edition, store, dropTables, now: clock });
  };
  const base = economy();
  const commerce = new CommerceService(
    orders,
    {
      status: (id) => base.entitlementStatus(id),
      apply: (command) => economy(history.get(command.orderId)).applyEntitlement(command),
    },
    [provider],
    clock,
  );
  const rows = () => [...history.values()];
  async function replay(event: Step) {
    stamp = event.at;
    if (event.created) {
      await orders.create(event.created.order);
      history.set(event.orderId, {
        ...event.created,
        state: 'waiting',
        credited: 0,
        disputed: false,
        changed: stamp,
      });
    }
    const row = history.get(event.orderId)!;
    if (event.status === 'SPEND') {
      const purchase = await base.buyOffer(row.account, {
        requestId: 'spend:' + row.orderId,
        offerId: 'premium_7',
      });
      requireThat(purchase.ok, 'E_SPEND', 409);
      row.spent = true;
      return;
    }
    const receipt = bill(row, event.status === 'MISMATCH' ? 'CONFIRMED' : event.status);
    if (event.status === 'MISMATCH') receipt.order.amountCurrent++;
    bills.set(row.invoiceId, receipt);
    result = undefined;
    const observed = (): ReceiptStatus | undefined => result;
    const before = await base.sovereignBalance(row.account);
    try {
      await commerce.webhook(
        providerId,
        {},
        Buffer.from(JSON.stringify({ invoiceId: row.invoiceId })),
      );
      await commerce.deliver();
      const final = await orders.get(row.orderId);
      requireThat(
        final && ['fulfilled', 'revoked', 'review-required'].includes(final.state),
        'E_DELIVERY',
        503,
      );
      if (final.state === 'review-required') row.disputed = true;
      if (final.state === 'fulfilled')
        row.credited = (await base.sovereignBalance(row.account)) - before;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'E_COMMERCE_PROOF') throw error;
      requireThat(
        result === 'waiting' || result === 'cancelled' || event.status === 'MISMATCH',
        'E_PROVIDER',
        503,
      );
    }
    row.state = observed() ?? 'review';
    row.changed = stamp;
    if (row.state === 'cancelled') row.disputed = false;
    if (row.state === 'refunded')
      for (const other of rows()) {
        if (
          other.dependencies.includes(row.orderId) &&
          other.state !== 'refunded' &&
          other.state !== 'cancelled'
        )
          other.disputed = true;
      }
  }
  for (const event of shop.events) await replay(event);
  const synced = await offers(world, key, now);
  if (input) {
    stamp = now;
    let event: Step;
    if (input.action === 'buy') {
      requireThat(history.size < 100, 'E_LIMIT', 409);
      requireThat(
        synced.catalog.some((c) => c.productId === input.sku && c.enabled),
        'E_UNAVAILABLE',
        409,
      );
      requireThat(!rows().some((r) => r.account === input.account && r.disputed), 'E_REVIEW', 409);
      const view = await commerce.createOrder(
        input.account,
        randomUUID(),
        input.sku,
        catalog.version,
      );
      const order = (await orders.get(view.orderId))!;
      const snapshot: Snapshot = {
        order,
        orderId: view.orderId,
        invoiceId: 100000 + history.size,
        purchaseId: randomUUID(),
        sku: input.sku,
        account: input.account,
        amount: order.offer.price!.amountMinor,
        at: stamp,
        ...promotion(active(world, key, now), rows(), input.account, input.sku),
      };
      event = { at: stamp, orderId: view.orderId, created: snapshot, status: input.scenario };
    } else {
      const row = history.get(input.orderId);
      requireThat(
        row &&
          (['REFUNDED', 'SPEND'].includes(input.scenario)
            ? row.state === 'confirmed'
            : row.state === 'waiting'),
        'E_TRANSITION',
        409,
      );
      if (input.scenario === 'CONFIRMED' || input.scenario === 'SPEND')
        requireThat(
          !world.safety.frozen && !rows().some((r) => r.account === row.account && r.disputed),
          'E_STOP',
          409,
        );
      if (input.scenario === 'SPEND') requireThat(!row.spent, 'E_TRANSITION', 409);
      event = { at: stamp, orderId: row.orderId, status: input.scenario };
    }
    await replay(event);
    shop.events.push(event);
    shop.signature = seal(shop.events);
  }
  const historyRows = rows().map((r) => ({
    orderId: r.orderId,
    invoiceId: r.invoiceId,
    account: r.account,
    sku: r.sku,
    state: r.state,
    minor: r.amount,
    credited: r.credited,
    spent: r.spent,
    at: r.at,
    changed: r.changed,
    disputed: r.disputed,
    campaign: r.campaign,
    extra: r.extra,
  }));
  const paid = historyRows.filter((r) => r.state === 'confirmed');
  const refunded = historyRows.filter((r) => r.state === 'refunded');
  const sum = (list: typeof paid) => list.reduce((total, row) => total + row.minor, 0);
  const campaigns = world.plans.flatMap((p) => {
    if (p.config.kind !== 'promotion') return [];
    const sales = paid.filter((r) => r.campaign === p.id);
    return [
      {
        id: p.id,
        name: p.config.title,
        sales: sales.length,
        minor: sum(sales),
        refunds: refunded.filter((r) => r.campaign === p.id).length,
      },
    ];
  });
  return {
    shop,
    report: {
      ...synced,
      spendCost: catalog.store.offers.premium_7!.price!,
      at: now,
      frozen: world.safety.frozen,
      history: historyRows.reverse(),
      campaigns,
      sales: paid.length,
      net: sum(paid),
      refunds: sum(refunded),
      buyers: new Set(paid.map((r) => r.account)).size,
      balances: await Promise.all(
        testers.map(async (account) => ({ account, amount: await base.sovereignBalance(account) })),
      ),
    },
  };
}
