import { describe, it, expect } from 'vitest';
import {
  canAssaultAim,
  canMerge,
  canSplit,
  splitBlock,
  type LoneFleet,
} from './cmdAvailability';

const флот = (over: Partial<LoneFleet> = {}): LoneFleet => ({
  location: 'W1',
  ships: 4,
  ...over,
});
describe('командная полоса — слияние', () => {
  it('группа сливается в один тап', () => {
    expect(canMerge(2, 5)).toBe(true);
  });

  it('ОДИНОЧКЕ НУЖЕН НАПАРНИК: иначе кнопка вооружает выбор несуществующей цели', () => {
    expect(canMerge(1, 2)).toBe(true);
    expect(canMerge(1, 1)).toBe(false);
  });

  it('пустое выделение слить нельзя', () => {
    expect(canMerge(0, 9)).toBe(false);
  });
});

describe('командная полоса — деление', () => {
  it('ДЕЛИТЬ МОЖНО И НА ХОДУ (замечание владельца 2026-09-25)', () => {
    expect(canSplit(флот())).toBe(true);
    expect(canSplit(флот({ movement: { to: 'W2' } }))).toBe(true);
  });

  it('в бою тоже нельзя', () => {
    expect(canSplit(флот({ battleId: 'b1' }))).toBe(false);
  });

  it('ИЗ ОДНОГО КОРАБЛЯ НОВОГО ФЛОТА НЕ ВЫЙДЕТ', () => {
    expect(canSplit(флот({ ships: 1 }))).toBe(false);
    expect(canSplit(флот({ ships: 2 }))).toBe(true);
  });

  it('флот вне узла (в коридоре) делить тоже можно', () => {
    expect(canSplit(флот({ location: null }))).toBe(true);
  });

  it('КОМАНДА СТРОГО ОДНОФЛОТОВАЯ: без одиночки её нет вовсе', () => {
    expect(canSplit(null)).toBe(false);
  });
});

describe('командная полоса — есть ли кем штурмовать', () => {
  it('десант хотя бы в одном флоте выделения — штурмовать есть кем', () => {
    expect(canAssaultAim([0, 3])).toBe(true);
  });

  // Заказ владельца 2026-09-21: «кнопка штурм появляется только если есть во флоте кем
  // штурмовать». Ошибка дорогая: прицел уводит флот ЛЕТЕТЬ, и отказ ядра приходит
  // только по прилёте — то есть спустя игровые часы.
  it('ВО ВСЁМ ВЫДЕЛЕНИИ НЕТ ДЕСАНТА — штурмовать некем', () => {
    expect(canAssaultAim([0, 0])).toBe(false);
  });

  it('пустое выделение штурмовать нечем', () => {
    expect(canAssaultAim([])).toBe(false);
  });
});

describe('почему делить нельзя (сообщение владельца 2026-09-24)', () => {
  const флот = (over: Partial<Parameters<typeof splitBlock>[0] & object> = {}) => ({
    location: 'W1',
    ships: 3,
    ...over,
  });

  it('можно — причины нет, и это то же, что canSplit', () => {
    expect(splitBlock(флот())).toBeNull();
    expect(canSplit(флот())).toBe(true);
  });

  it('каждому запрету — своя причина', () => {
    expect(splitBlock(null)).toBe('cmd.split.why.one');
    expect(splitBlock(флот({ battleId: 'b1' }))).toBe('cmd.split.why.battle');
    expect(splitBlock(флот({ ships: 1 }))).toBe('cmd.split.why.single');
  });

  it('в пути и на линии делить можно (замечание владельца 2026-09-25)', () => {
    expect(splitBlock(флот({ movement: { to: 'W2' }, location: null }))).toBeNull();
    expect(splitBlock(флот({ location: null }))).toBeNull();
    // Бой запрещает и в пути: стороны боя адресуют флот по id.
    expect(splitBlock(флот({ movement: { to: 'W2' }, battleId: 'b1' }))).toBe('cmd.split.why.battle');
  });
});
