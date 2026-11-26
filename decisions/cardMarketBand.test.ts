import { describe, expect, it } from 'vitest';
import { cardDefaultPrice, cardMarketBand } from './cardMarketBand';
import { cardPriceBand } from '../packages/server/src/cardMarket';

describe('коридор цены карточки (TEC-9) на клиенте', () => {
  it('совпадает с серверным — иначе форма предлагала бы цену, которую сервер отобьёт', () => {
    for (const hours of [0.25, 1, 4, 8])
      for (const quantity of [1, 2, 3, 7])
        for (const wph of [1, 4, 10])
          expect(cardMarketBand(hours, quantity, wph)).toEqual(cardPriceBand({ hours }, quantity, wph));
  });

  it('карточка на 1 ч при 4 ⌖ за час: 2–6 ⌖, по умолчанию номинал 4', () => {
    expect(cardMarketBand(1, 1, 4)).toEqual({ min: 2, max: 6 });
    expect(cardDefaultPrice(1, 1, 4)).toBe(4);
  });

  it('за несколько штук коридор и номинал растут с количеством', () => {
    expect(cardMarketBand(1, 3, 4)).toEqual({ min: 6, max: 18 });
    expect(cardDefaultPrice(1, 3, 4)).toBe(12);
  });

  it('15 минут: номинал 1 ⌖, коридор не опускается ниже 1', () => {
    expect(cardMarketBand(0.25, 1, 4)).toEqual({ min: 1, max: 1 });
    expect(cardDefaultPrice(0.25, 1, 4)).toBe(1);
  });
});
