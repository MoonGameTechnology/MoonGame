import { describe, expect, it } from 'vitest';
import { applyLoadoutAction, createLoadoutEditor } from '../../packages/client/src/loadoutEditor';
import { data } from './gameData';
import { DEFAULT_SETUP, newGame } from './matchSetup';
import { DEFAULT_SHIP_LOADOUTS } from './ships';

describe('чертежи при создании партии', () => {
  it('сохраняет порядок и пустые слоты игрока, оставляет стандартные чертежи ИИ', () => {
    const ships = [{ hull: 'cruiser', modules: ['battery', null, 'shield'] }];
    expect(JSON.parse(JSON.stringify(newGame({ ...DEFAULT_SETUP, ships }))).shipLoadouts).toEqual({
      p1: ships,
      p2: DEFAULT_SHIP_LOADOUTS,
    });
    expect(newGame()).toMatchObject({ shipLoadouts: { p1: DEFAULT_SHIP_LOADOUTS } });
  });
});

describe('предпросмотр в действующей верфи', () => {
  it('считает эффект по игровому каталогу и снимает его при демонтаже', () => {
    const base = createLoadoutEditor('cruiser', data, {});
    if (!base.ok) throw new Error(base.code);
    const equip = { kind: 'equip', moduleId: 'targeting_array' } as const;
    const armed = applyLoadoutAction(equip, base, data, {});
    if (!armed.ok) throw new Error(armed.code);
    expect(armed.preview.find((row) => row.stat === 'attack')?.delta).toBe(
      data.modules.targeting_array!.effects.stats!.attack,
    );
    expect(applyLoadoutAction(equip, armed, data, {})).toEqual({ ok: false, code: 'E_DUP_MODULE' });
    expect(applyLoadoutAction({ ...equip, moduleId: 'missing' }, armed, data, {})).toEqual({
      ok: false, code: 'E_UNKNOWN_MODULE',
    });
    expect(applyLoadoutAction({ ...equip, kind: 'unequip' }, armed, data, {})).toEqual(base);
  });
});
