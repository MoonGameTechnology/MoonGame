/**
 * Жизненный цикл матча (REFM-219) — прямой тест выходов.
 *
 * Установку партии и запуски держат сторожа по тексту (`firstStepFog`, `soloRoads`,
 * `aiProfile`, `netSession`, `mapRadar` и соседи) и роботы
 * (`smoke:browser`, `smoke:net`).
 * Здесь — то, что собирается только вместе и обходится без них: дверь выхода зовёт каждого
 * владельца, итоговый экран ведёт игрока по его выбору.
 * Владельцы, к которым модуль обращается, подменены: тест подслушивает, что у них спросили.
 * Каждый тест — свежая загрузка модулей.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MatchLifecycleHost } from './matchLifecycle';

type Listener = (ev: unknown) => void;

interface Env {
  calls: string[];
  listeners: Map<string, Listener>;
}

let env: Env;

/** Владельцы, которых зовёт модуль: каждый вызов пишется в журнал теста. */
function mockOwners(): void {
  const log =
    (name: string) =>
    (...args: unknown[]) =>
      void env.calls.push(args.length ? `${name}:${args.map((a) => String(a)).join(',')}` : name);
  vi.doMock('./netSession', () => ({ leaveNetwork: log('leaveNetwork') }));
  vi.doMock('./seatNicks', () => ({ clearSeatNicks: log('clearSeatNicks') }));
  vi.doMock('./guideFlow', () => ({
    stopFirstGoals: log('stopFirstGoals'),
    activeTour: { stop: log('tour.stop') },
  }));
  vi.doMock('./matchCreateDialog', () => ({ openMatchCreateDialog: () => env.calls.push('openMatchCreateDialog') }));
  vi.doMock('./setupScreen', () => ({ openSetup: log('openSetup'), netSetup: null, setupMapId: 'duel-1' }));
  // Соседи, которые трогают канвас и DOM при импорте; выходам они не нужны.
  for (const m of [
    './chainComposer',
    './eventFeed',
    './groupOrders',
    './helpCenter',
    './interaction',
    './mapCamera',
    './mapEffects',
    './mapFog',
    './mapInput',
    './mapLoading',
    './mapRadar',
    './matchJoin',
    './matchTopBar',
    './orderPipeline',
    './sandbox',
    './soloCheckpoint',
  ])
    vi.doMock(m, () => ({}));
}

async function load() {
  vi.resetModules();
  env = {
    calls: [],
    listeners: new Map(),
  };
  vi.stubGlobal('__PLAYER_BUILD__', false);
  vi.stubGlobal('document', {
    getElementById: (id: string) => ({
      addEventListener: (type: string, fn: Listener) => {
        if (type === 'click') env.listeners.set(id, fn);
      },
      click: () => env.listeners.get(id)?.({ isTrusted: false, currentTarget: null }),
    }),
  });
  mockOwners();
  const life = await import('./matchLifecycle');
  const host = {
    stopSim: () => env.calls.push('stopSim'),
    halt: () => env.calls.push('halt'),
    openHub: () => env.calls.push('openHub'),
    hubTab: (tab: string) => env.calls.push(`hubTab:${tab}`),
  } as unknown as MatchLifecycleHost;
  life.initMatchLifecycle(host);
  return life;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('REFM-219 · дверь выхода', () => {
  it('a forced creation handler without a confirmed permission sends no request', async () => {
    const life = await load();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    life.createOnlineMatch('duel-1');
    env.listeners.get('setup-network-create')?.({});
    expect(fetcher).not.toHaveBeenCalled();
    expect(env.calls).not.toContain('openMatchCreateDialog');
  });
  it('останавливает мир и сеть, гасит ники мест, первые цели, тур', async () => {
    const life = await load();
    life.leaveMatch();
    expect(env.calls).toEqual([
      'stopSim',
      'halt',
      'leaveNetwork',
      'clearSeatNicks',
      'stopFirstGoals',
      'tour.stop', // кнопка «Вернуть обучение» гаснет с партией
    ]);
  });
});

describe('REFM-219 · итоговый экран ведёт по выбору игрока', () => {
  const after = (calls: string[]) => calls.slice(calls.indexOf('tour.stop') + 1);

  it('сеть: «Ещё раз» — в браузер матчей, «В меню» — в хаб', async () => {
    const life = await load();
    life.leaveFromEnd('again', true);
    expect(after(env.calls)).toEqual(['openHub', 'hubTab:games']);
    env.calls.length = 0;
    life.leaveFromEnd('menu', true);
    expect(after(env.calls)).toEqual(['openHub']);
  });

  it('соло: «Ещё раз» — в настройку схватки', async () => {
    const life = await load();
    life.leaveFromEnd('again', false);
    expect(after(env.calls)).toEqual(['openSetup:hub']);
  });

});

describe('выход в хаб', () => {
  it.each(['tomenu', 'rail-exit'])('%s завершает сессию ровно один раз', async (id) => {
    await load();
    env.listeners.get(id)!({ isTrusted: true });
    expect(env.calls).toEqual(['stopSim', 'halt', 'leaveNetwork', 'clearSeatNicks', 'stopFirstGoals', 'tour.stop', 'openHub']);
  });
});
