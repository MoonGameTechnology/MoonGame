-- Run once as the offline provisioner, AFTER every instance uses scoped stores.
-- No data from a caller is ever interpolated into this DDL.
BEGIN;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(144731,31);
CREATE SCHEMA vd_guard AUTHORIZATION vd_schema;
SET LOCAL ROLE vd_schema;
REVOKE ALL ON SCHEMA vd_guard FROM PUBLIC,vd_runtime;
ALTER TABLE public.vd_schema_revision ADD COLUMN guard_enabled boolean NOT NULL DEFAULT true;

DO $$
DECLARE t text; condition text;
BEGIN
  FOR t, condition IN
    SELECT name, concat_ws(' AND ',
      CASE WHEN account_scope THEN 'account_id = nullif(current_setting(''averion.account'',true),'''')' END,
      CASE WHEN match_scope THEN 'match_id = nullif(current_setting(''averion.match'',true),'''')' END)
    FROM (VALUES
      ('receipts',false,true), ('commander_credits',false,true),
      ('profile_credits',true,true), ('profile_career_credits',true,true), ('drop_claims',true,true),
      ('profile_progress',true,false), ('profile_career',true,false), ('registration_rewards',true,false),
      ('friend_privacy',true,false), ('push_subscriptions',true,false)
    ) AS scopes(name,account_scope,match_scope)
  LOOP
    IF EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename=t) THEN
      RAISE EXCEPTION 'E_SCOPE_CONFLICT';
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY scope ON public.%I FOR ALL TO vd_runtime USING (%s) WITH CHECK (%s)', t,condition,condition);
  END LOOP;
END $$;

-- Existing credits and balances must already agree. An old balance mismatch
-- requires review, never an undocumented adjustment.
LOCK TABLE public.arsenal, public.meta_wallets, public.meta_market_ledger,
  public.meta_economy_accounts, public.meta_economy_receipts, public.admin_operations IN SHARE ROW EXCLUSIVE MODE;
CREATE VIEW vd_guard.imbalances AS
  SELECT 1 AS mismatch FROM public.meta_wallets w FULL JOIN
  (SELECT account_id,sum(delta) AS total FROM public.meta_market_ledger
    WHERE NOT (account_id='system' AND reason='fee' AND delta>=0 AND listing_id IS NOT NULL)
    GROUP BY account_id) l USING(account_id)
  WHERE coalesce(w.warrants,0)<>coalesce(l.total,0);
DO $$ BEGIN
  IF EXISTS(SELECT FROM vd_guard.imbalances) THEN RAISE EXCEPTION 'E_OPENING_BALANCE'; END IF;
END $$;

CREATE TABLE vd_guard.events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  subjects text[], entity text NOT NULL, object_hash text NOT NULL, prev text, next text,
  reason text NOT NULL, evidence text, recorded timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX events_receipts ON vd_guard.events(xid) WHERE entity='meta_economy_receipts';
CREATE INDEX events_object ON vd_guard.events(entity,object_hash,seq DESC);
CREATE FUNCTION vd_guard.digest(text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to($1,'UTF8')),'hex')
$$;

-- The protected rows only contain commitments. PII and JSON payloads stay
-- in their existing stores and remain subject to normal erasure.
CREATE VIEW vd_guard.current_rows AS
  SELECT 'arsenal'::text entity,vd_guard.digest(item_id) object_hash,vd_guard.digest(to_jsonb(a)::text) value
    FROM public.arsenal a
  UNION ALL SELECT 'meta_wallets',vd_guard.digest(account_id),vd_guard.digest(to_jsonb(w)::text)
    FROM public.meta_wallets w
  UNION ALL SELECT 'meta_market_ledger',vd_guard.digest(id),vd_guard.digest(to_jsonb(l)::text)
    FROM public.meta_market_ledger l
  UNION ALL SELECT 'meta_economy_accounts',vd_guard.digest(account_id),vd_guard.digest(to_jsonb(e)::text)
    FROM public.meta_economy_accounts e
  UNION ALL SELECT 'meta_economy_receipts',vd_guard.digest(receipt_key),vd_guard.digest(to_jsonb(r)::text)
    FROM public.meta_economy_receipts r
  UNION ALL SELECT 'admin_operations',vd_guard.digest(request_id::text||phase),vd_guard.digest((to_jsonb(o)-'recorded_at')::text
    ||extract(epoch FROM recorded_at)::text) FROM public.admin_operations o;
INSERT INTO vd_guard.events(entity,object_hash,next,reason)
  SELECT entity,object_hash,value,'opening' FROM vd_guard.current_rows ORDER BY entity,object_hash;

CREATE FUNCTION vd_guard.capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE
  prior jsonb := to_jsonb(OLD);
  fresh jsonb := to_jsonb(NEW);
  data jsonb := coalesce(fresh,prior);
  key text := data->>TG_ARGV[0];
  tip text;
  previous text := vd_guard.digest(prior::text);
  following text := vd_guard.digest(fresh::text);
  reason text := TG_OP;
  proof text;
  participants text[];
BEGIN
  IF prior = fresh THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND prior->>TG_ARGV[0] IS DISTINCT FROM key THEN RAISE EXCEPTION 'E_HISTORY_KEY'; END IF;
  IF TG_TABLE_NAME='admin_operations' THEN
    IF NEW.phase<>'started' AND NOT EXISTS (
      SELECT FROM public.admin_operations o WHERE o.request_id=NEW.request_id AND o.phase='started'
        AND o.actor=NEW.actor AND o.target=NEW.target AND o.operation=NEW.operation
    ) THEN RAISE EXCEPTION 'E_ADMIN_INTENT'; END IF;
    key := key || (data->>'phase');
    following := vd_guard.digest((fresh-'recorded_at')::text || extract(epoch FROM NEW.recorded_at)::text);
    reason := (data->>'operation')||'.'||(data->>'phase');
  ELSIF TG_TABLE_NAME='meta_market_ledger' THEN
    proof := vd_guard.digest(jsonb_build_array(data->'account_id',data->'reason',data->'listing_id',data->'delta')::text);
  ELSIF TG_TABLE_NAME='meta_economy_receipts' AND TG_OP='INSERT' THEN
    participants := ARRAY(SELECT vd_guard.digest(a) FROM unnest(NEW.account_ids) AS a ORDER BY 1);
  ELSIF TG_TABLE_NAME='meta_economy_accounts' AND TG_OP<>'DELETE'
    AND coalesce(prior->'state'->>'sovereigns','0')<>coalesce(fresh->'state'->>'sovereigns','0') THEN
    SELECT vd_guard.digest(string_agg(e.object_hash,',' ORDER BY e.seq)) INTO proof FROM vd_guard.events e
      WHERE e.xid=pg_current_xact_id() AND e.entity='meta_economy_receipts' AND e.reason='INSERT'
        AND vd_guard.digest(key)=ANY(e.subjects);
    IF proof IS NULL OR (fresh->'state'->>'sovereigns') IS NULL OR
       (fresh->'state'->>'sovereigns')::bigint < 0 THEN RAISE EXCEPTION 'E_SOVEREIGN_RECEIPT'; END IF;
    reason := 'sovereigns';
  ELSIF TG_TABLE_NAME='arsenal' THEN
    IF TG_OP='UPDATE' AND (OLD.def_id<>NEW.def_id OR OLD.kind<>NEW.kind OR OLD.origin<>NEW.origin
        OR (OLD.soulbound AND (NOT NEW.soulbound OR NEW.account_id<>OLD.account_id))) THEN
      RAISE EXCEPTION 'E_ASSET_IDENTITY';
    END IF;
    IF TG_OP='INSERT' THEN
      reason := 'grant.' || NEW.origin;
    ELSIF TG_OP='UPDATE' AND OLD.account_id<>NEW.account_id THEN reason := 'transfer';
    END IF;
    proof := vd_guard.digest(jsonb_build_array(prior->'account_id',fresh->'account_id',data->'def_id',data->'origin')::text);
  END IF;
  SELECT e.next INTO tip FROM vd_guard.events e
    WHERE e.entity=TG_TABLE_NAME AND e.object_hash=vd_guard.digest(key) ORDER BY e.seq DESC LIMIT 1;
  IF tip IS DISTINCT FROM previous THEN RAISE EXCEPTION 'E_HISTORY_CHAIN'; END IF;
  IF FOUND AND TG_TABLE_NAME='arsenal' AND TG_OP='INSERT' AND data->>'origin'='drop' THEN
    RAISE EXCEPTION 'E_DROP_ALREADY_USED';
  END IF;
  INSERT INTO vd_guard.events(entity,object_hash,prev,next,reason,evidence,subjects)
    VALUES(TG_TABLE_NAME,vd_guard.digest(key),previous,following,reason,proof,participants);
  RETURN NULL;
END $$;

CREATE TRIGGER evidence AFTER INSERT OR UPDATE OR DELETE ON public.arsenal
  FOR EACH ROW EXECUTE FUNCTION vd_guard.capture('item_id');
CREATE TRIGGER evidence AFTER INSERT OR UPDATE OR DELETE ON public.meta_market_ledger
  FOR EACH ROW EXECUTE FUNCTION vd_guard.capture('id');
CREATE TRIGGER evidence AFTER INSERT OR UPDATE OR DELETE ON public.meta_wallets
  FOR EACH ROW EXECUTE FUNCTION vd_guard.capture('account_id');
CREATE TRIGGER evidence AFTER INSERT OR UPDATE OR DELETE ON public.meta_economy_accounts
  FOR EACH ROW EXECUTE FUNCTION vd_guard.capture('account_id');
CREATE TRIGGER evidence AFTER INSERT OR UPDATE OR DELETE ON public.meta_economy_receipts
  FOR EACH ROW EXECUTE FUNCTION vd_guard.capture('receipt_key');
CREATE TRIGGER evidence AFTER INSERT ON public.admin_operations
  FOR EACH ROW EXECUTE FUNCTION vd_guard.capture('request_id');

-- A warrant credit/debit and its independent ledger movement must commit together.
CREATE FUNCTION vd_guard.reconcile() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE actor text := coalesce(NEW.account_id,OLD.account_id);
BEGIN
  -- Market fees go to a sink, never a spendable system wallet.
  IF actor='system' THEN
    IF TG_TABLE_NAME='meta_market_ledger' AND TG_OP='INSERT' THEN
      IF NEW.reason='fee' AND NEW.delta>=0 AND NEW.listing_id IS NOT NULL THEN RETURN NULL; END IF;
    END IF;
    RAISE EXCEPTION 'E_WALLET_SYSTEM';
  END IF;
  IF coalesce((SELECT warrants FROM public.meta_wallets WHERE account_id=actor),0)
     <> coalesce((SELECT sum(delta) FROM public.meta_market_ledger WHERE account_id=actor),0) THEN
    RAISE EXCEPTION 'E_WALLET_LEDGER';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER reconcile AFTER INSERT OR UPDATE OR DELETE ON public.meta_wallets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vd_guard.reconcile();
CREATE CONSTRAINT TRIGGER reconcile AFTER INSERT OR DELETE ON public.meta_market_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vd_guard.reconcile();

-- The application commits the receipt and itemSources after the item itself.
CREATE FUNCTION vd_guard.prove_grant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE src jsonb; receipt jsonb; proof text;
BEGIN
  IF NEW.form NOT IN ('blueprint','instance') OR NEW.origin NOT IN
      ('starter','academy','commerce','ad','season','craft','drop') THEN RAISE EXCEPTION 'E_GRANT_DOMAIN'; END IF;
  IF NOT NEW.soulbound AND NEW.origin NOT IN ('craft','drop') THEN RAISE EXCEPTION 'E_GRANT_BOUND'; END IF;
  SELECT state->'itemSources'->NEW.item_id INTO src FROM public.meta_economy_accounts WHERE account_id=NEW.account_id;
  proof := src->>'sourceId';
  SELECT response->'receipt' INTO receipt FROM public.meta_economy_receipts
    WHERE receipt_key=proof AND NEW.account_id=ANY(account_ids) AND response->>'ok'='true';
  IF (CASE
    WHEN NEW.origin='drop' THEN src->>'source'='match' AND receipt->>'kind'='settlement'
      AND receipt->'itemIds' ? NEW.item_id AND receipt->'drop'->>'defId'=NEW.def_id
      AND receipt->'drop'->>'kind'=NEW.kind AND NEW.form='blueprint'
      AND EXISTS(SELECT FROM public.drop_claims c WHERE c.account_id=NEW.account_id
        AND c.xmin=pg_current_xact_id()::xid AND 'drop:'||c.match_id||':'||c.account_id=NEW.item_id)
    WHEN NEW.origin='starter' THEN NEW.form='blueprint' AND NEW.item_id='starter:'||NEW.account_id||':'||NEW.kind||':'||NEW.def_id
    WHEN NEW.origin='academy' THEN NEW.item_id='academy:'||NEW.account_id||':graduation:module' AND src->>'source'='academy'
    WHEN NEW.origin='season' THEN NEW.item_id=proof||':module' AND src->>'source'='season'
    WHEN NEW.item_id LIKE 'entitlement-item:%' THEN src->>'source'=NEW.origin AND EXISTS(
      SELECT FROM public.meta_economy_receipts WHERE receipt_key='entitlement-origin:'||proof
        AND NEW.account_id=ANY(account_ids) AND response->'product'->>'module'=NEW.def_id)
    WHEN NEW.origin='craft' AND NEW.item_id LIKE 'flagship:%' THEN
      NEW.soulbound AND NEW.kind='hull' AND NEW.form='blueprint' AND NEW.item_id='flagship:'||NEW.account_id||':'||NEW.def_id
    WHEN NEW.origin='craft' AND NEW.item_id LIKE 'corp-craft:%' THEN
      NEW.soulbound AND NEW.kind='module' AND NEW.form='instance' AND NEW.durability IN (3,5,7)
      AND EXISTS (SELECT FROM public.meta_economy_receipts r WHERE r.xmin=pg_current_xact_id()::xid
        AND r.receipt_key LIKE 'corp-arsenal:%' AND ('corp:'||NEW.account_id)=ANY(r.account_ids)
        AND r.response->>'ok'='true' AND r.response->'itemIds' ? NEW.item_id)
    WHEN NEW.origin='craft' THEN NEW.item_id LIKE 'craft:%' AND NEW.kind='module' AND NEW.form='instance'
      AND src->>'source'='craft' AND receipt->'itemIds' ? NEW.item_id
      AND (receipt->>'soulbound')::boolean=NEW.soulbound
    WHEN NEW.origin='commerce' THEN NEW.item_id LIKE 'store-item:%' AND NEW.kind='module' AND NEW.form='blueprint'
      AND src->>'source'='commerce' AND receipt->'itemIds' ? NEW.item_id
    ELSE false
  END) IS NOT TRUE THEN RAISE EXCEPTION 'E_GRANT_EVIDENCE'; END IF;
  IF (NEW.origin='drop' OR NEW.item_id LIKE 'craft:%' OR NEW.item_id LIKE 'store-item:%') AND NOT EXISTS (
    SELECT FROM vd_guard.events e WHERE e.entity='meta_economy_receipts' AND e.reason='INSERT'
      AND e.xid=pg_current_xact_id() AND e.object_hash=vd_guard.digest(proof)
  ) THEN RAISE EXCEPTION 'E_GRANT_RECEIPT'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER prove_grant AFTER INSERT ON public.arsenal
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vd_guard.prove_grant();

-- Export only irreversible commitments and health, never payloads. seq gaps are
-- legitimate (rollback, concurrent commit), so each digest includes its own seq.
CREATE VIEW vd_guard.witness AS
 WITH latest AS (
   SELECT DISTINCT ON (entity,object_hash) entity,object_hash,next FROM vd_guard.events
   ORDER BY entity,object_hash,seq DESC
 ), drift AS (
   SELECT FROM latest FULL JOIN vd_guard.current_rows USING(entity,object_hash)
     WHERE next IS DISTINCT FROM value
 ), controls AS (
   SELECT jsonb_build_array('policy',tablename,policyname,roles,cmd,qual,with_check,permissive)::text AS spec
     FROM pg_catalog.pg_policies WHERE schemaname='public'
   UNION ALL SELECT jsonb_build_array('rls',relname,relrowsecurity,relforcerowsecurity)::text
     FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace AND relrowsecurity
   UNION ALL SELECT jsonb_build_array('trigger',tgenabled,pg_get_triggerdef(t.oid))::text
     FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
     WHERE p.pronamespace='vd_guard'::regnamespace
   UNION ALL SELECT jsonb_build_array('function',pg_get_functiondef(p.oid),pg_get_userbyid(proowner))::text
     FROM pg_catalog.pg_proc p WHERE p.pronamespace='vd_guard'::regnamespace
 ), locked AS (
   SELECT c.oid FROM pg_catalog.pg_class c WHERE relnamespace='public'::regnamespace AND
     c.relname IN ('meta_market_ledger','meta_market_receipts','meta_economy_receipts',
       'commander_credits','profile_credits','profile_career_credits','corp_audit','ava_results',
       'bot_roster_results','drop_claims','admin_operations')
 )
 SELECT
   NOT EXISTS(SELECT FROM drift) AS projections,
   NOT EXISTS(SELECT FROM vd_guard.imbalances) AS balances,
   NOT EXISTS(SELECT FROM public.admin_operations a WHERE a.phase='started'
     AND a.recorded_at < now()-interval '5 minutes'
     AND NOT EXISTS(SELECT FROM public.admin_operations b WHERE b.request_id=a.request_id AND b.phase<>'started')) AS admins,
   (SELECT count(*)=11 FROM locked) AND NOT EXISTS (
     SELECT FROM locked l CROSS JOIN pg_catalog.pg_roles r WHERE pg_has_role(r.oid,'vd_runtime','MEMBER')
       AND NOT r.rolsuper AND (r.rolbypassrls OR has_schema_privilege(r.oid,'vd_guard','USAGE,CREATE') OR
        has_any_column_privilege(r.oid,l.oid,'UPDATE,REFERENCES') OR
        has_table_privilege(r.oid,l.oid,'DELETE,TRUNCATE,TRIGGER'))
   ) AS privileges,
   (SELECT vd_guard.digest(string_agg(spec,E'\n' ORDER BY spec COLLATE "C")) FROM controls) AS policy,
   (SELECT coalesce(json_agg(vd_guard.digest(jsonb_build_array(seq,xid::text,subjects,entity,object_hash,prev,next,reason,evidence,
     extract(epoch FROM recorded))::text) ORDER BY seq),'[]'::json)
     FROM (SELECT * FROM vd_guard.events ORDER BY seq LIMIT 100001) AS batch) AS events;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_guard FROM PUBLIC, vd_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA vd_guard FROM PUBLIC, vd_runtime;
COMMIT;
