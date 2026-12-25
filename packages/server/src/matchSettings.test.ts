import { describe, expect, it } from 'vitest';
import { hostMatchSettings, hostSpeeds, parseMatchSettings, spawnCandidates, MATCH_SPEEDS, withMatchRules } from './matchSettings';

describe('скорости новой партии', () => {
  it('общий список плюс скорость хоста по умолчанию, по возрастанию и без повторов', () => {
    expect(hostSpeeds(24)).toEqual([...MATCH_SPEEDS]);
    expect(hostSpeeds(200)).toEqual([...MATCH_SPEEDS, 200]);
    expect(hostSpeeds(3)).toEqual([1, 2, 3, 4, 8, 12, 24]);
  });
});

describe('правила хоста прототипа', () => {
  it('объявляет доступные скорости и разрешает настраивать карточки и старт', () => {
    expect(hostMatchSettings(24)).toEqual({ speeds: [...MATCH_SPEEDS], defaultSpeed: 24, goldActions: true, randomSpawn: true, darkFog: true });
  });
  it('выбор золота ложится в мир, отсутствие выбора мир не трогает', () => {
    const state = { match: { status: 'ongoing' } };
    expect(withMatchRules(state, undefined)).toBe(state);
    expect(withMatchRules(state, false)).toEqual({ match: { status: 'ongoing', goldActions: false } });
    expect(state.match).toEqual({ status: 'ongoing' });
  });
});

it('validates independent match options and discards a preferred seat on random spawn', () => {
  const request = { goldActions: false, randomSpawn: true };
  expect(parseMatchSettings(request, hostMatchSettings(1))).toEqual({ ok: true, settings: request });
  expect(parseMatchSettings(request, {})).toMatchObject({ ok: false });
  expect(parseMatchSettings({ randomSpawn: 'yes' }, hostMatchSettings(1))).toMatchObject({ ok: false });
  const ids = ['p1', 'p2', 'p3'];
  const [shuffled, preferred] = spawnCandidates(ids, true, 'p1');
  expect(preferred).toBeUndefined();
  expect([...shuffled].sort()).toEqual(ids);
  expect(spawnCandidates(ids, false, 'p1')).toEqual([ids, 'p1']);
});

it('only enabled exploration pins a hidden layout and random entry', () => {
  expect(parseMatchSettings({ darkFog: 'yes' }, hostMatchSettings(1)).ok).toBe(false);
  expect(parseMatchSettings({ darkFog: true }, {}).ok).toBe(false);
  expect(parseMatchSettings({ darkFog: true, randomSpawn: false }, hostMatchSettings(1))).toEqual({
    ok: true, settings: { darkFog: true, randomSpawn: true },
  });
  expect(withMatchRules({ match: {} }, undefined, false, true).match).toEqual({ darkFog: true, randomSpawn: true });
});
