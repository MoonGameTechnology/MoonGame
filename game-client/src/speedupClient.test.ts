import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** TEC-3.2: the speed-up request keeps its id until a final answer. */
const net = vi.hoisted(() => ({ match: 'm1' as string | null }));
vi.mock('./netSession', () => ({ serverMatchId: () => net.match }));
const walletChanged = vi.fn();
const toasts = vi.hoisted(() => [] as string[]);
vi.mock('./toastStack', () => ({ queueNotice: (msg: string) => toasts.push(msg) }));

import { cardsAvailable, cardStock, refreshCardStock, requestCard, requestSpeedup, setSpeedupAuth, speedupPaid } from './speedupClient';

type Reply = { status: number; body: Record<string, unknown> } | 'network';
let replies: Reply[] = [];
const sent: Array<Record<string, unknown>> = [];

beforeEach(() => {
  vi.useFakeTimers();
  replies = [];
  sent.length = 0;
  toasts.length = 0;
  net.match = 'm1';
  walletChanged.mockClear();
  setSpeedupAuth(async () => ({ base: 'https://host', token: 'tok' }), walletChanged);
  vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
    if (url === 'https://host/meta-economy/me')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          materials: [
            { id: 'ferroalloys', tradable: 4, soulbound: 0 },
            { id: 'card_speed_1h', tradable: 1, soulbound: 2, card: { kind: 'speedup', hours: 1 } },
          ],
        }),
      };
    expect(url).toMatch(/^https:\/\/host\/matches\/m1\/(speedup|card)$/);
    sent.push({ path: url.split('/').pop(), ...(JSON.parse(init.body!) as Record<string, unknown>) });
    const reply = replies.shift() ?? { status: 200, body: { ok: true, sovereigns: 11 } };
    if (reply === 'network') throw new Error('offline');
    return { status: reply.status, json: async () => reply.body };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(5000);
};

describe('speedup client (TEC-3.2)', () => {
  it('a paid button only in a network match', () => {
    expect(speedupPaid()).toBe(true);
    net.match = null;
    expect(speedupPaid()).toBe(false);
  });

  it('sends the order and reports the debit', async () => {
    replies = [{ status: 200, body: { ok: true, sovereigns: 11, balance: 0 } }];
    requestSpeedup({ kind: 'construction', seq: 4 }, 1);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'construction', seq: 4, hours: 1 });
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('11');
    expect(walletChanged).toHaveBeenCalledExactlyOnceWith({ base: 'https://host', token: 'tok' }, 0);
  });

  it('an unknown answer is retried under the SAME request id', async () => {
    replies = [{ status: 503, body: { error: 'E_UNAVAILABLE' } }, 'network'];
    requestSpeedup({ kind: 'research', technology: 'optics' }, 0.5);
    await settle();
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((b) => b.requestId)).size).toBe(1);
    expect(walletChanged).toHaveBeenCalledTimes(1);
    expect(sent[0]).toMatchObject({ kind: 'research', technology: 'optics', hours: 0.5 });
  });

  it('an unresolved request goes first: a new tap resends it instead of starting another', async () => {
    replies = [
      { status: 503, body: {} },
      { status: 503, body: {} },
      { status: 503, body: {} },
    ];
    requestSpeedup({ kind: 'construction', seq: 4 }, 1);
    await settle();
    expect(sent).toHaveLength(3);
    expect(walletChanged).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toBeTruthy(); // «повторим при следующем входе»
    requestSpeedup({ kind: 'construction', seq: 9 }, 1);
    await settle();
    expect(sent).toHaveLength(4);
    expect(sent[3]).toMatchObject({ requestId: sent[0]!.requestId, seq: 4 });
    // Resolved — the next tap is a new request.
    requestSpeedup({ kind: 'construction', seq: 9 }, 1);
    await settle();
    expect(sent[4]).toMatchObject({ seq: 9 });
    expect(sent[4]!.requestId).not.toBe(sent[0]!.requestId);
  });

  it('shows real time for a ×24 receipt and sends only one order for two immediate taps', async () => {
    const ref = { kind: 'construction', seq: 4 } as const;
    requestSpeedup(ref, 288, 400, 24);
    requestSpeedup(ref, 288, 400, 24);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ hours: 288, maxPrice: 400 });
    expect(toasts[0]).toContain('12');
    expect(toasts[0]).not.toContain('288');
  });

  it('a refusal is final and names the refund', async () => {
    replies = [{ status: 409, body: { error: 'E_NOT_ACTIVE', refunded: 11 } }];
    requestSpeedup({ kind: 'construction', seq: 4 }, 1);
    await settle();
    expect(sent).toHaveLength(1);
    expect(toasts[0]).toContain('11');
    expect(walletChanged).toHaveBeenCalledTimes(1);
  });

  it('does not reread the wallet on a free finish', async () => {
    replies = [{ status: 200, body: { ok: true, sovereigns: 0 } }];
    requestSpeedup({ kind: 'construction', seq: 4 }, 1, 0, 1, true);
    await settle();
    expect(sent).toHaveLength(1);
    expect(walletChanged).not.toHaveBeenCalled();
  });

  it('reconciles an insufficient balance reported by the server', async () => {
    replies = [{ status: 409, body: { error: 'E_SOVEREIGNS' } }];
    requestSpeedup({ kind: 'construction', seq: 4 }, 1);
    await settle();
    expect(sent).toHaveLength(1);
    expect(walletChanged).toHaveBeenCalledTimes(1);
  });

  it('a lost session keeps the request for later instead of forgetting a possible debit', async () => {
    replies = [{ status: 503, body: {} }];
    let session = true;
    setSpeedupAuth(async () => (session ? { base: 'https://host', token: 'tok' } : null));
    requestSpeedup({ kind: 'construction', seq: 4 }, 1);
    await vi.advanceTimersByTimeAsync(10);
    session = false;
    await settle();
    expect(sent).toHaveLength(1);
    session = true;
    requestSpeedup({ kind: 'construction', seq: 9 }, 1);
    await settle();
    expect(sent[1]).toMatchObject({ requestId: sent[0]!.requestId, seq: 4 });
  });

  it('shares an inventory read, retries on reopen and redeems the selected card for food', async () => {
    net.match = 'resource-card-test';
    let inventoryReads = 0;
    vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
      if (url.endsWith('/meta-economy/me')) {
        inventoryReads++;
        return { ok: inventoryReads > 1, json: async () => ({ materials: [
          { id: 'card_resources_1h', tradable: 0, soulbound: 2, card: { kind: 'resources', hours: 1 } },
        ] }) };
      }
      sent.push({ path: url, ...JSON.parse(init.body!) });
      return { status: 200, json: async () => ({ ok: true, card: 'card_resources_1h' }) };
    });
    speedupPaid();
    expect(await refreshCardStock()).toBe(false);
    expect(inventoryReads).toBe(1);
    expect(await refreshCardStock()).toBe(true);
    expect(cardStock()[0]?.count).toBe(2);
    requestCard('card_resources_1h', { resource: 'food' }, 1);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ path: 'https://host/matches/resource-card-test/card', cardId: 'card_resources_1h', resource: 'food' });
    expect(inventoryReads).toBe(3);
  });

  it('cards: read on entering the match, a card request names the card and the queue (TEC-6)', async () => {
    net.match = 'm-cards';
    vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
      if (url.endsWith('/meta-economy/me'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            materials: [
              { id: 'ferroalloys', tradable: 4, soulbound: 0 },
              { id: 'card_speed_1h', tradable: 1, soulbound: 2, card: { kind: 'speedup', hours: 1 } },
            ],
          }),
        };
      sent.push({ path: url.split('/').pop(), ...(JSON.parse(init.body!) as Record<string, unknown>) });
      return { status: 200, json: async () => ({ ok: true, sovereigns: 0, card: 'card_speed_1h' }) };
    });
    speedupPaid();
    await settle();
    expect(cardStock()).toEqual([{ id: 'card_speed_1h', kind: 'speedup', hours: 1, count: 3 }]);
    requestCard('card_speed_1h', { kind: 'construction', seq: 4 }, 1);
    await settle();
    expect(sent.at(-1)).toMatchObject({ path: 'card', cardId: 'card_speed_1h', kind: 'construction', seq: 4 });
    expect(sent.at(-1)).not.toHaveProperty('hours');
    expect(walletChanged).not.toHaveBeenCalled();
  });

  it('without a session nothing is sent', async () => {
    setSpeedupAuth(async () => null);
    requestSpeedup({ kind: 'construction', seq: 4 }, 1);
    await settle();
    expect(sent).toHaveLength(0);
    expect(toasts).toHaveLength(1);
  });
});

// Exercise the retained opt-in behaviour independently of the release switch.
const release = vi.hoisted(() => ({ cards: true }));
vi.mock('../../packages/protocol/src/matchPurchases', () => ({
  MATCH_PURCHASES_ENABLED: true,
  get CONSUMABLE_CARDS_ENABLED() { return release.cards; },
}));

it('during the pause an existing match cannot fetch card stock or send new card orders', async () => {
  release.cards = false;
  try {
    net.match = 'paused-match';
    const auth = vi.fn(async () => ({ base: 'https://host', token: 'tok' }));
    setSpeedupAuth(auth);
    expect(cardsAvailable()).toBe(false);
    expect(await refreshCardStock()).toBe(false);
    expect(cardStock()).toEqual([]);
    requestCard('card_speed_1h', { kind: 'construction', seq: 4 }, 1);
    requestCard('card_resources_1h', { resource: 'metal' }, 1);
    await settle();
    expect(auth).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  } finally {
    release.cards = true;
  }
});
