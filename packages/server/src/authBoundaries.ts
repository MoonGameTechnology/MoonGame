import type { Pool } from 'pg';

// The issuer owns two pools. Check the effective permissions of the connected
// logins, including single-column grants, on startup and on the issuer probe.
const boundary = `
 SELECT current_user=$1::name AND rolcanlogin AND NOT
  (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
  AND NOT has_schema_privilege('public','CREATE')
  AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
  AND NOT EXISTS (
   SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace
    AND c.relkind IN ('r','p','v','m','f') AND (
      has_table_privilege(c.oid,'TRUNCATE,TRIGGER') OR
      has_any_column_privilege(c.oid,'REFERENCES') OR
      (has_table_privilege(c.oid,'DELETE') AND NOT ($1='vd_credentials' AND relname='credentials')) OR
      (NOT relname=ANY($2::name[]) AND has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE'))
    ))
  AS ok, current_database() AS name
 FROM pg_roles r WHERE rolname=current_user`;

export async function assertAuthBoundaries(game: Pool, vault: Pool) {
  const identity = await game.query(boundary, [
    'vd_identity',
    ['users', 'player_profiles', 'account_deletions'],
  ]);
  const secrets = await vault.query(boundary, ['vd_credentials', ['credentials']]);
  if (!identity.rows[0]?.ok || !secrets.rows[0]?.ok || secrets.rows[0].name !== 'averion_auth')
    throw Error('E_AUTH_ROLE');
  const access = await game.query(`
    SELECT NOT has_database_privilege('vd_identity','averion_auth','CONNECT')
      AND NOT has_database_privilege('vd_credentials',current_database(),'CONNECT')
      AND has_table_privilege('users','SELECT')
      AND has_column_privilege('users','pass_hash','UPDATE')
      AND NOT has_any_column_privilege('account_deletions','UPDATE')
      AND NOT has_any_column_privilege('player_profiles','SELECT,UPDATE')
      AND NOT EXISTS (
        SELECT FROM pg_attribute WHERE attrelid='public.users'::regclass
          AND attnum>0 AND NOT attisdropped AND attname NOT IN ('pass_hash','session_nonce','deletion_requested_at')
          AND has_column_privilege(attrelid,attnum,'UPDATE')
      ) AS ok`);
  const storage = await vault.query(`
    SELECT has_table_privilege('credentials','SELECT')
      AND has_table_privilege('credentials','INSERT')
      AND has_table_privilege('credentials','DELETE')
      AND NOT has_any_column_privilege('credentials','UPDATE') AS ok`);
  if (!access.rows[0]?.ok || !storage.rows[0]?.ok) throw Error('E_AUTH_ROLE');
}
