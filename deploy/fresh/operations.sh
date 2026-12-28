#!/usr/bin/env bash
# Finalize a fresh, closed playtest after the signed stack has passed /ready.
# No restore, migrations of existing economies or public-release attestation here.
set -euo pipefail
set +x
umask 077
die() { echo "E_FRESH_$1" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || die ROOT
[[ $# == 0 || ( $# == 1 && $1 == --apk ) ]] || die ARGUMENT
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
state=/var/lib/moongame
work=/var/lib/averion-fresh
[[ -f $work/revision && ! -e $work/complete && ! -e $work/services ]] || die INSTALL_STATE
config=$state/server.env
deploy=$state/current/deploy
units=/etc/systemd/system
metrics=/var/lib/moongame-metrics
keys=/etc/averion-witness
history=/var/lib/averion-witness
bin=/usr/local/lib/averion-witness
guard=$deploy/guard
export STATE_DIR=$state DOCKER_CONFIG=$state/docker DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH VOID_IMAGE VOID_CADDY_IMAGE
# shellcheck source=deploy/release-state.sh
. "$deploy/release-state.sh"
setting() { release_value "$config" "$1"; }

exec 9<>"$state/autoupdate.lock"
flock -w 30 9 || die BUSY
[[ $(setting PROD) == 1 && $(setting AUTODEPLOY) == 0 && $(setting PUBLIC_RELEASE) == 0 &&
   $(setting ACCOUNT_DELETION_ENABLED) != 1 && ! -e $state/account-erasure.pending &&
   ! -e $state/resource-pressure.json ]] || die PLAYTEST
revision=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' deploy-server-1)
[[ $revision =~ ^[a-f0-9]{40}$ && $revision == "$(cat "$work/revision")" &&
   $revision == "$(git -C "$repo" rev-parse HEAD)" ]] || die REVISION
git -C "$repo" diff --quiet "$revision" -- data || die CATALOG
[[ -d $repo/data && -d $metrics && ! -L $metrics ]] || die DIRECTORIES

sql() {
  docker exec -i deploy-postgres-1 psql -X -qAt -U void -d void -v ON_ERROR_STOP=1
}

# Each activation is one transaction. Only resume a complete prefix, never
# replay committed DDL or silently accept a missing marker/schema on restart.
stage=$(sql <<'SQL'
SELECT string_agg(CASE
  WHEN to_regnamespace('vd_'||gate) IS NOT NULL AND to_jsonb(r)->>(gate||'_enabled')='true' THEN '1'
  WHEN to_regnamespace('vd_'||gate) IS NULL AND NOT (to_jsonb(r) ? (gate||'_enabled')) THEN '0'
  ELSE '?' END, '' ORDER BY n)
FROM public.vd_schema_revision r,
  unnest(ARRAY['guard','assets','values','origins']) WITH ORDINALITY AS gates(gate,n)
WHERE r.id=1;
SQL
)
case $stage in 0000|1000|1100|1110|1111) ;; *) die GUARD_STATE ;; esac

# Generate BEFORE committing the first schema, so its presence always means
# keys must exist. A lost history or partial key set requires operator recovery.
if [[ $stage == 0000 && ! -e $keys && ! -L $keys && ! -e $history && ! -L $history ]]; then
  /usr/bin/node "$guard/init.mjs"
fi
[[ ! -L $keys && $(stat -c '%u:%a' "$keys") == 0:700 ]] || die WITNESS_KEYS
for key in signing.pem public.pem bootstrap; do
  [[ -s $keys/$key && ! -L $keys/$key && $(stat -c %u "$keys/$key") == 0 ]] || die WITNESS_KEYS
done
[[ $(stat -c %a "$keys/signing.pem") == 600 ]] || die WITNESS_KEYS
case $(cat "$keys/bootstrap") in
  initial) [[ $stage == 0000 || $stage == 1000 ]] && [[ ! -e $history/history.json ]] || die HISTORY ;;
  active) [[ $stage != 0000 && -s $history/history.json ]] || die HISTORY ;;
  *) die HISTORY ;;
esac

install -d -m 0755 "$bin" "$bin/assets" "$units/averion-witness.service.d"
install -m 0644 "$guard"/{collect.sh,status.sh,run.mjs,seal.mjs} "$bin/"
install -m 0644 "$guard"/assets/{authorize.mjs,verify.mjs,publish.sh,refresh.sh} "$bin/assets/"
install -m 0644 "$guard"/averion-{seal.service,witness.service,witness.timer} \
  "$guard"/assets/averion-asset-{verifier.service,refresh.service,refresh.timer} "$units/"
systemctl daemon-reload
if [[ $stage == 0000 ]]; then sql < "$guard/install.sql"; fi
sql < "$guard/reader.sql"
if [[ $stage == 0000 || $stage == 1000 ]]; then
  systemctl start averion-witness.service
  systemctl start averion-asset-verifier.service
  bash "$guard/assets/activate.sh" "$repo/data"
fi
install -m 0644 "$guard/assets/admission.conf" "$units/averion-witness.service.d/"
systemctl daemon-reload
systemctl start averion-witness.service
if [[ $stage != 1110 && $stage != 1111 ]]; then
  bash "$bin/collect.sh"
  systemctl start averion-asset-verifier.service
  bash "$guard/values/activate.sh" "$repo/data"
  systemctl start averion-witness.service
fi
if [[ $stage != 1111 ]]; then bash "$guard/origins/activate.sh" "$repo/data"; fi
systemctl start averion-witness.service
systemctl start averion-asset-refresh.service
systemctl enable --now averion-witness.timer averion-asset-refresh.timer
bash "$deploy/moongame.sh" integrity

# Re-open the game pool and run the runtime's own assertGuardPolicy at boot.
bash "$deploy/stack.sh" restart server
for ((i=0; i<60; i++)); do
  if release_local_probe "$config" /ready 2>/dev/null | grep -Eq '"ready"[[:space:]]*:[[:space:]]*true'; then break; fi
  sleep 2
done
(( i < 60 )) || die GUARD_START
systemctl start averion-witness.service
verified=$(sql <<'SQL'
SELECT projections AND balances AND privileges AND admins AND vd_values.fresh()
  AND vd_origins.approved('policy','v1',vd_origins.policy())
  AND NOT EXISTS (SELECT FROM vd_assets.pending)
  AND NOT (SELECT waiting FROM vd_values.waiting)
  AND NOT (SELECT waiting FROM vd_origins.waiting) FROM vd_guard.witness;
SQL
)
[[ $verified == t ]] || die GUARD_CHECK

# Only the read-only Game token goes into the observer's credential namespace.
ca=$(setting LOCAL_TLS_CA_FILE)
name=$(setting HEALTHCHECK_TLS_SERVERNAME)
reader=$(setting METRICS_READER_TOKEN)
[[ $ca =~ ^/[a-zA-Z0-9._/-]+$ && -f $ca && $name =~ ^[a-zA-Z0-9.-]+$ &&
   $reader =~ ^[A-Za-z0-9_-]{32,4096}$ && $reader != "$(setting METRICS_TOKEN)" ]] || die OBSERVER
install -d -m 0700 /etc/moongame-observability
printf '%s\n' "$reader" > /etc/moongame-observability/game-token
unset reader
install -d -m 0755 "$units/moongame-observer.service.d"
sed 's/moongame-docker.service/docker.service/g' "$deploy/observability/moongame-observer.service" > "$units/moongame-observer.service"
cat > "$units/moongame-observer.service.d/30-loopback-tls.conf" <<UNIT
[Service]
BindReadOnlyPaths=$ca:/run/moongame-observer-ca.crt
Environment=GAME_METRICS_TLS_CA_FILE=/run/moongame-observer-ca.crt
Environment=GAME_METRICS_TLS_SERVERNAME=$name
UNIT
chmod 0644 "$units/moongame-observer.service" "$units/moongame-observer.service.d/30-loopback-tls.conf"
started=$(date +%s)
systemctl daemon-reload
(umask 022; /usr/bin/node "$deploy/security/install.mjs" --locked)
systemctl enable --now moongame-observer.service
flock -u 9

# The existing resource installer validates root-owned ancestors, acquires its
# own service lock and installs preflight drop-ins. Adapt only its Docker unit
# name for the Ubuntu apt package without modifying the signed checkout.
resources=$(mktemp -d "$state/.resources.XXXXXXXX")
trap 'rm -rf -- "$resources"' EXIT
cp "$deploy"/resources/{install.sh,guard.py,guard.timer,preflight.conf,journald.conf,version} "$resources/"
sed 's/moongame-docker.service/docker.service/g' "$deploy/resources/guard.service" > "$resources/guard.service"
bash "$resources/install.sh"
[[ ! -e $state/resource-pressure.json ]] || die RESOURCE_PRESSURE
systemctl start moongame-security-monitor.service
for ((i=0; i<30; i++)); do
  if [[ $(stat -c %Y "$metrics/host.prom" 2>/dev/null) -ge $started &&
        $(stat -c %Y "$metrics/security.prom" 2>/dev/null) -ge $started ]] &&
     grep -Fqx 'moongame_source_up{source="metrics"} 1' "$metrics/host.prom" &&
     grep -qx 'moongame_security_detector_up 1' "$metrics/security.prom" 2>/dev/null &&
     grep -qx 'moongame_security_edge_up 1' "$metrics/security.prom"; then break; fi
  sleep 2
done
(( i < 30 )) || die MONITORING
for service in moongame-observer.service moongame-resource-guard.timer moongame-security-monitor.timer; do
  systemctl is-active --quiet "$service"
done

if [[ ${1:-} == --apk ]]; then
  token=/etc/moongame-apk-publish/github-token
  [[ -s $token && ! -L $token && $(stat -c '%u:%a' "$token") == 0:600 ]] || die APK_TOKEN
  [[ ! -L /var/lib/moongame-apk && ! -L /var/lib/moongame-apk/public ]] || die APK_DIRECTORY
  if ! id -u moon-apk >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --shell /usr/sbin/nologin moon-apk
  fi
  [[ $(id -Gn moon-apk) == moon-apk && $(id -u moon-apk) != 0 ]] || die APK_USER
  install -d -m 0755 -o moon-apk -g moon-apk /var/lib/moongame-apk{,/public}
  install -m 0644 "$deploy"/apk/moongame-apk-publish.{service,timer} "$units/"
  systemctl daemon-reload
  systemctl start moongame-apk-publish.service
  systemctl enable --now moongame-apk-publish.timer
fi
