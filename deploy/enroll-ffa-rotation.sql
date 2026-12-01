-- psql -v ffa20=12345678 -v ffa50=87654321 -f deploy/enroll-ffa-rotation.sql
-- The first operator-selected public rooms are immutable seeds for the two series.
\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE ffa_rotation IN SHARE ROW EXCLUSIVE MODE;
WITH seeds(map_id, id) AS (VALUES ('ffa-20', :'ffa20'), ('ffa-50', :'ffa50'))
INSERT INTO ffa_rotation(map_id,generation,match_id,phase)
SELECT s.map_id,1,m.id,'live' FROM seeds s JOIN matches m ON m.id=s.id
WHERE m.status='ongoing' AND m.state->>'mapId'=s.map_id AND m.state->>'modeId' IS NULL
  AND (m.clock->>'timeScale')::numeric=12
  AND (SELECT count(*) FROM jsonb_each(m.state->'players') p WHERE COALESCE(p.value->>'npc','false')='false')
      = CASE WHEN s.map_id='ffa-20' THEN 20 ELSE 50 END
ON CONFLICT(map_id,generation) DO NOTHING;
SELECT count(*)=2 AS valid_seeds FROM ffa_rotation WHERE generation=1 AND
  ((map_id='ffa-20' AND match_id=:'ffa20') OR (map_id='ffa-50' AND match_id=:'ffa50')) \gset
\if :valid_seeds
COMMIT;
\else
DO $$ BEGIN RAISE EXCEPTION 'Invalid FFA seed or series already enrolled with a different match'; END $$;
\endif
