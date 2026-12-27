-- Installed by the origins migration under vd_schema. The saved world, its
-- server-only progress and the original roll seed remain the trust boundary.

-- The career owner is pinned to one tenure. Older saves can lack this
-- projection. Resolve those seats through the same local stores as the hosts.
CREATE FUNCTION vd_origins.match_player(match_id text,account_id text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(*)=1 THEN min(p.key) END
  FROM public.matches m CROSS JOIN LATERAL jsonb_each(m.state->'players') p
  WHERE m.id=$1 AND p.value->'seated'='true'
    AND CASE WHEN m.career->'owners' ? p.key THEN
      m.career->'owners'->p.key->>'accountId'=$2 AND
      m.career->'owners'->p.key->'claimedAt'=coalesce(p.value->'claimedAt','null')
    ELSE EXISTS(SELECT FROM public.ava_sessions a WHERE a.match_id=$1 AND a.seats->>$2=p.key)
      OR EXISTS(SELECT FROM public.seats s JOIN public.users u ON lower(u.login)=lower(s.nick)
        WHERE s.room=$1 AND s.player_id=p.key AND u.id=$2 AND u.deletion_requested_at IS NULL)
    END
$$;

-- Match the compact, sorted object keys of metaEconomyFingerprint. Never
-- strip whitespace from the serialized object: treasury names may contain it.
CREATE FUNCTION vd_origins.match_json(v jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  CASE jsonb_typeof(v)
    WHEN 'object' THEN RETURN (SELECT '{'||coalesce(string_agg(to_json(key)::text||':'||
      vd_origins.match_json(value),',' ORDER BY key COLLATE "C"),'')||'}' FROM jsonb_each(v));
    WHEN 'array' THEN RETURN (SELECT '['||coalesce(string_agg(vd_origins.match_json(value),','
      ORDER BY ordinality),'')||']' FROM jsonb_array_elements(v) WITH ORDINALITY);
    ELSE RETURN v::text;
  END CASE;
END $$;

CREATE FUNCTION vd_origins.match_command(f jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT 'meta:settlement:'||vd_guard.digest('['||(f->'accountId')::text||',"'||
    vd_guard.digest('['||(f->'matchId')::text||','||(f->'kind')::text||','||
      coalesce(f->>'stage','0')||']')||'"]')
$$;

CREATE FUNCTION vd_origins.match_envelope(f jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT 'reward-facts:['||(f->'matchId')::text||','||(f->'accountId')::text||
    ']:'||(f->>'kind')||coalesce(':'||(f->>'stage'),'')
$$;

-- Rebuild operationProgress from the first observation and durable events.
-- Missing baselines count only verified activity and captured objectives.
CREATE FUNCTION vd_origins.match_metrics(m public.matches,p text,a text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  s jsonb := m.state;
  seat jsonb := s->'players'->p;
  tenure text := '['||to_json(p)::text||','||coalesce(seat->>'claimedAt','0');
  base jsonb := m.economy_observations->(tenure||']');
  known integer := 0;
  built integer := 0;
  battles integer := 0;
  cargo integer := 0;
  held integer;
BEGIN
  IF base IS NULL AND a IS NOT NULL THEN
    SELECT response INTO base FROM public.meta_economy_receipts
      WHERE receipt_key='observation:['||to_json(m.id)::text||','||to_json(a)::text||','||substr(tenure,2)||']';
  END IF;
  IF base IS NOT NULL THEN
    SELECT count(*) INTO known FROM jsonb_object_keys(s->'fog'->p) world
      WHERE NOT (base->'known' ? world) AND s->'planets' ? world
        AND NOT (s->'planets'->world ?| ARRAY['fork','stationHost'])
        AND s->'planets'->world->>'id' NOT LIKE 'junction~%';
    WITH worlds AS MATERIALIZED (
      SELECT value FROM jsonb_each(s->'planets')
        WHERE value->>'owner'=p AND NOT (value ?| ARRAY['fork','stationHost'])
    ), buildings AS (
      SELECT (w.value->>'id')||':'||coalesce(b->>'uid',b->>'type')||':'||(b->>'level') id
      FROM worlds w CROSS JOIN LATERAL jsonb_array_elements(w.value->'buildings') b
    ), stacks AS (
      SELECT jsonb_array_elements(value->'garrison') unit FROM worlds
      UNION ALL SELECT jsonb_array_elements((value->'units')||coalesce(value->'landing','[]'))
        FROM jsonb_each(s->'fleets') WHERE value->>'owner'=p
    )
    SELECT (SELECT count(*) FROM (SELECT id||':'||(row_number() OVER (PARTITION BY id)-1) k
      FROM buildings) keys WHERE NOT (base->'buildings' ? k)),
      greatest(0,max((unit->>'battles')::int)-(base->>'battles')::int)
      INTO built,battles FROM stacks;
    cargo := greatest(0,coalesce((s#>'{missionFacts,evacuated}'->>p)::int,0)-(base->>'evacuated')::int)
      +greatest(0,coalesce(jsonb_array_length(s#>'{missionFacts,recruited}'->p),0)-(base->>'rescued')::int);
  END IF;
  SELECT count(*) INTO held FROM jsonb_each(s#>'{missionFacts,held}')
    WHERE value->>'owner'=p AND (value->>'since')::float8>=
      coalesce(seat->>'claimedAt',s->>'startedAt','0')::float8;
  RETURN jsonb_build_object('recon',known,
    'logistics',cargo+greatest(built,jsonb_array_length(m.economy_activity->(tenure||',"logistics"]'))),
    'defense',greatest(battles,jsonb_array_length(m.economy_activity->(tenure||',"defense"]'))),
    'objectives',greatest(held,jsonb_array_length(m.economy_activity->(tenure||',"objectives"]'))));
END $$;

CREATE FUNCTION vd_origins.match_points(metrics jsonb,thresholds jsonb) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT sum((metrics->>role)::integer/(thresholds->>(role||'PerPoint'))::integer)::integer
    FROM unnest(ARRAY['recon','logistics','defense','objectives']) role
$$;

CREATE FUNCTION vd_origins.match_reason(m public.matches,p text,r jsonb,metrics jsonb,t jsonb) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  rules jsonb := m.match_reward_progress->'policy';
  finish float8 := coalesce(r->>'endedAt',m.state#>>'{match,endedAt}',m.state->>'time')::float8;
  duration float8 := greatest(0,finish-(r->>'startedAt')::float8);
  speed float8 := coalesce((m.clock->>'timeScale')::float8,1);
  allowed float8;
BEGIN
  IF r IS NULL OR (r->>'orders')::int<(rules->>'minimumOrders')::int THEN RETURN 'no-contribution'; END IF;
  IF greatest(jsonb_array_length(r->'battles'),((r->>'kills')::int>0)::int)<(rules->>'minimumContribution')::int
    AND vd_origins.match_points(coalesce(metrics,vd_origins.match_metrics(m,p,NULL)),t)
      <(rules->>'minimumContribution')::int THEN RETURN 'no-contribution'; END IF;
  IF speed<=0 THEN speed := 1; END IF;
  allowed := least(duration,(rules->>'maxAbsenceMs')::float8*speed,
    greatest(duration*(rules->>'finalPresence')::float8,(rules->>'presenceGraceMs')::float8*speed));
  IF ((r->>'lastOrderAt')::float8 BETWEEN finish-allowed AND finish) IS NOT TRUE THEN RETURN 'inactive'; END IF;
  RETURN CASE WHEN r->'eliminated'='true' THEN 'eliminated' ELSE 'active' END;
END $$;

-- Count distinct account tenures with positive common time. Only look up a
-- peer's metrics if combat evidence alone does not establish contribution.
CREATE FUNCTION vd_origins.match_factor(m public.matches,t jsonb) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  policy jsonb := m.match_reward_progress->'policy';
  peak integer;
BEGIN
  IF NOT (policy ? 'formatTempo') THEN RETURN NULL; END IF;
  WITH peers AS (
    SELECT o.key p,o.value owner,m.state->'players'->o.key seat
      FROM jsonb_each(m.career->'owners') o WHERE m.state#>'{match,rewards}' ? o.key
  ), candidates AS (
    SELECT p,owner->>'accountId' a,m.match_reward_progress->'players'->(
      '['||to_json(p)::text||','||coalesce(seat->>'claimedAt','0')||']') r FROM peers
    WHERE seat->'seated'='true' AND NOT (seat ? 'npc') AND seat->'ai' IS DISTINCT FROM 'true'
      AND coalesce(seat->'claimedAt','null')=owner->'claimedAt'
  ), active AS MATERIALIZED (
    SELECT a,(r->>'previousOrderAt')::float8 lo,(r->>'lastOrderAt')::float8 hi FROM candidates
    WHERE r->>'accountId'=a AND (r->>'previousOrderAt')::float8>=(r->>'startedAt')::float8
      AND (r->>'lastOrderAt')::float8-(r->>'previousOrderAt')::float8<=
        (policy->>'maxAbsenceMs')::float8*coalesce((m.clock->>'timeScale')::float8,1)
      AND vd_origins.match_reason(m,p,r,NULL,t) IN ('active','eliminated')
  )
  SELECT coalesce(max(n),0) INTO peak FROM (SELECT count(DISTINCT b.a) n FROM active x JOIN active b
    ON b.lo<=x.lo AND x.lo<b.hi GROUP BY x.lo) counts;
  RETURN CASE WHEN peak<2 THEN 10000 ELSE least(17500,(policy->>'formatTempo')::int*
    CASE WHEN peak>=10 THEN 135 WHEN peak>=6 THEN 120 WHEN peak>=3 THEN 110 ELSE 100 END) END;
END $$;

CREATE FUNCTION vd_origins.match_facts(f jsonb,checking_seal boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  m public.matches%ROWTYPE;
  a text := f->>'accountId';
  p text;
  seat jsonb;
  tenure text;
  ledger jsonb;
  r jsonb;
  reward jsonb := f->'finalReward';
  metrics jsonb;
  t jsonb;
  reason text;
  tokens integer;
  stage integer := (f->>'stage')::int;
  high_water jsonb;
  orders jsonb;
  finish float8;
BEGIN
  SELECT * INTO m FROM public.matches WHERE id=f->>'matchId' AND xmin<>pg_current_xact_id()::xid
    AND id NOT LIKE 'private-%' AND coalesce(state->>'modeId','') NOT IN ('sector-zero','sector_zero')
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  p := vd_origins.match_player(m.id,a);
  seat := m.state->'players'->p;
  ledger := m.match_reward_progress;
  IF p IS NULL OR seat->'ai'='true' OR seat ? 'npc' THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  IF f->>'kind'='final' THEN
    IF (m.status='ended' AND m.state#>>'{match,status}'='ended' AND m.ended_at IS NOT NULL
      AND f->'occurredAt'=to_jsonb(trunc(extract(epoch FROM m.ended_at)*1000))
      AND f->'place'=m.state#>'{match,rewards}'->p->'place' AND (f->>'place')::integer>=1
      AND NOT (f ? 'stage')) IS NOT TRUE THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  ELSIF (f->>'kind'='stage' AND ledger IS NULL AND stage>=1 AND NOT (f ? 'place')
    AND f->'stage'=to_jsonb(stage)) IS NOT TRUE THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  SELECT catalog#>'{rewards,participation}' INTO STRICT t FROM vd_origins.rules;
  tenure := '['||to_json(p)::text||','||coalesce(seat->>'claimedAt','0');
  IF ledger IS NOT NULL THEN
    r := ledger->'players'->(tenure||']');
    -- Delivery still closes a confirmed seat when the only progress row
    -- belongs to its previous owner. That row contributes no score or orders.
    IF r->>'accountId' IS DISTINCT FROM a THEN r := NULL; END IF;
    IF r IS NOT NULL AND r->'claimedAt' IS DISTINCT FROM coalesce(seat->'claimedAt','0')
      THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
    metrics := vd_origins.match_metrics(m,p,a);
    reason := vd_origins.match_reason(m,p,r,metrics,t);
    IF EXISTS(SELECT FROM jsonb_each(m.state->'heroes') h WHERE h.value ? 'stars') THEN
      tokens := CASE WHEN m.state#>>'{match,winner}'=p OR m.state#>'{match,winners}' ? p THEN 3 ELSE 1 END;
    END IF;
    IF (f->'participation'=to_jsonb(reason IN ('active','eliminated')) AND f->'seasonFacts'=metrics
      AND reward->>'seed' ~ '^[0-9a-f]{64}$' AND reward=jsonb_strip_nulls(jsonb_build_object(
        'reason',reason,'seed',reward->>'seed','policy',ledger->'policy',
        'score',coalesce(r->'peakScore','0'),'kills',coalesce(r->'kills','0'),
        'veteranPoints',coalesce(r->'veteranPoints','0'),'heroTokenCount',tokens,
        'formatFactor',vd_origins.match_factor(m,t)))) IS NOT TRUE THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
    RETURN;
  END IF;

  -- Old staged matches preserve their high-water marks even after a seat is
  -- reclaimed. A stage may have been sealed before the next snapshot arrived.
  IF reward IS NOT NULL OR f->'participation' IS DISTINCT FROM 'true'
    OR stage>jsonb_array_length(t->'stageDays') THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  IF stage IS NOT NULL AND NOT checking_seal THEN RETURN; END IF;
  metrics := vd_origins.match_metrics(m,p,a);
  SELECT jsonb_object_agg(metric,high) INTO high_water FROM (
    SELECT kv.key metric,max(kv.value::integer) high FROM public.meta_economy_receipts h
      CROSS JOIN LATERAL jsonb_each_text(h.response->'seasonFacts') kv
      WHERE h.account_ids @> ARRAY[a] AND h.receipt_key LIKE 'reward-facts:%'
        AND h.response->>'matchId'=m.id AND h.response->>'accountId'=a
        AND h.response->>'kind'='stage' AND (stage IS NULL OR (h.response->>'stage')::int<stage)
      GROUP BY kv.key
  ) maxima;
  SELECT jsonb_object_agg(key,greatest(value,high_water->key)) INTO metrics FROM jsonb_each(metrics);
  IF f->'seasonFacts' IS DISTINCT FROM metrics OR vd_origins.match_points(metrics,t)<
    (t->'stagePoints'->>(coalesce(stage,1)-1))::int THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  orders := m.economy_activity->(tenure||',"orders"]');
  IF stage IS NOT NULL THEN
    IF (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(orders))<
      (t->'stageDays'->>(stage-1))::integer THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  ELSE
    SELECT coalesce(min(value::float8),coalesce(m.state#>>'{match,endedAt}',m.state->>'time')::float8)
      INTO finish FROM jsonb_array_elements_text(m.economy_activity->(tenure||',"eliminated"]'));
    IF NOT EXISTS(SELECT FROM jsonb_array_elements_text(orders) d
        WHERE (d::float8+1)*86400000>finish-greatest(0,finish-coalesce(seat->>'claimedAt',
          m.state->>'startedAt','0')::float8)*(t->>'finalPresence')::float8)
      THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  END IF;
END $$;

-- Same independent streams and big-endian uint32 as matchRewardSettlement.
CREATE FUNCTION vd_origins.match_roll(seed text,i integer) RETURNS float8
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT ('x'||left(vd_guard.digest(seed||':'||i),8))::bit(32)::bigint::float8/4294967296
$$;

CREATE FUNCTION vd_origins.match_choice(pool jsonb,draw float8) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT entry FROM (SELECT value entry,ordinality,
    sum((value->>'weight')::int) OVER (ORDER BY ordinality) boundary,
    sum((value->>'weight')::int) OVER () total FROM jsonb_array_elements(pool) WITH ORDINALITY) weights
    WHERE draw*total<boundary ORDER BY ordinality LIMIT 1
$$;

-- Older policies award tokens while the hero still needs stars. Each star
-- costs ten times its current rank, summed up to the grade's last slot.
CREATE FUNCTION vd_origins.match_tokens(reward jsonb,prior jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH heroes AS (
    SELECT key id,value::int cap,coalesce((prior->'heroProgress'->key->>'stars')::int,1) stars,
      coalesce((prior->'heroProgress'->key->>'tokens')::int,0) tokens
    FROM jsonb_each_text('{"commander":4,"ravager":3,"scientist":2,"vanguard":2,"warden":1}')
  ), candidates AS (
    SELECT id FROM heroes WHERE reward ? 'heroTokenCount' AND tokens<5*(cap*(cap-1)-stars*(stars-1))
  )
  SELECT jsonb_build_object('hero',id,'count',reward->'heroTokenCount') FROM candidates
    ORDER BY id COLLATE "C" OFFSET (SELECT floor(vd_origins.match_roll((reward->>'seed')||':hero',0)*
      count(*))::int FROM candidates) LIMIT 1
$$;

CREATE FUNCTION vd_origins.match_collection(reward jsonb,g jsonb,prior jsonb,
  external_pick float8 DEFAULT NULL,external_quantity integer DEFAULT NULL) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  seed text := reward->>'seed';
  factor integer := coalesce((reward->>'formatFactor')::integer,10000);
  full_copy boolean := external_pick IS NULL AND vd_origins.match_roll(seed||':collection',0)<0.05;
  quantity integer := CASE WHEN external_pick IS NOT NULL THEN external_quantity WHEN full_copy THEN 100 WHEN factor>=15000 THEN 40 WHEN factor>=12000 THEN 30 ELSE 20 END;
  choice float8 := coalesce(external_pick,vd_origins.match_roll(seed||':collection',1));
  hull text;
  hero text;
  researcher text;
  remaining integer;
  version integer := (reward#>>'{policy,heroSkillCards}')::int;
  card text;
  pursuit integer := coalesce((prior->>'pursuitRank')::integer,0);
BEGIN
  WITH candidates AS (
    SELECT key FROM jsonb_each_text('{"commander":4,"ravager":3,"scientist":2,"vanguard":2,"warden":1}')
      WHERE coalesce((prior->'heroCollection'->key->>'stars')::int,(key='commander')::int)<value::int
  )
  SELECT key INTO hero FROM candidates ORDER BY key COLLATE "C"
    OFFSET (SELECT floor(choice*count(*))::int FROM candidates) LIMIT 1;
  IF g->'hero' IS DISTINCT FROM to_jsonb(coalesce(hero,'')) OR
    g->'shards' IS DISTINCT FROM to_jsonb(CASE WHEN full_copy OR hero IS NULL THEN 0 ELSE quantity END)
    OR g->'copies' IS DISTINCT FROM to_jsonb((full_copy AND hero IS NOT NULL)::int)
    THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  WITH pool AS (
    SELECT id,idx,cap-coalesce((prior->'scientistShards'->>id)::int,0) needed
      FROM (VALUES (1,'bastion_marshal',100),(2,'industrial_architect',200),(3,'wing_commodore',200),
        (4,'void_admiral',300),(5,'ordnance_savant',300),(6,'polymath',400),(7,'viceroy',400)) h(idx,id,cap)
  ), candidates AS (SELECT * FROM pool WHERE needed>0)
  SELECT id,needed INTO researcher,remaining FROM candidates ORDER BY idx
    OFFSET (SELECT floor(choice*count(*))::int FROM candidates) LIMIT 1;
  IF g->>'scientist' IS DISTINCT FROM researcher OR g->'scientistShards' IS DISTINCT FROM
    (CASE WHEN researcher IS NOT NULL THEN to_jsonb(least(remaining,quantity)) END)
    THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  WITH candidates AS (
    SELECT id,idx,h.shards-coalesce((prior->'hullShards'->>id)::int,0) needed
      FROM vd_origins.rules r CROSS JOIN jsonb_array_elements_text(r.hulls) WITH ORDINALITY v(id,idx)
      JOIN vd_assets.catalog h ON h.kind='hull' AND h.definition=id
      WHERE h.shards>coalesce((prior->'hullShards'->>id)::int,0)
  )
  SELECT id,needed INTO hull,remaining FROM candidates ORDER BY idx
    OFFSET (SELECT floor(choice*count(*))::int FROM candidates) LIMIT 1;
  IF g->>'hull' IS DISTINCT FROM hull OR g->'hullShards' IS DISTINCT FROM
    (CASE WHEN hull IS NOT NULL THEN to_jsonb(least(remaining,quantity)) END)
    THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  IF external_pick IS NOT NULL THEN
    IF g ?| ARRAY['pursuitRank','skillCard'] THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
    RETURN;
  END IF;
  IF pursuit<4 AND vd_origins.match_roll(seed||':pursuit',0)<0.01 THEN
    IF g->'pursuitRank' IS DISTINCT FROM to_jsonb(pursuit+1) OR g ? 'skillCard'
      THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
    RETURN;
  END IF;
  IF version IS NOT NULL AND vd_origins.match_roll(seed||':hero-skill-cards-v1',0)<0.01 THEN
    WITH tickets AS (
      SELECT id,idx FROM unnest(ARRAY['rally','scan','bulwark','annihilate','recall','corridor',
        'warp_jump','decoy_signal','rally_beacon','vanguard_impulse','field_lab']) WITH ORDINALITY t(id,idx)
        CROSS JOIN LATERAL generate_series(1,CASE WHEN version=2 AND (idx IN (3,4) OR idx>8) THEN 2 ELSE 1 END)
        WHERE (idx<=8 OR version=2) AND coalesce((prior->'skillRanks'->>id)::int,0)<4
    ) SELECT id INTO card FROM tickets ORDER BY idx
      OFFSET (SELECT floor(vd_origins.match_roll(seed||':hero-skill-cards-v1',1)*count(*))::int FROM tickets) LIMIT 1;
  END IF;
  IF g ? 'pursuitRank' OR g#>>'{skillCard,id}' IS DISTINCT FROM card THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
END $$;

CREATE FUNCTION vd_origins.match_rolls(f jsonb,receipt jsonb,prior jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  reward jsonb := f->'finalReward';
  policy jsonb := reward->'policy';
  m jsonb := receipt->'matchReward';
  seed text := reward->>'seed';
  factor integer := (reward->>'formatFactor')::int;
  eligible boolean := (f->>'participation')::boolean;
  base integer := 0;
  kills integer := 0;
  sovereigns integer := 0;
  materials integer := 0;
  veterans integer := 0;
  rolled jsonb := '{}';
  module_id text;
  id text;
BEGIN
  IF eligible THEN
    base := CASE WHEN factor IS NULL THEN (policy->>'baseWarrants')::int ELSE 10*((5*factor+5000)/10000) END;
    materials := CASE WHEN factor IS NULL THEN (policy->>'baseMaterialCount')::int ELSE (3*factor+5000)/10000 END;
    kills := (reward->>'kills')::int/(policy->>'killsPerWarrant')::int;
    sovereigns := least((policy->>'maxSovereigns')::int,(reward->>'score')::int/(policy->>'scoreDivisor')::int);
    veterans := least((policy->>'veteranMaterialCap')::int,
      (reward->>'veteranPoints')::int/(policy->>'veteranPointsPerMaterial')::int);
  END IF;
  IF receipt->'warrants' IS DISTINCT FROM to_jsonb(base+kills)
    OR receipt->'sovereignsGranted' IS DISTINCT FROM to_jsonb(sovereigns)
    OR m-ARRAY['collectionReward','heroTokens'] IS DISTINCT FROM jsonb_build_object(
      'version',policy->'version','reason',reward->'reason','score',reward->'score',
      'scoreDivisor',policy->'scoreDivisor','maxSovereigns',policy->'maxSovereigns',
      'kills',reward->'kills','killsPerWarrant',policy->'killsPerWarrant','baseWarrants',base,
      'killWarrants',kills,'baseMaterials',materials,'veteranPoints',reward->'veteranPoints',
      'veteranMaterials',veterans,'moduleChance',policy->'moduleChance')
    THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  IF eligible AND policy ? 'commanderCollection' THEN
    PERFORM vd_origins.match_collection(reward,m->'collectionReward',prior);
    IF m ? 'heroTokens' THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  ELSIF m ? 'collectionReward' OR m->'heroTokens' IS DISTINCT FROM
    (CASE WHEN eligible THEN vd_origins.match_tokens(reward,prior) END)
    THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  IF materials+veterans NOT BETWEEN 0 AND 200 THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  FOR i IN 0..(materials+veterans-1) LOOP
    id := vd_origins.match_choice(policy->'materialPool',vd_origins.match_roll(seed,i))->>'materialId';
    rolled := jsonb_set(rolled,ARRAY[id],to_jsonb(coalesce((rolled->>id)::int,0)+1));
  END LOOP;
  IF eligible AND EXISTS(SELECT FROM public.drop_claims c WHERE c.match_id=f->>'matchId'
    AND c.account_id=f->>'accountId' AND c.xmin=pg_current_xact_id()::xid)
    AND vd_origins.match_roll(seed,materials+veterans)<(policy->>'moduleChance')::float8 THEN
    module_id := vd_origins.match_choice(policy->'modulePool',vd_origins.match_roll(seed,materials+veterans+1))->>'defId';
  END IF;
  IF module_id IS NULL THEN
    IF receipt ? 'itemIds' OR nullif(receipt->'drop','null') IS NOT NULL THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  ELSIF receipt->'drop' IS DISTINCT FROM jsonb_build_object('kind','module','defId',module_id,'forced',false)
    OR NOT (receipt ? 'itemIds') THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  RETURN rolled;
END $$;

CREATE FUNCTION vd_origins.match_legacy(f jsonb,receipt jsonb,prior jsonb,rules jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  op jsonb := prior->'operations'->(f->>'matchId');
  final boolean := f->>'kind'='final';
  fraction float8;
  paid integer;
  rolled jsonb;
BEGIN
  IF receipt ?| ARRAY['matchReward','sovereignsGranted'] OR op->'finalized'='true'
    THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  IF final THEN
    SELECT 1+coalesce((SELECT (b->>'percent')::float8 FROM jsonb_array_elements(rules->'resultBonuses') b
      WHERE (f->>'place')::integer<=(b->>'maxPlace')::integer LIMIT 1),0)/100 INTO fraction;
    paid := coalesce((prior->'counters'->>('warrants:'||((f->>'occurredAt')::bigint/86400000)))::int,0);
    IF receipt->'warrants' IS DISTINCT FROM to_jsonb(greatest(0,least((rules->>'warrants')::int,
      (rules->>'dailyWarrants')::int-paid))) THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  ELSE
    fraction := (rules->'stageFractions'->>((f->>'stage')::int-1))::float8;
    IF receipt ?| ARRAY['warrants','drop','itemIds'] OR fraction IS NULL THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  END IF;
  SELECT coalesce(jsonb_object_agg(id,n) FILTER(WHERE n>0),'{}') INTO rolled FROM (
    SELECT key id,floor(value::float8*fraction)::integer-coalesce((op->'materials'->>key)::integer,0) n
    FROM jsonb_each_text(coalesce(op->'budget',CASE WHEN op IS NULL THEN
      (rules->'materials')||(rules->'corporationMaterials') ELSE rules->'materials' END))
    WHERE final OR NOT (f ? 'treasury') OR NOT (rules->'corporationMaterials' ? key)
  ) amounts;
  RETURN rolled;
END $$;

CREATE FUNCTION vd_origins.match_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a text := NEW.account_ids[1];
  f jsonb;
  receipt jsonb := NEW.response->'receipt';
  catalog jsonb;
  blueprints jsonb;
  prior jsonb;
  rolled jsonb;
  expected jsonb;
  treasury jsonb;
  corp text;
BEGIN
  IF NEW.receipt_key LIKE 'reward-facts:%' THEN
    f := NEW.response;
    IF NEW.account_ids IS DISTINCT FROM ARRAY[f->>'accountId'] OR a IS NULL OR
      NEW.receipt_key IS DISTINCT FROM vd_origins.match_envelope(f) THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
    PERFORM vd_origins.match_facts(f,true);
    RETURN NULL;
  END IF;
  IF NEW.response->'ok' IS DISTINCT FROM 'true' OR receipt->>'kind' IS DISTINCT FROM 'settlement'
    OR receipt->>'id' IS DISTINCT FROM NEW.receipt_key OR a IS NULL THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  SELECT r.response INTO f FROM public.meta_economy_receipts r WHERE r.account_ids=ARRAY[a]
    AND r.receipt_key LIKE 'reward-facts:%' AND r.response->>'accountId'=a
    AND r.receipt_key=vd_origins.match_envelope(r.response)
    AND r.xmin<>pg_current_xact_id()::xid AND vd_origins.match_command(r.response)=NEW.receipt_key;
  IF f IS NULL OR vd_guard.digest(vd_origins.match_json(f))<>NEW.fingerprint THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  PERFORM vd_origins.match_facts(f,false);
  SELECT state INTO prior FROM public.meta_economy_accounts WHERE account_id=a;
  SELECT rules.catalog,rules.progression->'blueprints' INTO STRICT catalog,blueprints FROM vd_origins.rules;
  IF prior IS NULL THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  corp := f#>>'{treasury,corpId}';
  IF NEW.account_ids IS DISTINCT FROM (CASE WHEN corp IS NULL THEN ARRAY[a] ELSE ARRAY[a,'corp:'||corp] END)
    OR (receipt ?| ARRAY['moduleBlueprint','moduleBlueprintRoll'] AND
      (f->>'kind'<>'final' OR f->'participation'<>'true' OR NOT (receipt ? 'moduleBlueprint') OR
        receipt#>'{moduleBlueprintRoll,chance}' IS DISTINCT FROM blueprints->(
          CASE WHEN f->'place'='1' THEN 'firstPlaceChance' ELSE 'otherPlaceChance' END)))
    OR (receipt ? 'itemIds' AND receipt->'itemIds' IS DISTINCT FROM
      jsonb_build_array('drop:'||(f->>'matchId')||':'||a)) THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  rolled := CASE WHEN f ? 'finalReward' THEN vd_origins.match_rolls(f,receipt,prior)
    ELSE vd_origins.match_legacy(f,receipt,prior,catalog->'rewards') END;
  SELECT coalesce(jsonb_object_agg(key,value) FILTER(WHERE NOT routed),'{}'),
    jsonb_object_agg(key,value) FILTER(WHERE routed) INTO expected,treasury FROM (
      SELECT key,value,(f ? 'treasury' AND f->>'kind'='final' AND
        coalesce(catalog->'materials'->key->>'purpose','')='corporation') routed FROM jsonb_each(rolled)
    ) grouped;
  IF receipt->'treasury' IS DISTINCT FROM (CASE WHEN corp IS NOT NULL AND treasury IS NOT NULL THEN
      jsonb_build_object('name',f#>'{treasury,name}','amounts',treasury) END)
    OR jsonb_array_length(coalesce(receipt->'materials','[]'))<>(SELECT count(*) FROM jsonb_each(expected))
    OR EXISTS(SELECT FROM jsonb_array_elements(receipt->'materials') lot
      WHERE lot->'soulbound' IS DISTINCT FROM 'false' OR lot->'quantity' IS DISTINCT FROM expected->(lot->>'materialId'))
    OR (SELECT count(DISTINCT lot->>'materialId') FROM jsonb_array_elements(receipt->'materials') lot)
      <>(SELECT count(*) FROM jsonb_each(expected)) THEN RAISE EXCEPTION 'E_ORIGIN_MATCH'; END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER origin_match AFTER INSERT ON public.meta_economy_receipts
  FOR EACH ROW WHEN (NEW.receipt_key LIKE 'reward-facts:%' OR NEW.receipt_key LIKE 'meta:settlement:%'
    OR NEW.response#>>'{receipt,kind}'='settlement')
  EXECUTE FUNCTION vd_origins.match_receipt();

-- The daily key remains per account and UTC day, regardless of which match
-- delivers it first. Only the server records the source in a private receipt.
CREATE FUNCTION vd_origins.active_day() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  src jsonb;
  m public.matches%ROWTYPE;
  player text;
  day bigint;
  who text := NEW.account_ids[1];
BEGIN
  SELECT response INTO src FROM public.meta_economy_receipts WHERE receipt_key='day-source:'||NEW.receipt_key
    AND account_ids=ARRAY[who] AND xmin=pg_current_xact_id()::xid;
  day := (src->>'day')::bigint;
  IF day IS NULL OR day<0 OR NEW.receipt_key IS DISTINCT FROM 'meta:season-day:'||vd_guard.digest(
    '['||to_json(who)::text||',"'||vd_guard.digest('["active-day",'||day||']')||'"]')
    THEN RAISE EXCEPTION 'E_ORIGIN_DAY'; END IF;
  SELECT * INTO m FROM public.matches WHERE id=src->>'matchId' AND id NOT LIKE 'private-%'
    AND coalesce(state->>'modeId','') NOT IN ('sector-zero','sector_zero') AND xmin<>pg_current_xact_id()::xid FOR SHARE;
  player := vd_origins.match_player(m.id,who);
  IF player IS NULL OR m.state->'players'->player->'ai'='true' OR m.state->'players'->player ? 'npc'
    OR NOT EXISTS(SELECT FROM jsonb_array_elements_text(m.economy_activity->(
       '['||to_json(player)::text||','||coalesce(m.state->'players'->player->>'claimedAt','0')||',"ordersUtc"]')) d
       WHERE d=day::text)
    THEN RAISE EXCEPTION 'E_ORIGIN_DAY'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_day AFTER INSERT ON public.meta_economy_receipts FOR EACH ROW
 WHEN (NEW.receipt_key LIKE 'meta:season-day:%' OR NEW.response#>>'{receipt,kind}'='season-day')
 EXECUTE FUNCTION vd_origins.active_day();
