import type { Pool } from 'pg';

// The opt-in barrier is installed after the last unscoped host is drained.
// Fail closed on missing constraints instead of starting with partial coverage.
export async function assertGuardPolicy(pool: Pool) {
  const {
    rows: [marker],
  } = await pool.query(`
    SELECT to_regnamespace('vd_guard') IS NOT NULL AS installed,
      coalesce((to_jsonb(r)->>'guard_enabled')::boolean,false) AS required
    FROM public.vd_schema_revision r WHERE id=1`);
  if (!marker || marker.installed !== marker.required) throw Error('E_GUARD_STATE');
  if (!marker.required) return;
  const {
    rows: [checks],
  } = await pool.query(`
    WITH protected AS (
      SELECT c.oid,c.relrowsecurity FROM pg_class c
      WHERE c.relnamespace='public'::regnamespace AND c.relname IN
        ('receipts','commander_credits','profile_credits','profile_career_credits','drop_claims',
         'profile_progress','profile_career','registration_rewards','friend_privacy','push_subscriptions')
    )
    SELECT NOT has_schema_privilege('vd_guard','USAGE,CREATE') AND
     (SELECT count(*)=10 AND bool_and(relrowsecurity AND
       (SELECT count(*)=1 AND bool_and(polname='scope' AND polcmd='*' AND polqual IS NOT NULL
         AND polwithcheck IS NOT NULL AND polroles=ARRAY['vd_runtime'::regrole::oid])
        FROM pg_policy p WHERE p.polrelid=t.oid)) FROM protected t)
     AND (SELECT count(*)=9 AND bool_and(t.tgenabled IN ('O','A') AND p.prosecdef
       AND p.proowner='vd_schema'::regrole) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
       WHERE p.pronamespace='vd_guard'::regnamespace)
     AS ok`);
  if (!checks?.ok) throw Error('E_GUARD_STATE');
}
