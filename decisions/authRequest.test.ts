import { describe, expect, it } from 'vitest';
import { passwordFrom, registerExtra } from './authRequest';

describe('откуда берётся пароль', () => {
  it('явного нет — берём карточку входа', () => {
    expect(passwordFrom(undefined, 'с-карточки')).toBe('с-карточки');
  });

  it('карточка пуста — пустая строка, а не undefined: дальше её проверит validPassword', () => {
    expect(passwordFrom(undefined, '')).toBe('');
  });

  it('ЯВНЫЙ ПАРОЛЬ ГЛАВНЕЕ КАРТОЧКИ', () => {
    expect(passwordFrom('явный', 'с-карточки')).toBe('явный');
  });

  it('ЯВНЫЙ ПУСТОЙ — тоже главнее: он обязан дойти до проверки, а не подмениться', () => {
    expect(passwordFrom('', 'с-карточки')).toBe('');
  });
});

describe('что добавляется к телу регистрации', () => {
  it('почта введена — уходит', () => {
    expect(registerExtra('a@b.c')).toEqual({ email: 'a@b.c' });
  });

  it('ПОЧТЫ НЕТ — НЕТ И ПОЛЯ: пустой адрес записался бы на учётку', () => {
    expect(registerExtra(undefined)).toEqual({});
    expect(registerExtra('')).toEqual({});
  });
});
