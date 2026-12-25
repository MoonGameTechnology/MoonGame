import { Pool } from 'pg';
import { executeDdl, passwordVerifier, restrictGameIdentity } from './databaseSecurity';
import { credentialRef, persistCredential } from './credentialStore';

// Offline only. Create the empty averion_auth database in the same cluster first.
// The vault commits before game references. Re-running verifies every reference
// and only prunes orphaned credentials during explicit offline maintenance.
export async function migrateAuth(game: Pool, vault: Pool, env: NodeJS.ProcessEnv) {
  const identity = env.AUTH_IDENTITY_PASSWORD;
  const credentials = env.AUTH_VAULT_PASSWORD;
  if (!identity || !credentials || ![identity, credentials].every(p => /^[0-9a-f]{64}$/.test(p)) ||
      identity === credentials || env.AUTH_OFFLINE !== '1') throw Error('E_AUTH_CONFIG');
  const db = await game.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(144731,31)');
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query('LOCK TABLE public.users IN ACCESS EXCLUSIVE MODE');
    const { rows: [info] } = await db.query('SELECT current_database() AS name, system_identifier FROM pg_control_system()');
    const other = await vault.query('SELECT current_database() AS name, system_identifier FROM pg_control_system()');
    if (other.rows[0]?.name !== 'averion_auth' || info.name === 'averion_auth' ||
        info.system_identifier !== other.rows[0].system_identifier) throw Error('E_AUTH_DB');

    // Dedicated NOINHERIT logins must exist before the cutover. No memberships.
    const roles = await db.query(`SELECT oid FROM pg_roles WHERE rolname IN ('vd_identity','vd_credentials')
      AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
      AND oid NOT IN (SELECT member FROM pg_auth_members)`);
    if (roles.rowCount !== 2) throw Error('E_AUTH_ROLE');
    await executeDdl(db, 'ALTER ROLE vd_identity PASSWORD %L', [passwordVerifier(identity)]);
    await executeDdl(db, 'ALTER ROLE vd_credentials PASSWORD %L', [passwordVerifier(credentials)]);
    await executeDdl(db, 'GRANT CONNECT ON DATABASE %I TO vd_identity', [info.name]);
    await vault.query(`
      REVOKE ALL ON DATABASE averion_auth FROM PUBLIC;
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS public.credentials(ref text PRIMARY KEY, encoded text NOT NULL);
      GRANT CONNECT ON DATABASE averion_auth TO vd_credentials;
      GRANT USAGE ON SCHEMA public TO vd_credentials;
      GRANT SELECT, INSERT, DELETE ON public.credentials TO vd_credentials;
    `);
    await db.query('GRANT USAGE ON SCHEMA public TO vd_identity');
    await db.query('SET LOCAL ROLE vd_schema');
    const accounts = await db.query<{ id: string; pass_hash: string }>('SELECT id,pass_hash FROM users');
    const keep = new Set<string>();
    for (const row of accounts.rows) {
      let ref = row.pass_hash;
      if (ref.startsWith('vault:')) {
        const saved = await vault.query('SELECT encoded FROM credentials WHERE ref=$1', [ref]);
        const hash = saved.rows[0]?.encoded;
        if (!hash || credentialRef(hash) !== ref) throw Error('E_AUTH_REFERENCE');
      } else {
        ref = await persistCredential(vault, row.pass_hash);
        await db.query('UPDATE users SET pass_hash=$1 WHERE id=$2', [ref, row.id]);
      }
      keep.add(ref);
    }
    await db.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_row_lock boolean CHECK(auth_row_lock IS NULL);
      ALTER TABLE users DROP CONSTRAINT IF EXISTS auth_vault_refs;
      ALTER TABLE users ADD CONSTRAINT auth_vault_refs CHECK(pass_hash ~ '^vault:[A-Za-z0-9_-]{22}$');
      GRANT SELECT, INSERT(id,login,pass_hash,email,registration_reward,login_skeletons,terms_acceptance,discord_id,vk_id),
        UPDATE(pass_hash,session_nonce,deletion_requested_at) ON users TO vd_identity;
      GRANT SELECT, INSERT ON account_deletions TO vd_identity;
      GRANT INSERT(account_id,appearance) ON player_profiles TO vd_identity;
    `);
    await restrictGameIdentity(db);
    if (env.AUTH_PRUNE_ORPHANS === '1' && keep.size > 0) {
      await vault.query('DELETE FROM credentials WHERE NOT (ref=ANY($1::text[]))', [[...keep]]);
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}

export async function cutover(env: NodeJS.ProcessEnv) {
  if (!env.DB_ADMIN_URL) throw Error('E_AUTH_CONFIG');
  const url = new URL(env.DB_ADMIN_URL);
  url.pathname = '/averion_auth';
  const game = new Pool({ connectionString: env.DB_ADMIN_URL, max: 1 });
  const vault = new Pool({ connectionString: url.href, max: 1 });
  try { await migrateAuth(game, vault, env); }
  finally { await Promise.all([game.end(), vault.end()]); }
}
