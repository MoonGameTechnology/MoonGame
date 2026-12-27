-- Seasonal XP and its contract bonuses are derived from the same authorized
-- match or day. A pass selection, purchase or choice can claim unlocked
-- rewards, but it does not itself earn experience.
CREATE FUNCTION vd_origins.season_progress(a public.meta_economy_accounts,b public.meta_economy_accounts,c jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  key text;
  edition jsonb;
  prior jsonb;
  progress jsonb;
  earned integer := 0;
  moment bigint;
  limit_xp integer;
  total bigint;
  fact jsonb;
  previous jsonb;
  entry record;
  bonus float8;
  metrics jsonb := '{}';
  contracts jsonb;
  clause jsonb;
  contract text;
  metric text;
  n integer;
  award text;
  source_seen boolean := false;
BEGIN
  IF NOT coalesce(b.state->'season','{}') ?& ARRAY(SELECT jsonb_object_keys(a.state->'season')) THEN
    RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
  FOR key,progress IN SELECT seasonrow.* FROM jsonb_each(b.state->'season') seasonrow
       WHERE seasonrow.value IS DISTINCT FROM a.state->'season'->seasonrow.key LOOP
    prior := a.state->'season'->key;
    SELECT s INTO STRICT edition FROM jsonb_array_elements(c->'seasons') s WHERE s->>'id'=key;
    IF source_seen OR NOT (progress->'claimed' @> coalesce(prior->'claimed','[]')) THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
    FOR entry IN SELECT * FROM vd_values.sources(b.account_id)
      WHERE kind IN ('settlement','season-day','season-select','season-choice','store-buy')
        OR k LIKE 'entitlement-origin:%' OR k LIKE 'entitlement-revocation:%' LOOP
      IF source_seen THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
      source_seen := true;
      IF entry.kind='season-day' THEN
        SELECT (response->>'day')::bigint*86400000 INTO STRICT moment FROM public.meta_economy_receipts
          WHERE receipt_key='day-source:'||entry.k;
        earned := coalesce((edition->>'dailyXp')::int,0);
      ELSIF entry.kind='settlement' THEN
        SELECT response INTO STRICT fact FROM public.meta_economy_receipts
          WHERE account_ids @> ARRAY[b.account_id] AND receipt_key LIKE 'reward-facts:%'
            AND vd_origins.match_command(response)=entry.k;
        IF fact->'participation' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
        previous := a.state->'operations'->(fact->>'matchId');
        moment := (fact->>'occurredAt')::bigint;
        metrics := coalesce(fact->'seasonFacts','{}');
        IF fact->>'kind'='final' THEN metrics := metrics||'{"matches":1}'; END IF;
        earned := (c#>>'{rewards,seasonXp}')::int;
        IF NOT fact ? 'finalReward' THEN
          IF fact->>'kind'='stage' THEN
            bonus := (c#>'{rewards,stageFractions}'->>((fact->>'stage')::int-1))::float8;
          ELSE
            SELECT 1+coalesce((SELECT (v->>'percent')::float8 FROM jsonb_array_elements(c#>'{rewards,resultBonuses}') v
              WHERE (fact->>'place')::int<=(v->>'maxPlace')::int LIMIT 1),0)/100 INTO bonus;
          END IF;
          earned := greatest(0,floor(coalesce((previous->>'seasonXpBudget')::int,earned)*bonus)::int-
                                 coalesce((previous->>'seasonXp')::int,0));
        END IF;
      END IF;
      contracts := coalesce(prior->'contracts','{}');
      IF moment IS NOT NULL THEN
        IF b.state->>'activeSeasonId' IS DISTINCT FROM key OR moment<(edition->>'startsAt')::bigint THEN
          RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
        FOR clause IN SELECT value FROM jsonb_array_elements(edition->'contracts') LOOP
          contract := clause->>'id';
          metric := clause->>'metric';
          IF moment<(edition->>'startsAt')::bigint+((clause->>'week')::int-1)*604800000::bigint
            OR coalesce(prior->'claimed','[]') ? ('contract:'||contract) THEN CONTINUE; END IF;
          n := least((clause->>'target')::int,coalesce((contracts->>contract)::int,0)
             +greatest(0,coalesce((metrics->>metric)::int,0)-coalesce((previous->'metrics'->>metric)::int,0)));
          contracts := jsonb_set(contracts,ARRAY[contract],to_jsonb(n));
          IF n=(clause->>'target')::int THEN
            IF NOT progress->'claimed' ? ('contract:'||contract) THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
            earned := earned+(clause->>'xp')::int;
          END IF;
        END LOOP;
        IF entry.receipt->'seasonXp' IS DISTINCT FROM to_jsonb(earned) THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
      END IF;
    END LOOP;
    limit_xp := ((edition->>'levels')::int-1)*(edition->>'xpPerLevel')::int;
    total := coalesce((prior->>'xp')::int,0)+earned;
    IF NOT source_seen OR progress->'contracts' IS DISTINCT FROM contracts
      OR progress->'xp' IS DISTINCT FROM to_jsonb(least(total,limit_xp))
      OR coalesce(progress->'overflowXp','0') IS DISTINCT FROM to_jsonb(coalesce((prior->>'overflowXp')::bigint,0)+
        CASE WHEN edition ? 'overflow' THEN greatest(0,total-limit_xp) ELSE 0 END)
      THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
    FOR award IN SELECT value FROM jsonb_array_elements_text(progress->'claimed')
       WHERE NOT coalesce(prior->'claimed','[]') ? value LOOP
      IF award~'^(free|premium):[0-9]+$' THEN
        IF (award LIKE 'premium:%' AND progress->'premium' IS DISTINCT FROM 'true'::jsonb)
          OR split_part(award,':',2)::int NOT BETWEEN 1 AND 1+(progress->>'xp')::int/(edition->>'xpPerLevel')::int
          THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
      ELSIF award~'^overflow:[0-9]+$' THEN
        IF coalesce((progress->>'overflowXp')::bigint,0)<split_part(award,':',2)::bigint*(edition#>>'{overflow,xp}')::int
          THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
      ELSIF NOT EXISTS(SELECT FROM jsonb_array_elements(edition->'contracts') v
         WHERE 'contract:'||(v->>'id')=award AND contracts->(v->>'id')=v->'target')
        THEN RAISE EXCEPTION 'E_ORIGIN_SEASON'; END IF;
    END LOOP;
  END LOOP;
END $$;
