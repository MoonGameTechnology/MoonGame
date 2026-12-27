-- First installation only. Operator supplies the two JSON catalogs from the reviewed build.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
SELECT pg_advisory_xact_lock(144731,31);
CREATE ROLE vd_attestor NOLOGIN NOINHERIT;
CREATE SCHEMA vd_assets AUTHORIZATION vd_schema;
ALTER FUNCTION public.vd_item_allowed(public.arsenal) OWNER TO vd_schema;
SET LOCAL ROLE vd_schema;
LOCK TABLE public.arsenal, public.meta_market_listings, public.meta_market_orders IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE public.vd_schema_revision ADD COLUMN assets_enabled boolean NOT NULL DEFAULT true;
CREATE TABLE vd_assets.catalog (
  kind text NOT NULL, definition text NOT NULL, shards integer NOT NULL,
  PRIMARY KEY(kind,definition,shards)
);
INSERT INTO vd_assets.catalog
 SELECT x->>'kind', x->>'defId',0 FROM jsonb_array_elements(current_setting('averion.starters')::jsonb) x
 UNION ALL SELECT 'hull',key,(value->>'flagshipShards')::integer
 FROM jsonb_each(current_setting('averion.hulls')::jsonb) WHERE (value->>'flagshipShards')::integer>0;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM vd_assets.catalog WHERE shards=0)
   OR NOT EXISTS(SELECT FROM vd_assets.catalog WHERE shards>0)
   OR NOT (SELECT guard_enabled FROM public.vd_schema_revision WHERE id=1) THEN
   RAISE EXCEPTION 'E_ASSET_GATE';
 END IF;
END $$;

CREATE TABLE vd_assets.checkpoint(
  id boolean PRIMARY KEY CHECK(id), checked_at timestamptz NOT NULL,
  policy text NOT NULL, commitment text NOT NULL
);
CREATE TABLE vd_assets.permits(
  object_hash text PRIMARY KEY, version bigint NOT NULL, value text NOT NULL
);
CREATE TABLE vd_assets.pending(object_hash text PRIMARY KEY, version bigint NOT NULL);
CREATE TABLE vd_assets.closed_lots(
  xid xid8 NOT NULL, listing text NOT NULL, asset text NOT NULL, seller text NOT NULL,
  price bigint NOT NULL, auction boolean NOT NULL, buyout bigint, leader text, bid bigint,
  order_buyer text, PRIMARY KEY(xid,listing)
);

-- Only the isolated public-key verifier may acknowledge a complete signed snapshot.
-- No caller-supplied item, account, permission, digest list or sequence watermark.
CREATE FUNCTION vd_assets.publish(bundle text, pin text, sampled bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  observed timestamptz := to_timestamp(sampled/1000.0);
  report record;
BEGIN
  PERFORM pg_advisory_xact_lock(144731,32);
  IF current_setting('transaction_isolation') NOT IN ('repeatable read','serializable')
     OR observed IS NULL OR observed NOT BETWEEN clock_timestamp()-interval '60 seconds'
                                               AND clock_timestamp()+interval '1 second'
     OR EXISTS(SELECT FROM vd_assets.checkpoint WHERE checked_at>=observed OR policy IS DISTINCT FROM pin)
     THEN RAISE EXCEPTION 'E_ASSET_CHECKPOINT'; END IF;
  SELECT * INTO STRICT report FROM vd_guard.witness;
  IF (report.projections AND report.balances AND report.privileges AND report.admins) IS NOT TRUE
     OR report.policy IS DISTINCT FROM pin OR json_array_length(report.events)>100000
     OR vd_guard.digest(coalesce((SELECT string_agg(h,',' ORDER BY n)
          FROM json_array_elements_text(report.events) WITH ORDINALITY AS d(h,n)),'')) IS DISTINCT FROM bundle
     THEN RAISE EXCEPTION 'E_ASSET_CHECKPOINT'; END IF;

  -- A signed event must also have one continuous chain back to an opening or a grant.
  IF EXISTS (
    SELECT FROM (SELECT prev,reason,lag(next) OVER w predecessor,row_number() OVER w pos
      FROM vd_guard.events WHERE entity='arsenal' WINDOW w AS (PARTITION BY object_hash ORDER BY seq)) e
    WHERE prev IS DISTINCT FROM predecessor
       OR (pos=1 AND reason<>'opening' AND reason NOT LIKE 'grant.%')
       OR (pos>1 AND predecessor IS NULL)
  ) THEN RAISE EXCEPTION 'E_ASSET_CHAIN'; END IF;

  DELETE FROM vd_assets.permits p WHERE NOT EXISTS (
    SELECT FROM vd_guard.current_rows c WHERE entity='arsenal' AND c.object_hash=p.object_hash);
  INSERT INTO vd_assets.permits AS p(object_hash,version,value)
    SELECT object_hash,seq,next FROM (
      SELECT DISTINCT ON (object_hash) object_hash,seq,next FROM vd_guard.events
       WHERE entity='arsenal' ORDER BY object_hash,seq DESC
    ) latest WHERE next IS NOT NULL
    ON CONFLICT(object_hash) DO UPDATE SET version=excluded.version,value=excluded.value
    WHERE p.version<>excluded.version;
  DELETE FROM vd_assets.pending;
  DELETE FROM vd_assets.closed_lots;
  INSERT INTO vd_assets.checkpoint VALUES(true,observed,pin,bundle)
    ON CONFLICT(id) DO UPDATE SET checked_at=excluded.checked_at,commitment=excluded.commitment;
END $$;

-- The before-image is checked under the marketplace row lock. Read paths check
-- the very same composite row in one statement, before grouping equivalent copies.
CREATE OR REPLACE FUNCTION public.vd_item_allowed(asset public.arsenal) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(
   SELECT FROM vd_assets.permits p JOIN vd_assets.checkpoint c ON c.id
   WHERE p.object_hash=vd_guard.digest(asset.item_id)
     AND c.checked_at BETWEEN statement_timestamp()-interval '6 minutes' AND statement_timestamp()+interval '1 second'
     AND p.value=vd_guard.digest(to_jsonb(asset)::text)
     AND NOT EXISTS(SELECT FROM vd_assets.pending q WHERE q.object_hash=p.object_hash)
     AND (p.version,p.value)=(SELECT seq,next FROM vd_guard.events
       WHERE entity='arsenal' AND object_hash=p.object_hash ORDER BY seq DESC LIMIT 1))
$$;
REVOKE ALL ON FUNCTION public.vd_item_allowed(public.arsenal) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vd_item_allowed(public.arsenal) TO vd_runtime;

CREATE FUNCTION vd_assets.item_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE key text := vd_guard.digest(coalesce(NEW.item_id,OLD.item_id));
BEGIN
  IF TG_OP='UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.grade IS NOT NULL OR NEW.progression<>'{}'::jsonb OR
       EXISTS(SELECT FROM vd_guard.events WHERE entity='arsenal' AND object_hash=key OFFSET 1)
      THEN RAISE EXCEPTION 'E_ASSET_ORIGIN'; END IF;
    IF NEW.origin='starter' AND NOT EXISTS(SELECT FROM vd_assets.catalog
        WHERE kind=NEW.kind AND definition=NEW.def_id AND shards=0)
      THEN RAISE EXCEPTION 'E_ASSET_STARTER'; END IF;
    IF NEW.item_id LIKE 'flagship:%' AND NOT EXISTS(
      SELECT FROM vd_assets.catalog c JOIN public.meta_economy_accounts a ON a.account_id=NEW.account_id
      WHERE c.definition=NEW.def_id AND c.shards>0 AND (a.state->'hullShards'->>NEW.def_id)::integer>=c.shards)
      THEN RAISE EXCEPTION 'E_ASSET_HULL'; END IF;
  END IF;
  INSERT INTO vd_assets.pending(object_hash,version)
    SELECT key,seq FROM vd_guard.events WHERE entity='arsenal' AND object_hash=key ORDER BY seq DESC LIMIT 1
    ON CONFLICT(object_hash) DO UPDATE SET version=excluded.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'E_ASSET_CHAIN'; END IF;
  RETURN NULL;
END $$;
-- Runs after the guard's "evidence" trigger (Postgres orders triggers by name).
CREATE TRIGGER mark_asset AFTER INSERT OR UPDATE OR DELETE ON public.arsenal
  FOR EACH ROW EXECUTE FUNCTION vd_assets.item_changed();

CREATE FUNCTION vd_assets.market_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_asset public.arsenal;
BEGIN
  IF TG_OP='DELETE' THEN
    INSERT INTO vd_assets.closed_lots VALUES (pg_current_xact_id(),OLD.id,
      vd_guard.digest(OLD.item_id),vd_guard.digest(OLD.seller_id),
      OLD.price,OLD.ends_at IS NOT NULL,OLD.buyout,vd_guard.digest(OLD.bid_account),OLD.bid_amount,NULL);
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND (OLD.item_id<>NEW.item_id OR OLD.seller_id<>NEW.seller_id OR OLD.id<>NEW.id)
    THEN RAISE EXCEPTION 'E_ASSET_LOT'; END IF;
  -- Erasure may clear a departed bidder while restore intentionally has no
  -- checkpoint. Never permit a price, ownership or timing change on this path.
  IF TG_OP='UPDATE' AND OLD.ends_at IS NOT NULL AND OLD.bid_account IS NOT NULL
     AND NEW.bid_account IS NULL AND NEW.bid_login IS NULL AND NEW.bid_amount IS NULL
     AND (to_jsonb(OLD)-'bid_account'-'bid_login'-'bid_amount') =
         (to_jsonb(NEW)-'bid_account'-'bid_login'-'bid_amount') THEN RETURN NEW; END IF;
  SELECT * INTO current_asset FROM public.arsenal WHERE item_id=NEW.item_id FOR UPDATE;
  IF NOT FOUND OR current_asset.account_id<>NEW.seller_id OR current_asset.soulbound
      OR NOT public.vd_item_allowed(current_asset) THEN RAISE EXCEPTION 'E_ASSET_UNVERIFIED'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_lot BEFORE INSERT OR UPDATE OR DELETE ON public.meta_market_listings
  FOR EACH ROW EXECUTE FUNCTION vd_assets.market_gate();

-- Auto-fill spends a previous hold rather than debiting the buyer at transfer.
-- Bind the filled order to the one outstanding sale in this transaction.
CREATE FUNCTION vd_assets.order_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE matched integer;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.filled+1<>OLD.quantity THEN RETURN NULL; END IF;
  ELSIF NEW.filled<>OLD.filled+1 OR
    (to_jsonb(OLD)-'filled') IS DISTINCT FROM (to_jsonb(NEW)-'filled') THEN
    RAISE EXCEPTION 'E_ASSET_ORDER';
  END IF;
  UPDATE vd_assets.closed_lots c SET order_buyer=vd_guard.digest(OLD.account_id)
    FROM public.arsenal a
    WHERE c.xid=pg_current_xact_id() AND c.order_buyer IS NULL AND NOT c.auction
      AND c.asset=vd_guard.digest(a.item_id) AND a.account_id=OLD.account_id
      AND a.xmin=pg_current_xact_id()::xid AND OLD.key=a.kind||':'||a.form||':'||a.def_id
      AND c.price<=OLD.price
      AND (SELECT sum(delta) FROM public.meta_market_ledger
           WHERE account_id=OLD.account_id AND listing_id=OLD.id
             AND reason IN ('order-hold','order-refund'))=-OLD.price*OLD.quantity
      AND coalesce((SELECT sum(delta) FROM public.meta_market_ledger
           WHERE account_id=OLD.account_id AND listing_id=c.listing AND reason='order-refund'
             AND xmin=pg_current_xact_id()::xid),0)=OLD.price-c.price;
  GET DIAGNOSTICS matched = ROW_COUNT;
  IF matched>1 THEN RAISE EXCEPTION 'E_ASSET_ORDER'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER asset_order AFTER UPDATE OR DELETE ON public.meta_market_orders
  FOR EACH ROW EXECUTE FUNCTION vd_assets.order_evidence();

CREATE FUNCTION vd_assets.before_move() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.vd_item_allowed(OLD) OR OLD.soulbound OR
    (to_jsonb(OLD)-'account_id'-'acquired_at'-'progression') IS DISTINCT FROM
    (to_jsonb(NEW)-'account_id'-'acquired_at'-'progression') OR
    NEW.progression IS DISTINCT FROM (OLD.progression-'preferred')
    THEN RAISE EXCEPTION 'E_ASSET_UNVERIFIED'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_move BEFORE UPDATE OF account_id ON public.arsenal
  FOR EACH ROW WHEN (OLD.account_id<>NEW.account_id) EXECUTE FUNCTION vd_assets.before_move();

-- Fixed price, escrow orders and auction buyouts close their listing in different
-- orders. The ledger entry and removal must both exist at commit.
CREATE FUNCTION vd_assets.validate_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.account_id<>NEW.account_id THEN
    IF NOT EXISTS (SELECT FROM vd_assets.closed_lots c
        JOIN public.meta_market_ledger l ON l.listing_id=c.listing AND l.account_id=OLD.account_id
        JOIN public.meta_market_ledger f ON f.listing_id=c.listing AND f.account_id='system' AND f.reason='fee'
        WHERE c.xid=pg_current_xact_id() AND c.xmin=pg_current_xact_id()::xid
          AND l.xmin=pg_current_xact_id()::xid AND f.xmin=pg_current_xact_id()::xid
          AND c.asset=vd_guard.digest(OLD.item_id) AND c.seller=vd_guard.digest(OLD.account_id)
          AND l.reason='sale' AND l.delta>=0 AND f.delta>=0
          AND CASE WHEN c.auction THEN
            l.delta+f.delta>=c.price AND (l.delta+f.delta=c.buyout OR
              (c.leader=vd_guard.digest(NEW.account_id) AND l.delta+f.delta=c.bid))
            AND (SELECT sum(delta) FROM public.meta_market_ledger
              WHERE account_id=NEW.account_id AND listing_id=c.listing
                AND reason IN ('bid-hold','bid-refund'))=-(l.delta+f.delta)
          ELSE l.delta+f.delta=c.price AND (
            c.order_buyer=vd_guard.digest(NEW.account_id) OR EXISTS (
              SELECT FROM public.meta_market_ledger WHERE account_id=NEW.account_id AND listing_id=c.listing
                AND reason='purchase' AND delta=-c.price AND xmin=pg_current_xact_id()::xid))
          END)
      THEN RAISE EXCEPTION 'E_ASSET_SALE'; END IF;
  ELSIF (to_jsonb(OLD)-'durability'-'progression') IS DISTINCT FROM (to_jsonb(NEW)-'durability'-'progression')
      OR (OLD.progression-'preferred') IS DISTINCT FROM (NEW.progression-'preferred') THEN
    IF NOT EXISTS(SELECT FROM public.meta_economy_receipts r WHERE r.xmin=pg_current_xact_id()::xid
      AND NEW.account_id=ANY(r.account_ids) AND r.response->>'ok'='true'
      AND r.response->'receipt'->>'kind'='module-upgrade'
      AND r.response->'receipt'->'moduleUpgrade'->>'itemId'=NEW.item_id
      AND r.response->'receipt'->'itemIds' ? NEW.item_id
      AND r.response->'receipt'->'moduleUpgrade'->>'to' =
        CASE WHEN r.response->'receipt'->'moduleUpgrade'->>'mode'='stars' THEN coalesce(NEW.grade,0)::text
             ELSE NEW.progression->>'rarity' END)
      THEN RAISE EXCEPTION 'E_ASSET_UPGRADE'; END IF;
  END IF;
  IF NEW.durability IS DISTINCT FROM OLD.durability AND
     (NEW.durability IS NULL OR OLD.durability IS NULL OR NEW.durability>OLD.durability OR NEW.durability<0)
    THEN RAISE EXCEPTION 'E_ASSET_WEAR'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER asset_change AFTER UPDATE ON public.arsenal
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vd_assets.validate_change();

REVOKE ALL ON SCHEMA vd_assets FROM PUBLIC,vd_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA vd_assets FROM PUBLIC,vd_runtime;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_assets FROM PUBLIC,vd_runtime;
GRANT USAGE ON SCHEMA vd_assets TO vd_attestor;
GRANT SELECT ON vd_assets.pending TO vd_attestor;
GRANT EXECUTE ON FUNCTION vd_assets.publish(text,text,bigint) TO vd_attestor;
-- Do not activate even briefly without a valid first checkpoint.
DO $initial$
DECLARE sample jsonb := current_setting('averion.approval')::jsonb;
BEGIN
  PERFORM vd_assets.publish(sample->>'digest',sample->>'policy',(sample->>'at')::bigint);
  IF EXISTS(SELECT FROM public.arsenal a WHERE NOT public.vd_item_allowed(a))
    THEN RAISE EXCEPTION 'E_ASSET_GATE'; END IF;
END $initial$;
COMMIT;
