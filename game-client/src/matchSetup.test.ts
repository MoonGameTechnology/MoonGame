// BRW-0 — режим партии пишется В СОСТОЯНИЕ, и вот зачем.
//
// Прото-хост раньше поднимал все сессии одним шаблоном, поэтому «режим партии» нигде и
// не жил. Как только он появился, встал вопрос — ГДЕ: в `MatchConfig` хоста или в
// `GameState`. Ответ решает рестарт: durable-снапшот несёт РОВНО состояние
// (`MatchSnapshot.state`), список живых партий хост берёт из стора, и комнату он
// поднимает заново. Режим, живший бы только в конфиге, испарился бы вместе с процессом —
// PvE-сессия вернулась бы с базовыми правилами, но с уже накопленным `state.pve`. Это и
// есть «правила поменялись под матчем», которые `resolveMatchConfig` отказывается
// допускать для неизвестного режима; допустить их через чёрный ход было бы странно.
import { describe, expect, it } from 'vitest';
import { seedStartingStock } from '../../packages/shared-core/src/index';
import { networkSeatPlan, networkSeats, newGame, type SetupConfig } from './matchSetup';
import { START_CANDIDATES } from './map';

const seats: SetupConfig['seats'] = [
  { id: 'p1', name: 'A', faction: 'azure', start: START_CANDIDATES[0]!, ai: true },
  { id: 'p2', name: 'B', faction: 'crimson', start: START_CANDIDATES[1]!, ai: true },
];

it('scales only the starting stock of occupied seats, equally for humans and bots', () => {
  const roster = seats.map((seat, i) => ({ ...seat, ai: i !== 0 }));
  const base = newGame({ seats: roster });
  const rich = newGame({ seats: roster, startingStock: 5 });
  expect(rich.players.p1!.resources.credits).toBeGreaterThan(0);
  for (const [id, player] of Object.entries(base.players)) {
    const factor = roster.some(seat => seat.id === id) ? 5 : 1;
    for (const [key, amount] of Object.entries(player.resources))
      expect(rich.players[id]!.resources[key]).toBe(amount * factor);
  }
});

it.each([1, 2, 5, 10] as const)('seeds each network seat once with ×%i opening stock', (startingStock) => {
  const setup = { seats: networkSeatPlan('ffa', 'ffa-4'), mapId: 'ffa-4' as const };
  const base = newGame(setup);
  const state = newGame({ ...setup, startingStock });
  expect(state.match.startingStock ?? 1).toBe(startingStock);
  expect(state.pricing).toEqual(base.pricing);
  for (const { id } of setup.seats) {
    for (const [resource, value] of Object.entries(base.players[id]!.resources))
      expect(state.players[id]!.resources[resource]).toBe(value * startingStock);
  }
  const restored = structuredClone(state);
  seedStartingStock(restored, Object.keys(restored.players), startingStock);
  expect(restored.players).toEqual(state.players);
});

describe('BRW-0 — режим сессии в состоянии', () => {
  it('заданный режим попадает в состояние', () => {
    expect(newGame({ seats, modeId: 'pve_waves' }).modeId).toBe('pve_waves');
  });

  it('без режима поля НЕТ — это не то же самое, что пустая строка', () => {
    // Лента браузера читает молчание как «режим неизвестен» и строку не отсеивает
    // (правило 3 `matchRow.ts`). Пустое поле сломало бы именно это различение.
    const state = newGame({ seats });
    expect(state.modeId).toBeUndefined();
    expect('modeId' in state).toBe(false);
  });

  it('режим переживает сериализацию — то, ради чего он и лежит в состоянии', () => {
    // `GameState` хранится как JSONB, и рестарт поднимает партию ровно из этого.
    const restored = JSON.parse(JSON.stringify(newGame({ seats, modeId: 'duel' })));
    expect(restored.modeId).toBe('duel');
  });

  it('режим и карта — независимые оси: браузер фильтрует по каждой отдельно', () => {
    const pve = newGame({ seats, mapId: 'frontier-50', modeId: 'pve_waves' });
    const pvp = newGame({ seats, modeId: 'standard' });
    expect([pve.mapId, pve.modeId]).toEqual(['frontier-50', 'pve_waves']);
    expect([pvp.mapId, pvp.modeId]).toEqual(['nexus', 'standard']);
  });
});

describe('цены основной игры — стартовый запас', () => {
  // Карта основной игры закрепляет цены партии (`pricing`), и стартовый запас места растёт
  // вместе с ними, но слабее (резолюция владельца 2026-10-18). «Нексус» без цен — прежний
  // запас.
  it('на карте основной игры запас растёт по `pricing.start`', () => {
    const state = newGame({ seats: networkSeats('ffa', 'duel-1'), mapId: 'duel-1' });
    const seat = Object.values(state.players).find((p) => p.faction !== 'swarm')!;
    expect(state.pricing?.start).toBeDefined();
    expect(seat.resources).toEqual({ credits: 520, metal: 480, food: 120, energy: 90, microelectronics: 80 });
  });

  it('без цен партии — прежний запас', () => {
    const state = newGame({ seats });
    expect(state.pricing).toBeUndefined();
    expect(state.players.p1?.resources).toEqual({ credits: 260, metal: 320, food: 120, energy: 90, microelectronics: 40 });
  });
});

it('keeps the complete simulation behind its own solo chart only', async () => {
  const { SoloChart } = await import('./discovery');
  const { data } = await import('./gameData');
  const chart = new SoloChart();
  const world = newGame({ seats, darkFog: true });
  const view = chart.project(world, 'p1', data);
  expect(Object.keys(view.planets).length).toBeLessThan(Object.keys(world.planets).length);
  expect(chart.source(view)).toBe(world);
  expect(chart.contacts(view)).toEqual(expect.any(Array));
  const remote = structuredClone(view);
  expect(chart.source(remote)).toBe(remote);
  expect(chart.contacts(remote)).toBeUndefined();
  const standard = newGame({ seats });
  expect(chart.project(standard, 'p1', data)).toBe(standard);
  expect(chart.contacts(standard)).toBeUndefined();
});
