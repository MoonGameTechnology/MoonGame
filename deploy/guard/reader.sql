-- A host job drops its local maintenance connection into this role before
-- reading the projection. No password, direct login or group membership.
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='vd_witness') THEN
   CREATE ROLE vd_witness NOLOGIN NOINHERIT;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='vd_witness' AND
  (rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication OR rolsuper
   OR oid IN (SELECT member FROM pg_auth_members) OR oid IN (SELECT roleid FROM pg_auth_members))) THEN
   RAISE EXCEPTION 'E_WITNESS_ROLE';
 END IF;
END $$;
GRANT USAGE ON SCHEMA vd_guard TO vd_witness;
GRANT SELECT ON vd_guard.witness TO vd_witness;
GRANT EXECUTE ON FUNCTION vd_guard.digest(text) TO vd_witness;
COMMIT;
