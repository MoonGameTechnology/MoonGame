import { scoped } from '../../rowScope';
/** Postgres: подписки на push (SLIM-5). */
import type { Pool } from 'pg';
import { type AndroidPushSubscription, type PushStore, type PushSubscriptionRecord, PUSH_KINDS } from '../types';

export class PostgresPushStore implements PushStore {
  constructor(private readonly pool: Pool) {}

  async saveAndroid(accountId: string, sub: AndroidPushSubscription): Promise<void> {
    await this.pool.query(
      `INSERT INTO android_push_subscriptions (installation, account_id, token, binding, kinds, project_id)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (installation) DO UPDATE
       SET account_id = EXCLUDED.account_id, token = EXCLUDED.token,
           binding = EXCLUDED.binding, kinds = EXCLUDED.kinds, project_id = EXCLUDED.project_id`,
      [sub.installation, accountId, sub.token, sub.binding, sub.kinds, sub.projectId],
    );
  }

  async androidFor(accountId: string): Promise<AndroidPushSubscription[]> {
    const { rows } = await this.pool.query<AndroidPushSubscription>(
      'SELECT installation, token, binding, kinds, project_id AS "projectId" FROM android_push_subscriptions WHERE account_id = $1',
      [accountId],
    );
    return rows;
  }

  async removeAndroid(accountId: string, installation: string, binding: string, token?: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM android_push_subscriptions WHERE account_id=$1 AND installation=$2
       AND binding=$3 AND ($4::text IS NULL OR token=$4)`, [accountId, installation, binding, token ?? null],
    );
  }

  async rotateAndroid(installation: string, binding: string, token: string): Promise<void> {
    await this.pool.query('UPDATE android_push_subscriptions SET token=$3 WHERE installation=$1 AND binding=$2',
      [installation, binding, token]);
  }

  async revokeAndroid(accountId: string): Promise<void> {
    await this.pool.query('DELETE FROM android_push_subscriptions WHERE account_id=$1', [accountId]);
  }

  async save(accountId: string, sub: PushSubscriptionRecord): Promise<void> {
    await scoped(this.pool, { account: accountId }, db => db.query(
      `INSERT INTO push_subscriptions (account_id, endpoint, p256dh, auth, kinds)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (account_id) DO UPDATE
         SET endpoint = $2, p256dh = $3, auth = $4, kinds = $5`,
      [
        accountId,
        sub.endpoint,
        sub.keys.p256dh,
        sub.keys.auth,
        sub.kinds ? sub.kinds.join(',') : null,
      ],
    ));
  }

  async remove(accountId: string): Promise<void> {
    await scoped(this.pool, { account: accountId }, db => db.query(`DELETE FROM push_subscriptions WHERE account_id = $1`, [accountId]));
  }

  async of(accountId: string): Promise<PushSubscriptionRecord | undefined> {
    const r = await scoped(this.pool, { account: accountId }, db => db.query<{
      endpoint: string;
      p256dh: string;
      auth: string;
      kinds: string | null;
    }>(`SELECT endpoint, p256dh, auth, kinds FROM push_subscriptions WHERE account_id = $1`, [
      accountId,
    ]));
    const row = r.rows[0];
    if (!row) return undefined;
    const kinds =
      row.kinds === null ? undefined : PUSH_KINDS.filter((k) => row.kinds!.split(',').includes(k));
    return {
      endpoint: row.endpoint,
      keys: { p256dh: row.p256dh, auth: row.auth },
      ...(kinds ? { kinds } : {}),
    };
  }
}
