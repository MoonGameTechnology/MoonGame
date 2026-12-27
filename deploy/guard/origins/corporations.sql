-- Game owns shared materials. The corporate service owns buildings, AvA and
-- influence. Either side can run against its own copy of the public schema.
LOCK TABLE public.corps,public.ava_challenges,public.ava_results,public.corp_audit,
  public.corp_build_payments IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE vd_origins.corp_catalog(
  buildings jsonb NOT NULL, recipes jsonb NOT NULL, formats jsonb NOT NULL,
  CHECK (jsonb_array_length(buildings)>0 AND jsonb_array_length(recipes)>0 AND
    jsonb_array_length(formats->'formats')>0 AND formats->'economy' ? 'startInfluence')
);
INSERT INTO vd_origins.corp_catalog SELECT current_setting('averion.corp_buildings')::jsonb->'buildings',
  current_setting('averion.corp_recipes')::jsonb,current_setting('averion.ava_formats')::jsonb;

CREATE FUNCTION vd_origins.treasury(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('available',coalesce(s#>'{corpMaterials,available}','{}'),
                            'pending',s#>'{corpMaterials,pending}')
$$;
CREATE FUNCTION vd_origins.influence(c public.corps) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('influence',c.influence,'infrastructure',c.infrastructure)
$$;
CREATE FUNCTION vd_origins.stake(c public.ava_challenges) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_array(c.challenger_corp,c.target_corp,c.cost,c.format,c.status,c.challenger_rating,c.target_rating)
$$;
CREATE VIEW vd_origins.corporation_rows(kind,subject,payload) AS
  SELECT 'treasury',account_id,vd_origins.treasury(state)
    FROM public.meta_economy_accounts WHERE account_id LIKE 'corp:%'
  UNION ALL SELECT 'influence',c.id,vd_origins.influence(c) FROM public.corps c
  UNION ALL SELECT 'stake',c.id,vd_origins.stake(c) FROM public.ava_challenges c;

-- Only publication replenishes these limits. Credits do not freeze previously
-- confirmed stock. Deleting a corporation retires its budget in the same commit.
CREATE TABLE vd_origins.corp_budget(
  corp text NOT NULL, currency text NOT NULL, remaining bigint NOT NULL CHECK(remaining BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(corp,currency)
);
CREATE FUNCTION vd_origins.publish_corporations() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  INSERT INTO vd_origins.corp_budget AS b(corp,currency,remaining)
    SELECT CASE WHEN r.kind='treasury' THEN substr(r.subject,6) ELSE r.subject END,s.key,s.value::bigint
    FROM vd_origins.corporation_rows r CROSS JOIN LATERAL jsonb_each(
      CASE WHEN r.kind='treasury' THEN r.payload->'available'
           WHEN r.kind='influence' THEN jsonb_build_object('influence',r.payload->'influence')
           ELSE '{}' END) s
    WHERE vd_origins.approved(r.kind,r.subject,r.payload)
      AND ((r.kind='influence' AND s.key='influence') OR
        (r.kind='treasury' AND s.key IN ('construction_blocks','engineering_kits','command_cores')))
    ON CONFLICT(corp,currency) DO UPDATE SET remaining=excluded.remaining
      WHERE b.remaining<>excluded.remaining
$$;

-- Savepoints under createCorporateServices have distinct tuple xmins. Collect
-- actual deltas, source deltas and gross charges by top-level transaction, then
-- reconcile once at commit. Source and balance updates can arrive in either order.
CREATE TABLE vd_origins.corp_changes(
  tx xid8 NOT NULL DEFAULT pg_current_xact_id(), corp text NOT NULL, currency text NOT NULL,
  actual bigint NOT NULL DEFAULT 0, expected bigint NOT NULL DEFAULT 0, charge bigint NOT NULL DEFAULT 0,
  audited bigint NOT NULL DEFAULT 0, founded boolean NOT NULL DEFAULT false, PRIMARY KEY(tx,corp,currency)
);
CREATE FUNCTION vd_origins.movement(who text,asset text,delta bigint,source bigint,log_delta bigint DEFAULT 0)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  INSERT INTO vd_origins.corp_changes AS c(corp,currency,actual,expected,charge,audited)
    VALUES(who,asset,delta,source,greatest(-source,0),log_delta)
    ON CONFLICT(tx,corp,currency) DO UPDATE SET actual=c.actual+excluded.actual,
      expected=c.expected+excluded.expected,charge=c.charge+excluded.charge,audited=c.audited+excluded.audited
$$;
CREATE FUNCTION vd_origins.finish_corporation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE m vd_origins.corp_changes;
BEGIN
  DELETE FROM vd_origins.corp_changes WHERE (tx,corp,currency)=(NEW.tx,NEW.corp,NEW.currency) RETURNING * INTO STRICT m;
  -- Disbanded parties have no balance to award when an outstanding war ends.
  IF m.currency='influence' AND NOT EXISTS(SELECT FROM public.corps WHERE id=m.corp) THEN RETURN NULL; END IF;
  IF m.actual<>m.expected OR (m.currency='influence' AND m.actual<>m.audited)
    THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
  IF m.charge>0 THEN
    UPDATE vd_origins.corp_budget SET remaining=remaining-m.charge
      WHERE corp=m.corp AND currency=m.currency AND remaining>=m.charge AND vd_values.fresh();
    IF NOT FOUND THEN RAISE EXCEPTION 'E_CORP_UNVERIFIED'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER corporation_balanced AFTER INSERT ON vd_origins.corp_changes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION vd_origins.finish_corporation();

CREATE FUNCTION vd_origins.building(building_id text,idx integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT b->'levels'->idx FROM vd_origins.corp_catalog c,jsonb_array_elements(c.buildings) b
    WHERE b->>'id'=building_id AND idx>=0
$$;

-- Replay updateCorpInfrastructure's two accrual intervals with integer carry.
-- A newly ordered building cannot earn anything before its confirmed deadline.
CREATE FUNCTION vd_origins.buildings(who text,prior jsonb,updated jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  stamp bigint := (updated->>'accruedAt')::bigint;
  previous bigint := coalesce((prior->>'accruedAt')::bigint,stamp);
  carry bigint := coalesce((prior->>'remainder')::bigint,0);
  levels jsonb := coalesce(prior->'levels','{}');
  job jsonb := nullif(prior->'construction','null');
  requested jsonb := nullif(updated->'construction','null');
  until_at bigint;
  income bigint;
  discount bigint;
  name text;
  idx integer;
  spec jsonb;
BEGIN
  IF stamp IS NULL OR stamp<previous OR stamp<0 OR stamp>floor(extract(epoch FROM clock_timestamp())*1000)+1000
    OR (prior IS NULL AND stamp<floor(extract(epoch FROM clock_timestamp())*1000)-120000)
    THEN RAISE EXCEPTION 'E_CORP_ACCRUAL'; END IF;
  LOOP
    until_at := least(stamp,(job->>'completesAt')::bigint);
    SELECT coalesce(sum((d->>'influencePerDay')::bigint),0),least(50,coalesce(sum((d->>'constructionReduction')::bigint),0))
      INTO income,discount FROM (
        SELECT vd_origins.building(key,value::integer-1) d FROM jsonb_each(levels)
      ) effects;
    carry := carry+(until_at-previous)*income;
    IF carry>=86400000 THEN
      PERFORM vd_origins.movement(who,'influence',0,carry/86400000);
    END IF;
    carry := carry%86400000;
    EXIT WHEN job IS NULL OR (job->>'completesAt')::bigint>stamp;
    levels := levels||jsonb_build_object(job->>'buildingId',job->'level');
    job := NULL;
    previous := until_at;
  END LOOP;
  IF job IS NULL AND requested IS NOT NULL THEN
    name := requested->>'buildingId';
    idx := coalesce((levels->>name)::integer,0);
    spec := vd_origins.building(name,idx);
    IF spec IS NULL OR (spec->>'headquarters')::integer>coalesce((levels->>'headquarters')::integer,0)
      THEN RAISE EXCEPTION 'E_CORP_BUILDING'; END IF;
    job := jsonb_build_object('buildingId',name,'level',idx+1,'startedAt',stamp,'cost',spec->'cost',
      'completesAt',stamp+((spec->>'durationMs')::bigint*(100-discount)+99)/100);
    IF (spec->>'cost')::bigint>0 THEN
      IF NOT EXISTS(SELECT FROM public.corp_build_payments p WHERE p.corp_id=who AND p.result IS NULL
        AND p.ticket#>>'{order,buildingId}'=name AND p.ticket#>'{order,expectedLevel}'=to_jsonb(idx)
        AND p.ticket->'materials'=spec->'materials') THEN RAISE EXCEPTION 'E_CORP_PAYMENT'; END IF;
      PERFORM vd_origins.movement(who,'influence',0,-(spec->>'cost')::bigint);
    END IF;
  END IF;
  IF updated IS DISTINCT FROM jsonb_build_object('levels',levels,'construction',job,'accruedAt',stamp,'remainder',carry)
    THEN RAISE EXCEPTION 'E_CORP_ACCRUAL'; END IF;
END $$;

CREATE FUNCTION vd_origins.corporation_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who text := coalesce(NEW.id,OLD.id);
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM vd_origins.corp_budget WHERE corp=who AND currency='influence';
  ELSIF TG_OP='INSERT' THEN
    IF NEW.influence<>0 OR NEW.infrastructure IS NOT NULL THEN RAISE EXCEPTION 'E_CORP_SEED'; END IF;
    INSERT INTO vd_origins.corp_changes(corp,currency,founded) VALUES(who,'influence',true);
  ELSE
    IF OLD.id<>who OR NEW.influence NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'E_CORP_STATE'; END IF;
    IF NEW.infrastructure IS DISTINCT FROM OLD.infrastructure THEN
      PERFORM vd_origins.buildings(who,OLD.infrastructure,NEW.infrastructure);
    ELSIF NEW.influence=OLD.influence THEN RETURN NULL;
    END IF;
    IF NEW.influence<>OLD.influence THEN
      PERFORM vd_origins.movement(who,'influence',NEW.influence-OLD.influence,0);
    END IF;
  END IF;
  PERFORM vd_origins.observe('influence',who,CASE WHEN TG_OP<>'INSERT' THEN vd_origins.influence(OLD) END,
    CASE WHEN TG_OP<>'DELETE' THEN vd_origins.influence(NEW) END);
  RETURN NULL;
END $$;
CREATE TRIGGER origin_influence AFTER INSERT OR UPDATE OR DELETE ON public.corps
  FOR EACH ROW EXECUTE FUNCTION vd_origins.corporation_change();

CREATE FUNCTION vd_origins.influence_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE delta bigint; reason text; initial bigint := 0;
BEGIN
  IF NEW.action='influence' THEN
    delta := (NEW.detail::jsonb->>'n')::bigint;
    reason := NEW.detail::jsonb->>'kind';
    IF reason='start' THEN
      UPDATE vd_origins.corp_changes SET founded=false WHERE tx=pg_current_xact_id()
        AND corp=NEW.corp_id AND currency='influence' AND founded;
      IF NOT FOUND THEN RAISE EXCEPTION 'E_CORP_SEED'; END IF;
      SELECT (formats#>>'{economy,startInfluence}')::bigint INTO STRICT initial FROM vd_origins.corp_catalog;
      IF delta IS DISTINCT FROM initial THEN RAISE EXCEPTION 'E_CORP_SEED'; END IF;
    ELSIF (reason IN ('challenge','refund','win') AND (delta<0)=(reason='challenge')) IS NOT TRUE
      THEN RAISE EXCEPTION 'E_CORP_AUDIT'; END IF;
  ELSIF NEW.action='building_income' THEN delta := NEW.detail::bigint;
  ELSE delta := -(NEW.detail::jsonb->>'cost')::bigint;
  END IF;
  PERFORM vd_origins.movement(NEW.corp_id,'influence',0,initial,delta);
  RETURN NULL;
END $$;
CREATE TRIGGER origin_influence_log AFTER INSERT ON public.corp_audit FOR EACH ROW
  WHEN (NEW.action IN ('influence','building_income','building_start'))
  EXECUTE FUNCTION vd_origins.influence_audit();

-- Stakes are immutable. Only a paid, live challenge can return the stake,
-- and only a locked matchup can fund an outcome. No second refund on replay.
CREATE FUNCTION vd_origins.challenge_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'E_CORP_STAKE';
  ELSIF TG_OP='INSERT' THEN
    IF NEW.status<>'pending' OR NEW.challenger_corp=NEW.target_corp
      OR NEW.challenger_rating IS NOT NULL OR NEW.target_rating IS NOT NULL OR NOT EXISTS(
      SELECT FROM vd_origins.corp_catalog c,jsonb_array_elements(c.formats->'formats') f
      WHERE f->'format'=to_jsonb(NEW.format) AND f->'cost'=to_jsonb(NEW.cost) AND NEW.cost>0)
      OR NOT EXISTS(SELECT FROM public.corps WHERE id=NEW.challenger_corp)
      THEN RAISE EXCEPTION 'E_CORP_STAKE'; END IF;
    PERFORM vd_origins.movement(NEW.challenger_corp,'influence',0,-NEW.cost);
  ELSIF (NEW.id,NEW.challenger_corp,NEW.target_corp,NEW.cost,NEW.format)
      IS DISTINCT FROM (OLD.id,OLD.challenger_corp,OLD.target_corp,OLD.cost,OLD.format)
    THEN RAISE EXCEPTION 'E_CORP_STAKE';
  ELSIF (NEW.challenger_rating,NEW.target_rating) IS DISTINCT FROM (OLD.challenger_rating,OLD.target_rating) THEN
    IF OLD.status<>'accepted' OR NEW.status<>'accepted' OR OLD.challenger_rating IS NOT NULL
      OR OLD.target_rating IS NOT NULL OR EXISTS(
        SELECT FROM vd_origins.corp_catalog c WHERE
          NEW.challenger_rating IS DISTINCT FROM coalesce((SELECT rating FROM public.corps WHERE id=NEW.challenger_corp),
            (c.formats#>>'{economy,ratingStart}')::int) OR
          NEW.target_rating IS DISTINCT FROM coalesce((SELECT rating FROM public.corps WHERE id=NEW.target_corp),
            (c.formats#>>'{economy,ratingStart}')::int))
      THEN RAISE EXCEPTION 'E_CORP_STAKE'; END IF;
  ELSIF OLD.status=NEW.status THEN RETURN NULL;
  ELSIF NOT ((OLD.status='pending' AND NEW.status IN ('accepted','cancelled','declined','expired'))
    OR (OLD.status='accepted' AND NEW.status IN ('locked','cancelled'))
    OR (OLD.status='locked' AND NEW.status IN ('ended','cancelled')))
    THEN RAISE EXCEPTION 'E_CORP_STAKE';
  ELSIF NEW.status IN ('cancelled','declined','expired') THEN
    PERFORM vd_origins.movement(NEW.challenger_corp,'influence',0,NEW.cost);
  END IF;
  PERFORM vd_origins.observe('stake',NEW.id,CASE WHEN TG_OP='UPDATE' THEN vd_origins.stake(OLD) END,vd_origins.stake(NEW));
  RETURN NULL;
END $$;
CREATE TRIGGER origin_stake AFTER INSERT OR UPDATE OR DELETE ON public.ava_challenges
  FOR EACH ROW EXECUTE FUNCTION vd_origins.challenge_change();

-- Mirror settleBattle and its 500-result window before the service changes
-- either rating. Older challenges may not carry the ratings from acceptance.
CREATE FUNCTION vd_origins.battle_bonus() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  battle public.ava_challenges;
  rules jsonb;
  winner boolean := NEW.winner_corp=NEW.challenger_corp;
  difference float8;
  strength float8;
  share float8;
  repeats integer;
  prior_bonus bigint;
  earned float8;
  expected bigint;
BEGIN
  SELECT * INTO battle FROM public.ava_challenges WHERE id=NEW.matchup_id AND status='ended';
  IF NOT FOUND OR (NEW.challenger_corp,NEW.target_corp,NEW.format)
    IS DISTINCT FROM (battle.challenger_corp,battle.target_corp,battle.format)
    OR NEW.winner_corp NOT IN (NEW.challenger_corp,NEW.target_corp) OR NEW.bonus IS NULL
    THEN RAISE EXCEPTION 'E_CORP_RESULT'; END IF;
  IF NEW.winner_corp IS NULL THEN
    IF NEW.bonus<>0 THEN RAISE EXCEPTION 'E_CORP_RESULT'; END IF;
    RETURN NULL;
  END IF;
  SELECT formats->'economy' INTO STRICT rules FROM vd_origins.corp_catalog;
  IF battle.challenger_rating IS NULL OR battle.target_rating IS NULL THEN
    battle.challenger_rating := coalesce((SELECT rating FROM public.corps WHERE id=NEW.challenger_corp),
      (rules->>'ratingStart')::int);
    battle.target_rating := coalesce((SELECT rating FROM public.corps WHERE id=NEW.target_corp),
      (rules->>'ratingStart')::int);
  END IF;
  difference := battle.target_rating::float8-battle.challenger_rating;
  strength := least((rules->>'bonusMax')::float8,greatest((rules->>'bonusMin')::float8,
    1+(CASE WHEN winner THEN difference ELSE -difference END)/(rules->>'ratingSpread')::float8));
  SELECT count(*) INTO repeats FROM (
    SELECT * FROM public.ava_results WHERE matchup_id<>NEW.matchup_id AND NEW.challenger_corp IN (challenger_corp,target_corp)
      ORDER BY at DESC,matchup_id LIMIT 500
  ) recent WHERE at>NEW.at-(rules->>'pairWindowMs')::bigint AND NEW.target_corp IN (challenger_corp,target_corp);
  SELECT coalesce(sum(bonus),0) INTO prior_bonus FROM (
    SELECT * FROM public.ava_results WHERE matchup_id<>NEW.matchup_id AND NEW.winner_corp IN (challenger_corp,target_corp)
      ORDER BY at DESC,matchup_id LIMIT 500
  ) recent WHERE at>NEW.at-86400000 AND winner_corp=NEW.winner_corp;
  SELECT coalesce((count(*) FILTER(WHERE seat->'accountId'<>'null'))::float8/nullif(count(*),0),1) INTO share
    FROM jsonb_array_elements(NEW.report->'seats') seat
      WHERE seat->>'side'=CASE WHEN winner THEN 'target' ELSE 'challenger' END;
  earned := battle.cost*strength*(CASE WHEN winner THEN 1 ELSE (rules->>'targetShare')::float8 END)
    *(rules->'pairBonus'->>least(repeats,jsonb_array_length(rules->'pairBonus')-1))::float8*share;
  expected := least(floor(earned+0.5),greatest(0,(rules->>'dailyBonusCap')::bigint-prior_bonus));
  IF NEW.bonus IS DISTINCT FROM expected THEN RAISE EXCEPTION 'E_CORP_RESULT'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_bonus AFTER INSERT ON public.ava_results FOR EACH ROW EXECUTE FUNCTION vd_origins.battle_bonus();

CREATE FUNCTION vd_origins.battle_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE outcome public.ava_results; refund bigint;
BEGIN
  SELECT * INTO outcome FROM public.ava_results WHERE matchup_id=NEW.id AND xmin=pg_current_xact_id()::xid;
  IF NOT FOUND THEN RAISE EXCEPTION 'E_CORP_RESULT'; END IF;
  IF outcome.winner_corp IS NULL THEN
    SELECT floor(NEW.cost*(formats#>>'{economy,drawRefund}')::numeric) INTO STRICT refund FROM vd_origins.corp_catalog;
  ELSIF outcome.winner_corp=NEW.challenger_corp THEN refund := NEW.cost;
  END IF;
  IF refund>0 THEN PERFORM vd_origins.movement(NEW.challenger_corp,'influence',0,refund); END IF;
  IF outcome.bonus>0 THEN PERFORM vd_origins.movement(outcome.winner_corp,'influence',0,outcome.bonus); END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER origin_result AFTER UPDATE ON public.ava_challenges DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status='locked' AND NEW.status='ended') EXECUTE FUNCTION vd_origins.battle_result();

-- Also check the reverse direction of the pinned grant guard: a valid craft
-- receipt without a matching treasury debit cannot pay for an arsenal insert.
CREATE FUNCTION vd_origins.corporate_craft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE recipe jsonb; ingredient record; extra bigint;
BEGIN
  SELECT r->'materials' INTO recipe FROM vd_origins.corp_catalog c,jsonb_array_elements(c.recipes) r
    WHERE r->>'defId'=NEW.def_id;
  IF recipe IS NULL OR NEW.durability IS NULL OR NEW.durability NOT IN (3,5,7) OR
    NEW.item_id NOT LIKE 'corp-craft:'||NEW.durability||':%' OR NEW.origin<>'craft'
    THEN RAISE EXCEPTION 'E_CORP_RECIPE'; END IF;
  FOR ingredient IN SELECT * FROM jsonb_each(recipe) LOOP
    extra := (NEW.durability-3)*CASE ingredient.key WHEN 'construction_blocks' THEN 2
      WHEN 'engineering_kits' THEN 1 ELSE 0 END;
    PERFORM vd_origins.movement(NEW.account_id,ingredient.key,0,-ingredient.value::bigint-extra);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_corp_craft AFTER INSERT ON public.arsenal
  FOR EACH ROW WHEN (NEW.item_id LIKE 'corp-craft:%') EXECUTE FUNCTION vd_origins.corporate_craft();

CREATE FUNCTION vd_origins.treasury_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  account text := coalesce(NEW.account_id,OLD.account_id);
  who text := substr(account,6);
  prior jsonb := vd_origins.treasury(OLD.state);
  updated jsonb := vd_origins.treasury(NEW.state);
  held jsonb := nullif(prior->'pending','null');
  requested jsonb := nullif(updated->'pending','null');
  change record;
  order_spec jsonb;
  receipt jsonb;
BEGIN
  IF TG_OP='UPDATE' AND NEW.account_id<>OLD.account_id THEN RAISE EXCEPTION 'E_CORP_STATE'; END IF;
  IF account NOT LIKE 'corp:%' OR prior IS NOT DISTINCT FROM updated THEN RETURN NULL; END IF;
  IF TG_OP='DELETE' THEN
    DELETE FROM vd_origins.corp_budget WHERE corp=who AND currency<>'influence';
  ELSE
    IF TG_OP='INSERT' AND (updated->'available'<>'{}' OR requested IS NOT NULL)
      THEN RAISE EXCEPTION 'E_CORP_SEED'; END IF;
    IF EXISTS(SELECT FROM jsonb_each(updated->'available') WHERE
      key NOT IN ('construction_blocks','engineering_kits','command_cores') OR jsonb_typeof(value)<>'number'
      OR value::bigint NOT BETWEEN 0 AND 9007199254740991 OR to_jsonb(value::bigint)<>value)
      THEN RAISE EXCEPTION 'E_CORP_STATE'; END IF;
    FOR change IN
      SELECT coalesce(a.key,b.key) currency, coalesce(b.value::bigint,0)-coalesce(a.value::bigint,0) delta
        FROM jsonb_each(prior->'available') a FULL JOIN jsonb_each(updated->'available') b USING(key)
    LOOP
      IF change.delta<>0 THEN PERFORM vd_origins.movement(who,change.currency,change.delta,0); END IF;
    END LOOP;
    IF requested IS DISTINCT FROM held THEN
      IF requested IS NOT NULL THEN
        order_spec := vd_origins.building(requested#>>'{order,buildingId}',(requested#>>'{order,expectedLevel}')::int);
        IF held IS NOT NULL OR requested->>'corpId' IS DISTINCT FROM who OR nullif(requested->>'id','') IS NULL
          OR order_spec IS NULL OR requested->'materials' IS DISTINCT FROM order_spec->'materials'
          OR requested->'materials'='{}' OR EXISTS(SELECT FROM public.meta_economy_receipts
            WHERE receipt_key='corp-build:'||(requested->>'id'))
          THEN RAISE EXCEPTION 'E_CORP_PAYMENT'; END IF;
        FOR change IN SELECT * FROM jsonb_each(requested->'materials') LOOP
          PERFORM vd_origins.movement(who,change.key,0,-change.value::bigint);
        END LOOP;
      ELSE
        -- A rejected delivery is the only refund. A timeout keeps the hold.
        SELECT body INTO receipt FROM vd_values.sources(account) WHERE k='corp-build:'||(held->>'id');
        IF receipt->'ok'='false' AND receipt->>'code' ~ '^E_[A-Z_]+$' THEN
          FOR change IN SELECT * FROM jsonb_each(held->'materials') LOOP
            PERFORM vd_origins.movement(who,change.key,0,change.value::bigint);
          END LOOP;
        ELSIF receipt->'ok' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'E_CORP_PAYMENT'; END IF;
      END IF;
    END IF;
  END IF;
  PERFORM vd_origins.observe('treasury',account,prior,updated);
  RETURN NULL;
END $$;
CREATE TRIGGER origin_treasury AFTER INSERT OR UPDATE OR DELETE ON public.meta_economy_accounts
  FOR EACH ROW EXECUTE FUNCTION vd_origins.treasury_change();

-- Match the principal's operation with the second account on the same receipt.
-- The reward guard verifies the sealed facts and roll. The treasury receives
-- only the corporate portion newly awarded at finalization (including legacy
-- stages), never an extra personal copy.
CREATE FUNCTION vd_origins.corp_stock(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_object_agg(id,n),'{}') FROM (
    SELECT lot->>'materialId' id,sum((lot->>'quantity')::bigint) n FROM jsonb_array_elements(s->'materials') lot
    WHERE lot->>'materialId' IN ('construction_blocks','engineering_kits','command_cores')
      AND lot->'soulbound'='false' AND lot->>'source' NOT IN ('ad','commerce') GROUP BY 1
  ) quantities
$$;
CREATE FUNCTION vd_origins.corp_credits() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  player text := NEW.account_id;
  before_stock jsonb := vd_origins.corp_stock(OLD.state);
  after_stock jsonb := vd_origins.corp_stock(NEW.state);
  grant_row record;
  who text;
  asset text;
  n bigint;
  game text;
  operation jsonb;
  awarded jsonb;
  handled boolean := false;
BEGIN
  FOR grant_row IN
    SELECT s.*,r.account_ids,r.fingerprint FROM vd_values.sources(player) s
      JOIN public.meta_economy_receipts r ON r.receipt_key=s.k
      WHERE (s.kind='settlement' AND s.receipt ? 'treasury') OR s.k LIKE 'corp-contribute:%'
  LOOP
    IF handled OR cardinality(grant_row.account_ids)<>2 OR grant_row.account_ids[2] NOT LIKE 'corp:_%'
      OR grant_row.body->'ok' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
    handled := true;
    who := substr(grant_row.account_ids[2],6);
    awarded := '{}';
    IF grant_row.kind='settlement' THEN
      SELECT op.key,op.value INTO game,operation FROM jsonb_each(NEW.state->'operations') op
        WHERE op.value->'finalized'='true' AND OLD.state->'operations'->op.key->'finalized' IS DISTINCT FROM 'true'::jsonb
          AND vd_origins.match_command(jsonb_build_object('matchId',op.key,'accountId',player,'kind','final'))=grant_row.k;
      IF NOT FOUND THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
    END IF;
    FOREACH asset IN ARRAY ARRAY['construction_blocks','engineering_kits','command_cores'] LOOP
      n := coalesce((before_stock->>asset)::bigint,0)-coalesce((after_stock->>asset)::bigint,0);
      IF grant_row.kind='settlement' THEN
        IF n<>0 THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
        n := coalesce((operation->'materials'->>asset)::bigint,0)-
          coalesce((OLD.state->'operations'->game->'materials'->>asset)::bigint,0);
      ELSIF n<>0 THEN
        IF n NOT BETWEEN 1 AND 1000000 OR awarded<>'{}' OR grant_row.fingerprint IS DISTINCT FROM
          vd_guard.digest('['||to_json(who)::text||','||to_json(asset)::text||','||n||']')
          THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
      END IF;
      IF n<0 THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
      IF n>0 THEN
        awarded := awarded||jsonb_build_object(asset,n);
        PERFORM vd_origins.movement(who,asset,0,n);
      END IF;
    END LOOP;
    IF awarded='{}' OR (grant_row.kind='settlement' AND grant_row.receipt#>'{treasury,amounts}' IS DISTINCT FROM awarded)
      THEN RAISE EXCEPTION 'E_CORP_SOURCE'; END IF;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_corp_credit AFTER UPDATE OF state ON public.meta_economy_accounts FOR EACH ROW
  WHEN (NEW.account_id NOT LIKE 'corp:%' AND
    (OLD.state->'materials' IS DISTINCT FROM NEW.state->'materials' OR
     OLD.state->'operations' IS DISTINCT FROM NEW.state->'operations'))
  EXECUTE FUNCTION vd_origins.corp_credits();

-- On a shared database the committed battle report is authoritative. When
-- Corporate is remote, Game owns the session roster and the finished world.
-- avaBattleReport includes a rostered fighter even if they never logged in,
-- so use the fixed AvA seat assignment, not the ordinary match's seated bit.
CREATE FUNCTION vd_origins.ava_source(who text,receipt text,g jsonb,prior jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.ava_results r
    WHERE receipt='ava-collection:'||vd_guard.digest('['||to_json(r.matchup_id)::text||','||to_json(who)::text||']')
      AND r.xmin<>pg_current_xact_id()::xid AND r.report->'seats' @> jsonb_build_array(jsonb_build_object('accountId',who)))
   AND NOT EXISTS(
     SELECT FROM public.ava_sessions s JOIN public.matches m ON m.id=s.match_id
     CROSS JOIN LATERAL jsonb_each(m.state->'players') p
     WHERE s.seats ? who AND s.match_id='ava-'||s.matchup_id
       AND receipt='ava-collection:'||vd_guard.digest('['||to_json(s.matchup_id)::text||','||to_json(who)::text||']')
       AND NOT EXISTS(SELECT FROM public.ava_challenges c WHERE c.id=s.matchup_id)
       AND NOT EXISTS(SELECT FROM public.ava_results r WHERE r.matchup_id=s.matchup_id)
       AND s.xmin<>pg_current_xact_id()::xid AND m.xmin<>pg_current_xact_id()::xid
       AND m.status='ended' AND m.state#>>'{match,status}'='ended'
       AND coalesce(m.state->>'mapId',s.map_id)=s.map_id
       AND s.seats->who=to_jsonb(p.key) AND p.value->>'id'=p.key
       AND p.value->>'team' IS NOT NULL AND p.value->'ai' IS DISTINCT FROM 'true'::jsonb
       AND p.value->'npc' IS DISTINCT FROM 'true'::jsonb
       AND NOT EXISTS(SELECT FROM jsonb_each_text(s.seats) other WHERE other.key<>who AND other.value=p.key)
       AND (SELECT count(DISTINCT value->>'team') FROM jsonb_each(m.state->'players'))=2
       AND (coalesce(m.career->'owners' ? p.key,false)=false OR
         (m.career->'owners'->p.key->>'accountId'=who AND
          m.career->'owners'->p.key->'claimedAt'=coalesce(p.value->'claimedAt','null'))))
   THEN RAISE EXCEPTION 'E_ORIGIN_AVA'; END IF;
 PERFORM vd_origins.match_collection('{}',g,prior,('x'||right(receipt,8))::bit(32)::bigint::float8/4294967296,30);
END $$;
