import { scoped, setScope } from './rowScope';
import { isPrivateMatch, PRACTICE_LESSONS } from '@void/protocol';
import type { HeroSkillPresets } from '@void/shared-core';
import type { Pool } from 'pg';
import type { PlayerCareer } from '@void/protocol';
import { mergeCareer, settleCareer } from './playerCareer';
import type { MatchSnapshot } from './store';
import {
  defaultAppearance,
  type ProfileAppearance,
  type ProfileProgress,
  type ProfileMetric,
} from '@void/protocol';

export interface ProfileCredit {
  accountId: string;
  progress: ProfileProgress;
}
export interface HeroPresetStore {
  heroPresets(accountId: string): Promise<HeroSkillPresets>;
  saveHeroPreset(accountId: string, hero: string, skills: (string | null)[]): Promise<void>;
}
export interface ProfileStore {
  career?(accountId: string): Promise<PlayerCareer | null>;
  creditCareer?(snapshot: MatchSnapshot): Promise<void>;
  appearance(accountId: string): Promise<ProfileAppearance>;
  save(accountId: string, appearance: ProfileAppearance): Promise<void>;
  progress(accountId: string): Promise<ProfileProgress>;
  /** Internal completion check includes pending lesson receipts, never used for payouts. */
  practiceComplete?(accountId: string): Promise<boolean>;
  /** Atomic per (match, account): retries and a restart cannot duplicate progress. */
  credit(matchId: string, rows: readonly ProfileCredit[]): Promise<void>;
}

export class MemoryProfileStore implements ProfileStore {
  private readonly careers = new Map<string, PlayerCareer>();
  private readonly careerCredits = new Set<string>();
  async career(id: string): Promise<PlayerCareer | null> {
    return structuredClone(this.careers.get(id) ?? null);
  }
  async creditCareer(snapshot: MatchSnapshot): Promise<void> {
    if (!snapshot.career || isPrivateMatch(snapshot.matchId)) return;
    for (const row of settleCareer(snapshot.career, snapshot.state)) {
      const key = JSON.stringify([snapshot.matchId, row.accountId]);
      if (this.careerCredits.has(key)) continue;
      this.careers.set(
        row.accountId,
        mergeCareer(this.careers.get(row.accountId) ?? null, row.career),
      );
      this.careerCredits.add(key);
    }
  }
  private readonly presets = new Map<string, HeroSkillPresets>();
  async heroPresets(id: string): Promise<HeroSkillPresets> {
    return structuredClone(this.presets.get(id) ?? {});
  }
  async saveHeroPreset(id: string, hero: string, skills: (string | null)[]): Promise<void> {
    this.presets.set(id, { ...this.presets.get(id), [hero]: [...skills] });
  }
  private readonly looks = new Map<string, ProfileAppearance>();
  private readonly counters = new Map<string, ProfileProgress>();
  private readonly credited = new Set<string>();
  async appearance(id: string): Promise<ProfileAppearance> {
    return structuredClone(this.looks.get(id) ?? defaultAppearance());
  }
  async save(id: string, appearance: ProfileAppearance): Promise<void> {
    this.looks.set(id, structuredClone(appearance));
  }
  async progress(id: string): Promise<ProfileProgress> {
    return { ...this.counters.get(id) };
  }
  async credit(match: string, rows: readonly ProfileCredit[]): Promise<void> {
    for (const row of rows) {
      const key = JSON.stringify([match, row.accountId]);
      if (this.credited.has(key)) continue;
      const next = { ...this.counters.get(row.accountId) };
      for (const [metric, n] of Object.entries(row.progress)) {
        if (Number.isSafeInteger(n) && n > 0)
          next[metric as ProfileMetric] = (next[metric as ProfileMetric] ?? 0) + n;
      }
      this.counters.set(row.accountId, next);
      this.credited.add(key);
    }
  }
}

export class PostgresProfileStore implements ProfileStore {
  constructor(private readonly pool: Pool) {}
  async career(id: string): Promise<PlayerCareer | null> {
    const result = await scoped(this.pool, { account: id }, db => db.query<{ career: PlayerCareer }>(
      "SELECT vd_profile_value('profile_career',account_id,career) AS career FROM profile_career WHERE account_id=$1",
      [id],
    ));
    return result.rows[0]?.career ?? null;
  }
  async creditCareer(snapshot: MatchSnapshot): Promise<void> {
    if (!snapshot.career || isPrivateMatch(snapshot.matchId)) return;
    const rows = settleCareer(snapshot.career, snapshot.state).sort((a, b) =>
      a.accountId.localeCompare(b.accountId),
    );
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const row of rows) {
        await setScope(client, { match: snapshot.matchId, account: row.accountId });
        const claimed = await client.query(
          'INSERT INTO profile_career_credits(match_id,account_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
          [snapshot.matchId, row.accountId],
        );
        if (!claimed.rowCount) continue;
        const inserted = await client.query(
          'INSERT INTO profile_career(account_id,career) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING',
          [row.accountId, JSON.stringify(row.career)],
        );
        if (inserted.rowCount) continue;
        const current = await client.query<{ career: PlayerCareer }>(
          'SELECT career FROM profile_career WHERE account_id=$1 FOR UPDATE',
          [row.accountId],
        );
        await client.query('UPDATE profile_career SET career=$2::jsonb WHERE account_id=$1', [
          row.accountId,
          JSON.stringify(mergeCareer(current.rows[0]!.career, row.career)),
        ]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  async heroPresets(id: string): Promise<HeroSkillPresets> {
    const r = await this.pool.query<{ hero_presets: HeroSkillPresets }>(
      'SELECT hero_presets FROM player_profiles WHERE account_id=$1', [id]);
    return r.rows[0]?.hero_presets ?? {};
  }
  async saveHeroPreset(id: string, hero: string, skills: (string | null)[]): Promise<void> {
    await this.pool.query(
      `INSERT INTO player_profiles(account_id,appearance,hero_presets) VALUES($1,$2::jsonb,$3::jsonb)
       ON CONFLICT(account_id) DO UPDATE SET hero_presets=player_profiles.hero_presets || EXCLUDED.hero_presets`,
      [id, JSON.stringify(defaultAppearance()), JSON.stringify({ [hero]: skills })]);
  }
  async appearance(id: string): Promise<ProfileAppearance> {
    const r = await this.pool.query<{ appearance: ProfileAppearance }>(
      'SELECT appearance FROM player_profiles WHERE account_id = $1',
      [id],
    );
    return r.rows[0]?.appearance ?? defaultAppearance();
  }
  async save(id: string, appearance: ProfileAppearance): Promise<void> {
    await this.pool.query(
      'INSERT INTO player_profiles (account_id, appearance) VALUES ($1, $2::jsonb) ON CONFLICT (account_id) DO UPDATE SET appearance = EXCLUDED.appearance',
      [id, JSON.stringify(appearance)],
    );
  }
  async practiceComplete(id: string): Promise<boolean> {
    const r = await scoped(this.pool, { account: id }, db => db.query(
      'SELECT 1 FROM profile_progress WHERE account_id=$1 AND metric=ANY($2::text[]) AND value=1',
      [id, PRACTICE_LESSONS.map(lesson => `lesson-${lesson}`)],
    ));
    return r.rowCount === PRACTICE_LESSONS.length;
  }
  async progress(id: string): Promise<ProfileProgress> {
    const r = await scoped(this.pool, { account: id }, db => db.query<{ metric: ProfileMetric; value: string | null }>(
      `SELECT metric,vd_profile_value('profile_progress',jsonb_build_array(account_id,metric)::text,
               to_jsonb(value))::bigint AS value FROM profile_progress WHERE account_id=$1`,
      [id],
    ));
    return Object.fromEntries(r.rows.filter(r => r.value !== null).map(r => [r.metric, Number(r.value)]));
  }
  async credit(match: string, rows: readonly ProfileCredit[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Stable lock order also permits two matches for the same accounts to settle concurrently.
      for (const row of [...rows].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
        await setScope(client, { match: match, account: row.accountId });
        const claim = await client.query(
          'INSERT INTO profile_credits (match_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [match, row.accountId],
        );
        if (!claim.rowCount) continue;
        for (const [metric, n] of Object.entries(row.progress).sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          if (!Number.isSafeInteger(n) || n <= 0) continue;
          await client.query(
            'INSERT INTO profile_progress (account_id, metric, value) VALUES ($1, $2, $3) ON CONFLICT (account_id, metric) DO UPDATE SET value = profile_progress.value + EXCLUDED.value',
            [row.accountId, metric, n],
          );
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
