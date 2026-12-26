import { describe, expect, it } from 'vitest';
import { hostMatchSettings, hostSpeeds, parseMatchSettings, spawnCandidates, MATCH_SPEEDS, withMatchRules } from './matchSettings';
import { createDevMatch, loadShippedData } from './scenario';

it('applies the multiplier only to a new room, never on restore', () => {
  const data = loadShippedData();
  const base = createDevMatch(data);
  const rich = createDevMatch(data, { startingStock: 2 });
  for (const [id, player] of Object.entries(base.state.players))
    expect(rich.state.players[id]!.resources.credits).toBe(2 * player.resources.credits!);
  const restored = createDevMatch(data, { startingStock: 10, initialState: structuredClone(base.state) });
  expect(restored.state.players).toEqual(base.state.players);
});

describe('скорости новой партии', () => {
  it('общий список плюс скорость хоста по умолчанию, по возрастанию и без повторов', () => {
    expect(hostSpeeds(24)).toEqual([...MATCH_SPEEDS]);
    expect(hostSpeeds(200)).toEqual([...MATCH_SPEEDS, 200]);
    expect(hostSpeeds(3)).toEqual([1, 2, 3, 4, 8, 12, 24]);
  });
});

describe('правила хоста прототипа', () => {
  it('объявляет доступные скорости и разрешает настраивать карточки и старт', () => {
    expect(hostMatchSettings(24)).toEqual({ speeds: [...MATCH_SPEEDS], defaultSpeed: 24, startingStock: true, goldActions: true, randomSpawn: true, darkFog: true });
  });
  it('выбор золота ложится в мир, отсутствие выбора мир не трогает', () => {
    const state = { match: { status: 'ongoing' } };
    expect(withMatchRules(state, undefined)).toBe(state);
    expect(withMatchRules(state, false)).toEqual({ match: { status: 'ongoing', goldActions: false } });
    expect(state.match).toEqual({ status: 'ongoing' });
  });
});

it('accepts only advertised opening stock multipliers', () => {
  const policy = hostMatchSettings(1);
  for (const startingStock of [1, 2, 5, 10]) {
    expect(parseMatchSettings({ startingStock }, policy)).toEqual({ ok: true, settings: { startingStock } });
  }
  for (const startingStock of [null, true, '2', -1, 0, 0.5, 3, 11, [5]]) {
    expect(parseMatchSettings({ startingStock }, policy)).toEqual({ ok: false, code: 'E_BAD_SETTINGS' });
  }
  expect(parseMatchSettings({ startingStock: 2 }, {})).toEqual({ ok: false, code: 'E_BAD_SETTINGS' });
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
