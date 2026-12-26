import { beforeAll, describe, expect, it } from 'vitest';
import { matchCreationSettings } from '../../decisions/matchCreation';
import { setLocale } from '../../localization/runtime';
import { initialChoice, matchCreateDialogHtml, matchSettingsHtml, preparationInMinutes } from './matchCreateDialog';
import { MAP_IDS } from './mapCatalog';

const NONE = { speeds: [], defaultSpeed: null, goldActions: false } as const;
const ALL = { speeds: [1, 4, 24], defaultSpeed: 24, goldActions: true, randomSpawn: true } as const;

beforeAll(() => setLocale('ru'));

describe('окно «Настройки матча»', () => {
  it.each([false, true])('выбор стартового запаса при privateOnly=%s', (privateOnly) => {
    const options = matchCreationSettings({ settings: { ...ALL, privateOnly, privateRooms: true, startingStock: true } });
    const choice = initialChoice(options);
    const html = matchCreateDialogHtml(choice, options);
    expect([...html.matchAll(/data-stock="(\d+)"/g)].map((m) => m[1])).toEqual(['1', '2', '5', '10']);
    expect(html).toContain('data-stock="1" aria-pressed="true"');
    const changed = matchCreateDialogHtml({ ...choice, startingStock: 5 }, options);
    expect(changed).toContain('data-stock="5" aria-pressed="true"');
    expect(changed).toContain('data-speed="24" aria-pressed="true"');
    expect(matchCreateDialogHtml(choice, NONE)).not.toContain('data-stock=');
  });

  it('предлагает те же карты, что настройка схватки, и выбранная отмечена', () => {
    const html = matchCreateDialogHtml({ mapId: 'ffa-4' }, NONE);
    expect([...html.matchAll(/data-map="([\w-]+)"/g)].map((m) => m[1])).toEqual([...MAP_IDS]);
    expect(html).toContain('data-map="ffa-4" aria-pressed="true"');
    expect(html).toContain('data-mcd-go');
    expect(html).toContain('data-mcd-cancel');
  });

  it('FFA на четверых: игроки, режим и условия победы карты', () => {
    const html = matchSettingsHtml('ffa-4');
    expect(html).toContain('4 игрока');
    expect(html).toContain('Каждый сам за себя');
    expect(html).toMatch(/Базовый порог: \d+ очков/);
    expect(html).toContain('<svg class="mcd-map"');
  });

  it('1 на 1: режим и победа из файла карты (захват столицы)', () => {
    const html = matchSettingsHtml('duel-1');
    expect(html).toContain('1×1 · Захват столицы');
    expect(html).not.toContain('Каждый сам за себя');
    expect(html).not.toContain('Базовый порог');
  });

  it('2 на 2 с захватом столиц: порога очков нет', () => {
    const html = matchSettingsHtml('team-2v2');
    expect(html).toContain('Захватить все вражеские столицы');
    expect(html).not.toContain('Базовый порог');
  });

  it('без настроек от сервера — только карта', () => {
    const html = matchCreateDialogHtml(initialChoice(NONE), NONE);
    expect(html).not.toContain('data-preparation');
    expect(html).not.toContain('data-unit=');
    expect(html).not.toContain('data-speed');
    expect(html).not.toContain('data-gold');
  });

  it('offers opt-in roster bots only on public large FFA presets when supported', () => {
    const options = { ...ALL, rosterBots: true as const };
    for (const mapId of ['ffa-20', 'ffa-50'] as const) {
      expect(matchCreateDialogHtml({ mapId }, options)).toContain('data-roster-bots>');
      expect(matchCreateDialogHtml({ mapId, rosterBots: true }, options)).toContain('data-roster-bots checked');
    }
    expect(matchCreateDialogHtml({ mapId: 'ffa-4' }, options)).not.toContain('data-roster-bots');
    expect(matchCreateDialogHtml({ mapId: 'ffa-50' }, ALL)).not.toContain('data-roster-bots');
    expect(matchCreateDialogHtml({ mapId: 'ffa-50' }, { ...options, privateOnly: true })).not.toContain('data-roster-bots');
  });

  it('показывает организатору длительность подготовки независимо от скорости', () => {
    const options = { ...ALL, preparation: true as const };
    const choice = initialChoice(options);
    expect(matchCreateDialogHtml(choice, options)).toContain('data-preparation value="0"');
    expect(matchCreateDialogHtml({ ...choice, timeScale: 4, preparationMinutes: 15 }, options))
      .toContain('data-preparation value="15"');
  });

  it('keeps the selected real-time unit independent of the match speed', () => {
    const options = { ...ALL, preparation: true as const };
    const choice = initialChoice(options);
    expect(matchCreateDialogHtml(choice, options)).toContain('data-unit="minutes" aria-pressed="true"');
    for (const [unit, minutes] of [['minutes', 2], ['hours', 120], ['days', 2880]] as const) {
      expect(preparationInMinutes(0, unit)).toBe(0);
      expect(preparationInMinutes(2, unit)).toBe(minutes);
      const html = matchCreateDialogHtml({ ...choice, preparationMinutes: minutes }, options, unit);
      expect(html).toContain(`data-unit="${unit}" aria-pressed="true"`);
      expect(html).toContain('data-preparation value="2"');
    }
  });

  it('сохраняет выбор скорости и старта, скрывает карточки даже со старыми настройками', () => {
    const choice = initialChoice(ALL);
    expect(choice.timeScale).toBe(24);
    expect(choice.goldActions).toBeUndefined();
    const html = matchCreateDialogHtml(choice, ALL);
    expect([...html.matchAll(/data-speed="(\d+)"/g)].map((m) => m[1])).toEqual(['1', '4', '24']);
    expect(html).toContain('data-speed="24" aria-pressed="true"');
    expect(html).not.toContain('data-gold');
    expect(html).not.toContain('Карточки ресурсов и ускорений');
    expect(html).toContain('data-spawn="choose" aria-pressed="true"');
    expect(matchCreateDialogHtml({ ...choice, randomSpawn: true, goldActions: false }, ALL)).toContain('data-spawn="random" aria-pressed="true"');
    expect(html).toContain('1 реальный час = 24 игровых часа');
  });
});
