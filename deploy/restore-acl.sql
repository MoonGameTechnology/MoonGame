-- Applied AFTER the dump in the SAME transaction. Legacy/dev dumps have no marker.
-- Roles/passwords are cluster state: provision them first on a replacement cluster.
DO $restore_acl$
DECLARE
  app_tables text[] := ARRAY['matches', 'match_chat', 'report_measures', 'ffa_rotation', 'seats', 'receipts', 'users', 'player_activity_channels', 'player_activity_days', 'player_activity_state','account_deletions','account_erasure_guard', 'corps', 'corp_members', 'corp_build_payments', 'corp_audit', 'corp_gateway_nonces', 'corp_ready', 'player_ready', 'ava_challenges', 'ava_roster', 'ava_results', 'ava_sessions', 'ava_result_delivery', 'ava_feed', 'announcements', 'medals', 'arsenal', 'admin_operations', 'corp_arsenal_rent', 'corp_return_audit', 'meta_wallets', 'meta_market_listings', 'meta_market_ledger', 'meta_economy_accounts', 'meta_economy_receipts', 'meta_material_listings', 'meta_market_receipts', 'meta_market_orders', 'meta_entitlement_nonces', 'drop_claims', 'drop_meta', 'commander_xp', 'leaderboard_daily', 'commander_credits', 'player_profiles', 'player_medal_news', 'profile_progress', 'profile_career', 'profile_career_credits', 'profile_credits', 'bot_roster_identities', 'bot_roster_matches', 'bot_roster_assignments', 'bot_roster_results', 'registration_rewards', 'push_subscriptions', 'android_push_subscriptions', 'friend_edges', 'friend_privacy', 'match_likes'];
  append_only text[] := ARRAY[
    'meta_market_ledger', 'meta_market_receipts', 'meta_economy_receipts',
    'commander_credits', 'profile_credits', 'profile_career_credits',
    'corp_audit', 'ava_results', 'bot_roster_results', 'drop_claims', 'admin_operations'
  ];
  item record;
BEGIN
  IF to_regclass('public.vd_schema_revision') IS NULL THEN RETURN; END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('vd_schema', 'vd_runtime')
      AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
      AND NOT rolreplication AND NOT rolbypassrls) <> 2 THEN
    RAISE EXCEPTION 'E_RESTORE_ROLES: provision database roles before restore';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
      AND c.relname <> 'vd_schema_revision' AND NOT c.relname=ANY(app_tables)) THEN
    RAISE EXCEPTION 'E_RESTORE_NOT_DEDICATED';
  END IF;
  GRANT USAGE ON SCHEMA public TO vd_runtime;
  GRANT USAGE, CREATE ON SCHEMA public TO vd_schema;
  FOR item IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname=ANY(app_tables)
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO vd_schema', item.relname);
    IF item.relname = ANY(append_only) THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM vd_runtime', item.relname);
      EXECUTE format('GRANT SELECT, INSERT ON public.%I TO vd_runtime', item.relname);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO vd_runtime', item.relname);
    END IF;
  END LOOP;
  REVOKE ALL ON public.account_erasure_guard FROM vd_runtime;
  GRANT SELECT ON public.account_erasure_guard TO vd_runtime;
  IF to_regclass('public.account_deletions') IS NOT NULL THEN
    REVOKE ALL ON public.account_deletions FROM vd_runtime;
    GRANT SELECT, INSERT ON public.account_deletions TO vd_runtime;
  END IF;
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.users'::regclass
             AND conname='auth_vault_refs') THEN
    REVOKE ALL ON public.users, public.account_deletions FROM vd_runtime;
    GRANT SELECT ON public.users, public.account_deletions TO vd_runtime;
    GRANT UPDATE(auth_row_lock) ON public.users TO vd_runtime;
  END IF;
  IF to_regprocedure('public.protect_match_ruleset()') IS NOT NULL THEN
    ALTER FUNCTION public.protect_match_ruleset() OWNER TO vd_schema;
  END IF;
  ALTER TABLE public.vd_schema_revision OWNER TO vd_schema;
  GRANT SELECT ON public.vd_schema_revision TO vd_runtime;
  FOR item IN SELECT s.relname FROM pg_class s JOIN pg_namespace n ON n.oid=s.relnamespace
      JOIN pg_depend d ON d.objid=s.oid AND d.classid='pg_class'::regclass
      JOIN pg_class t ON t.oid=d.refobjid
      WHERE s.relkind='S' AND n.nspname='public' AND t.relname=ANY(app_tables)
        AND d.deptype IN ('a','i')
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO vd_runtime', item.relname);
  END LOOP;
END
$restore_acl$;

-- An optional post-rollout guard is dumped with --no-owner --no-acl.
-- Never leave its SECURITY DEFINER functions owned by the restore operator.
DO $guard$
BEGIN
 IF to_regnamespace('vd_guard') IS NOT NULL THEN
   ALTER SCHEMA vd_guard OWNER TO vd_schema;
   ALTER TABLE vd_guard.events OWNER TO vd_schema;
   ALTER VIEW vd_guard.imbalances OWNER TO vd_schema;
   ALTER VIEW vd_guard.current_rows OWNER TO vd_schema;
   ALTER VIEW vd_guard.witness OWNER TO vd_schema;
   ALTER FUNCTION vd_guard.digest(text) OWNER TO vd_schema;
   ALTER FUNCTION vd_guard.capture() OWNER TO vd_schema;
   ALTER FUNCTION vd_guard.reconcile() OWNER TO vd_schema;
   ALTER FUNCTION vd_guard.prove_grant() OWNER TO vd_schema;
   REVOKE ALL ON SCHEMA vd_guard FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL TABLES IN SCHEMA vd_guard FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_guard FROM PUBLIC,vd_runtime;
   -- Restore only a previously provisioned, non-login reader. On a new cluster
   -- run guard/reader.sql explicitly before resuming the witness timer.
   IF EXISTS (SELECT FROM pg_roles WHERE rolname='vd_witness') THEN
     IF EXISTS (SELECT FROM pg_roles WHERE rolname='vd_witness' AND
       (rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolsuper
        OR oid IN (SELECT member FROM pg_auth_members) OR oid IN (SELECT roleid FROM pg_auth_members))) THEN
       RAISE EXCEPTION 'E_WITNESS_ROLE';
     END IF;
     GRANT USAGE ON SCHEMA vd_guard TO vd_witness;
     GRANT SELECT ON vd_guard.witness TO vd_witness;
     GRANT EXECUTE ON FUNCTION vd_guard.digest(text) TO vd_witness;
   END IF;
 END IF;
END
$guard$;

DO $assets$
BEGIN
 IF to_regclass('public.arsenal') IS NOT NULL AND to_regclass('public.vd_schema_revision') IS NOT NULL THEN
   IF to_regprocedure('public.vd_item_allowed(public.arsenal)') IS NOT NULL THEN
     ALTER FUNCTION public.vd_item_allowed(public.arsenal) OWNER TO vd_schema;
   END IF;
 END IF;
 IF to_regnamespace('vd_assets') IS NOT NULL THEN
   IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='vd_attestor' AND NOT
      (rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolsuper
       OR oid IN (SELECT member FROM pg_auth_members) OR oid IN (SELECT roleid FROM pg_auth_members)))
     THEN RAISE EXCEPTION 'E_ASSET_ROLE'; END IF;
   ALTER SCHEMA vd_assets OWNER TO vd_schema;
   ALTER TABLE vd_assets.catalog OWNER TO vd_schema;
   ALTER TABLE vd_assets.checkpoint OWNER TO vd_schema;
   ALTER TABLE vd_assets.permits OWNER TO vd_schema;
   ALTER TABLE vd_assets.pending OWNER TO vd_schema;
   ALTER TABLE vd_assets.closed_lots OWNER TO vd_schema;
   ALTER FUNCTION vd_assets.publish(text,text,bigint) OWNER TO vd_schema;
   ALTER FUNCTION vd_assets.order_evidence() OWNER TO vd_schema;
   ALTER FUNCTION vd_assets.before_move() OWNER TO vd_schema;
   ALTER FUNCTION vd_assets.item_changed() OWNER TO vd_schema;
   ALTER FUNCTION vd_assets.market_gate() OWNER TO vd_schema;
   ALTER FUNCTION vd_assets.validate_change() OWNER TO vd_schema;
   REVOKE ALL ON SCHEMA vd_assets FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL TABLES IN SCHEMA vd_assets FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_assets FROM PUBLIC,vd_runtime;
   REVOKE ALL ON FUNCTION public.vd_item_allowed(public.arsenal) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.vd_item_allowed(public.arsenal) TO vd_runtime;
   GRANT USAGE ON SCHEMA vd_assets TO vd_attestor;
   GRANT SELECT ON vd_assets.pending TO vd_attestor;
   GRANT EXECUTE ON FUNCTION vd_assets.publish(text,text,bigint) TO vd_attestor;
   -- No permit survives a restore until the host checks its signed history.
   DELETE FROM vd_assets.checkpoint;
 END IF;
END
$assets$;

DO $values$
BEGIN
 IF to_regclass('public.meta_economy_accounts') IS NOT NULL AND
    to_regprocedure('public.vd_skills_allowed(public.meta_economy_accounts)') IS NOT NULL THEN
   ALTER FUNCTION public.vd_skills_allowed(public.meta_economy_accounts) OWNER TO vd_schema;
 END IF;
 IF to_regnamespace('vd_values') IS NOT NULL THEN
   ALTER SCHEMA vd_values OWNER TO vd_schema;
   ALTER TABLE vd_values.policy OWNER TO vd_schema;
   ALTER TABLE vd_values.held OWNER TO vd_schema;
   ALTER TABLE vd_values.budget OWNER TO vd_schema;
   ALTER TABLE vd_values.skills OWNER TO vd_schema;
   ALTER VIEW vd_values.waiting OWNER TO vd_schema;
   ALTER FUNCTION vd_values.fresh() OWNER TO vd_schema;
   ALTER FUNCTION vd_values.progress(jsonb) OWNER TO vd_schema;
   ALTER FUNCTION vd_values.attest() OWNER TO vd_schema;
   ALTER FUNCTION vd_values.charge(text,text,bigint,bigint,bigint) OWNER TO vd_schema;
   ALTER FUNCTION vd_values.wallet_change() OWNER TO vd_schema;
   ALTER FUNCTION vd_values.sources(text) OWNER TO vd_schema;
   ALTER FUNCTION vd_values.apply_reward(jsonb,jsonb,text) OWNER TO vd_schema;
   ALTER FUNCTION vd_values.account_change() OWNER TO vd_schema;
   ALTER FUNCTION vd_values.release_hold(text,text,text,bigint) OWNER TO vd_schema;
   ALTER FUNCTION vd_values.order_fill() OWNER TO vd_schema;
   ALTER FUNCTION vd_values.reserve() OWNER TO vd_schema;
   ALTER FUNCTION vd_values.ledger_change() OWNER TO vd_schema;
   REVOKE ALL ON SCHEMA vd_values FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL TABLES IN SCHEMA vd_values FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_values FROM PUBLIC,vd_runtime;
   REVOKE ALL ON FUNCTION public.vd_skills_allowed(public.meta_economy_accounts) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.vd_skills_allowed(public.meta_economy_accounts) TO vd_runtime;
   GRANT USAGE ON SCHEMA vd_values TO vd_attestor;
   GRANT SELECT ON vd_values.waiting TO vd_attestor;
   -- The asset checkpoint was removed above. The next signed publication
   -- rebuilds both permissions from the restored projections.
   UPDATE vd_values.budget SET remaining=0,last_tx=NULL,spent=0;
   UPDATE vd_values.skills SET pending=true;
 END IF;
END
$values$;

-- On a restored database the private projections stay unavailable until
-- the independent verifier publishes a fresh checkpoint for this history.
DO $origins$
DECLARE item record;
BEGIN
 IF to_regprocedure('public.vd_profile_value(text,text,jsonb)') IS NOT NULL THEN
   ALTER FUNCTION public.vd_profile_value(text,text,jsonb) OWNER TO vd_schema;
 END IF;
 IF to_regclass('public.meta_economy_accounts') IS NOT NULL AND
    to_regprocedure('public.vd_privileges_allowed(public.meta_economy_accounts)') IS NOT NULL THEN
   ALTER FUNCTION public.vd_privileges_allowed(public.meta_economy_accounts) OWNER TO vd_schema;
 END IF;
 IF to_regnamespace('vd_origins') IS NOT NULL THEN
   ALTER SCHEMA vd_origins OWNER TO vd_schema;
   REVOKE ALL ON SCHEMA vd_origins FROM PUBLIC,vd_runtime;
   FOR item IN SELECT relname,relkind FROM pg_catalog.pg_class WHERE relnamespace='vd_origins'::regnamespace
     AND relkind IN ('r','v') LOOP
     EXECUTE format('ALTER %s vd_origins.%I OWNER TO vd_schema',
       CASE WHEN item.relkind='v' THEN 'VIEW' ELSE 'TABLE' END,item.relname);
   END LOOP;
   FOR item IN SELECT oid::regprocedure AS signature FROM pg_catalog.pg_proc
     WHERE pronamespace='vd_origins'::regnamespace LOOP
     EXECUTE format('ALTER FUNCTION %s OWNER TO vd_schema',item.signature);
   END LOOP;
   REVOKE ALL ON ALL TABLES IN SCHEMA vd_origins FROM PUBLIC,vd_runtime;
   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_origins FROM PUBLIC,vd_runtime;
   REVOKE ALL ON FUNCTION public.vd_profile_value(text,text,jsonb),
     public.vd_privileges_allowed(public.meta_economy_accounts) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.vd_profile_value(text,text,jsonb),
     public.vd_privileges_allowed(public.meta_economy_accounts) TO vd_runtime;
   GRANT USAGE ON SCHEMA vd_origins TO vd_attestor;
   GRANT SELECT ON vd_origins.waiting TO vd_attestor;
   UPDATE vd_origins.inventory SET available=vd_origins.stock(NULL),approved=NULL,pending=true;
   UPDATE vd_origins.heads SET pending=true;
   DELETE FROM vd_origins.corp_budget;
   DELETE FROM vd_origins.profile_previous;
 END IF;
END
$origins$;
