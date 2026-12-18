import { sign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { CommerceProvider } from '../commerceService';
import type { CommerceStore } from '../commerceStore';
import { iso, requireThat } from './model';

// Only the in-process fixture implements this port. No host, env, SDK or outbound client.
export type Exchange = (req: {
  path: string;
  method: 'POST' | 'GET';
  headers?: { 'Public-Token': string };
  body?: { keyId: string; timestamp: string; signature: string };
  signal?: AbortSignal;
}) => Promise<{ status: number; data: unknown }>;
const id = z.int().positive();
const text = z.string().min(1).max(128);
const decimal = z.union([
  z.int().nonnegative(),
  z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative()),
]);
const envelope = z.object({ code: z.literal('OK'), body: z.unknown() });
const line = z.object({
  productCode: text,
  status: text,
  tariffs: z
    .array(
      z.object({
        tariffCode: text,
        priceValue: decimal,
        priceCurrency: text,
      }),
    )
    .min(1),
});
const page = z.object({
  elements: z.array(line).max(1000),
  continuationToken: z.string().min(1).max(2048).nullish(),
});
const token = z.object({ jwe: z.string().min(1), ttl: id.max(900) });
const invoice = z.object({
  invoiceId: id,
  appId: id,
  purchaseId: z.uuid(),
  appUserId: text,
  invoiceStatus: text,
  order: z.object({
    orderNumber: text,
    itemCode: text,
    currency: text,
    amountCreate: id,
    amountCurrent: id,
  }),
});
export const packageName = 'com.playaverion.galacticwar';
export const providerId = 'rustore-sandbox';
export type ReceiptStatus = 'confirmed' | 'refunded' | 'cancelled' | 'waiting' | 'review';
interface Access {
  value: string;
  until: number;
}

export class RuStore {
  private cached?: Access;
  private pending?: Promise<Access>;
  constructor(
    private readonly exchange: Exchange,
    private readonly credentials: { appId: number; keyId: string; key: KeyObject },
    private readonly clock = Date.now,
  ) {
    id.parse(credentials.appId);
  }
  private async issue(): Promise<Access> {
    const { keyId, key } = this.credentials;
    const now = this.clock(),
      timestamp = iso(now);
    const signature = sign('RSA-SHA512', Buffer.from(keyId + timestamp), key).toString('base64');
    const reply = await this.exchange({
      method: 'POST',
      path: '/public/auth/',
      body: { keyId, timestamp, signature },
    });
    requireThat(reply.status === 200, 'E_PROVIDER', 503);
    const { jwe, ttl } = token.parse(envelope.parse(reply.data).body);
    const until = now + ttl * 1000 - Math.min(30000, ttl * 200);
    requireThat(this.clock() < until, 'E_PROVIDER', 503);
    return (this.cached = { value: jwe, until });
  }
  private async get(path: string, signal?: AbortSignal): Promise<unknown> {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        const entry =
          this.cached && this.clock() < this.cached.until
            ? this.cached
            : await (this.pending ??= this.issue().finally(() => {
                this.pending = undefined;
              }));
        signal?.throwIfAborted();
        const reply = await this.exchange({
          method: 'GET',
          path,
          headers: { 'Public-Token': entry.value },
          signal,
        });
        signal?.throwIfAborted();
        if (reply.status === 401) {
          if (this.cached === entry) this.cached = undefined;
          continue;
        }
        if (reply.status === 200) return envelope.parse(reply.data).body;
        break;
      }
    } catch {
      /* Never propagate raw transport, signing or validation errors. */
    }
    throw Error('E_PROVIDER');
  }
  async catalog(kind: 'products' | 'subscriptions') {
    const base = '/public/applications/' + this.credentials.appId + '/catalog/' + kind;
    const rows = new Map<string, z.infer<typeof line>>();
    const seen = new Set<string>();
    let cursor = '';
    do {
      requireThat(!seen.has(cursor) && seen.size < 50, 'E_CATALOG');
      seen.add(cursor);
      const block = page.parse(
        await this.get(base + (cursor ? '?continuationToken=' + encodeURIComponent(cursor) : '')),
      );
      for (const product of block.elements) {
        requireThat(
          !rows.has(product.productCode) &&
            new Set(product.tariffs.map((t) => t.tariffCode)).size === product.tariffs.length,
          'E_CATALOG',
        );
        rows.set(product.productCode, product);
      }
      cursor = block.continuationToken ?? '';
    } while (cursor);
    return [...rows.values()];
  }
  async subscription(sku: string, purchaseId: string, account: string, priceMinor: number) {
    const path =
      '/public/sandbox/v5/subscription/' +
      packageName +
      '/' +
      z
        .string()
        .regex(/^[a-zA-Z0-9_-]+$/)
        .parse(sku) +
      '/' +
      z.uuid().parse(purchaseId);
    const sub = z
      .object({
        externalAccountId: text,
        orderId: text,
        purchaseType: z.literal(0),
        paymentState: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
        startTimeMillis: decimal,
        expiryTimeMillis: decimal,
        autoRenewing: z.boolean(),
        priceCurrencyCode: z.literal('RUB'),
        priceAmountMicros: decimal,
        acknowledgementState: z.enum(['PENDING', 'ACKNOWLEDGED']),
      })
      .parse(await this.get(path));
    requireThat(
      sub.externalAccountId === account &&
        sub.startTimeMillis < sub.expiryTimeMillis &&
        sub.priceAmountMicros === id.parse(priceMinor) * 10000,
      'E_BINDING',
    );
    const now = this.clock();
    const state =
      now >= sub.expiryTimeMillis
        ? 'expired'
        : now < sub.startTimeMillis || sub.paymentState === 0
          ? 'pending'
          : sub.paymentState === 2
            ? 'trial'
            : sub.paymentState === 1
              ? 'paid'
              : 'review';
    return {
      state,
      until: sub.expiryTimeMillis,
      renew: sub.autoRenewing,
      period: sub.orderId,
      acknowledged: sub.acknowledgementState === 'ACKNOWLEDGED',
    };
  }
  provider(
    store: Pick<CommerceStore, 'get'>,
    offers: CommerceProvider['offers'],
    binding: (order: string) => { invoiceId: number; purchaseId: string } | undefined,
    observe: (state: ReceiptStatus) => void,
  ): CommerceProvider {
    return {
      id: providerId,
      offers,
      verify: async ({ rawBody, signal }) => {
        const { invoiceId } = z
          .strictObject({ invoiceId: id })
          .parse(JSON.parse(Buffer.from(rawBody).toString('utf8')));
        const bill = invoice.parse(
          await this.get('/public/sandbox/v2/invoices/' + invoiceId, signal),
        );
        const item = bill.order;
        const expected = binding(item.orderNumber);
        const order = await store.get(item.orderNumber);
        requireThat(
          order &&
            bill.invoiceId === invoiceId &&
            expected?.invoiceId === invoiceId &&
            expected.purchaseId === bill.purchaseId &&
            bill.appId === this.credentials.appId &&
            order.provider === providerId &&
            order.accountId === bill.appUserId &&
            order.offer.productId === item.itemCode &&
            order.offer.price?.amountMinor === item.amountCreate &&
            item.amountCurrent === item.amountCreate &&
            order.offer.price.currency === item.currency,
          'E_BINDING',
        );
        const status = bill.invoiceStatus.toUpperCase();
        if (!['CONFIRMED', 'REFUNDED'].includes(status)) {
          observe(
            ['CANCELLED', 'REJECTED', 'EXPIRED', 'REVERSED'].includes(status)
              ? 'cancelled'
              : ['CREATED', 'EXECUTED', 'PAID', 'REFUNDING'].includes(status)
                ? 'waiting'
                : 'review',
          );
          return null;
        }
        const kind = status === 'CONFIRMED' ? 'payment' : 'refund';
        observe(kind === 'payment' ? 'confirmed' : 'refunded');
        return {
          provider: providerId,
          eventId: invoiceId + ':' + kind,
          providerTransactionId: String(invoiceId),
          orderId: order.orderId,
          accountId: order.accountId,
          productId: item.itemCode,
          catalogVersion: order.offer.catalogVersion,
          kind,
          amountMinor: item.amountCurrent,
          currency: item.currency,
        };
      },
    };
  }
}
