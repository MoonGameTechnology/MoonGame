#!/bin/bash
# Host-side bridge. The signed server image owns all selection and claim logic.
# No social account credentials or player data are copied to the host.
set -euo pipefail
invite=(docker exec -i deploy-server-1 /nodejs/bin/node packages/server/dist/ffa-invite.mjs)
case "${1:-}" in
  preview|claim)
    curl --fail --silent --show-error --max-time 10 --proto '=https' \
      https://playaverion.com/matches | "${invite[@]}" "$1"
    ;;
  unconfirmed|confirm)
    "${invite[@]}" "$@" </dev/null
    ;;
  *)
    echo "usage: $0 preview | claim | unconfirmed | confirm MATCH_ID BUFFER_POST_ID" >&2
    exit 2
    ;;
esac
