import { currencyIcon } from './currencyIcons';
import { beforeAll, describe, expect, it } from 'vitest';
import { setLocale } from '../../localization/runtime';
import { createInitialState } from '../../packages/shared-core/src/index';
import { resourceCardHtml } from './resourceCard';

beforeAll(() => setLocale('ru'));

const state = {
  ...createInitialState({ seed: 'rc', version: { data: '0.1.0', manifest: '1' } }),
  players: { p1: { id: 'p1', name: 'p1', faction: 'azure', status: 'active', resources: { metal: 400 } } },
} as unknown as Parameters<typeof resourceCardHtml>[0];
describe('карточка ресурса — покупка за ◆ в сетевой партии (TEC-4)', () => {
  const buy = (purchase: Parameters<typeof resourceCardHtml>[5]) =>
    resourceCardHtml(state, 'p1', 'metal', {}, false, purchase);

  it('нечего купить — нет и блока', () => {
    expect(buy(null)).not.toContain('data-rc-buyres');
  });

  it('кнопка несёт часы, подпись — сколько ресурса и почём, под ней — остаток бюджета', () => {
    const html = buy({ amount: 33, price: 11, hours: 1, leftHours: 12 });
    expect(html).toContain('data-rc-buyres="1"');
    expect(html).toContain(`+33 за 11 ${currencyIcon('sovereigns')}`);
    expect(html).toContain('можно ещё');
  });
});

describe('карточка ресурса — карточки ресурсов из инвентаря (TEC-6)', () => {
  it('по кнопке на номинал: сколько даст, имя и сколько таких карточек', () => {
    const html = resourceCardHtml(state, 'p1', 'metal', {}, false, null, [
      { id: 'card_resources_1h', kind: 'resources', hours: 1, count: 3, units: 500, amount: 500 },
    ]);
    expect(html).toContain('data-rc-card="card_resources_1h"');
    expect(html).toContain('+500 · Универсальная карточка ×3');
  });
});

it.each([['p1', '-1.5', '-2'], ['p2', '+1.5', '+2']])('поставки учитываются в итоге у %s с округлением панели', (me, rate, total) => {
  const snapshot = { ...state, players: { ...state.players, p2: { ...state.players.p1, id: 'p2' } },
    treaties: { ab: [{ from: 'p1', to: 'p2', status: 'active', give: { shares: [{ resource: 'metal', percent: 10 }] },
      request: {}, rates: { give: { metal: 1.5 } } }] } } as unknown as typeof state;
  const html = resourceCardHtml(snapshot, me, 'metal', {});
  expect(html.split('По договорам')[1]?.split('После поставок')[0]).toContain(rate);
  expect(html.split('После поставок')[1]).toContain(total);
  expect(html).not.toContain('−0</span>');
});
