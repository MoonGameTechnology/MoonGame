-- Reserve and release material lots atomically, retaining origin when a lot
-- is split. One handoff must be consumed by the corresponding account update.
CREATE TABLE vd_origins.handoffs(
 xid xid8 PRIMARY KEY, actor text NOT NULL, listing text NOT NULL, opening boolean NOT NULL, lots jsonb NOT NULL
);
CREATE FUNCTION vd_origins.check_handoff() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT FROM vd_origins.handoffs WHERE xid=NEW.xid) THEN RAISE EXCEPTION 'E_ORIGIN_RESERVATION'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER origin_handoff AFTER INSERT ON vd_origins.handoffs DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION vd_origins.check_handoff();

CREATE FUNCTION vd_origins.reserve() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  target text;
BEGIN
 -- The offline eraser retires the seller before deleting all their lots.
 -- No stock changes hands. Replay must work before the first post-restore seal.
 IF TG_OP='DELETE' AND pg_has_role(session_user,'vd_schema','MEMBER')
   AND current_setting('role')<>'vd_runtime' AND EXISTS (
     SELECT FROM vd_guard.events e WHERE e.xid=pg_current_xact_id()
       AND e.entity='meta_economy_accounts' AND e.object_hash=vd_guard.digest(OLD.seller_id)
       AND e.reason='DELETE' AND e.next IS NULL)
   AND NOT EXISTS (SELECT FROM public.meta_economy_accounts WHERE account_id=OLD.seller_id)
   THEN
     PERFORM vd_origins.observe('listing',OLD.id,to_jsonb(OLD),NULL);
     RETURN NULL;
 END IF;
 IF TG_OP='UPDATE' OR NOT vd_values.fresh() THEN RAISE EXCEPTION 'E_ORIGIN_RESERVATION'; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.quantity<=0 OR NEW.price<=0 OR jsonb_typeof(NEW.reserved) IS DISTINCT FROM 'array'
     OR (SELECT sum((l->>'quantity')::bigint) FROM jsonb_array_elements(NEW.reserved) l) IS DISTINCT FROM NEW.quantity
     OR EXISTS(SELECT FROM jsonb_array_elements(NEW.reserved) WITH ORDINALITY t(l,n) WHERE
       l->>'lotId' IS DISTINCT FROM NEW.id||':'||(n-1)::text OR (l->>'quantity')::bigint<=0
       OR l->>'materialId' IS DISTINCT FROM NEW.material_id OR l->'soulbound' IS DISTINCT FROM 'false'::jsonb
       OR l->>'source' IN ('commerce','ad')) THEN RAISE EXCEPTION 'E_ORIGIN_RESERVATION'; END IF;
   INSERT INTO vd_origins.handoffs VALUES(pg_current_xact_id(),NEW.seller_id,NEW.id,true,NEW.reserved);
 ELSE
   IF NOT vd_origins.approved('listing',OLD.id,to_jsonb(OLD)) THEN RAISE EXCEPTION 'E_ORIGIN_UNVERIFIED'; END IF;
   SELECT account_id INTO target FROM public.meta_market_ledger
     WHERE xmin=pg_current_xact_id()::xid AND reason='purchase' AND listing_id=OLD.id
       AND delta=-OLD.price AND account_id<>OLD.seller_id;
   INSERT INTO vd_origins.handoffs VALUES(pg_current_xact_id(),coalesce(target,OLD.seller_id),OLD.id,false,OLD.reserved);
 END IF;
 PERFORM vd_origins.observe('listing',coalesce(NEW.id,OLD.id),to_jsonb(OLD),to_jsonb(NEW));
 RETURN NULL;
END $$;
CREATE TRIGGER origin_reserve AFTER INSERT OR UPDATE OR DELETE ON public.meta_material_listings
 FOR EACH ROW EXECUTE FUNCTION vd_origins.reserve();

CREATE FUNCTION vd_origins.season_supply(a jsonb,b jsonb,who text,lot jsonb,c jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  progress record;
  award text;
  milestone integer;
  track text;
  edition jsonb;
  prize jsonb;
  amounts jsonb;
  id text := lot->>'materialId';
BEGIN
 FOR progress IN SELECT * FROM jsonb_each(b->'season') LOOP
   SELECT s INTO STRICT edition FROM jsonb_array_elements(c->'seasons') s WHERE s->>'id'=progress.key;
   FOR award IN SELECT value FROM jsonb_array_elements_text(progress.value->'claimed')
       WHERE NOT coalesce(a->'season'->progress.key->'claimed','[]') ? value AND value~'^(free|premium|overflow):[0-9]+$' LOOP
     track := split_part(award,':',1);
     milestone := split_part(award,':',2)::integer;
     IF track='overflow' THEN
       prize := edition#>'{overflow,reward}';
       IF (progress.value->>'overflowXp')::bigint<milestone*(edition#>>'{overflow,xp}')::bigint THEN RETURN false; END IF;
       track := 'free';
       milestone := milestone+(edition->>'levels')::int;
     ELSE
       IF (track='premium' AND progress.value->'premium' IS DISTINCT FROM 'true'::jsonb)
         OR (progress.value->>'xp')::bigint<(milestone-1)*(edition->>'xpPerLevel')::bigint THEN RETURN false; END IF;
       SELECT m->track INTO STRICT prize FROM jsonb_array_elements(edition->'milestones') m
         WHERE (m->>'level')::integer=milestone;
     END IF;
     IF lot->>'sourceId' IS DISTINCT FROM 'season:'||vd_guard.digest('['||to_json(who)::text||','||
         to_json(progress.key)::text||','||to_json(track)::text||','||milestone||']') THEN CONTINUE; END IF;
     amounts := CASE WHEN prize->'goalMaterials'='true' THEN
       coalesce(c->'recipes'->(b->>'supplyGoal')->'ingredients',c#>'{rewards,materials}') ELSE prize->'materials' END;
     -- Same fallback as withoutConsumableCards for a card-free game.
     IF amounts->id IS NULL AND EXISTS (SELECT FROM jsonb_object_keys(amounts) k WHERE c->'materials'->k ? 'card')
       THEN amounts := CASE WHEN track='premium' THEN '{"control_circuits":6}' ELSE '{"technical_composites":3}' END; END IF;
     RETURN lot->'quantity'=amounts->id AND lot->'soulbound'='true';
   END LOOP;
 END LOOP;
 RETURN false;
END $$;

CREATE FUNCTION vd_origins.granted(a public.meta_economy_accounts,b public.meta_economy_accounts,
  lot jsonb,c jsonb) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  src text := lot->>'sourceId';
  id text := lot->>'materialId';
  amount jsonb := lot->'quantity';
  rec record;
  expected jsonb;
  item jsonb;
  day bigint;
BEGIN
 IF (c->'materials'->id) IS NULL OR src IS NULL OR lot->>'lotId' IS DISTINCT FROM
    'material:'||vd_guard.digest('['||to_json(src)::text||','||to_json(id)::text||']') THEN RETURN false; END IF;
 IF lot->>'source'='season' THEN RETURN vd_origins.season_supply(a.state,b.state,b.account_id,lot,c); END IF;
 FOR rec IN SELECT * FROM vd_values.sources(b.account_id) LOOP
   IF rec.k='entitlement-origin:'||src THEN
     RETURN lot->'soulbound'='true' AND amount=rec.body->'product'->'materials'->id
        AND lot->>'source'=CASE WHEN rec.body#>>'{product,source}'='rewarded_ad' THEN 'ad' ELSE 'commerce' END;
   END IF;
   IF NOT EXISTS(SELECT FROM jsonb_array_elements(rec.receipt->'materials') l
         WHERE l->>'materialId'=id AND l->'quantity'=amount AND l->'soulbound'=lot->'soulbound')
     THEN CONTINUE; END IF;
   IF rec.kind='season-day' AND src~'^active-day:[0-9]+$' THEN
     day := split_part(src,':',2)::bigint;
     RETURN rec.k='meta:season-day:'||vd_guard.digest('['||to_json(b.account_id)::text||',"'||
         vd_guard.digest('["active-day",'||day||']')||'"]')
       AND lot->>'source'='match' AND lot->'soulbound'='false' AND amount=c->'rewards'->'activeDayCards'->id
       AND lot->'acquiredAt'=to_jsonb(day*86400000);
   END IF;
   IF rec.k<>src THEN CONTINUE; END IF;
   IF rec.kind='settlement' THEN RETURN lot->>'source'='match' AND lot->'soulbound'='false'; END IF;
   IF rec.kind='salvage' THEN
     item := rec.receipt->'consumedItem';
     SELECT value->'salvage' INTO STRICT expected FROM jsonb_each(c->'recipes') WHERE value->'defId'=item->'defId';
     RETURN amount=expected->id AND lot->>'source'='salvage' AND lot->'soulbound'=item->'soulbound'
       AND EXISTS(SELECT FROM vd_guard.events e WHERE e.entity='arsenal' AND e.xid=pg_current_xact_id()
          AND e.object_hash=vd_guard.digest(item->>'itemId') AND e.next IS NULL
          AND e.evidence=vd_guard.digest(jsonb_build_array(a.account_id,NULL,item->'defId',item->'origin')::text));
   END IF;
   IF rec.kind='store-buy' THEN
     expected := vd_origins.offer(a.state,b.state,rec.receipt,c)->'materials';
     RETURN amount=expected->id AND lot->>'source'='commerce' AND lot->'soulbound'='true';
   END IF;
   IF rec.kind='store-spin' THEN
     RETURN lot->>'source'='commerce' AND lot->'soulbound'='true' AND c->'materials'->id ? 'card'
       AND jsonb_array_length(rec.receipt->'materials')=1
       AND EXISTS(SELECT FROM jsonb_array_elements(c#>'{store,cardWheel,tiers}') t WHERE t->'quantity'=amount);
   END IF;
 END LOOP;
 RETURN false;
END $$;

CREATE FUNCTION vd_origins.group_stock(lots jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_object_agg(k,n),'{}') FROM (
   SELECT (l-ARRAY['quantity','lotId'])::text k,sum((l->>'quantity')::bigint) n FROM jsonb_array_elements(lots) l GROUP BY 1
 ) grouped
$$;

CREATE FUNCTION vd_origins.materials(a public.meta_economy_accounts,b public.meta_economy_accounts,
  available jsonb,c jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  moving vd_origins.handoffs%ROWTYPE;
  delta record;
  qty bigint;
  amount bigint;
  credit jsonb;
  debit jsonb := '[]';
  returned jsonb := '[]';
  used jsonb;
  consumed jsonb;
  receipt record;
  ingredients jsonb;
BEGIN
 DELETE FROM vd_origins.handoffs WHERE actor=b.account_id AND xid=pg_current_xact_id() RETURNING * INTO moving;
 IF jsonb_typeof(b.state->'materials') IS DISTINCT FROM 'array'
   OR jsonb_array_length(b.state->'materials')<>(SELECT count(DISTINCT value->>'lotId') FROM jsonb_array_elements(b.state->'materials'))
   THEN RAISE EXCEPTION 'E_ORIGIN_STOCK'; END IF;
 FOR delta IN SELECT * FROM (SELECT value->>'lotId' id,value prev FROM jsonb_array_elements(a.state->'materials')) l
   FULL JOIN (SELECT value->>'lotId' id,value cur FROM jsonb_array_elements(b.state->'materials')) r USING(id)
   WHERE prev IS DISTINCT FROM cur LOOP
   IF (delta.prev IS NOT NULL AND delta.cur IS NOT NULL AND delta.prev-'quantity'<>delta.cur-'quantity')
      OR (delta.cur IS NOT NULL AND (delta.cur->'quantity' IS DISTINCT FROM to_jsonb((delta.cur->>'quantity')::bigint)
        OR coalesce((delta.cur->>'quantity')::bigint,0)<=0)) THEN RAISE EXCEPTION 'E_ORIGIN_STOCK'; END IF;
   qty := coalesce((delta.cur->>'quantity')::bigint,0)-coalesce((delta.prev->>'quantity')::bigint,0);
   IF qty<0 THEN
     amount := coalesce((available->'lots'->>delta.id)::bigint,0)+qty;
     IF amount<0 OR NOT vd_values.fresh() THEN RAISE EXCEPTION 'E_ORIGIN_UNVERIFIED'; END IF;
     available := jsonb_set(available,ARRAY['lots',delta.id],to_jsonb(amount));
     debit := debit||jsonb_set(delta.prev,'{quantity}',to_jsonb(-qty));
   ELSIF qty>0 THEN
     credit := jsonb_set(delta.cur,'{quantity}',to_jsonb(qty));
     IF NOT moving.opening AND moving.lots @> jsonb_build_array(credit) THEN
       returned := returned||credit;
     ELSIF NOT EXISTS(SELECT FROM vd_values.sources(b.account_id) outcome JOIN public.meta_economy_receipts spend
       ON spend.receipt_key=replace(outcome.k,'meta:match-settle:','meta:match-spend:')
       WHERE outcome.k LIKE 'meta:match-settle:%' AND outcome.body->'ok'='false' AND spend.account_ids[1]=b.account_id
         AND spend.response->'card'=credit AND spend.response->'ok'='true' AND qty=1)
       AND (delta.prev IS NOT NULL OR vd_origins.granted(a,b,credit,c) IS NOT TRUE)
       THEN RAISE EXCEPTION 'E_ORIGIN_STOCK'; END IF;
   END IF;
 END LOOP;
 IF moving.opening THEN
   IF vd_origins.group_stock(debit)<>vd_origins.group_stock(moving.lots) THEN RAISE EXCEPTION 'E_ORIGIN_RESERVATION'; END IF;
 ELSIF moving.opening=false THEN
   IF NOT (returned @> moving.lots AND moving.lots @> returned) OR debit<>'[]' THEN RAISE EXCEPTION 'E_ORIGIN_RESERVATION'; END IF;
 ELSIF debit<>'[]' THEN
   FOR receipt IN SELECT * FROM vd_values.sources(b.account_id) LOOP
     IF receipt.kind='craft' THEN
       SELECT value->'ingredients' INTO STRICT ingredients FROM public.arsenal i CROSS JOIN jsonb_each(c->'recipes')
         WHERE i.item_id=receipt.receipt#>>'{itemIds,0}' AND i.account_id=b.account_id AND i.origin='craft'
         AND i.xmin=pg_current_xact_id()::xid AND i.def_id=value->>'defId';
       SELECT jsonb_object_agg(id,total) INTO consumed FROM (
         SELECT l->>'materialId' id,sum((l->>'quantity')::bigint) total FROM jsonb_array_elements(debit) l GROUP BY 1
       ) x;
       SELECT jsonb_agg(l-'acquiredAt') INTO used FROM jsonb_array_elements(debit) l;
       IF ingredients=consumed AND used @> (receipt.receipt->'spentMaterials')
         AND receipt.receipt->'spentMaterials' @> used AND receipt.receipt->'soulbound'=
          to_jsonb(EXISTS(SELECT FROM jsonb_array_elements(debit) l WHERE l->'soulbound'='true'))
         THEN RETURN available; END IF;
     ELSIF receipt.k LIKE 'meta:match-spend:%' AND receipt.body->'ok'='true'
       AND debit=jsonb_build_array(receipt.body->'card') AND receipt.body#>'{card,quantity}'='1' THEN RETURN available;
     ELSIF receipt.k LIKE 'corp-contribute:%' AND receipt.body->'ok'='true' THEN RETURN available;
     ELSIF receipt.k LIKE 'entitlement-revocation:%' AND receipt.body->>'status'='revoked' AND NOT EXISTS(
       SELECT FROM jsonb_array_elements(debit) l WHERE l->>'sourceId'<>receipt.body#>>'{command,originalCommandId}')
       THEN RETURN available;
     END IF;
   END LOOP;
   RAISE EXCEPTION 'E_ORIGIN_DEBIT';
 END IF;
 RETURN available;
END $$;
