/** В памяти: подписки на push (SLIM-5). */
import type { AndroidPushSubscription, PushStore, PushSubscriptionRecord } from '../types';

export class MemoryPushStore implements PushStore {
  private readonly subs = new Map<string, PushSubscriptionRecord>();

  private readonly android = new Map<string, { accountId: string; sub: AndroidPushSubscription }>();

  async saveAndroid(accountId: string, sub: AndroidPushSubscription): Promise<void> {
    this.android.set(sub.installation, { accountId, sub });
  }

  async androidFor(accountId: string): Promise<AndroidPushSubscription[]> {
    return [...this.android.values()].filter(r => r.accountId === accountId).map(r => r.sub);
  }

  async removeAndroid(accountId: string, installation: string, binding: string, token?: string): Promise<void> {
    const row = this.android.get(installation);
    if (row?.accountId === accountId && row.sub.binding === binding && (!token || token === row.sub.token))
      this.android.delete(installation);
  }

  async rotateAndroid(installation: string, binding: string, token: string): Promise<void> {
    const row = this.android.get(installation);
    if (row?.sub.binding === binding) row.sub = { ...row.sub, token };
  }

  async revokeAndroid(accountId: string): Promise<void> {
    for (const [id, row] of this.android) if (row.accountId === accountId) this.android.delete(id);
  }

  save(accountId: string, sub: PushSubscriptionRecord): Promise<void> {
    this.subs.set(accountId, sub);
    return Promise.resolve();
  }

  remove(accountId: string): Promise<void> {
    this.subs.delete(accountId);
    return Promise.resolve();
  }

  of(accountId: string): Promise<PushSubscriptionRecord | undefined> {
    return Promise.resolve(this.subs.get(accountId));
  }
}
