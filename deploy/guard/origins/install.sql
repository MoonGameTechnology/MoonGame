-- One transaction including all the fragments listed in activate.sh. Only the
-- existing verifier can promote the opening inventory after the first seal.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
SELECT pg_advisory_xact_lock(144731,31);
SELECT pg_advisory_xact_lock(144731,32);
CREATE SCHEMA vd_origins AUTHORIZATION vd_schema;
ALTER FUNCTION public.vd_profile_value(text,text,jsonb) OWNER TO vd_schema;
ALTER FUNCTION public.vd_privileges_allowed(public.meta_economy_accounts) OWNER TO vd_schema;
SET LOCAL ROLE vd_schema;
REVOKE ALL ON SCHEMA vd_origins FROM PUBLIC,vd_runtime;
LOCK TABLE public.arsenal,public.meta_economy_accounts,public.meta_economy_receipts,
 public.meta_material_listings,vd_assets.checkpoint IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
  IF NOT vd_values.fresh() OR NOT EXISTS (SELECT FROM public.vd_schema_revision
    WHERE id=1 AND guard_enabled AND assets_enabled AND values_enabled)
    THEN RAISE EXCEPTION 'E_ORIGIN_SETUP'; END IF;
END $$;
ALTER TABLE public.vd_schema_revision ADD COLUMN origins_enabled boolean NOT NULL DEFAULT true;
CREATE TABLE vd_origins.rules AS SELECT current_setting('averion.economy')::jsonb AS catalog,
  current_setting('averion.progression')::jsonb AS progression,
  (SELECT jsonb_agg(key ORDER BY ordinality) FROM json_each(current_setting('averion.hulls')::json) WITH ORDINALITY
   WHERE value->>'flagshipShards' IS NOT NULL AND value::jsonb->'traits' ? 'flagship') AS hulls;

-- For tables outside the original witness, commit one hash link per change
-- through its append-only receipt stream. No account identifiers in the receipt.
CREATE TABLE vd_origins.heads(
  category text NOT NULL, actor text NOT NULL, version bigint NOT NULL, value text,
  link text NOT NULL UNIQUE, pending boolean NOT NULL, PRIMARY KEY(category,actor)
);
CREATE FUNCTION vd_origins.reserved() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.receipt_key LIKE 'origin:v1:%' AND current_user<>'vd_schema'
    THEN RAISE EXCEPTION 'E_ORIGIN_RESERVED'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER origin_reserved BEFORE INSERT ON public.meta_economy_receipts
  FOR EACH ROW EXECUTE FUNCTION vd_origins.reserved();

CREATE FUNCTION vd_origins.observe(kind text,subject text,prior jsonb,updated jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  keyhash text := vd_guard.digest(subject);
  prev vd_origins.heads%ROWTYPE;
  n bigint;
  h text := vd_guard.digest(updated::text);
  body jsonb;
  token text;
BEGIN
  SELECT * INTO prev FROM vd_origins.heads WHERE category=kind AND actor=keyhash FOR UPDATE;
  IF prev.value IS DISTINCT FROM vd_guard.digest(prior::text) THEN RAISE EXCEPTION 'E_ORIGIN_HISTORY'; END IF;
  IF prior IS NOT DISTINCT FROM updated THEN RETURN; END IF;
  n := coalesce(prev.version,0)+1;
  body := jsonb_build_array(kind,keyhash,n,prev.link,prev.value,h);
  token := vd_guard.digest(body::text);
  INSERT INTO public.meta_economy_receipts(receipt_key,fingerprint,response,account_ids)
    VALUES('origin:v1:'||token,token,body,ARRAY[]::text[]);
  INSERT INTO vd_origins.heads VALUES(kind,keyhash,n,h,token,true)
    ON CONFLICT(category,actor) DO UPDATE SET version=n,value=h,link=token,pending=true
      WHERE vd_origins.heads.link=prev.link;
  IF NOT FOUND THEN RAISE EXCEPTION 'E_ORIGIN_HISTORY'; END IF;
END $$;

CREATE FUNCTION vd_origins.matches_tip(kind text,subject text,payload jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM vd_origins.heads WHERE category=kind AND actor=vd_guard.digest(subject)
    AND value=vd_guard.digest(payload::text))
$$;
CREATE FUNCTION vd_origins.approved(kind text,subject text,payload jsonb)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
  SELECT vd_values.fresh() AND EXISTS(SELECT FROM vd_origins.heads WHERE category=kind
    AND actor=vd_guard.digest(subject) AND value=vd_guard.digest(payload::text) AND NOT pending)
$$;

-- An independent confirmation must bind the entire command, including provider,
-- transaction, order, account, product, catalog and kind. No producer or grants
-- are provisioned in this deployment. Only isolated integration fixtures feed it.
CREATE TABLE vd_origins.decisions(proof text PRIMARY KEY CHECK(length(proof)=64), used boolean NOT NULL DEFAULT false);
CREATE TABLE vd_origins.payments(
  transaction_hash text NOT NULL, order_hash text NOT NULL, operation text NOT NULL,
  PRIMARY KEY(transaction_hash,operation), UNIQUE(order_hash,operation)
);
CREATE FUNCTION vd_origins.provider() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  cmd jsonb := NEW.response->'command';
  op text;
  original jsonb;
  product jsonb;
BEGIN
  IF NEW.receipt_key LIKE 'entitlement-origin:%' THEN
    op := 'grant';
    SELECT catalog->'commerce'->'products'->(cmd->>'productId') INTO product FROM vd_origins.rules
      WHERE catalog->'version'=cmd->'catalogVersion';
    IF product IS NULL OR product IS DISTINCT FROM NEW.response->'product'
      OR product->'source' IS DISTINCT FROM cmd->'source'
      OR NEW.receipt_key IS DISTINCT FROM 'entitlement-origin:'||(cmd->>'commandId')
      OR NOT EXISTS(SELECT FROM public.meta_economy_receipts r WHERE
        r.receipt_key='entitlement-provider:'||vd_guard.digest('['||to_json(cmd->>'provider')::text||','||
          to_json(cmd->>'providerTransactionId')::text||']') AND r.response=cmd
        AND r.account_ids=NEW.account_ids AND r.xmin=pg_current_xact_id()::xid)
      THEN RAISE EXCEPTION 'E_ORIGIN_PROVIDER'; END IF;
  ELSIF NEW.receipt_key LIKE 'entitlement-revocation:%' THEN
    op := 'revoke';
    SELECT response->'command' INTO original FROM public.meta_economy_receipts
      WHERE receipt_key='entitlement-origin:'||(cmd->>'originalCommandId') AND account_ids=NEW.account_ids;
    IF original IS NULL OR NEW.receipt_key IS DISTINCT FROM 'entitlement-revocation:'||(original->>'commandId')
      OR original-ARRAY['commandId','kind','at','payloadHash'] IS DISTINCT FROM
         cmd-ARRAY['commandId','kind','at','payloadHash','originalCommandId']
      THEN RAISE EXCEPTION 'E_ORIGIN_PROVIDER'; END IF;
  ELSE RETURN NULL; END IF;
  IF cmd->>'kind' IS DISTINCT FROM op OR cmd->>'accountId' IS DISTINCT FROM NEW.account_ids[1]
    OR cardinality(NEW.account_ids) IS DISTINCT FROM 1 OR cmd->>'provider' IS NULL
    OR cmd->>'orderId' IS NULL OR cmd->>'providerTransactionId' IS NULL
    THEN RAISE EXCEPTION 'E_ORIGIN_PROVIDER'; END IF;
  UPDATE vd_origins.decisions SET used=true WHERE NOT used AND proof=vd_guard.digest(cmd::text);
  IF NOT FOUND THEN RAISE EXCEPTION 'E_ORIGIN_PROVIDER'; END IF;
  INSERT INTO vd_origins.payments VALUES(
    vd_guard.digest(jsonb_build_array(cmd->'provider',cmd->'providerTransactionId')::text),
    vd_guard.digest(jsonb_build_array(cmd->'provider',cmd->'orderId')::text),op);
  RETURN NULL;
END $$;
CREATE TRIGGER origin_provider AFTER INSERT ON public.meta_economy_receipts
  FOR EACH ROW EXECUTE FUNCTION vd_origins.provider();
