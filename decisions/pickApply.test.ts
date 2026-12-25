import { describe, expect, it } from 'vitest';
import { pickEffect } from './pickApply';

describe('что следует из выбора', () => {
  it('ПУСТО ПОД ТАПОМ — полный сброс: тап по пустому месту это «отменить»', () => {
    expect(pickEffect(null)).toEqual({ kind: 'clear-all' });
  });

  it('флот — обычное выделение', () => {
    expect(pickEffect({ kind: 'fleet', id: 'f1' })).toEqual({ kind: 'fleet', id: 'f1' });
  });

  it('эскадра в воздухе — своё выделение (SHU-6.14)', () => {
    expect(pickEffect({ kind: 'strike', id: 'st1' })).toEqual({ kind: 'strike', id: 'st1' });
  });

  it('мир — выбор мира', () => {
    expect(pickEffect({ kind: 'planet', id: 'N1' })).toEqual({ kind: 'planet', id: 'N1' });
  });
  it('эскадра на стоянке сохраняет выделение при выборе', () => {
    expect(pickEffect({ kind: 'squadron', id: 'sq1' })).toEqual({ kind: 'squadron', id: 'sq1' });
  });
});
