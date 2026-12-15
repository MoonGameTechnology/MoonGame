/**
 * Имена провинций по карте, узлу и локали. Проверяется также запасной
 * текст там, где имён нет.
 */
import { describe, expect, it } from 'vitest';
import { provinceKey, provinceName } from './provinceName';
import { setLocale } from '../localization/core';
import { ru } from '../localization/ru';
import { en } from '../localization/en';
describe('ключ имени провинции', () => {
  it('выводится из карты и узла: подчёркивания узла — в дефисы', () => {
    expect(provinceKey('duel-testbed', 'home_a')).toBe('province.duel-testbed.home-a');
    expect(provinceKey('team-2v2', 'home_b')).toBe('province.team-2v2.home-b');
  });

  it('один и тот же узел на разных картах — разные ключи', () => {
    expect(provinceKey('duel-testbed', 'drift')).not.toBe(provinceKey('ava-duel-1', 'drift'));
  });
});

describe('имя для игрока', () => {
  it('на языке игрока', () => {
    setLocale('en');
    expect(provinceName('duel-testbed', 'home_a')).toBe(en['province.duel-testbed.home-a']);
    setLocale('ru');
    expect(provinceName('duel-testbed', 'home_a')).toBe(ru['province.duel-testbed.home-a']);
  });

  it('нет имени — null, а не ключ: песочница, чужая карта, лишний узел', () => {
    expect(provinceName(undefined, 'home_a')).toBeNull();
    expect(provinceName('skirmish-1', 'home_green')).toBeNull();
    expect(provinceName('duel-testbed', 'C2R1')).toBeNull();
  });
});
