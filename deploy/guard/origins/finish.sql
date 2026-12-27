CREATE FUNCTION vd_origins.account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  keyhash text := vd_guard.digest(coalesce(NEW.account_id,OLD.account_id));
  rules vd_origins.rules%ROWTYPE;
  budget jsonb;
  changed boolean;
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM vd_origins.inventory WHERE actor=keyhash;
    RETURN NULL;
  END IF;
  IF TG_OP='INSERT' THEN
    IF coalesce(NEW.state->'season','{}')<>'{}' OR vd_origins.privileges(NEW.state)<>vd_origins.privileges(NULL)
      OR vd_origins.stock(NEW.state)<>vd_origins.stock(NULL) THEN RAISE EXCEPTION 'E_ORIGIN_SEED'; END IF;
    INSERT INTO vd_origins.inventory VALUES(keyhash,NULL,vd_origins.stock(NULL),false);
    RETURN NULL;
  END IF;
  changed := OLD.state->'materials' IS DISTINCT FROM NEW.state->'materials'
    OR OLD.state->'moduleBlueprints' IS DISTINCT FROM NEW.state->'moduleBlueprints'
    OR vd_origins.privileges(OLD.state)<>vd_origins.privileges(NEW.state);
  IF OLD.state->'season' IS DISTINCT FROM NEW.state->'season' THEN
    PERFORM vd_origins.season_progress(OLD,NEW,(SELECT catalog FROM vd_origins.rules));
  END IF;
  IF NOT changed AND NOT EXISTS(SELECT FROM vd_values.sources(NEW.account_id)
      WHERE kind IN ('premium-daily','store-buy','craft','module-upgrade')) THEN RETURN NULL; END IF;
  SELECT * INTO STRICT rules FROM vd_origins.rules;
  SELECT available INTO STRICT budget FROM vd_origins.inventory WHERE actor=keyhash FOR UPDATE;
  budget := vd_origins.verify_progress(OLD,NEW,budget,rules);
  IF OLD.state->'materials' IS DISTINCT FROM NEW.state->'materials' THEN
    budget := vd_origins.materials(OLD,NEW,budget,rules.catalog);
  ELSIF EXISTS(SELECT FROM vd_values.sources(NEW.account_id) WHERE kind='craft') THEN
    RAISE EXCEPTION 'E_ORIGIN_DEBIT';
  END IF;
  IF changed THEN
    UPDATE vd_origins.inventory SET available=budget,pending=true WHERE actor=keyhash;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER origin_account AFTER INSERT OR UPDATE OR DELETE ON public.meta_economy_accounts
  FOR EACH ROW EXECUTE FUNCTION vd_origins.account();

CREATE VIEW vd_origins.projections AS
  SELECT * FROM vd_origins.profile_rows UNION ALL SELECT * FROM vd_origins.corporation_rows
  UNION ALL SELECT 'listing',l.id,to_jsonb(l) FROM public.meta_material_listings l;

-- Recompute the rules commitment on each publication, including trigger
-- bindings and the exact local definitions, independently of the original pin.
CREATE FUNCTION vd_origins.policy() RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH specs AS (
   SELECT jsonb_build_array(p.proname,pg_get_function_identity_arguments(p.oid),p.prosrc,p.prosecdef,
       p.proconfig,pg_get_userbyid(p.proowner))::text AS spec FROM pg_proc p
     WHERE p.pronamespace='vd_origins'::regnamespace OR p.oid='vd_values.account_change()'::regprocedure OR
       (p.pronamespace='public'::regnamespace AND p.proname IN ('vd_profile_value','vd_privileges_allowed'))
   UNION ALL SELECT jsonb_build_array(t.tgenabled,pg_get_triggerdef(t.oid))::text
     FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE p.pronamespace='vd_origins'::regnamespace
   UNION ALL SELECT to_jsonb(r)::text FROM vd_origins.rules r
   UNION ALL SELECT to_jsonb(c)::text FROM vd_origins.corp_catalog c
   UNION ALL SELECT to_jsonb(g)::text FROM vd_origins.profile_goals g
   UNION ALL SELECT to_jsonb(l)::text FROM vd_origins.profile_lessons l
 )
 SELECT to_jsonb(vd_guard.digest(string_agg(spec,E'\n' ORDER BY spec COLLATE "C"))) FROM specs
$$;

CREATE FUNCTION vd_origins.attest() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT vd_origins.matches_tip('policy','v1',vd_origins.policy())
   OR EXISTS(
     SELECT FROM (SELECT kind category,vd_guard.digest(subject) actor,vd_guard.digest(payload::text) observed
        FROM vd_origins.projections) live FULL JOIN vd_origins.heads USING(category,actor)
     WHERE category<>'policy' AND observed IS DISTINCT FROM value)
   OR EXISTS(
     SELECT FROM vd_origins.heads h LEFT JOIN public.meta_economy_receipts r ON r.receipt_key='origin:v1:'||h.link
     WHERE h.link IS DISTINCT FROM vd_guard.digest(r.response::text) OR h.category<>r.response->>0 OR h.actor<>r.response->>1
       OR h.version<>(r.response->>2)::bigint OR h.value IS DISTINCT FROM r.response->>5)
   THEN RAISE EXCEPTION 'E_ORIGIN_SNAPSHOT'; END IF;
 UPDATE vd_origins.heads SET pending=false WHERE pending;
 PERFORM vd_origins.publish_corporations();
 UPDATE vd_origins.inventory i SET available=vd_origins.stock(a.state),pending=false,
     approved=vd_guard.digest(vd_origins.privileges(a.state)::text)
   FROM public.meta_economy_accounts a WHERE i.actor=vd_guard.digest(a.account_id) AND i.pending;
 RETURN NULL;
END $$;
CREATE TRIGGER origin_publish AFTER INSERT OR UPDATE OF commitment ON vd_assets.checkpoint
  FOR EACH ROW EXECUTE FUNCTION vd_origins.attest();
CREATE VIEW vd_origins.waiting AS SELECT EXISTS(SELECT FROM vd_origins.heads WHERE pending)
 OR EXISTS(SELECT FROM vd_origins.inventory WHERE pending) AS waiting;
REVOKE ALL ON ALL TABLES IN SCHEMA vd_origins FROM PUBLIC,vd_runtime;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA vd_origins FROM PUBLIC,vd_runtime;
REVOKE ALL ON FUNCTION public.vd_privileges_allowed(public.meta_economy_accounts) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vd_privileges_allowed(public.meta_economy_accounts) TO vd_runtime;
GRANT USAGE ON SCHEMA vd_origins TO vd_attestor;
GRANT SELECT ON vd_origins.waiting TO vd_attestor;
SELECT vd_origins.observe('policy','v1',NULL,vd_origins.policy());
SELECT vd_origins.observe(kind,subject,NULL,payload) FROM vd_origins.projections ORDER BY kind,subject;
COMMIT;
