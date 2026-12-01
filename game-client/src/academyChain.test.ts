import { describe, expect, it } from 'vitest';
import { LANDING_TROOPS } from '../../decisions/galacticLessons';
import type { SpotlightStep } from './spotlight';
import { data, newGame } from './game';

// ONB-20: акт I — эталон цепочки. Шаги собраны в звенья, звенья идут по порядку, а
// подсказка трюма берёт числа из данных: посылка акта «без отсека десант не помещается»
// проверена здесь, а не только сказана словами.
const { lessonSteps } = await import('./galacticLessons');

const original = [
  'tech-menu',
  'tech',
  'research-tab',
  'research-node',
  'research',
  'research-close',
  'details',
  'yard',
  'yard-ships',
  'catalog-close',
].map((id): SpotlightStep => ({ id, copy: 'x', target: null, advance: { on: 'tap' } }));
const state = newGame({
  trainingLesson: 'first-landing',
  mapId: 'duel-1',
  seats: [{ id: 'p1', name: 'Vega', faction: 'azure', start: 'home_1', ai: false, team: 'A' }],
});
const steps = lessonSteps('first-landing', original, {
  world: () => state,
  me: 'p1',
  home: 'home_1',
  data,
  selected: () => null,
  show: () => {},
  showFleet: () => {},
  anchor: () => null,
});

describe('акт I — цепочка звеньев (ONB-20)', () => {
  it('каждый шаг принадлежит звену, звенья идут по порядку цепочки', () => {
    expect(steps.every((s) => s.stage && s.stageTitle === 'gw.stage.' + s.stage)).toBe(true);
    expect([...new Set(steps.map((s) => s.stage))]).toEqual([
      'target',
      'science',
      'cargo',
      'load',
      'flight',
      'assault',
      'second',
    ]);
  });

  it('трюм в числах из данных: без отсека десант не помещается, с ним помещается', () => {
    const fit = steps.find((s) => s.id === 'first-landing.fit-cargo')!;
    const { base, bonus, troops } = fit.vars!() as { base: number; bonus: number; troops: number };
    expect(troops).toBe(LANDING_TROOPS);
    expect(base).toBe(data.units.frigate!.stats.cargoCapacity);
    expect(base).toBeLessThan(troops);
    expect(base + bonus).toBeGreaterThanOrEqual(troops);
    expect(state.planets.home_1!.garrison.find((u) => u.unit === 'militia')?.count).toBe(troops);
  });

  it('погрузка объясняет связь со вторым десантом, второй десант называет выживших', () => {
    const load = steps.find((s) => s.id === 'first-landing.load-landing')!;
    expect(load.copy).toBe('gw.load-landing');
    // Звено цепочки читают, а не ищут: подсказка развёрнута, а не кольцо с «Показать как».
    expect(load.subtle).toBe(false);
    expect(steps.find((s) => s.id === 'first-landing.fit-cargo')!.subtle).toBe(false);
    const second = steps.find((s) => s.id === 'first-landing.second-landing')!;
    expect(second.vars!()).toMatchObject({ n: 1 }); // до штурма там стоит пиратский гарнизон
  });
});
