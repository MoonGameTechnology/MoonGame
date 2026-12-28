#!/bin/bash
# Called only by install-autodeploy.sh after --prepare-bootstrap verified BOTH
# images. Do not write a last-good marker until update.sh passes HTTPS checks.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
work=/var/lib/averion-fresh
export STATE_DIR=/var/lib/moongame
export DOCKER_CONFIG=$STATE_DIR/docker
# shellcheck source=deploy/release-state.sh
. "$here/../release-state.sh"
die() { echo "E_FRESH_$1" >&2; exit 1; }
[[ $# == 1 && $1 =~ ^[0-9a-f]{40}$ && $(cat "$work/revision") == "$1" &&
   ! -e $work/stack && ! -e $work/complete && -f $work/host ]] || die PHASE
release_pair_read "$STATE_DIR/prepared-release" || die PAIR
id=$(release_pair_id "$RELEASE_SERVER" "$RELEASE_CADDY")
export VOID_IMAGE=$RELEASE_SERVER VOID_CADDY_IMAGE=$RELEASE_CADDY
export RELEASE_DEPLOY=$STATE_DIR/releases/$id/deploy
[[ -f $RELEASE_DEPLOY/stack.sh ]] || die CONTROLLER
for ref in "$VOID_IMAGE" "$VOID_CADDY_IMAGE"; do
  revision=$(docker image inspect "$ref" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
  if [[ $revision != "$1" ]]; then
    echo 'Релиз еще не совпадает с клоном. Дождитесь публикации обоих образов из этой ревизии.' >&2
    die REVISION
  fi
done
domain=$(release_value "$STATE_DIR/server.env" DOMAIN)
if [[ -f $work/database ]]; then
  # Only this completed step permits a retry against a populated cluster.
  [[ $(cat "$work/database") == "$id" && -s $STATE_DIR/migration.env ]] || die DB_CHANGED
else
  [[ ! -e $STATE_DIR/current && ! -e $STATE_DIR/last-good-release ]] || die EXISTING
  bash "$here/edge.sh" prepare "$domain"
  release_pair_write "$STATE_DIR/bootstrap-release" "$VOID_IMAGE" "$VOID_CADDY_IMAGE"
  bash "$here/database.sh"
  printf '%s\n' "$id" > "$work/database"
fi
bash "$here/edge.sh" protect "$domain"
