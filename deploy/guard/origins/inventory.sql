-- Account rows already participate in the signed witness. Keep private limits
-- separate from their mutable representation and renew only at a checkpoint.
CREATE FUNCTION vd_origins.privileges(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('until',s->'premiumUntil','addons',coalesce(s->'premiumAddons','{}'),
   'seasons',coalesce((SELECT jsonb_object_agg(key,true) FROM jsonb_each(s->'season') WHERE value->'premium'='true'),'{}'),
   'medals',coalesce((SELECT jsonb_agg(m ORDER BY m) FROM jsonb_array_elements_text(s->'cosmetics') m
     WHERE m LIKE 'medal:%'),'[]'),'hulls',coalesce(s->'hullShards','{}'))
$$;

CREATE FUNCTION vd_origins.stock(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('blueprints',coalesce(s->'moduleBlueprints','{}'),
   'lots',coalesce((SELECT jsonb_object_agg(l->>'lotId',l->'quantity') FROM jsonb_array_elements(s->'materials') l),'{}'))
$$;
CREATE TABLE vd_origins.inventory(
 actor text PRIMARY KEY, approved text, available jsonb NOT NULL, pending boolean NOT NULL
);
INSERT INTO vd_origins.inventory
 SELECT vd_guard.digest(account_id),NULL,vd_origins.stock(NULL),true FROM public.meta_economy_accounts;

CREATE OR REPLACE FUNCTION public.vd_privileges_allowed(asset public.meta_economy_accounts)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT vd_origins.privileges(asset.state)=vd_origins.privileges(NULL) OR
   (vd_values.fresh() AND EXISTS(SELECT FROM vd_origins.inventory
      WHERE actor=vd_guard.digest(asset.account_id)
        AND approved=vd_guard.digest(vd_origins.privileges(asset.state)::text)))
$$;

CREATE FUNCTION vd_origins.hull() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.item_id LIKE 'flagship:%' AND NOT EXISTS (SELECT FROM public.meta_economy_accounts a
    WHERE a.account_id=NEW.account_id AND public.vd_privileges_allowed(a))
   THEN RAISE EXCEPTION 'E_ORIGIN_UNVERIFIED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER origin_hull BEFORE INSERT ON public.arsenal FOR EACH ROW EXECUTE FUNCTION vd_origins.hull();

-- Mirror the server's SHA-256 roll for committed module blueprints.
CREATE FUNCTION vd_origins.roll(seed text) RETURNS float8 LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT ('x'||left(vd_guard.digest(seed),8))::bit(32)::bigint::float8/4294967296
$$;
CREATE FUNCTION vd_origins.blueprint(r jsonb,policy jsonb) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  seed text := r#>>'{moduleBlueprintRoll,seed}';
  chance float8 := (r#>>'{moduleBlueprintRoll,chance}')::float8;
  tiers jsonb := policy#>'{blueprints,tiers}';
  n float8;
  tier jsonb;
BEGIN
  IF seed IS NULL OR chance IS NULL OR r#>'{moduleBlueprintRoll,policy}' IS DISTINCT FROM policy->'version'
    OR vd_origins.roll(seed)>=chance OR chance NOT IN ((policy#>>'{blueprints,firstPlaceChance}')::float8,
      (policy#>>'{blueprints,otherPlaceChance}')::float8) THEN RAISE EXCEPTION 'E_ORIGIN_BLUEPRINT'; END IF;
  SELECT vd_origins.roll(seed||':tier')*sum((value->>'weight')::float8) INTO n FROM jsonb_array_elements(tiers);
  FOR tier IN SELECT value FROM jsonb_array_elements(tiers) LOOP
    n := n-(tier->>'weight')::float8;
    IF n<0 AND r->'moduleBlueprint'=tier->'rarity' THEN RETURN tier->>'rarity'; END IF;
    EXIT WHEN n<0;
  END LOOP;
  RAISE EXCEPTION 'E_ORIGIN_BLUEPRINT';
END $$;

-- Offer identity follows the single counter increment. The catalog fixes the
-- price, quantity, duration and type. Each extension starts at the later time.
CREATE FUNCTION vd_origins.offer(before_state jsonb,after_state jsonb,r jsonb,c jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  selected jsonb;
  owned integer;
BEGIN
  SELECT value,(before_state->'counters'->>('offer:'||key))::int INTO STRICT selected,owned
    FROM jsonb_each(c#>'{store,offers}') WHERE after_state->'counters'->('offer:'||key)
      =to_jsonb(1+coalesce((before_state->'counters'->>('offer:'||key))::int,0));
  IF (selected ? 'price' AND r->'sovereignsSpent' IS DISTINCT FROM
      to_jsonb(round((selected->>'price')::numeric*(100-coalesce((selected->>'discountPercent')::int,0))/100)))
      OR coalesce(owned,0)>=(selected->>'limit')::int
    THEN RAISE EXCEPTION 'E_ORIGIN_OFFER'; END IF;
  RETURN selected;
END $$;

CREATE FUNCTION vd_origins.verify_progress(a public.meta_economy_accounts,b public.meta_economy_accounts,
    budget jsonb,rules vd_origins.rules) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  expected jsonb := vd_origins.privileges(a.state)-'medals';
  progress jsonb := vd_values.progress(a.state);
  bp jsonb := coalesce(a.state->'moduleBlueprints','{}');
  claim record;
  offer jsonb;
  addon text;
  season text;
  at_ms bigint;
  until_ms bigint;
  path text[];
  reward jsonb;
  id text;
  n integer;
  ceiling integer;
  tier text;
  original jsonb;
BEGIN
 FOR claim IN SELECT * FROM vd_values.sources(b.account_id) WITH ORDINALITY
   ORDER BY (kind IS DISTINCT FROM 'settlement'),ordinality LOOP
   reward := NULL;
   season := NULL;
   at_ms := (claim.receipt->>'at')::bigint;
   IF claim.kind='store-buy' THEN
     offer := vd_origins.offer(a.state,b.state,claim.receipt,rules.catalog);
     season := offer->>'premiumSeason';
     IF offer ? 'premiumDays' THEN
       addon := offer->>'addon';
       path := CASE WHEN addon IS NULL THEN ARRAY['until'] ELSE ARRAY['addons',addon] END;
       IF at_ms IS NULL OR abs(at_ms-extract(epoch FROM clock_timestamp())*1000)>120000
         OR (addon IS NOT NULL AND (NOT public.vd_privileges_allowed(a)
           OR coalesce((expected->>'until')::bigint,0)<=at_ms OR coalesce((expected#>>path)::bigint,0)>at_ms))
         THEN RAISE EXCEPTION 'E_ORIGIN_PREMIUM'; END IF;
       until_ms := greatest(at_ms,coalesce((expected#>>path)::bigint,0))+(offer->>'premiumDays')::bigint*86400000;
       expected := jsonb_set(expected,path,to_jsonb(until_ms));
     END IF;
   ELSIF claim.kind='premium-daily' THEN
     IF NOT public.vd_privileges_allowed(a) OR coalesce((expected->>'until')::bigint,0)<=at_ms
        OR abs(at_ms-extract(epoch FROM clock_timestamp())*1000)>120000
        THEN RAISE EXCEPTION 'E_ORIGIN_PREMIUM'; END IF;
   ELSIF claim.k LIKE 'entitlement-origin:%' THEN
     season := claim.body#>>'{product,premiumSeason}';
   ELSIF claim.k LIKE 'entitlement-revocation:%' AND claim.body->>'status'='revoked' THEN
     SELECT response->'product' INTO STRICT original FROM public.meta_economy_receipts
       WHERE receipt_key='entitlement-origin:'||(claim.body#>>'{command,originalCommandId}');
     IF original ? 'premiumSeason' THEN expected := expected #- ARRAY['seasons',original->>'premiumSeason']; END IF;
   ELSIF claim.kind='settlement' THEN
     reward := claim.receipt#>'{matchReward,collectionReward}';
     -- A final may fill a collection before it crosses the season milestone.
     progress := vd_values.apply_reward(progress,reward,'settlement');
     progress := vd_values.apply_reward(progress,claim.receipt#>'{matchReward,heroTokens}','legacy');
     IF claim.receipt ? 'moduleBlueprint' THEN
       tier := vd_origins.blueprint(claim.receipt,rules.progression);
       bp := jsonb_set(bp,ARRAY[tier],to_jsonb(coalesce((bp->>tier)::int,0)+1));
     END IF;
   ELSIF claim.k LIKE 'value:season:%' THEN
     reward := claim.body->'collection';
     IF reward IS NOT NULL THEN
       PERFORM vd_origins.match_collection('{}',reward,
         progress||jsonb_build_object('hullShards',expected->'hulls'),
         vd_origins.roll('['||to_json(b.account_id)::text||','||(claim.body->'season')::text||','||
           (claim.body->>'level')||']'),50);
       progress := vd_values.apply_reward(progress,reward,'season');
     END IF;
   ELSIF claim.k LIKE 'ava-collection:%' THEN
     reward := claim.body;
   ELSIF claim.kind='module-upgrade' AND claim.receipt#>>'{moduleUpgrade,mode}'='rarity' THEN
     tier := claim.receipt#>>'{moduleUpgrade,to}';
     n := coalesce((budget->'blueprints'->>tier)::int,0);
     IF n<=0 OR NOT vd_values.fresh() THEN RAISE EXCEPTION 'E_ORIGIN_UNVERIFIED'; END IF;
     budget := jsonb_set(budget,ARRAY['blueprints',tier],to_jsonb(n-1));
     bp := jsonb_set(bp,ARRAY[tier],to_jsonb((bp->>tier)::int-1));
   END IF;
   IF season IS NOT NULL THEN
     IF expected->'seasons' ? season OR NOT EXISTS(
       SELECT FROM jsonb_array_elements(rules.catalog->'seasons') s WHERE s->>'id'=season
         AND at_ms>=(s->>'startsAt')::bigint AND at_ms<(s->>'startsAt')::bigint+(s->>'durationDays')::bigint*86400000)
       THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
     expected := jsonb_set(expected,ARRAY['seasons',season],'true');
   END IF;
   IF reward ? 'hull' THEN
     id := reward->>'hull';
     SELECT shards INTO STRICT ceiling FROM vd_assets.catalog WHERE definition=id AND shards>0;
     n := (reward->>'hullShards')::int;
     IF n IS NULL OR n NOT BETWEEN 1 AND (CASE WHEN claim.kind='settlement' THEN 100 ELSE 50 END)
       THEN RAISE EXCEPTION 'E_ORIGIN_HULL'; END IF;
     n := coalesce((expected->'hulls'->>id)::int,0)+n;
     IF n>ceiling THEN RAISE EXCEPTION 'E_ORIGIN_HULL'; END IF;
     expected := jsonb_set(expected,ARRAY['hulls',id],to_jsonb(n));
   END IF;
 END LOOP;
 IF vd_origins.privileges(b.state)-'medals' IS DISTINCT FROM expected OR coalesce(b.state->'moduleBlueprints','{}')<>bp
    THEN RAISE EXCEPTION 'E_ORIGIN_PROGRESS'; END IF;
 RETURN budget;
END $$;
