import { describe, expect, it } from 'vitest';
import { REQUIRED_CHECKS, checkState, decide } from './direct-merge.mjs';

const run = (
  name,
  conclusion = 'success',
  started_at = '2026-11-26T10:00:00Z',
  status = 'completed',
) => ({
  name,
  status,
  conclusion: status === 'completed' ? conclusion : null,
  started_at,
});
const green = REQUIRED_CHECKS.map((n) => run(n));

describe('слияние без очереди', () => {
  it('вливает свежий main + PR с зелёными обязательными чеками, информационный красный не мешает', () => {
    expect(
      decide({ state: 'UNSTABLE', behindBy: 0, runs: [...green, run('CodeQL', 'failure')] }).action,
    ).toBe('merge');
  });

  it('отставший PR без конфликта — подтянуть main и перепроверить, а не вливать', () => {
    expect(decide({ state: 'CLEAN', behindBy: 3, runs: green }).action).toBe('update');
    expect(decide({ state: 'BEHIND', behindBy: 1, runs: green }).action).toBe('update');
    expect(decide({ state: 'BEHIND', behindBy: 1, runs: green, noUpdate: true }).action).toBe(
      'wait',
    );
  });

  it('красный отставший PR не подтягивается: лишний прогон CI', () => {
    const red = green.map((r, i) => (i === 0 ? run(r.name, 'failure') : r));
    expect(decide({ state: 'BEHIND', behindBy: 2, runs: red }).action).toBe('wait');
  });

  it('ждёт при конфликте, заблокированном PR, красном, идущем или отсутствующем обязательном чеке', () => {
    expect(decide({ state: 'DIRTY', behindBy: 0, runs: green }).action).toBe('wait');
    expect(decide({ state: 'BLOCKED', behindBy: 0, runs: green }).action).toBe('wait');
    const red = green.map((r, i) => (i === 0 ? run(r.name, 'failure') : r));
    expect(decide({ state: 'CLEAN', behindBy: 0, runs: red })).toMatchObject({ action: 'wait' });
    expect(decide({ state: 'CLEAN', behindBy: 0, runs: green.slice(1) }).reason).toContain(
      'missing',
    );
    const pending = [...green.slice(1), run(green[0].name, null, undefined, 'in_progress')];
    expect(decide({ state: 'CLEAN', behindBy: 0, runs: pending }).reason).toContain('pending');
  });

  it('чек решает последний прогон; ранний «Branch — …» засчитывается, но его провал — нет', () => {
    const n = 'lint · typecheck · test · audit';
    expect(
      checkState(n, [
        run(n, 'failure', '2026-11-26T09:00:00Z'),
        run(n, 'success', '2026-11-26T10:00:00Z'),
      ]),
    ).toBe('passed');
    expect(checkState(n, [run(`Branch — ${n}`)])).toBe('passed');
    expect(checkState(n, [run(n), run(`Branch — ${n}`, 'failure')])).toBe('failed');
    expect(checkState(n, [run(n, 'skipped')])).toBe('failed');
  });
});
