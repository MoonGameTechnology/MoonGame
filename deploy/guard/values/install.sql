-- First installation, after vd_guard + vd_assets. The only confirmation path
-- is a successful publication by the existing independent verifier.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
SELECT pg_advisory_xact_lock(144731,31);
SELECT pg_advisory_xact_lock(144731,32);
CREATE SCHEMA vd_values AUTHORIZATION vd_schema;
ALTER FUNCTION public.vd_skills_allowed(public.meta_economy_accounts) OWNER TO vd_schema;
SET LOCAL ROLE vd_schema;
LOCK TABLE public.meta_wallets,public.meta_economy_accounts,public.meta_market_ledger,
  public.meta_economy_receipts,public.meta_market_orders,public.meta_market_listings,vd_assets.checkpoint IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE public.vd_schema_revision ADD COLUMN values_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE vd_values.budget(
  subject text NOT NULL, currency text NOT NULL CHECK(currency IN ('sovereigns','warrants')),
  amount bigint NOT NULL CHECK(amount BETWEEN 0 AND 9007199254740991),
  remaining bigint NOT NULL CHECK(remaining BETWEEN 0 AND amount),
  last_tx xid8, spent bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(subject,currency)
);
CREATE TABLE vd_values.skills(subject text PRIMARY KEY, proof text NOT NULL, pending boolean NOT NULL);
CREATE VIEW vd_values.waiting AS SELECT EXISTS(SELECT FROM vd_values.budget WHERE remaining<amount)
  OR EXISTS(SELECT FROM vd_values.skills WHERE pending) AS waiting;

CREATE FUNCTION vd_values.fresh() RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM vd_assets.checkpoint
    WHERE checked_at BETWEEN clock_timestamp()-interval '6 minutes' AND clock_timestamp()+interval '1 second')
$$;

-- Presets are choices, not entitlements. Bookkeeping changes must not invalidate a loadout.
CREATE FUNCTION vd_values.progress(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('skillRanks',coalesce(s->'skillRanks','{}'),
    'pursuitRank',coalesce(s->'pursuitRank','0'),'heroProgress',coalesce(s->'heroProgress','{}'),
    'heroCollection',coalesce(s->'heroCollection','{}'),'scientistShards',coalesce(s->'scientistShards','{}'))
$$;

CREATE OR REPLACE FUNCTION public.vd_skills_allowed(asset public.meta_economy_accounts) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT vd_values.progress(asset.state)=vd_values.progress(NULL) OR
    (vd_values.fresh() AND EXISTS(SELECT FROM vd_values.skills
      WHERE subject=vd_guard.digest(asset.account_id) AND NOT pending
        AND proof=vd_guard.digest(vd_values.progress(asset.state)::text)))
$$;
REVOKE ALL ON FUNCTION public.vd_skills_allowed(public.meta_economy_accounts) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vd_skills_allowed(public.meta_economy_accounts) TO vd_runtime;

CREATE FUNCTION vd_values.attest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT FROM (SELECT prev,lag(next) OVER (PARTITION BY entity,object_hash ORDER BY seq) predecessor
      FROM vd_guard.events WHERE entity IN ('meta_wallets','meta_economy_accounts',
        'meta_market_ledger','meta_economy_receipts')) e WHERE prev IS DISTINCT FROM predecessor
  ) THEN RAISE EXCEPTION 'E_VALUE_CHAIN'; END IF;
  -- Same verified repeatable-read snapshot. Concurrent activity either survives as
  -- a pending change or conflicts with this write and forces a fresh verification.
  INSERT INTO vd_values.budget AS b(subject,currency,amount,remaining)
    SELECT vd_guard.digest(account_id),currency,n,n FROM (
      SELECT account_id,'warrants' currency,warrants n FROM public.meta_wallets
      UNION ALL SELECT account_id,'sovereigns',coalesce((state->>'sovereigns')::bigint,0)
        FROM public.meta_economy_accounts) balances
    ON CONFLICT(subject,currency) DO UPDATE SET amount=excluded.amount,remaining=excluded.amount
      WHERE b.remaining<>excluded.amount OR b.amount<>excluded.amount;
  INSERT INTO vd_values.skills AS s
    SELECT vd_guard.digest(account_id),vd_guard.digest(vd_values.progress(state)::text),false
    FROM public.meta_economy_accounts
    ON CONFLICT(subject) DO UPDATE SET proof=excluded.proof,pending=false
      WHERE s.proof<>excluded.proof OR s.pending;
  RETURN NULL;
END $$;
CREATE TRIGGER value_publish AFTER INSERT OR UPDATE OF commitment ON vd_assets.checkpoint
  FOR EACH ROW EXECUTE FUNCTION vd_values.attest();

-- Reserve the gross debit, even when a wheel prize cancels it out. Never add
-- incoming money to remaining here. Rollback restores both balances together.
CREATE FUNCTION vd_values.charge(actor text,kind text,prior bigint,total bigint,debit bigint)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF debit<0 OR total<prior-debit OR (debit>0 AND NOT vd_values.fresh())
    THEN RAISE EXCEPTION 'E_VALUE_UNVERIFIED'; END IF;
  UPDATE vd_values.budget SET amount=total,remaining=remaining-debit,
    spent=debit+CASE WHEN last_tx=pg_current_xact_id() THEN spent ELSE 0 END,last_tx=pg_current_xact_id()
    WHERE subject=actor AND currency=kind AND amount=prior AND remaining>=debit
      AND (kind='warrants' OR last_tx IS DISTINCT FROM pg_current_xact_id());
  IF NOT FOUND THEN RAISE EXCEPTION 'E_VALUE_UNVERIFIED'; END IF;
END $$;

CREATE FUNCTION vd_values.wallet_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor text := vd_guard.digest(coalesce(NEW.account_id,OLD.account_id));
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM vd_values.budget WHERE subject=actor AND currency='warrants';
    DELETE FROM vd_values.held WHERE subject=actor;
  ELSIF TG_OP='INSERT' THEN
    IF NEW.warrants<>0 THEN RAISE EXCEPTION 'E_VALUE_SEED'; END IF;
    INSERT INTO vd_values.budget(subject,currency,amount,remaining) VALUES(actor,'warrants',0,0);
  ELSIF NEW.warrants<>OLD.warrants THEN
    PERFORM vd_values.charge(actor,'warrants',OLD.warrants,NEW.warrants,greatest(0,OLD.warrants-NEW.warrants));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER value_wallet AFTER INSERT OR UPDATE OR DELETE ON public.meta_wallets
  FOR EACH ROW EXECUTE FUNCTION vd_values.wallet_change();

-- Receipt order matters when one settlement also grants milestones. Only the
-- principal (first account), never an incidental corporation, may use the grant.
CREATE FUNCTION vd_values.sources(who text)
RETURNS TABLE(k text,body jsonb,receipt jsonb,kind text)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT r.receipt_key,r.response,r.response->'receipt',
    CASE WHEN r.response->'ok'='true' AND r.response->'receipt'->>'id'=r.receipt_key
      AND split_part(r.receipt_key,':',1)='meta'
      AND split_part(r.receipt_key,':',2)=r.response->'receipt'->>'kind'
      THEN r.response->'receipt'->>'kind' END
    FROM public.meta_economy_receipts r JOIN vd_guard.events e ON e.object_hash=vd_guard.digest(r.receipt_key)
    WHERE e.entity='meta_economy_receipts' AND e.xid=pg_current_xact_id() AND e.reason='INSERT'
      AND r.xmin=pg_current_xact_id()::xid AND r.account_ids @> ARRAY[who] AND r.account_ids[1]=who
    ORDER BY e.seq
$$;

-- Replay the protected subset, never accept a client-supplied final rank or
-- number of copies. Thresholds mirror commanderCollection and heroCardSkills.
CREATE FUNCTION vd_values.apply_reward(s jsonb,g jsonb,source text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  hero text := nullif(g->>'hero','');
  cap integer := ('{"commander":4,"ravager":3,"vanguard":2,"scientist":2,"warden":1}'::jsonb->>hero)::integer;
  scientist text := g->>'scientist';
  ability text := g->'skillCard'->>'id';
  entry jsonb;
  stars integer;
  copies integer;
  shards integer;
  n integer;
  need integer;
  used integer;
BEGIN
  IF g IS NULL THEN RETURN s; END IF;
  IF g ? 'skillCard' OR g ? 'pursuitRank' THEN
    IF source<>'settlement' OR (g ? 'skillCard' AND g ? 'pursuitRank') THEN
      RAISE EXCEPTION 'E_VALUE_CARD';
    END IF;
    IF g ? 'pursuitRank' THEN
      n := (s->>'pursuitRank')::integer+1;
      IF n NOT BETWEEN 1 AND 4 OR g->'pursuitRank' IS DISTINCT FROM to_jsonb(n)
        THEN RAISE EXCEPTION 'E_VALUE_CARD'; END IF;
      s := jsonb_set(s,'{pursuitRank}',to_jsonb(n));
    ELSE
      n := coalesce((s->'skillRanks'->>ability)::integer,0)+1;
      IF ability IS NULL OR ability NOT IN ('rally','scan','bulwark','annihilate','recall','corridor',
        'warp_jump','decoy_signal','rally_beacon','vanguard_impulse','field_lab')
        OR n NOT BETWEEN 1 AND 4 OR g->'skillCard'->'rank' IS DISTINCT FROM to_jsonb(n)
        THEN RAISE EXCEPTION 'E_VALUE_CARD'; END IF;
      s := jsonb_set(s,ARRAY['skillRanks',ability],to_jsonb(n));
    END IF;
  END IF;
  IF scientist IS NOT NULL THEN
    n := coalesce((s->'scientistShards'->>scientist)::integer,0);
    shards := ('{"bastion_marshal":100,"industrial_architect":200,"wing_commodore":200,
      "void_admiral":300,"ordnance_savant":300,"polymath":400,"viceroy":400}'::jsonb->>scientist)::integer;
    -- Once all heroes are complete the collection receipt records zero
    -- hero shards. The scientist can still receive a partial or full drop.
    IF shards IS NULL OR n>=shards OR NOT EXISTS(
      SELECT FROM unnest(CASE WHEN source='graduation' THEN ARRAY[shards]
        WHEN source='season' THEN ARRAY[50] WHEN hero IS NULL THEN ARRAY[20,30,40,100]
        ELSE ARRAY[coalesce(nullif((g->>'shards')::integer,0),100)] END) drop_size
      WHERE g->'scientistShards'=to_jsonb(least(shards-n,drop_size)))
      THEN RAISE EXCEPTION 'E_VALUE_SCIENTIST'; END IF;
    s := jsonb_set(s,ARRAY['scientistShards',scientist],to_jsonb(n+(g->>'scientistShards')::integer));
  END IF;
  IF hero IS NULL THEN RETURN s; END IF;
  IF cap IS NULL OR source='graduation' THEN RAISE EXCEPTION 'E_VALUE_HERO'; END IF;
  IF source='legacy' THEN
    entry := coalesce(s->'heroProgress'->hero,'{"stars":1,"tokens":0}');
    n := (g->>'count')::integer;
    IF n IS NULL OR n<=0 THEN RAISE EXCEPTION 'E_VALUE_HERO'; END IF;
    RETURN jsonb_set(s,ARRAY['heroProgress',hero],
      jsonb_set(entry,'{tokens}',to_jsonb((entry->>'tokens')::integer+n)));
  END IF;
  entry := coalesce(s->'heroCollection'->hero,jsonb_build_object('stars',(hero='commander')::int,
    'shards',0,'copies','{}'::jsonb));
  stars := (entry->>'stars')::integer;
  IF stars>=cap THEN RAISE EXCEPTION 'E_VALUE_HERO'; END IF;
  IF source='merge' THEN
    IF stars<1 OR g->'from' IS DISTINCT FROM to_jsonb(stars) THEN RAISE EXCEPTION 'E_VALUE_MERGE'; END IF;
    need := stars+1;
    FOR r IN REVERSE stars..1 LOOP
      copies := coalesce((entry->'copies'->>r::text)::integer,0);
      used := least(copies,need);
      entry := jsonb_set(entry,ARRAY['copies',r::text],to_jsonb(copies-used));
      need := (need-used)*(r+1);
    END LOOP;
    IF need<>0 THEN RAISE EXCEPTION 'E_VALUE_MERGE'; END IF;
    entry := jsonb_set(entry,'{stars}',to_jsonb(stars+1));
  ELSE
    shards := (g->>'shards')::integer;
    copies := (g->>'copies')::integer;
    IF shards IS NULL OR copies IS NULL OR NOT (
      (source='season' AND shards=50 AND copies=0) OR
      (source='settlement' AND ((shards IN (20,30,40) AND copies=0) OR (shards=0 AND copies=1))))
      THEN RAISE EXCEPTION 'E_VALUE_HERO'; END IF;
    shards := shards+(entry->>'shards')::integer;
    copies := copies+shards/100;
    entry := jsonb_set(entry,'{shards}',to_jsonb(shards%100));
    IF copies>0 THEN
      entry := jsonb_set(entry,'{stars}',to_jsonb(greatest(stars,1)));
      entry := jsonb_set(entry,'{copies,1}',to_jsonb(coalesce((entry->'copies'->>'1')::integer,0)
        +copies-(stars=0)::int));
    END IF;
  END IF;
  RETURN jsonb_set(s,ARRAY['heroCollection',hero],entry);
END $$;

CREATE TABLE vd_values.policy AS
SELECT (c#>>'{likes,giverSovereigns}')::bigint AS likes,
  (c#>>'{store,premium,dailySovereigns}')::bigint AS premium,
  (c#>>'{store,cardWheel,price}')::bigint AS wheel,
  c#>'{store,cardWheel,currencyPrizes}' AS prizes, c#>'{medals,grades}' AS medals,
  (c#>>'{commerce,firstPackFactor}')::numeric AS first_pack, c->'seasons' AS seasons
FROM (SELECT current_setting('averion.economy')::jsonb c) config;

-- BEGIN shared account guard
CREATE OR REPLACE FUNCTION vd_values.account_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor text := vd_guard.digest(coalesce(NEW.account_id,OLD.account_id));
  prior bigint := coalesce((OLD.state->>'sovereigns')::bigint,0);
  total bigint := coalesce((NEW.state->>'sovereigns')::bigint,0);
  expected jsonb := vd_values.progress(OLD.state);
  saved jsonb := vd_values.progress(NEW.state);
  credit bigint := 0;
  debit bigint := 0;
  n bigint;
  m jsonb;
  track text;
  season jsonb;
  milestone text;
  rec record;
  rules vd_values.policy%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM vd_values.budget WHERE subject=actor AND currency='sovereigns';
    DELETE FROM vd_values.skills WHERE subject=actor;
    RETURN NULL;
  END IF;
  IF TG_OP='INSERT' THEN
    IF total<>0 OR saved<>vd_values.progress(NULL) THEN RAISE EXCEPTION 'E_VALUE_SEED'; END IF;
    INSERT INTO vd_values.budget(subject,currency,amount,remaining) VALUES(actor,'sovereigns',0,0);
    INSERT INTO vd_values.skills VALUES(actor,vd_guard.digest(saved::text),false);
    RETURN NULL;
  END IF;
  IF total=prior AND saved=expected AND NOT EXISTS(SELECT FROM vd_guard.events e
    WHERE e.entity='meta_economy_receipts' AND e.xid=pg_current_xact_id() AND actor=ANY(e.subjects))
    THEN RETURN NULL; END IF;
  SELECT * INTO STRICT rules FROM vd_values.policy;
  -- The settlement reward is applied before its nested season milestones,
  -- even though its outer receipt is saved last.
  FOR rec IN SELECT * FROM vd_values.sources(NEW.account_id) WITH ORDINALITY
    ORDER BY (kind IS DISTINCT FROM 'settlement'),ordinality LOOP
    IF rec.kind IN ('store-spin','store-buy','corp-style-buy') THEN
      n := coalesce((rec.receipt->>'sovereignsSpent')::bigint,0);
      IF n<0 OR (rec.kind='store-spin' AND n IS DISTINCT FROM rules.wheel)
        THEN RAISE EXCEPTION 'E_VALUE_PRICE'; END IF;
      debit := debit+n;
    END IF;
    IF rec.kind IN ('premium-daily','like-reward','training-lesson','medal-reward','store-spin','settlement') THEN
      n := coalesce((rec.receipt->>'sovereignsGranted')::bigint,0);
      IF n<0 OR (rec.kind='premium-daily' AND n IS DISTINCT FROM rules.premium)
        OR (rec.kind='like-reward' AND n IS DISTINCT FROM rules.likes)
        OR (rec.kind='store-spin' AND n>0 AND NOT EXISTS (
          SELECT FROM jsonb_array_elements(rules.prizes) p WHERE (p->>'amount')::bigint=n))
        THEN RAISE EXCEPTION 'E_VALUE_AMOUNT'; END IF;
      IF rec.kind='like-reward' AND NOT EXISTS(SELECT FROM public.match_likes l
          WHERE l.from_id=NEW.account_id AND l.to_id<>l.from_id AND rec.k='meta:like-reward:'||
            vd_guard.digest('['||to_json(l.from_id)::text||','||to_json('like:'||l.match_id||':'||l.to_id)::text||']'))
        THEN RAISE EXCEPTION 'E_VALUE_LIKE'; END IF;
      IF rec.kind='premium-daily' THEN
        milestone := 'premium-daily:'||((rec.receipt->>'at')::bigint/86400000)::text;
        IF OLD.state->'counters' ? milestone OR NEW.state->'counters'->milestone IS DISTINCT FROM '1'::jsonb
          THEN RAISE EXCEPTION 'E_VALUE_DAILY'; END IF;
      END IF;
      credit := credit+n;
      m := rec.receipt->'matchReward';
      IF rec.kind='settlement' AND m IS NULL AND n<>0 THEN RAISE EXCEPTION 'E_VALUE_SCORE'; END IF;
      IF rec.kind='settlement' AND m IS NOT NULL THEN
        -- Recreate metaSettlementReceiptKey from the newly finalized operation.
        -- JSON compact arrays here contain only validated IDs and a numeric zero.
        IF NOT EXISTS(SELECT FROM jsonb_each(NEW.state->'operations') op
          WHERE NOT (coalesce(OLD.state->'operations','{}') ? op.key)
            AND op.value->'finalized'='true' AND op.value->>'policyVersion'='match-final-'||(m->>'version')
            AND rec.k='meta:settlement:'||vd_guard.digest('['||to_json(NEW.account_id)::text||',"'||
              vd_guard.digest('['||to_json(op.key)::text||',"final",0]')||'"]'))
          THEN RAISE EXCEPTION 'E_VALUE_SETTLEMENT'; END IF;
        IF m->>'reason' IN ('active','eliminated') THEN
          IF n IS DISTINCT FROM least((m->>'maxSovereigns')::bigint,
            (m->>'score')::bigint/(m->>'scoreDivisor')::bigint) THEN RAISE EXCEPTION 'E_VALUE_SCORE'; END IF;
          IF (m->>'killWarrants')::bigint IS DISTINCT FROM
               (m->>'kills')::bigint/(m->>'killsPerWarrant')::bigint
             OR (rec.receipt->>'warrants')::bigint IS DISTINCT FROM
               (m->>'baseWarrants')::bigint+(m->>'killWarrants')::bigint
            THEN RAISE EXCEPTION 'E_VALUE_SCORE'; END IF;
          expected := vd_values.apply_reward(expected,m->'collectionReward','settlement');
          expected := vd_values.apply_reward(expected,m->'heroTokens','legacy');
        ELSIF n<>0 OR (rec.receipt->>'warrants')::bigint<>0 THEN RAISE EXCEPTION 'E_VALUE_SCORE'; END IF;
      END IF;
    ELSIF rec.kind='graduation-reward' THEN
      IF OLD.state#>'{counters,training:graduation}' IS DISTINCT FROM '1'::jsonb
         OR OLD.state->'counters' ? 'graduation:reward'
         OR NEW.state#>'{counters,graduation:reward}' IS DISTINCT FROM '1'::jsonb
         OR NOT EXISTS(SELECT FROM public.arsenal WHERE account_id=NEW.account_id AND origin='academy'
              AND xmin=pg_current_xact_id()::xid AND item_id='academy:'||NEW.account_id||':graduation:module'
              AND def_id=rec.receipt#>>'{graduation,module}')
        THEN RAISE EXCEPTION 'E_VALUE_ACADEMY'; END IF;
      expected := vd_values.apply_reward(expected,rec.receipt->'graduation','graduation');
    ELSIF rec.k LIKE 'value:season:%' THEN
      SELECT c INTO STRICT season FROM jsonb_array_elements(rules.seasons) c WHERE c->>'id'=rec.body->>'season';
      n := (rec.body->>'level')::integer;
      track := rec.body->>'track';
      IF n>(season->>'levels')::integer THEN
        milestone := 'overflow:'||(n-(season->>'levels')::integer);
        m := season#>'{overflow,reward}';
      ELSE
        milestone := track||':'||n;
        SELECT c->track INTO STRICT m FROM jsonb_array_elements(season->'milestones') c WHERE (c->>'level')::integer=n;
      END IF;
      IF track NOT IN ('free','premium') OR m IS NULL OR m->'warrants' IS DISTINCT FROM rec.body->'warrants'
        OR (rec.body ? 'collection' AND (track<>'free' OR n NOT IN (10,30)))
        OR OLD.state->'season'->(season->>'id')->'claimed' ? milestone
        OR (NEW.state->'season'->(season->>'id')->'claimed' ? milestone) IS NOT TRUE
        OR rec.k IS DISTINCT FROM 'value:season:'||vd_guard.digest('['||to_json(NEW.account_id)::text||','||
          to_json(season->>'id')::text||','||to_json(track)::text||','||n||']')
        THEN RAISE EXCEPTION 'E_VALUE_SEASON'; END IF;
      expected := vd_values.apply_reward(expected,rec.body->'collection','season');
    ELSIF rec.k LIKE 'ava-collection:%' AND to_regnamespace('vd_origins') IS NOT NULL THEN
      PERFORM vd_origins.ava_source(NEW.account_id,rec.k,rec.body,OLD.state);
      expected := vd_values.apply_reward(expected,rec.body,'settlement');
    ELSIF rec.k LIKE 'value:merge:%' THEN
      IF NOT public.vd_skills_allowed(OLD) THEN RAISE EXCEPTION 'E_VALUE_UNVERIFIED'; END IF;
      expected := vd_values.apply_reward(expected,rec.body,'merge');
    ELSIF rec.k LIKE 'value:medal:%' THEN
      milestone := rec.body->>'counter';
      IF OLD.state->'counters' ? milestone OR NEW.state->'counters'->milestone IS DISTINCT FROM '1'::jsonb
        OR NOT EXISTS (SELECT FROM jsonb_each(rules.medals) WHERE value=rec.body-'counter'
           AND milestone LIKE 'medal:season_%:'||key)
        THEN RAISE EXCEPTION 'E_VALUE_MEDAL'; END IF;
      credit := credit+(rec.body->>'sovereigns')::bigint;
    ELSIF rec.k LIKE 'mail-claim:%' AND rec.body->'ok'='true' THEN
      IF NOT EXISTS (SELECT FROM jsonb_array_elements(OLD.state->'mailbox') l
         JOIN jsonb_array_elements(NEW.state->'mailbox') c ON l->>'id'=c->>'id'
         WHERE l->>'id'=rec.body->>'id' AND NOT l ? 'claimedAt' AND c ? 'claimedAt'
           AND l->'sovereigns'=rec.body->'sovereigns' AND l->'warrants'=rec.body->'warrants')
        THEN RAISE EXCEPTION 'E_VALUE_MAIL'; END IF;
      credit := credit+(rec.body->>'sovereigns')::bigint;
    ELSIF rec.k LIKE 'meta:match-spend:%' AND rec.body->'ok'='true' THEN
      n := (rec.body->>'amount')::bigint;
      IF n<0 THEN RAISE EXCEPTION 'E_VALUE_PRICE'; END IF;
      debit := debit+n;
    ELSIF rec.k LIKE 'meta:match-settle:%' AND rec.body->'ok'='false' THEN
      IF NOT EXISTS(SELECT FROM public.meta_economy_receipts r WHERE
        r.receipt_key=replace(rec.k,'meta:match-settle:','meta:match-spend:')
        AND r.account_ids[1]=NEW.account_id AND r.response->'ok'='true'
        AND r.response->'amount'=rec.body->'refunded') THEN RAISE EXCEPTION 'E_VALUE_REFUND'; END IF;
      credit := credit+(rec.body->>'refunded')::bigint;
    ELSIF rec.k LIKE 'entitlement-origin:%' AND rec.body->'product' ? 'sovereigns' THEN
      m := rec.body->'product';
      n := (m->>'sovereigns')::bigint+coalesce((m->>'bonusSovereigns')::bigint,0);
      IF NOT (OLD.state->'counters' ? 'first-pack') THEN n := floor(n*rules.first_pack); END IF;
      IF n IS DISTINCT FROM (NEW.state->'counters'->>('pack-credit:'||(rec.body->'command'->>'commandId')))::bigint
        THEN RAISE EXCEPTION 'E_VALUE_PACK'; END IF;
      credit := credit+n;
    ELSIF rec.k LIKE 'entitlement-revocation:%' AND rec.body->>'status'='revoked' THEN
      debit := debit+(rec.body->>'sovereigns')::bigint;
    END IF;
  END LOOP;
  IF credit<0 OR total IS DISTINCT FROM prior+credit-debit THEN RAISE EXCEPTION 'E_VALUE_AMOUNT'; END IF;
  IF saved IS DISTINCT FROM expected THEN RAISE EXCEPTION 'E_VALUE_PROGRESS'; END IF;
  IF total<>prior OR debit>0 OR saved<>vd_values.progress(OLD.state) THEN
    PERFORM vd_values.charge(actor,'sovereigns',prior,total,debit);
  END IF;
  IF saved<>vd_values.progress(OLD.state) THEN
    UPDATE vd_values.skills SET pending=true WHERE subject=actor;
    IF NOT FOUND THEN RAISE EXCEPTION 'E_VALUE_PROGRESS'; END IF;
  END IF;
  RETURN NULL;
END $$;
-- END shared account guard
CREATE TRIGGER value_account AFTER INSERT OR UPDATE OR DELETE ON public.meta_economy_accounts
  FOR EACH ROW EXECUTE FUNCTION vd_values.account_change();

-- Escrow carries value across transactions. A refund or an auction award must
-- consume the outstanding hold, not merely point to an old ledger entry.
CREATE TABLE vd_values.held(
  category text NOT NULL, listing text NOT NULL, subject text NOT NULL,
  amount bigint NOT NULL CHECK(amount>=0), PRIMARY KEY(category,listing,subject)
);
INSERT INTO vd_values.held
  SELECT 'order',id,vd_guard.digest(account_id),price*(quantity-filled) FROM public.meta_market_orders
  UNION ALL SELECT 'bid',id,vd_guard.digest(bid_account),bid_amount FROM public.meta_market_listings
    WHERE bid_account IS NOT NULL;
DO $$ BEGIN
  IF EXISTS(SELECT FROM vd_values.held h WHERE h.amount>coalesce((
    SELECT -sum(l.delta) FROM public.meta_market_ledger l
      WHERE l.listing_id=h.listing AND vd_guard.digest(l.account_id)=h.subject
        AND l.reason IN (h.category||'-hold',h.category||'-refund')),0))
    THEN RAISE EXCEPTION 'E_VALUE_ESCROW'; END IF;
END $$;

CREATE FUNCTION vd_values.release_hold(category_ text,listing_ text,actor text,n bigint)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  UPDATE vd_values.held SET amount=amount-n WHERE category=category_ AND listing=listing_
    AND subject=actor AND amount>=n AND n>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'E_VALUE_ESCROW'; END IF;
  DELETE FROM vd_values.held WHERE category=category_ AND listing=listing_ AND subject=actor AND amount=0;
END $$;

-- Runs after asset_order has bound a filled lot to its buyer. A cancellation
-- instead returns the remaining hold in one order-refund ledger entry.
CREATE FUNCTION vd_values.order_fill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' OR (OLD.filled+1=OLD.quantity AND EXISTS(
    SELECT FROM vd_assets.closed_lots WHERE xid=pg_current_xact_id() AND order_buyer=vd_guard.digest(OLD.account_id)))
    THEN PERFORM vd_values.release_hold('order',OLD.id,vd_guard.digest(OLD.account_id),OLD.price);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER value_order AFTER UPDATE OR DELETE ON public.meta_market_orders
  FOR EACH ROW EXECUTE FUNCTION vd_values.order_fill();

CREATE FUNCTION vd_values.reserve() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.reason IN ('order-hold','bid-hold') THEN
    IF NEW.delta>=0 THEN RAISE EXCEPTION 'E_VALUE_ESCROW'; END IF;
    INSERT INTO vd_values.held VALUES(split_part(NEW.reason,'-',1),NEW.listing_id,
      vd_guard.digest(NEW.account_id),-NEW.delta);
  ELSIF NEW.reason='bid-refund' THEN
    PERFORM vd_values.release_hold('bid',NEW.listing_id,vd_guard.digest(NEW.account_id),NEW.delta);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER value_reserve AFTER INSERT ON public.meta_market_ledger
  FOR EACH ROW EXECUTE FUNCTION vd_values.reserve();

CREATE FUNCTION vd_values.ledger_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor text := vd_guard.digest(NEW.account_id);
  tx xid8 := pg_current_xact_id();
  expected bigint;
  actual bigint;
  buyer text;
  paid bigint;
BEGIN
  IF NEW.delta<0 THEN
    SELECT -sum(delta) INTO actual FROM public.meta_market_ledger
      WHERE xmin=tx::xid AND account_id=NEW.account_id AND delta<0;
    IF NEW.reason NOT IN ('module-upgrade','purchase','order-hold','bid-hold') OR NOT EXISTS(
      SELECT FROM vd_values.budget WHERE subject=actor AND currency='warrants' AND last_tx=tx AND spent=actual)
      THEN RAISE EXCEPTION 'E_VALUE_DEBIT'; END IF;
    IF NEW.reason='module-upgrade' AND NOT EXISTS(SELECT FROM vd_values.sources(NEW.account_id)
      WHERE kind='module-upgrade' AND k=NEW.listing_id AND (receipt#>>'{moduleUpgrade,warrants}')::bigint=-NEW.delta)
      THEN RAISE EXCEPTION 'E_VALUE_DEBIT'; END IF;
  ELSIF NEW.reason='fee' AND NEW.account_id='system' THEN RETURN NULL;
  ELSIF NEW.reason='seed' AND NEW.delta=0 THEN RETURN NULL;
  ELSIF NEW.reason='bid-refund' THEN RETURN NULL; -- consumed at insertion
  ELSIF NEW.reason='order-refund' THEN
    -- Change on a fill is validated against the bid and listing by asset_order.
    IF NOT EXISTS(SELECT FROM vd_assets.closed_lots
      WHERE xid=tx AND listing=NEW.listing_id AND order_buyer=actor) THEN
      PERFORM vd_values.release_hold('order',NEW.listing_id,actor,NEW.delta);
    END IF;
  ELSIF NEW.reason='sale' THEN
    SELECT NEW.delta+delta INTO STRICT paid FROM public.meta_market_ledger
      WHERE listing_id=NEW.listing_id AND xmin=tx::xid AND reason='fee' AND account_id='system';
    IF paid<=0 OR (SELECT count(*) FROM public.meta_market_ledger
      WHERE listing_id=NEW.listing_id AND xmin=tx::xid AND reason='sale')<>1
      THEN RAISE EXCEPTION 'E_VALUE_SALE'; END IF;
    SELECT vd_guard.digest(a.account_id) INTO buyer FROM vd_assets.closed_lots c
      JOIN public.arsenal a ON c.asset=vd_guard.digest(a.item_id) AND a.xmin=tx::xid
      WHERE c.listing=NEW.listing_id AND c.xid=tx AND c.seller=actor AND c.auction AND a.account_id<>NEW.account_id;
    IF buyer IS NOT NULL THEN
      PERFORM vd_values.release_hold('bid',NEW.listing_id,buyer,paid);
    ELSIF NOT EXISTS(SELECT FROM vd_assets.closed_lots WHERE listing=NEW.listing_id AND xid=tx
        AND seller=actor AND order_buyer IS NOT NULL AND paid=price)
      AND NOT EXISTS(SELECT FROM public.meta_market_ledger WHERE listing_id=NEW.listing_id
        AND account_id<>NEW.account_id AND xmin=tx::xid AND reason='purchase' AND delta=-paid)
      THEN RAISE EXCEPTION 'E_VALUE_SALE'; END IF;
  ELSE
    SELECT sum(CASE
      WHEN NEW.reason='match_reward' AND kind='settlement' THEN (receipt->>'warrants')::bigint
      WHEN NEW.reason='wheel_prize' AND kind='store-spin' AND k=NEW.listing_id THEN (receipt->>'warrants')::bigint
      WHEN NEW.reason='medal_reward' AND kind IN ('medal-reward','training-lesson') THEN (receipt->>'warrants')::bigint
      WHEN NEW.reason='medal_reward' AND k LIKE 'value:medal:%' THEN (body->>'warrants')::bigint
      WHEN NEW.reason='season_reward' AND k LIKE 'value:season:%' THEN (body->>'warrants')::bigint
      WHEN NEW.reason='mail' AND k LIKE 'mail-claim:%' AND body->'ok'='true' AND body->>'id'=NEW.listing_id
        THEN (body->>'warrants')::bigint END) INTO expected FROM vd_values.sources(NEW.account_id);
    SELECT sum(delta) INTO actual FROM public.meta_market_ledger WHERE xmin=tx::xid
      AND reason=NEW.reason AND account_id=NEW.account_id;
    IF expected IS DISTINCT FROM actual OR NOT EXISTS(SELECT FROM public.meta_economy_accounts
         WHERE account_id=NEW.account_id AND xmin=tx::xid)
      THEN RAISE EXCEPTION 'E_VALUE_CREDIT'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER value_ledger AFTER INSERT ON public.meta_market_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vd_values.ledger_change();

REVOKE ALL ON SCHEMA vd_values FROM PUBLIC,vd_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA vd_values FROM PUBLIC,vd_runtime;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_values FROM PUBLIC,vd_runtime;
GRANT USAGE ON SCHEMA vd_values TO vd_attestor;
GRANT SELECT ON vd_values.waiting TO vd_attestor;
DO $initial$
DECLARE sample jsonb := current_setting('averion.approval')::jsonb;
BEGIN
  PERFORM vd_assets.publish(sample->>'digest',sample->>'policy',(sample->>'at')::bigint);
  IF EXISTS(SELECT FROM public.meta_economy_accounts a WHERE NOT public.vd_skills_allowed(a))
     OR (SELECT waiting FROM vd_values.waiting)
     OR NOT EXISTS (SELECT FROM vd_values.policy WHERE likes>=0 AND premium>=0 AND wheel>0
        AND prizes IS NOT NULL AND medals IS NOT NULL AND first_pack>=1)
    THEN RAISE EXCEPTION 'E_VALUE_GATE'; END IF;
END $initial$;
COMMIT;
