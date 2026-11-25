import type { Pool } from 'pg';
export interface Measure {
  id: string;
  target: string;
  measure: 'warning' | 'mute1h' | 'mute24h' | 'withdrawn';
  reason: string;
  at: number;
}
export interface MeasureStore {
  apply(m: Measure): Promise<void>;
  own(target: string): Promise<Measure[]>;
}
export const muteUntil = (m: Measure) =>
  m.measure === 'mute1h' ? m.at + 3_600_000 : m.measure === 'mute24h' ? m.at + 86_400_000 : 0;
export class PgMeasures implements MeasureStore {
  constructor(private pool: Pool) {}
  async apply(m: Measure): Promise<void> {
    // A deleted account has no remaining communication rights. A repeated delivery is harmless.
    await this.pool.query(
      `INSERT INTO report_measures(id,target,measure,reason,at_ms,mute_until)
      SELECT $1,u.id,$3,$4,$5,$6 FROM users u WHERE u.id=$2 ON CONFLICT(id) DO UPDATE
      SET measure=EXCLUDED.measure, at_ms=EXCLUDED.at_ms, mute_until=0
      WHERE EXCLUDED.measure='withdrawn' AND report_measures.measure<>'withdrawn' AND report_measures.target=EXCLUDED.target`,
      [m.id, m.target, m.measure, m.reason, m.at, muteUntil(m)],
    );
    await this.prune();
  }
  async prune(): Promise<void> {
    await this.pool.query('DELETE FROM report_measures WHERE at_ms<$1', [
      Date.now() - 30 * 86_400_000,
    ]);
  }
  async own(target: string): Promise<Measure[]> {
    return (
      await this.pool.query<Measure>(
        'SELECT id,target,measure,reason,at_ms::float8 AS at FROM report_measures WHERE target=$1 AND at_ms>$2 ORDER BY at_ms DESC LIMIT 30',
        [target, Date.now() - 30 * 86_400_000],
      )
    ).rows;
  }
}
export class MemoryMeasures implements MeasureStore {
  private rows = new Map<string, Measure>();
  prune(): void {
    for (const [id, m] of this.rows) if (m.at < Date.now() - 30 * 86_400_000) this.rows.delete(id);
  }
  apply(m: Measure): Promise<void> {
    this.prune();
    const old = this.rows.get(m.id);
    if (
      !old ||
      (old.target === m.target && old.measure !== 'withdrawn' && m.measure === 'withdrawn')
    )
      this.rows.set(m.id, m);
    return Promise.resolve();
  }
  muted(target: string): boolean {
    return [...this.rows.values()].some(
      (m) => m.target === target && m.measure !== 'warning' && muteUntil(m) > Date.now(),
    );
  }
  own(target: string): Promise<Measure[]> {
    this.prune();
    return Promise.resolve(
      [...this.rows.values()]
        .filter((m) => m.target === target)
        .sort((a, b) => b.at - a.at)
        .slice(0, 30),
    );
  }
}
