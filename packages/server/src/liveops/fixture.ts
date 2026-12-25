import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { commerceOffers } from '../commerceCatalog';
import { RuStore, type Exchange, packageName } from './rustore';
import { requireThat } from './model';

const appId = 12345;
const pairs = {
  catalog: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  verification: generateKeyPairSync('rsa', { modulusLength: 2048 }),
};
export const packs = commerceOffers().flatMap((o) => {
  const price = o.listPrices?.find((p) => p.currency === 'RUB');
  return price ? [{ productId: o.productId, price }] : [];
});
export const subscriptionSku = 'pilot_month';
export const contract = '23263388-17e4-4d19-907a-4f4f823dbf48';
function product(productCode: string, priceValue: number) {
  return {
    productCode,
    status: 'active',
    tariffs: [{ tariffCode: 'standard', priceValue, priceCurrency: 'RUB' }],
  };
}
function ok(body: unknown) {
  return { status: 200, data: { code: 'OK', body } };
}
export function fixture(clock: () => number, intercept?: (next: Exchange) => Exchange) {
  const bills = new Map<number, unknown>();
  function scoped(scope: keyof typeof pairs) {
    const keys = pairs[scope],
      keyId = 'fixture-' + scope;
    const token = randomUUID();
    const send: Exchange = async ({ path, body, headers, method }) => {
      if (path === '/public/auth/' && method === 'POST' && body) {
        requireThat(
          body.keyId === keyId &&
            Math.abs(clock() - Date.parse(body.timestamp)) < 60000 &&
            verify(
              'RSA-SHA512',
              Buffer.from(keyId + body.timestamp),
              keys.publicKey,
              Buffer.from(body.signature, 'base64'),
            ),
        );
        return ok({ jwe: token, ttl: 900 });
      }
      if (headers?.['Public-Token'] !== token || method !== 'GET')
        return { status: 401, data: null };
      const base = '/public/applications/' + appId + '/catalog/';
      if (path.startsWith(base) !== (scope === 'catalog')) return { status: 403, data: null };
      if (path === base + 'products')
        return ok({
          elements: packs.slice(0, 3).map((p) => product(p.productId, p.price.amountMinor)),
          continuationToken: 'next=',
        });
      if (path === base + 'products?continuationToken=next%3D')
        return ok({
          elements: packs.slice(3).map((p) => product(p.productId, p.price.amountMinor)),
          continuationToken: null,
        });
      if (path === base + 'subscriptions')
        return ok({ elements: [product(subscriptionSku, 19900)], continuationToken: null });
      if (
        path ===
        '/public/sandbox/v5/subscription/' + packageName + '/' + subscriptionSku + '/' + contract
      )
        return ok({
          externalAccountId: 'pilot_01',
          orderId: 'pilot..1',
          purchaseType: 0,
          paymentState: 1,
          startTimeMillis: String(clock() - 86400000),
          expiryTimeMillis: String(clock() + 86400000),
          autoRenewing: false,
          priceCurrencyCode: 'RUB',
          priceAmountMicros: '199000000',
          acknowledgementState: 'ACKNOWLEDGED',
        });
      if (path.startsWith('/public/sandbox/v2/invoices/'))
        return ok(bills.get(Number(path.split('/').at(-1))));
      throw Error('E_FIXTURE');
    };
    return new RuStore(
      intercept ? intercept(send) : send,
      { keyId, key: keys.privateKey, appId },
      clock,
    );
  }
  return { api: scoped('verification'), catalog: scoped('catalog'), bills };
}
export function bill(
  row: {
    invoiceId: number;
    purchaseId: string;
    orderId: string;
    account: string;
    sku: string;
    amount: number;
  },
  invoiceStatus: string,
) {
  return {
    invoiceId: row.invoiceId,
    appId,
    purchaseId: row.purchaseId,
    appUserId: row.account,
    invoiceStatus,
    order: {
      orderNumber: row.orderId,
      itemCode: row.sku,
      amountCreate: row.amount,
      amountCurrent: row.amount,
      currency: 'RUB',
    },
  };
}
