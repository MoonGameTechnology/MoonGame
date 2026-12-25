import type { Pool } from 'pg';
import { pwFingerprint } from './authApi';
import { PostgresUserStore } from './store/postgres/accounts';
import type { UserRecord } from './store/types';

export const credentialRef = (hash: string) => 'vault:' + pwFingerprint(hash);

// Persist an immutable hash before publishing its reference. The game-side CAS
// is the only commit point. Never delete on an ambiguous commit/network error.
export async function persistCredential(db: Pool, hash: string) {
  if (!hash || hash.startsWith('vault:')) throw Error('E_CREDENTIAL_FORMAT');
  const ref = credentialRef(hash);
  await db.query('INSERT INTO credentials(ref, encoded) VALUES ($1,$2) ON CONFLICT DO NOTHING', [ref, hash]);
  const stored = await db.query('SELECT encoded FROM credentials WHERE ref=$1', [ref]);
  if (stored.rows[0]?.encoded !== hash) throw Error('E_CREDENTIAL_CONFLICT');
  return ref;
}

export class CredentialStore extends PostgresUserStore {
  constructor(private readonly game: Pool, private readonly vault: Pool) { super(game); }

  // The committed reference is authoritative. A failed cleanup must not make
  // a completed password change appear to have failed to the player.
  private async discard(ref: string) {
    try {
      const current = await this.game.query('SELECT 1 FROM users WHERE pass_hash=$1 LIMIT 1', [ref]);
      if (!current.rowCount) await this.vault.query('DELETE FROM credentials WHERE ref=$1', [ref]);
    } catch { process.stderr.write('E_AUTH_CLEANUP_DEFERRED\n'); }
  }

  private async hydrate(record: UserRecord | null) {
    if (!record) return null;
    const row = await this.vault.query('SELECT encoded FROM credentials WHERE ref=$1', [record.passHash]);
    const hash = row.rows[0]?.encoded;
    if (!hash || credentialRef(hash) !== record.passHash) throw Error('E_CREDENTIAL_MISSING');
    return { ...record, vaulted: true as const, passHash: hash };
  }

  override async findById(id: string) { return this.hydrate(await super.findById(id)); }
  override async findUser(login: string) { return this.hydrate(await super.findUser(login)); }
  override async findUserByEmail(email: string) { return this.hydrate(await super.findUserByEmail(email)); }
  override async findByVkId(id: string) { return this.hydrate(await super.findByVkId(id)); }
  override async findByDiscordId(id: string) { return this.hydrate(await super.findByDiscordId(id)); }

  override async createUser(...args: Parameters<PostgresUserStore['createUser']>) {
    args[1] = await persistCredential(this.vault, args[1]);
    const result = await super.createUser(...args);
    if (!result.ok) await this.discard(args[1]);
    return result;
  }

  override async setPasswordIfCurrent(id: string, expected: string, hash: string, session?: { nonce: UserRecord['sessionNonce'] }) {
    const ref = await persistCredential(this.vault, hash);
    const previous = credentialRef(expected);
    const changed = await super.setPasswordIfCurrent(id, previous, ref, session);
    await this.discard(changed ? previous : ref);
    return changed;
  }

  override async setPassword(id: string, hash: string) {
    const current = await this.findById(id);
    if (current) await this.setPasswordIfCurrent(id, current.passHash, hash);
  }

  override async requestDeletion(user: UserRecord, requestId?: string) {
    return super.requestDeletion({ ...user, passHash: credentialRef(user.passHash) }, requestId);
  }
}
