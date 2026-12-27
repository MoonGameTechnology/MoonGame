import type { Pool } from 'pg';

// The opt-in barrier is installed after the last unscoped host is drained.
// Fail closed on missing constraints instead of starting with partial coverage.
export async function assertGuardPolicy(pool: Pool) {
  const {
    rows: [marker],
  } = await pool.query(`
    SELECT to_regnamespace('vd_guard') IS NOT NULL AS installed,
      coalesce((to_jsonb(r)->>'guard_enabled')::boolean,false) AS required,
      to_regnamespace('vd_assets') IS NOT NULL AS assets,
      coalesce((to_jsonb(r)->>'assets_enabled')::boolean,false) AS enforced,
      to_regnamespace('vd_values') IS NOT NULL AS value_gate,
      coalesce((to_jsonb(r)->>'values_enabled')::boolean,false) AS values_required,
      to_regnamespace('vd_origins') IS NOT NULL AS origins,
      coalesce((to_jsonb(r)->>'origins_enabled')::boolean,false) AS origins_required
    FROM public.vd_schema_revision r WHERE id=1`);
  if (!marker || marker.installed !== marker.required) throw Error('E_GUARD_STATE');
  if (marker.assets !== marker.enforced || (marker.assets && !marker.required))
    throw Error('E_ASSET_GATE');
  if (marker.assets) {
    const { rows } = await pool.query(`
      SELECT current_schema()='public' AND NOT has_schema_privilege('vd_assets','USAGE,CREATE') AND
        to_regprocedure('vd_item_allowed(arsenal)')='public.vd_item_allowed(public.arsenal)'::regprocedure AND
        (SELECT prosecdef AND proowner='vd_schema'::regrole AND has_function_privilege(oid,'EXECUTE')
           FROM pg_proc WHERE oid='public.vd_item_allowed(public.arsenal)'::regprocedure)
        AND (SELECT count(*)=5 AND bool_and(t.tgenabled IN ('O','A') AND p.prosecdef
             AND p.proowner='vd_schema'::regrole)
           FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
           WHERE p.pronamespace='vd_assets'::regnamespace
             AND t.tgname IN ('asset_change','asset_lot','asset_move','asset_order','mark_asset'))
        AND (SELECT NOT (rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolbypassrls
               OR rolreplication OR rolsuper OR oid IN (SELECT member FROM pg_auth_members)
               OR oid IN (SELECT roleid FROM pg_auth_members)) FROM pg_roles WHERE rolname='vd_attestor')
        AS ok`);
    if (!rows[0]?.ok) throw Error('E_ASSET_GATE');
  }
  if (marker.value_gate !== marker.values_required || (marker.value_gate && !marker.assets))
    throw Error('E_VALUE_GATE');
  if (marker.value_gate) {
    const { rows } = await pool.query(`
      SELECT NOT has_schema_privilege('vd_values','USAGE,CREATE') AND
        to_regprocedure('vd_skills_allowed(meta_economy_accounts)')=
          'public.vd_skills_allowed(public.meta_economy_accounts)'::regprocedure AND
        (SELECT prosecdef AND proowner='vd_schema'::regrole AND has_function_privilege(oid,'EXECUTE')
           FROM pg_proc WHERE oid='public.vd_skills_allowed(public.meta_economy_accounts)'::regprocedure)
        AND (SELECT count(*)=6 AND bool_and(t.tgenabled IN ('O','A') AND p.prosecdef
             AND p.proowner='vd_schema'::regrole)
           FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
           WHERE p.pronamespace='vd_values'::regnamespace
             AND t.tgname IN ('value_account','value_wallet','value_ledger','value_publish','value_order','value_reserve'))
        AS ok`);
    if (!rows[0]?.ok) throw Error('E_VALUE_GATE');
  }
  if (marker.origins !== marker.origins_required || (marker.origins && !marker.value_gate))
    throw Error('E_ORIGIN_GATE');
  if (marker.origins) {
    const { rows } = await pool.query(`
      SELECT NOT has_schema_privilege('vd_origins','USAGE,CREATE') AND
        (SELECT count(*)=2 AND bool_and(prosecdef AND proowner='vd_schema'::regrole
           AND has_function_privilege(oid,'EXECUTE')) FROM pg_proc WHERE oid IN (
             'public.vd_privileges_allowed(public.meta_economy_accounts)'::regprocedure,
             'public.vd_profile_value(text,text,jsonb)'::regprocedure))
        AND (SELECT count(*)=24 AND bool_and(t.tgenabled IN ('O','A')
             AND p.prosecdef=(t.tgname<>'origin_reserved') AND p.proowner='vd_schema'::regrole)
           FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
           WHERE p.pronamespace='vd_origins'::regnamespace
             AND t.tgname IN ('origin_reserved','origin_provider','origin_registration','origin_xp',
              'origin_progress','origin_career','origin_medal','origin_medal_rewards','origin_hull',
              'corporation_balanced','origin_influence','origin_influence_log','origin_stake','origin_result',
              'origin_corp_craft','origin_treasury','origin_corp_credit','origin_handoff','origin_reserve',
              'origin_account','origin_publish','origin_match','origin_day','origin_bonus')) AS ok`);
    if (!rows[0]?.ok) throw Error('E_ORIGIN_GATE');
  }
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
