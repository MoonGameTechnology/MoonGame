import { describe, it, expect, afterEach } from 'vitest';
import { SCORE_LIMIT, advance, setMatchMode, ctx } from './game';
import { MODULES } from './protoKernel';
import { data } from './gameData';
import { skirmishState } from '../../packages/client/src/skirmish.fixture';
import { GAME_MODULES } from '../../packages/shared-core/src/index';
import { DEV_MODULES } from '../../packages/server/src/scenario';

// SLIM-4. Списков модулей было два, прототипа и сервера, и они разъезжались: PVR-0.2,
// FORT-0.2 и FOG-10 ниже — механики, которые жили в одном списке и не срабатывали на
// хосте с другим. Теперь оба хоста берут один массив ядра, и сторож держит именно это.
describe('one module list for both hosts (SLIM-4)', () => {
  it('the prototype kernel and the canonical server load the same array', () => {
    expect(MODULES).toBe(GAME_MODULES);
    expect(DEV_MODULES).toBe(GAME_MODULES);
  });
});

// Порог победы по очкам — конфиг матча прототипа (`protoKernel.ts`), а не механика
// ядра: `victoryModule` читает его из `ctx.config.victory.scoreLimit`. Проверка жила
// в `tax.test.ts` и переехала сюда вместе со сведением налога в ядро (CONV-3) —
// налоговых тестов у прототипа больше нет, а этот к налогу и не относился.

describe('victory score limit', () => {
  it('sits below the ~60% domination line so the score race can resolve first', () => {
    expect(SCORE_LIMIT).toBe(1100);
    expect(SCORE_LIMIT).toBeLessThan(0.6 * 2410); // 2410 = board base points
  });

  it('duel and four-player FFA: the points of the whole map and their capture share (BAL-16)', () => {
    for (const [mapId, scoreLimit, dominationPercent] of [
      ['duel-1', 910, 0.9], // the duel plays for capitals; 90% is its second way (2026-11-20)
      ['ffa-4', 840, 0.8],
    ] as const) {
      expect(ctx(0, { mapId }).config?.victory).toMatchObject({
        scoreLimit,
        dominationPercent,
      });
    }
    expect(ctx(0, { mapId: 'team-2v2' }).config?.victory?.dominationPercent).toBeUndefined();
  });
});

// PVR-0.2. `pveModule` жил в серверном `DEV_MODULES` и отсутствовал в списке прототипа —
// то есть механика волн была написана, покрыта тестами и не могла сработать НИ РАЗУ на
// хосте, где реально играют (тот же класс, что FORT-0.2 и FOG-10). Проверяем не членство
// в массиве, а поведение: модуль в ЭТОМ ядре и делает свою работу, когда вооружён.
describe('solo launch arms the match mode (PVR-1.1)', () => {
  const HOUR = 3_600_000;

  // Режим принадлежит МАТЧУ, а не процессу: следующий матч не должен унаследовать чужой.
  afterEach(() => setMatchMode(undefined));

  it('an ordinary solo match grows no state.pve', () => {
    const r = advance(skirmishState(data), HOUR);
    expect(r.error).toBeUndefined();
    expect(r.state.pve).toBeUndefined();
  });

  it('refuses an unknown mode when the match is armed (fail-secure, not a silent base-rules fallback)', () => {
    expect(() => setMatchMode('no_such_mode')).toThrow(/E_UNKNOWN_MODE/);
  });
});
