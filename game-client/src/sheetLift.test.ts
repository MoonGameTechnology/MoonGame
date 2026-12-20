import { describe, it, expect } from 'vitest';
import { opensNow } from './sheetLift';

describe('лист — когда вообще двигать камеру', () => {
  it('открылся прямо сейчас на телефоне — двигаем', () => {
    expect(opensNow(true, false, true)).toBe(true);
  });

  it('УЖЕ ОТКРЫТЫЙ ЛИСТ КАМЕРУ НЕ ТЯНЕТ: renderPanel гоняется каждый кадр', () => {
    expect(opensNow(true, true, true)).toBe(false);
  });

  it('НА ПК НЕ ДВИГАЕМ: там панель сбоку и карту не закрывает', () => {
    expect(opensNow(true, false, false)).toBe(false);
  });

  it('закрытие листа камеру не трогает', () => {
    expect(opensNow(false, true, true)).toBe(false);
    expect(opensNow(false, false, true)).toBe(false);
  });
});
