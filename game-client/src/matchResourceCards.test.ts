import { beforeEach, expect, it, vi } from 'vitest';
import { createInitialState } from '../../packages/shared-core/src';
import { buildScreenHtml } from './buildScreen';
import { newGame, canOrder } from './game';
import { resourceTiles, shortageOffers } from './matchResourceCards';
import { setLocale } from '../../localization/runtime';
import type { CardStock } from '../../decisions/speedupOffer';

const stock: CardStock[] = [
  { id: 'card_metal_60m', kind: 'resources', resource: 'metal', count: 2, hours: 1 },
  { id: 'card_resources_1h', kind: 'resources', count: 1, hours: 1 },
];
vi.mock('./speedupClient', () => ({ cardStock: () => stock, cardsAvailable: () => true }));
beforeEach(() => setLocale('ru'));

it('offers only spendable cards against the cost due now, including partial top-ups', () => {
  const state = createInitialState({ seed: 'cards', version: { data: '1', manifest: '1' } });
  state.time = 10 * 3600000;
  state.players.green = { id: 'green', name: 'Green', faction: 'azure', status: 'active', resources: { metal: 10, food: 20 } };
  const html = shortageOffers(state, 'green', { metal: 200, food: 40 }, .5);
  expect(html).toContain('data-rc-short="metal" data-required="100"');
  expect(html).toContain('не хватает 90');
  expect(html).not.toContain('data-rc-short="food"');
  expect(shortageOffers(state, 'green', { food: 41 })).toContain('data-rc-short="food"');
  state.match.goldActions = false;
  expect(shortageOffers(state, 'green', { metal: 200 })).toBe('');
});

it('shows resource yield and inventory separately on a selectable card', () => {
  const html = resourceTiles([{ ...stock[0]!, amount: 40 }]);
  expect(html).toContain('data-rc-card="card_metal_60m"');
  expect(html).toContain('>+40<');
  expect(html).toContain('>×2<');
});

it('offers cards beside an unaffordable upgrade in the mobile production catalogue', () => {
  const state = newGame();
  state.time += 10 * 3600000;
  const world = Object.values(state.planets).find(p => p.owner === 'p1')!;
  world.buildings.find(b => b.type === 'mine')!.level = 1;
  state.players.p1!.resources = { metal: 0 };
  const html = buildScreenHtml(state, 'p1', world.id, action => canOrder(state, action), () => false, code => code, undefined, null, true);
  expect(html.split('data-bw="mine"')[1]!.split('</article>')[0]).toContain('data-rc-short');
});
