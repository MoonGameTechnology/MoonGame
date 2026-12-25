import { Pool } from 'pg';
import { expect, it } from 'vitest';
import { currentPwfp, sessionFingerprint } from './authApi';
import { CredentialStore, credentialRef } from './credentialStore';
import { migrate, PostgresUserStore } from './store/postgres';

// testDatabase.setup gives this suite its own database. A separate schema
// simulates the vault without creating any cluster-wide production roles.
it.skipIf(!process.env.DATABASE_URL)('publishes exactly one credential on concurrent changes and expires existing sessions', async () => {
  const connectionString = process.env.DATABASE_URL!;
  if (!new URL(connectionString).pathname.startsWith('/vd_vitest_')) throw Error('E_TEST_DB');
  const game = new Pool({ connectionString });
  const vault = new Pool({ connectionString, options: '-c search_path=test_vault' });
  try {
    await migrate(game);
    await game.query('CREATE SCHEMA test_vault');
    await vault.query('CREATE TABLE credentials(ref text PRIMARY KEY, encoded text NOT NULL)');
    const auth = new CredentialStore(game, vault);
    const reader = new PostgresUserStore(game);
    const created = await auth.createUser('PilotA', 'original');
    if (!created.ok) throw Error('E_TEST_CREATE');
    const id = created.userId;
    expect((await reader.findById(id))?.passHash).toBe(credentialRef('original'));
    expect((await auth.findUser('PilotA'))?.passHash).toBe('original');
    const old = await currentPwfp(reader, id);
    const result = await Promise.all(['first', 'second'].map(hash => auth.setPasswordIfCurrent(id, 'original', hash)));
    expect(result.filter(Boolean)).toHaveLength(1);
    const current = (await auth.findById(id))!;
    expect(current.passHash).toBe(result[0] ? 'first' : 'second');
    expect((await vault.query('SELECT encoded FROM credentials')).rows).toEqual([{ encoded: current.passHash }]);
    expect(await currentPwfp(reader, id)).not.toBe(old);
    expect(await currentPwfp(reader, id)).toBe(sessionFingerprint(current));
    await auth.revokeSessions(id);
    expect(await currentPwfp(reader, id)).not.toBe(sessionFingerprint(current));
    expect(await currentPwfp(reader, id)).toBe(sessionFingerprint((await auth.findById(id))!));
    expect(await auth.setPasswordIfCurrent(id, current.passHash, 'late', { nonce: current.sessionNonce })).toBe(false);
    await vault.query('DELETE FROM credentials');
    await expect(auth.findById(id)).rejects.toThrow('E_CREDENTIAL_MISSING');
  } finally { await Promise.all([game.end(), vault.end()]); }
}, 30000);
