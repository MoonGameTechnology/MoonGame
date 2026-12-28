#!/bin/bash
# One-shot bootstrap on a clean VPS. The caller has verified and pulled the
# release pair, prepared the auth keys and transport, and holds the install lock.
set +x
set -euo pipefail
umask 077
: "${STATE_DIR:?}" "${RELEASE_DEPLOY:?}" "${VOID_IMAGE:?}" "${VOID_CADDY_IMAGE:?}"
# shellcheck source=deploy/release-state.sh
. "$RELEASE_DEPLOY/release-state.sh"
env_file="$STATE_DIR/server.env"
migration="$STATE_DIR/migration.env"

fail() { echo "E_FRESH_DATABASE_$1" >&2; exit 1; }
setting() { release_value "$env_file" "$1"; }
stack() { bash "$RELEASE_DEPLOY/stack.sh" "$@"; }

# Never adopt or rotate an existing cluster, including an interrupted install.
for path in "$STATE_DIR"/{current,last-good-image,last-good-release} "$migration"; do
  [[ ! -e "$path" && ! -L "$path" ]] || fail EXISTS
done
if ! release_ref_valid "$VOID_IMAGE" || ! release_ref_valid "$VOID_CADDY_IMAGE"; then
  fail IMAGE
fi
[[ "$STATE_DIR" = /* && -f "$env_file" && ! -L "$env_file" &&
   "$(stat -c %u:%a "$env_file")" = "$(id -u):600" ]] || fail ENV
# Compose gives inherited variables precedence over --env-file. Neither the
# target volume nor the credentials may differ from the fresh host's settings.
[[ ${COMPOSE_PROJECT_NAME:-deploy} = deploy ]] || fail ENV
for key in PROD DB_AUTO_MIGRATE DB_REQUIRE_LEAST_PRIVILEGE DB_RUNTIME_USER \
  POSTGRES_PASSWORD DB_RUNTIME_PASSWORD AUTH_IDENTITY_PASSWORD AUTH_VAULT_PASSWORD \
  AUTH_DIR COMPOSE_EXTRA_FILE COMPOSE_TRANSPORT_FILE; do
  [[ ! -v "$key" || "${!key}" = "$(setting "$key")" ]] || fail ENV
done
network="$(setting DB_NETWORK)"
ca="$(setting LOCAL_TLS_CA_FILE)"
[[ "$(setting PROD)" = 1 && "$(setting DB_AUTO_MIGRATE)" = 0 &&
   "$(setting DB_REQUIRE_LEAST_PRIVILEGE)" = 1 && "$(setting DB_RUNTIME_USER)" = vd_app_v1 &&
   "$(setting COMPOSE_EXTRA_FILE)" = /* && "$(setting COMPOSE_TRANSPORT_FILE)" = /* &&
   "$network" = deploy_database && "$ca" = /* && -f "$ca" && ! -L "$ca" ]] || fail CONFIG
auth="$(setting AUTH_DIR)"
[[ "$auth" = /* && -s "$auth/issuer/session.pem" && -s "$auth/gateway/session.pub" ]] || fail AUTH
postgres="$(setting POSTGRES_PASSWORD)"
runtime="$(setting DB_RUNTIME_PASSWORD)"
identity="$(setting AUTH_IDENTITY_PASSWORD)"
vault="$(setting AUTH_VAULT_PASSWORD)"
migrator="$(openssl rand -hex 32)"
declare -A used=()
for password in "$postgres" "$runtime" "$identity" "$vault" "$migrator"; do
  [[ "$password" =~ ^[0-9a-f]{64}$ && ! -v "used[$password]" ]] || fail PASSWORD
  used[$password]=1
done
existing="$(docker volume ls --quiet --filter 'name=^deploy_void-pgdata$')"
[[ -z "$existing" ]] || fail EXISTS
stack db-up

# Local socket for fixed SQL only. Never pass a password or URI through argv.
sql() {
  stack exec -T --user postgres postgres psql -X -qAt -v ON_ERROR_STOP=1 -U void -d void
}
empty="$(sql <<'SQL'
SELECT current_setting('server_version_num')::integer / 10000 = 16
  AND current_setting('ssl') = 'on'
  AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> 'void')
  AND NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('template0','template1','postgres','void'))
  AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace);
SQL
)"
[[ "$empty" = t ]] || fail NOT_EMPTY

# Same verified image and TLS transport as update.sh. Feed only the credentials
# of the current operation to the Docker CLI, without an admin env file on disk.
admin() {
  docker run --rm --pull never --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 512m --pids-limit 64 --cpus 0.5 --network "$network" \
    --mount "type=bind,src=$ca,dst=/run/moongame-db-ca.pem,readonly" \
    --env PGSSLMODE=verify-full --env NODE_EXTRA_CA_CERTS=/run/moongame-db-ca.pem \
    --env-file /dev/stdin "$VOID_IMAGE" packages/server/dist/database-admin.mjs "$1"
}
admin_url="DB_ADMIN_URL=postgres://void:$postgres@postgres:5432/void"
(set -C; printf 'DB_MIGRATION_URL=postgres://vd_migrate_v1:%s@postgres:5432/void\n' "$migrator" > "$migration")
printf '%s\n' "$admin_url" DB_RUNTIME_USER=vd_app_v1 "DB_RUNTIME_PASSWORD=$runtime" \
  DB_MIGRATION_USER=vd_migrate_v1 "DB_MIGRATION_PASSWORD=$migrator" | admin provision

# A separate database in the same dedicated PG16 cluster. The stock cutover
# assigns password verifiers and constrains game access to identity columns.
sql <<'SQL'
REVOKE ALL ON DATABASE postgres, template1 FROM PUBLIC;
CREATE ROLE vd_identity LOGIN NOINHERIT;
CREATE ROLE vd_credentials LOGIN NOINHERIT;
CREATE DATABASE averion_auth;
REVOKE ALL ON DATABASE averion_auth FROM PUBLIC;
SQL
printf '%s\n' "$admin_url" AUTH_OFFLINE=1 "AUTH_IDENTITY_PASSWORD=$identity" \
  "AUTH_VAULT_PASSWORD=$vault" | admin auth-cutover
# Exercise the exact credentials used by later signed updates, after cutover.
admin migrate < "$migration"
