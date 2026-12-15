import { describe, expect, it } from 'vitest';
import { createPlatform, getPlatform, setPlatform } from './host';
import { createWebPlatform } from './web';

describe('YAG-1.1b — хост выбирает площадку, а не игра', () => {
  it('без лоадера SDK поднимается веб-адаптер', async () => {
    const platform = await createPlatform({ simulate: false });
    // Веб-сборка без симуляции честно не умеет ни рекламы, ни покупок.
    expect(platform.capabilities.rewardedAds).toBe(false);
    expect(platform.capabilities.iap).toBe(false);
  });

  it('`simulate` доезжает до фолбэка — иначе дев-сборка теряет симуляцию', async () => {
    const platform = await createPlatform({ simulate: true });
    expect(platform.capabilities.rewardedAds).toBe(true);
  });

});

describe('YAG-1.1b — шов между хостом и игрой', () => {
  it('до подстановки `getPlatform` отдаёт рабочий фолбэк, а не null', () => {
    const platform = getPlatform();
    expect(typeof platform.ads.showRewardedAd).toBe('function');
    expect(platform.capabilities.rewardedAds).toBe(false);
  });

  it('`setPlatform` подменяет площадку до импорта игры', () => {
    const mine = createWebPlatform({ simulate: true });
    setPlatform(mine);
    expect(getPlatform()).toBe(mine);
    setPlatform(createWebPlatform({ simulate: false })); // вернуть как было
  });
});
