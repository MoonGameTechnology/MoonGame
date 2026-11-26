import { describe, expect, it } from 'vitest';
import { MARKER, comment, decide } from './direct-merge.mjs';

describe('слияние без очереди и без CI на PR', () => {
  it('сначала свежесть, потом секреты, потом слияние', () => {
    expect(decide({ state: 'CLEAN', behindBy: 0 }).action).toBe('scan');
    expect(decide({ state: 'CLEAN', behindBy: 0, leak: false }).action).toBe('merge');
    expect(decide({ state: 'UNSTABLE', behindBy: 0, leak: false }).action).toBe('merge');
    expect(decide({ state: 'CLEAN', behindBy: 0, leak: true }).action).toBe('leak');
  });

  it('отставший от main PR не вливается и не сканируется, даже если GitHub дал бы влить', () => {
    for (const state of ['CLEAN', 'BEHIND', 'UNSTABLE'])
      expect(decide({ state, behindBy: 1, leak: false }).action).toBe('behind');
  });

  it('ждёт при конфликте, блокировке правилом ветки, черновике и недосчитанном состоянии', () => {
    for (const state of ['DIRTY', 'BLOCKED', 'DRAFT', 'UNKNOWN', ''])
      expect(decide({ state, behindBy: 0, leak: false }).action).toBe('wait');
  });

  it('комментарий будит автора с маркером и коммитом; слиянию и скану комментировать нечего', () => {
    const behind = comment(decide({ state: 'CLEAN', behindBy: 3 }), 'abcdef1234');
    expect(behind?.startsWith(MARKER)).toBe(true);
    expect(behind).toContain('впереди на 3');
    expect(behind).toContain('abcdef1');
    expect(comment(decide({ state: 'DIRTY', behindBy: 0 }), 'abcdef1')).toContain('конфликт');
    expect(comment(decide({ state: 'CLEAN', behindBy: 0, leak: true }), 'abcdef1')).toContain(
      'секрет',
    );
    expect(comment(decide({ state: 'CLEAN', behindBy: 0, leak: false }), 'abcdef1')).toBeNull();
    expect(comment(decide({ state: 'CLEAN', behindBy: 0 }), 'abcdef1')).toBeNull();
  });
});
