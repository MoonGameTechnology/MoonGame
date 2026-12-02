import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState } from '../../packages/shared-core/src/index';
import { t } from '../../localization/runtime';

// Ворота кнопки ускорения (orderGate, заказ владельца 2026-11-26): исчерпанный суточный
// бюджет не прячет кнопку, а помечает её, и нажатие называет причину.
const offer = vi.hoisted(() => ({ value: { kind: 'none' } as { kind: string } }));
vi.mock('../../decisions/speedupOffer', async (orig) => ({
  ...(await orig<typeof import('../../decisions/speedupOffer')>()),
  speedupOffer: () => offer.value,
}));
vi.mock('./protoKernel', () => ({ ctx: () => ({ config: { timeScale: 1 } }) }));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock('./toastStack', () => ({ toast: (m: string) => toasts.push(m) }));
const orders = vi.hoisted(() => [] as unknown[]);
vi.mock('./orderPipeline', () => ({ playerOrder: (a: unknown) => orders.push(a) }));
vi.mock('./speedupClient', () => ({
  speedupPaid: () => true,
  cardsAvailable: () => true,
  cardStock: () => [],
  requestCard: vi.fn(),
  requestSpeedup: vi.fn(),
}));

const { speedupAct, speedupButton } = await import('./speedupButtons');
const state = { time: 0 } as GameState;

beforeEach(() => {
  toasts.length = 0;
  orders.length = 0;
});

describe('кнопка ускорения: лимит на сутки исчерпан', () => {
  it('нечего предложить — кнопки нет', () => {
    offer.value = { kind: 'none' };
    expect(speedupButton(state, 'p1', 3_600_000, 'build', '4')).toBeUndefined();
  });

  it('бюджет исчерпан — кнопка видна помеченной, а не пропадает', () => {
    offer.value = { kind: 'spent' };
    expect(speedupButton(state, 'p1', 3_600_000, 'build', '4')).toEqual({
      act: 'speedwhy',
      arg: '4',
      label: t('speedup.spent'),
      title: t('speedup.spent.why'),
      gated: true,
    });
  });

  it('нажатие помеченной называет причину и приказа не шлёт', () => {
    expect(speedupAct('speedwhy', '4', 'p1')).toBe(true);
    expect(toasts).toEqual([t('speedup.spent.why')]);
    expect(orders).toEqual([]);
  });
});

// Exercise the retained opt-in behaviour independently of the release switch.
vi.mock('../../packages/protocol/src/matchPurchases', () => ({ MATCH_PURCHASES_ENABLED: true }));
