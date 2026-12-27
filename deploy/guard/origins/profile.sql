-- A level is computed from commander XP. A profile degree is computed from
-- one metric. Pin these inputs before server access checks and ranking.
LOCK TABLE public.commander_xp,public.commander_credits,public.profile_progress,public.profile_credits,
  public.profile_career,public.profile_career_credits,public.registration_rewards,public.medals
  IN SHARE ROW EXCLUSIVE MODE;

CREATE VIEW vd_origins.profile_rows(kind,subject,payload) AS
  SELECT 'commander_xp',account_id,to_jsonb(xp) FROM public.commander_xp
  UNION ALL SELECT 'profile_progress',jsonb_build_array(account_id,metric)::text,to_jsonb(value)
    FROM public.profile_progress
  UNION ALL SELECT 'profile_career',account_id,career FROM public.profile_career
  UNION ALL SELECT 'medals',jsonb_build_array(account_id,medal_id)::text,jsonb_build_array(corp_id,at)
    FROM public.medals;

-- Consecutive matches may commit between two attestations. Preserve the last
-- admitted projection for a pending increase only. An expired checkpoint or
-- a value outside the witnessed chain makes both versions unavailable.
CREATE TABLE vd_origins.profile_previous(
  kind text NOT NULL, actor text NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(kind,actor)
);
CREATE OR REPLACE FUNCTION public.vd_profile_value(text,text,jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF $1 NOT IN ('commander_xp','profile_progress','profile_career','medals') THEN RETURN NULL; END IF;
  IF vd_origins.approved($1,$2,$3) THEN RETURN $3; END IF;
  IF vd_values.fresh() AND vd_origins.matches_tip($1,$2,$3) THEN
    RETURN (SELECT payload FROM vd_origins.profile_previous WHERE kind=$1 AND actor=vd_guard.digest($2));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.vd_profile_value(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vd_profile_value(text,text,jsonb) TO vd_runtime;

CREATE FUNCTION vd_origins.profile_change(category text,subject text,prior jsonb,updated jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF updated IS NULL THEN
    IF NOT pg_has_role(session_user,'vd_schema','MEMBER') OR current_setting('role')='vd_runtime'
      THEN RAISE EXCEPTION 'E_PROFILE_DELETE'; END IF;
    DELETE FROM vd_origins.profile_previous WHERE kind=category AND actor=vd_guard.digest(subject);
  ELSIF prior IS NOT NULL AND vd_origins.approved(category,subject,prior) THEN
    INSERT INTO vd_origins.profile_previous VALUES(category,vd_guard.digest(subject),prior)
      ON CONFLICT(kind,actor) DO UPDATE SET payload=EXCLUDED.payload;
  END IF;
  PERFORM vd_origins.observe(category,subject,prior,updated);
END $$;

-- Mirrors PROFILE_MEDALS, PRACTICE_LESSONS and ACADEMY_ACTS. The database
-- contract compares all identifiers, order and thresholds to the protocol.
CREATE TABLE vd_origins.profile_goals(id text PRIMARY KEY,metric text NOT NULL,goals integer[] NOT NULL);
INSERT INTO vd_origins.profile_goals VALUES
 ('first','wins','{1,10,50}'),('map','explored','{20,60,150}'),('shield','defended','{5,20,50}'),
 ('rescue','rescued','{1,3,10}'),('colony','worlds','{1,5,20}'),('ally','teamWins','{5,20,50}'),
 ('service','matches','{20,100,300}'),('engineer','buildings','{50,250,1000}'),
 ('pirates','pirateWins','{5,20,50}'),('flawless','intactWins','{1,10,30}'),
 ('legend','wins','{100,250,500}'),('explorer','explored','{100,250,500}'),
 ('contribution','registered','{1}'),('tutorial','tutorial','{1}'),('respect','likes','{10,100,1000}');

CREATE TABLE vd_origins.profile_lessons AS
  SELECT lesson, i AS position, i>10 AS act,
    CASE WHEN i>10 THEN catalog#>'{medals,academyAct}' ELSE (
      SELECT jsonb_object_agg(key,CASE WHEN key<>'sovereigns' AND
        (catalog#>'{medals,sovereignsOnly}') ? 'tutorial' THEN 0
        ELSE value::bigint*i/10-value::bigint*(i-1)/10 END)
      FROM jsonb_each(catalog#>'{medals,grades,3}')) END AS reward
  FROM vd_origins.rules CROSS JOIN unnest(ARRAY[
    'navigation','mining','science','shipyard','combat','docking','sortie','missile','transport','assault',
    'first-landing','space-battle','hold-yard','flagship-support','air-operation','third-side','spies','trade','empire','graduation'
  ]) WITH ORDINALITY AS lessons(lesson,i);
ALTER TABLE vd_origins.profile_lessons ALTER COLUMN reward SET NOT NULL;

CREATE FUNCTION vd_origins.degree_pay(who text,medal text,grade integer) RETURNS jsonb
LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN rules->'sovereignsOnly' ? medal THEN
    amount||'{"xp":0,"warrants":0}'::jsonb ELSE amount END
  FROM vd_origins.profile_goals g JOIN public.profile_progress p ON p.metric=g.metric,
    LATERAL (SELECT catalog->'medals' AS rules FROM vd_origins.rules) r,
    LATERAL (SELECT coalesce(CASE WHEN medal='contribution' THEN rules->'contributionIII' END,
      rules->'grades'->grade::text) AS amount) a
  WHERE g.id=medal AND p.account_id=who AND grade BETWEEN 1 AND 3 AND
    public.vd_profile_value('profile_progress',jsonb_build_array(who,g.metric)::text,
                            to_jsonb(p.value))::bigint>=g.goals[4-grade]
$$;

-- The wallet receipt is saved before lesson XP. A previous-version tutorial
-- can still collect missing installments if its own degree was already earned.
CREATE FUNCTION vd_origins.lesson_key(who text,lesson text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT 'meta:training-lesson:'||vd_guard.digest('['||to_json(who)::text||','||to_json(lesson)::text||']')
$$;
CREATE FUNCTION vd_origins.lesson_paid(who text,lesson text) RETURNS boolean
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM public.meta_economy_receipts r JOIN public.meta_economy_accounts a
    ON a.account_id=who WHERE r.receipt_key=vd_origins.lesson_key(who,lesson)
      AND r.account_ids=ARRAY[who] AND r.response->'ok'='true'
      AND r.response#>>'{receipt,id}'=r.receipt_key AND r.response#>>'{receipt,kind}'='training-lesson'
      AND (a.state->'counters'->('training:'||lesson)='1' OR
        (a.state#>'{counters,medal:tutorial:3}'='1' AND EXISTS(
          SELECT FROM vd_origins.profile_lessons l WHERE l.lesson=$2 AND NOT l.act))))
$$;

-- A unique marker can fund several accounts or metrics. Consume each component
-- once, even if a writer repeats the same increment inside the original transaction.
-- Store only the commitment to the source plus any unused numeric components.
CREATE TABLE vd_origins.profile_claims(id text PRIMARY KEY,tx xid8 NOT NULL,remaining jsonb NOT NULL);

CREATE FUNCTION vd_origins.registration_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF NOT pg_has_role(session_user,'vd_schema','MEMBER') OR current_setting('role')='vd_runtime'
      THEN RAISE EXCEPTION 'E_PROFILE_DELETE'; END IF;
  ELSIF TG_OP='INSERT' THEN
    IF NEW.xp<>25 OR NEW.accepted OR NOT EXISTS(
      SELECT FROM public.users WHERE id=NEW.account_id AND registration_reward)
      THEN RAISE EXCEPTION 'E_PROFILE_REGISTRATION'; END IF;
  ELSIF OLD.account_id<>NEW.account_id OR OLD.xp<>NEW.xp OR OLD.accepted OR NOT NEW.accepted
    THEN RAISE EXCEPTION 'E_PROFILE_REGISTRATION';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_registration AFTER INSERT OR UPDATE OR DELETE ON public.registration_rewards
 FOR EACH ROW EXECUTE FUNCTION vd_origins.registration_check();

CREATE FUNCTION vd_origins.xp_source(who text,source text) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n bigint;
BEGIN
  IF source IS NULL THEN
    RETURN (SELECT xp FROM public.registration_rewards WHERE account_id=who AND NOT accepted
      AND xmin=pg_current_xact_id()::xid);
  END IF;
  IF NOT EXISTS(SELECT FROM public.commander_credits WHERE match_id=source AND xmin=pg_current_xact_id()::xid)
    THEN RETURN NULL; END IF;
  IF source LIKE 'training-xp:%' THEN
    SELECT (reward->>'xp')::bigint INTO n FROM vd_origins.profile_lessons l
      WHERE source='training-xp:'||who||':'||l.lesson AND
        (vd_origins.lesson_paid(who,l.lesson) OR
          (NOT act AND vd_origins.degree_pay(who,'tutorial',3) IS NOT NULL))
        AND (act OR NOT EXISTS(SELECT FROM public.commander_credits WHERE match_id='medal-xp:'||who||':tutorial:3'));
  ELSIF source LIKE 'medal-xp:%' THEN
    SELECT (vd_origins.degree_pay(who,g.id,d)->>'xp')::bigint INTO n
      FROM vd_origins.profile_goals g CROSS JOIN generate_series(1,3) d
      WHERE g.id<>'tutorial' AND source='medal-xp:'||who||':'||g.id||':'||d::text;
  ELSIF source NOT LIKE 'private-%' THEN
    -- creditCommanderXp pays the server's whole roster. A reserved AvA
    -- participant can earn XP without visiting the map. Only profile
    -- achievements require seat confirmation. Population bots bank XP in
    -- bot_roster_results and have neither a user nor an AvA roster entry.
    WITH roster AS (
      SELECT a.seats->>who AS player FROM public.ava_sessions a
        WHERE a.match_id=source AND a.seats ? who
      UNION
      SELECT s.player_id FROM public.seats s JOIN public.users u ON lower(u.login)=lower(s.nick)
        WHERE s.room=source AND u.id=who AND u.deletion_requested_at IS NULL
    ), seat AS (
      SELECT CASE WHEN count(*)=1 THEN min(player)
                  WHEN count(*)=0 THEN vd_origins.match_player(source,who) END AS player
        FROM roster
    )
    SELECT (m.state#>'{match,rewards}'->seat.player->>'xp')::bigint INTO n
      FROM public.matches m CROSS JOIN seat
      WHERE m.id=source AND m.status='ended' AND m.state#>>'{match,status}'='ended'
        AND m.state->'players' ? seat.player AND m.state->'players'->seat.player->>'npc' IS NULL;
  END IF;
  RETURN n;
END $$;

CREATE FUNCTION vd_origins.xp_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  who text := coalesce(NEW.account_id,OLD.account_id);
  source text := nullif(current_setting('averion.match',true),'');
  delta bigint := NEW.xp-coalesce(OLD.xp,0);
BEGIN
  IF TG_OP<>'DELETE' THEN
    IF NEW.account_id<>OLD.account_id OR delta<=0 OR NEW.xp>9007199254740991
      OR delta IS DISTINCT FROM vd_origins.xp_source(who,source)
      THEN RAISE EXCEPTION 'E_PROFILE_XP'; END IF;
    INSERT INTO vd_origins.profile_claims VALUES(
      vd_guard.digest(jsonb_build_array('xp',who,source)::text),pg_current_xact_id(),'{}')
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'E_PROFILE_REPEAT'; END IF;
  END IF;
  PERFORM vd_origins.profile_change('commander_xp',who,to_jsonb(OLD.xp),to_jsonb(NEW.xp));
  RETURN NULL;
END $$;
CREATE TRIGGER origin_xp AFTER INSERT OR UPDATE OR DELETE ON public.commander_xp
 FOR EACH ROW EXECUTE FUNCTION vd_origins.xp_change();

-- Match the server's matchProfileProgress. Holdings are counted at the
-- terminal snapshot. Fork sites, orbital berths and junctions are not worlds.
CREATE FUNCTION vd_origins.match_profile(source text,who text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  s jsonb;
  p text;
  won boolean;
  worlds integer;
  buildings bigint;
  explored integer;
  pirates boolean;
BEGIN
  SELECT m.state INTO s FROM public.matches m WHERE m.id=source AND m.status='ended'
    AND m.state#>>'{match,status}'='ended' AND m.id NOT LIKE 'private-%';
  IF s IS NULL THEN RETURN NULL; END IF;
  p := vd_origins.match_player(source,who);
  IF p IS NULL OR (s#>'{match,rewards}' ? p) IS NOT TRUE THEN
    -- Population bots settle progress before the history row is inserted.
    SELECT a.player_id INTO p FROM public.bot_roster_assignments a
      JOIN public.bot_roster_identities b ON b.id=a.bot_id
      JOIN public.seats seat ON seat.room=a.match_id AND seat.nick=b.login AND seat.player_id=a.player_id
      WHERE a.match_id=source AND a.bot_id=who AND a.active
        AND s->'players'->a.player_id->'seated'='true' AND s->'players'->a.player_id->>'npc' IS NULL;
  END IF;
  IF p IS NULL THEN RETURN NULL; END IF;
  won := coalesce(s#>>'{match,winner}'=p OR s#>'{match,winners}' ? p,false);
  SELECT count(*),coalesce(sum(jsonb_array_length(value->'buildings')),0) INTO worlds,buildings
    FROM jsonb_each(s->'planets') WHERE value->>'owner'=p AND NOT value ?| ARRAY['fork','stationHost'];
  SELECT count(*) INTO explored FROM jsonb_object_keys(s->'fog'->p) site
    WHERE site NOT LIKE 'junction~%' AND NOT coalesce(s->'planets'->site ?| ARRAY['fork','stationHost'],false);
  SELECT count(*)>0 AND bool_and(value->>'status' IS NOT DISTINCT FROM 'defeated') INTO pirates
    FROM jsonb_each(s->'players') WHERE value->>'npc'='pirate';
  RETURN jsonb_build_object('matches',1,'wins',won::int,
    'teamWins',(won AND coalesce(jsonb_array_length(s#>'{match,winners}'),0)>1)::int,
    'explored',explored,'rescued',coalesce(jsonb_array_length(s#>'{missionFacts,recruited}'->p),0),
    'worlds',worlds,'buildings',buildings,'defended',CASE WHEN won THEN worlds ELSE 0 END,
    'intactWins',(won AND s ? 'missionFacts' AND coalesce(jsonb_array_length(s#>'{missionFacts,fallen}'->p),0)=0)::int,
    'pirateWins',(won AND pirates)::int);
END $$;

CREATE FUNCTION vd_origins.progress_source(who text,source text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF source IS NULL THEN
    IF EXISTS(SELECT FROM public.registration_rewards WHERE account_id=who AND NOT accepted
      AND xmin=pg_current_xact_id()::xid) THEN RETURN '{"registered":1}'; END IF;
  ELSIF source LIKE 'training:%' THEN
    RETURN (SELECT jsonb_build_object('lesson-'||lesson,1) FROM vd_origins.profile_lessons l
      WHERE source='training:'||lesson AND vd_origins.lesson_paid(who,lesson));
  ELSIF source='tutorial:'||who THEN
    IF NOT EXISTS(SELECT FROM vd_origins.profile_lessons l WHERE NOT l.act AND NOT EXISTS(
      SELECT FROM public.profile_progress p WHERE p.account_id=who AND p.metric='lesson-'||l.lesson
        AND p.value=1 AND vd_origins.matches_tip('profile_progress',jsonb_build_array(who,p.metric)::text,to_jsonb(p.value))))
      THEN RETURN '{"tutorial":1}'; END IF;
  ELSIF source LIKE 'like:%' THEN
    IF EXISTS(SELECT FROM public.match_likes l JOIN public.matches m ON m.id=l.match_id
      WHERE l.to_id=who AND l.from_id<>who AND l.match_id NOT LIKE 'private-%'
        AND source='like:'||l.match_id||':'||l.from_id AND m.status='ended'
        AND (SELECT count(DISTINCT seat.account) FROM (
          SELECT DISTINCT ON (p.key::jsonb->>0) p.value->>'accountId' AS account
          FROM jsonb_each(m.match_reward_progress->'players') p
          JOIN LATERAL (SELECT m.state->'players'->(p.key::jsonb->>0) AS player) s ON true
          WHERE (p.value->>'orders')::bigint>=1 AND s.player IS NOT NULL AND s.player->'ai' IS DISTINCT FROM 'true'
            AND coalesce(s.player->>'npc','false')='false'
          ORDER BY p.key::jsonb->>0,(p.value->>'claimedAt')::bigint DESC
        ) seat WHERE seat.account IN (l.from_id,who))=2)
      THEN RETURN '{"likes":1}'; END IF;
  ELSE RETURN vd_origins.match_profile(source,who);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION vd_origins.progress_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  who text := coalesce(NEW.account_id,OLD.account_id);
  metric text := coalesce(NEW.metric,OLD.metric);
  source text := nullif(current_setting('averion.match',true),'');
  proof text := vd_guard.digest(jsonb_build_array('progress',who,source)::text);
  delta bigint := NEW.value-coalesce(OLD.value,0);
  gains jsonb;
BEGIN
  IF TG_OP<>'DELETE' THEN
    IF NEW.account_id<>OLD.account_id OR NEW.metric<>OLD.metric OR delta<=0 OR NEW.value>9007199254740991
      OR (source IS NOT NULL AND NOT EXISTS(SELECT FROM public.profile_credits
          WHERE match_id=source AND account_id=who AND xmin=pg_current_xact_id()::xid))
      THEN RAISE EXCEPTION 'E_PROFILE_PROGRESS'; END IF;
    -- Compute potentially large end-of-match holdings only once per seat.
    SELECT remaining INTO gains FROM vd_origins.profile_claims WHERE id=proof AND tx=pg_current_xact_id();
    IF NOT FOUND THEN
      gains := vd_origins.progress_source(who,source);
      IF gains IS NULL THEN RAISE EXCEPTION 'E_PROFILE_PROGRESS'; END IF;
      INSERT INTO vd_origins.profile_claims VALUES(proof,pg_current_xact_id(),gains)
        ON CONFLICT DO NOTHING;
      IF NOT FOUND THEN RAISE EXCEPTION 'E_PROFILE_REPEAT'; END IF;
    END IF;
    IF gains->metric IS DISTINCT FROM to_jsonb(delta) THEN RAISE EXCEPTION 'E_PROFILE_PROGRESS'; END IF;
    UPDATE vd_origins.profile_claims SET remaining=remaining-metric WHERE id=proof;
  END IF;
  PERFORM vd_origins.profile_change('profile_progress',jsonb_build_array(who,metric)::text,
    to_jsonb(OLD.value),to_jsonb(NEW.value));
  RETURN NULL;
END $$;
CREATE TRIGGER origin_progress AFTER INSERT OR UPDATE OR DELETE ON public.profile_progress
 FOR EACH ROW EXECUTE FUNCTION vd_origins.progress_change();

-- playerCareer.settleCareer also counts earlier tenures with recorded combat.
-- Recompute the accumulated totals rather than trusting a replacement JSON.
CREATE FUNCTION vd_origins.career_total(source text,who text,prior jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  s jsonb;
  ledger jsonb;
  mode text;
  win integer;
  parties integer;
  combat jsonb := coalesce(prior->'pvp','{}');
  incoming jsonb;
  modes jsonb := coalesce(prior->'modes','{}');
  field text;
  bag jsonb;
  r record;
BEGIN
  SELECT state,career INTO s,ledger FROM public.matches WHERE id=source AND status='ended'
    AND state#>>'{match,status}'='ended' AND jsonb_typeof(state#>'{match,rewards}')='object'
    AND id NOT LIKE 'private-%' AND coalesce(state->'pve','false')='false'
    AND nullif(state->>'mapId','') IS NOT NULL
    AND ((state->>'mapId')||':'||coalesce(state->>'modeId','')) !~* 'training|tutorial|test|proving|pve|sector[-_]zero';
  IF ledger IS NULL THEN RETURN NULL; END IF;
  WITH participants AS (
    SELECT o.value->>'accountId' account,coalesce(s#>>'{match,winner}'=o.key OR s#>'{match,winners}' ? o.key,false) won
      FROM jsonb_each(ledger->'owners') o WHERE s->'players'->o.key->'seated'='true'
        AND coalesce(s->'players'->o.key->>'npc','false')='false'
        AND coalesce(s->'players'->o.key->'claimedAt','null')=o.value->'claimedAt'
    UNION ALL SELECT jsonb_object_keys(ledger->'players'),false
  )
  SELECT count(DISTINCT account),bool_or(won) FILTER(WHERE account=who)::int INTO parties,win
    FROM participants;
  IF win IS NULL THEN RETURN NULL; END IF;
  mode := CASE WHEN parties<2 THEN 'versus-bots' ELSE coalesce(s->>'modeId',s->>'mapId') END;
  modes := modes||jsonb_build_object(mode,jsonb_build_object(
    'matches',coalesce((modes->mode->>'matches')::bigint,0)+1,'wins',coalesce((modes->mode->>'wins')::bigint,0)+win));
  incoming := ledger->'players'->who;
  FOREACH field IN ARRAY ARRAY['destroyed','lost'] LOOP
    combat := combat||jsonb_build_object(field,
      coalesce((combat->>field)::bigint,0)+coalesce((incoming->>field)::bigint,0));
    field := field||'Cost';
    bag := coalesce(combat->field,'{}');
    FOR r IN SELECT * FROM jsonb_each(incoming->field) LOOP
      IF r.key~'^[a-z][a-z0-9_-]{0,63}$' AND r.value::text~'^[0-9]+$'
        AND r.value::numeric+coalesce((bag->>r.key)::numeric,0)<=9007199254740991 THEN
        bag := bag||jsonb_build_object(r.key,r.value::bigint+coalesce((bag->>r.key)::bigint,0));
      END IF;
    END LOOP;
    combat := combat||jsonb_build_object(field,bag);
  END LOOP;
  RETURN jsonb_build_object('matches',coalesce((prior->>'matches')::bigint,0)+1,
    'wins',coalesce((prior->>'wins')::bigint,0)+win,'pvp',combat,'modes',modes,
    'since',least((prior->>'since')::bigint,(ledger->>'since')::bigint));
END $$;

CREATE FUNCTION vd_origins.career_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  who text := coalesce(NEW.account_id,OLD.account_id);
  source text := nullif(current_setting('averion.match',true),'');
BEGIN
  IF TG_OP<>'DELETE' THEN
    IF NEW.account_id<>OLD.account_id OR NOT EXISTS(
      SELECT FROM public.profile_career_credits WHERE match_id=source AND account_id=who AND xmin=pg_current_xact_id()::xid)
      OR NEW.career IS DISTINCT FROM vd_origins.career_total(source,who,OLD.career)
      THEN RAISE EXCEPTION 'E_PROFILE_CAREER'; END IF;
    INSERT INTO vd_origins.profile_claims VALUES(
      vd_guard.digest(jsonb_build_array('career',who,source)::text),pg_current_xact_id(),'{}')
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'E_PROFILE_REPEAT'; END IF;
  END IF;
  PERFORM vd_origins.profile_change('profile_career',who,OLD.career,NEW.career);
  RETURN NULL;
END $$;
CREATE TRIGGER origin_career AFTER INSERT OR UPDATE OR DELETE ON public.profile_career
 FOR EACH ROW EXECUTE FUNCTION vd_origins.career_change();

-- The award and its audit are one statement. Check both memberships and the
-- exact manual condition against completed AvA results at award time.
CREATE FUNCTION vd_origins.manual_medal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  key text := jsonb_build_array(coalesce(NEW.account_id,OLD.account_id),coalesce(NEW.medal_id,OLD.medal_id))::text;
  games integer;
  victories integer;
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM vd_origins.profile_change('medals',key,jsonb_build_array(OLD.corp_id,OLD.at),NULL);
    RETURN NULL;
  END IF;
  IF TG_OP<>'INSERT' OR NOT EXISTS(
    SELECT FROM public.corp_audit a JOIN public.corp_members giver ON giver.account_id=a.actor
    JOIN public.corp_members recipient ON recipient.account_id=a.target
    WHERE a.corp_id=NEW.corp_id AND a.at=NEW.at AND a.action='medal' AND a.target=NEW.account_id
      AND a.detail=NEW.medal_id AND a.xmin=pg_current_xact_id()::xid
      AND giver.corp_id=a.corp_id AND giver.role IN ('head','officer')
      AND recipient.corp_id=a.corp_id AND recipient.role IN ('head','officer','member')
    FOR SHARE OF giver,recipient
  ) THEN RAISE EXCEPTION 'E_PROFILE_MEDAL'; END IF;
  SELECT count(*),count(*) FILTER(WHERE winner_corp=NEW.corp_id) INTO games,victories
    FROM public.ava_results WHERE challenger_corp=NEW.corp_id OR target_corp=NEW.corp_id;
  IF NOT (CASE NEW.medal_id WHEN 'ava_first_victory' THEN victories>=1
    WHEN 'ava_champion_5' THEN victories>=5 WHEN 'ava_veteran_10' THEN games>=10 ELSE false END)
    THEN RAISE EXCEPTION 'E_PROFILE_MEDAL'; END IF;
  PERFORM vd_origins.profile_change('medals',key,NULL,jsonb_build_array(NEW.corp_id,NEW.at));
  RETURN NULL;
END $$;
CREATE TRIGGER origin_medal AFTER INSERT OR UPDATE OR DELETE ON public.medals
 FOR EACH ROW EXECUTE FUNCTION vd_origins.manual_medal();

-- Per-degree totals must come from the same authoritative thresholds as XP.
-- Tutorial practice installments and the final award share one budget.
CREATE FUNCTION vd_origins.unpaid_degree(who text,medal text,grade integer,counters jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE pay jsonb := vd_origins.degree_pay(who,medal,grade);
BEGIN
  IF pay IS NULL OR counters ? ('medal:'||medal||':'||grade::text)
    THEN RAISE EXCEPTION 'E_PROFILE_DEGREE'; END IF;
  IF medal='tutorial' THEN
    SELECT jsonb_object_agg(k, (pay->>k)::int-coalesce((
      SELECT sum((l.reward->>k)::int) FROM vd_origins.profile_lessons l
        WHERE NOT l.act AND counters ? ('training:'||l.lesson)),0)) INTO pay
      FROM unnest(ARRAY['xp','warrants','sovereigns']) k;
  END IF;
  RETURN pay||jsonb_build_object('medalId',medal,'grade',grade);
END $$;

CREATE FUNCTION vd_origins.medal_counters(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_object_agg(key,value),'{}') FROM jsonb_each(s->'counters')
   WHERE key LIKE 'medal:%' OR key LIKE 'training:%'
$$;
CREATE FUNCTION vd_origins.medal_looks(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_agg(look ORDER BY look),'[]') FROM jsonb_array_elements_text(s->'cosmetics') look
    WHERE look LIKE 'medal:%'
$$;

CREATE FUNCTION vd_origins.season_medal(who text,prior jsonb,updated jsonb,k text,body jsonb)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  counter text := body->>'counter';
  season text := substr(split_part(counter,':',2),8);
  grade text := split_part(counter,':',3);
  progress jsonb := updated->'season'->season;
BEGIN
  IF counter IS DISTINCT FROM 'medal:season_'||season||':'||grade OR
    k IS DISTINCT FROM 'value:medal:'||vd_guard.digest('['||to_json(who)::text||','||to_json(counter)::text||']') OR
    NOT EXISTS(
      SELECT FROM vd_origins.rules r CROSS JOIN jsonb_array_elements(catalog->'seasons') s
      CROSS JOIN jsonb_array_elements(s->'milestones') m CROSS JOIN unnest(ARRAY['free','premium']) t
      WHERE s->>'id'=season AND m->t->>'medal'=grade
        AND body-'counter'=catalog->'medals'->'grades'->grade
        AND (progress->>'xp')::bigint>=((m->>'level')::bigint-1)*(s->>'xpPerLevel')::bigint
        AND (t='free' OR progress->'premium'='true')
        AND progress->'claimed' ? (t||':'||(m->>'level'))
        AND NOT coalesce(prior->'season'->season->'claimed' ? (t||':'||(m->>'level')),false))
    THEN RAISE EXCEPTION 'E_PROFILE_SEASON'; END IF;
  RETURN 'medal:'||season||':'||grade;
END $$;

CREATE FUNCTION vd_origins.medal_rewards() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  who text := NEW.account_id;
  expected jsonb := vd_origins.medal_counters(OLD.state);
  looks jsonb := vd_origins.medal_looks(OLD.state);
  rec record;
  unit record;
  item jsonb;
  key text;
  coins bigint;
  warrants bigint;
BEGIN
  FOR rec IN SELECT * FROM vd_values.sources(who)
    WHERE kind IN ('training-lesson','medal-reward') OR k LIKE 'value:medal:%'
  LOOP
    IF rec.k LIKE 'value:medal:%' THEN
      key := rec.body->>'counter';
      IF expected ? key THEN RAISE EXCEPTION 'E_PROFILE_SEASON'; END IF;
      looks := looks||jsonb_build_array(vd_origins.season_medal(who,OLD.state,NEW.state,rec.k,rec.body));
      expected := expected||jsonb_build_object(key,1);
    ELSIF rec.kind='training-lesson' THEN
      SELECT l.* INTO unit FROM vd_origins.profile_lessons l
        WHERE vd_origins.lesson_key(who,l.lesson)=rec.k;
      IF NOT FOUND THEN RAISE EXCEPTION 'E_PROFILE_LESSON'; END IF;
      key := 'training:'||unit.lesson;
      IF NOT unit.act AND expected ? 'medal:tutorial:3' THEN
        IF rec.receipt ?| ARRAY['sovereignsGranted','warrants'] THEN RAISE EXCEPTION 'E_PROFILE_LESSON'; END IF;
        CONTINUE;
      END IF;
      IF expected ? key OR rec.receipt->'sovereignsGranted' IS DISTINCT FROM unit.reward->'sovereigns'
        OR rec.receipt->'warrants' IS DISTINCT FROM unit.reward->'warrants'
        THEN RAISE EXCEPTION 'E_PROFILE_LESSON'; END IF;
      expected := expected||jsonb_build_object(key,1);
    ELSE
      coins := 0;
      warrants := 0;
      FOR item IN SELECT value FROM jsonb_array_elements(rec.receipt->'medals') LOOP
        IF item IS DISTINCT FROM vd_origins.unpaid_degree(who,item->>'medalId',(item->>'grade')::int,expected)
          THEN RAISE EXCEPTION 'E_PROFILE_DEGREE'; END IF;
        key := 'medal:'||(item->>'medalId')||':'||(item->>'grade');
        expected := expected||jsonb_build_object(key,1);
        coins := coins+(item->>'sovereigns')::bigint;
        warrants := warrants+(item->>'warrants')::bigint;
      END LOOP;
      IF rec.receipt->'sovereignsGranted' IS DISTINCT FROM to_jsonb(coins)
        OR rec.receipt->'warrants' IS DISTINCT FROM to_jsonb(warrants)
        THEN RAISE EXCEPTION 'E_PROFILE_DEGREE'; END IF;
    END IF;
  END LOOP;
  IF vd_origins.medal_counters(NEW.state) IS DISTINCT FROM expected OR
     vd_origins.medal_looks(NEW.state) IS DISTINCT FROM
       (SELECT coalesce(jsonb_agg(look ORDER BY look),'[]') FROM jsonb_array_elements_text(looks) look)
    THEN RAISE EXCEPTION 'E_PROFILE_REWARDS'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_medal_rewards AFTER INSERT OR UPDATE OF state ON public.meta_economy_accounts
 FOR EACH ROW EXECUTE FUNCTION vd_origins.medal_rewards();
