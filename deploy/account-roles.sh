#!/bin/bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${STATE_DIR:-/var/lib/moongame}"

usage() {
  printf '%s\n' 'moongame roles show LOGIN' \
    'moongame roles grant|revoke|reset LOGIN network|solo|corporation'
  exit 2
}

[ "$(id -u)" -eq 0 ] || { echo 'E_ROLE_OPERATOR_REQUIRED' >&2; exit 1; }
action="${1:-}"
login="${2:-}"
role="${3:-}"
[ -n "$login" ] && [ "${#login}" -le 80 ] || usage
case "$action" in
  show) [ "$#" -eq 2 ] || usage ;;
  grant|revoke|reset)
    [ "$#" -eq 3 ] || usage
    case "$role" in network|solo|corporation) ;; *) usage ;; esac ;;
  *) usage ;;
esac

account="$(
  bash "$HERE/stack.sh" exec -T postgres sh -ec '
    exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v "role_login=$1"
  ' sh "$login" <<'SQL'
SELECT id FROM users
WHERE lower(login) = lower(:'role_login') AND deletion_requested_at IS NULL;
SQL
)"
if ! [[ "$account" =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]]; then
  echo 'E_ROLE_ACCOUNT_NOT_FOUND_OR_AMBIGUOUS' >&2
  exit 1
fi

install -d -m 0755 "$STATE_DIR/account-roles"
exec 9>"$STATE_DIR/account-roles.lock"
flock -x 9
python3 - "$STATE_DIR/account-roles" "$account" "$action" "$role" "$HERE/stack.sh" <<'PY'
import hashlib
import json
import uuid
import os
from pathlib import Path
import subprocess
import sys
import tempfile

directory, account, action, role, stack = sys.argv[1:]
request = str(uuid.uuid4())

def digest(value):
    return hashlib.sha256(("averion/admin/v1\0" + value).encode()).hexdigest()

def record(phase):
    sql = """INSERT INTO admin_operations(request_id,operation,actor,target,phase)
        VALUES(:'request', :'op', :'actor', :'target', :'phase');"""
    args = ["request="+request, "op=role_"+action, "actor="+digest("uid:"+os.environ.get("SUDO_UID", "0")),
            "target="+digest(account+":"+role), "phase="+phase]
    command = ["bash",stack,"exec","-T","postgres","sh","-ec",
               'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"', "sh"]
    for arg in args:
        command.extend(["-v", arg])
    subprocess.run(command, input=sql.encode(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   check=True, timeout=20)

directory = Path(directory)
path = directory / (account + ".json")
try:
    previous = json.loads(path.read_text())
except FileNotFoundError:
    previous = {}
if not isinstance(previous, dict) or any(
    key not in {"network", "solo", "corporation"} or type(value) is not bool
    for key, value in previous.items()
):
    raise SystemExit("E_ROLE_RECORD")

decisions = dict(previous)
if action == "reset":
    decisions.pop(role, None)
elif action in {"grant", "revoke"}:
    decisions[role] = action == "grant"
if action != "show" and decisions != previous:
    try:
        record("started")
    except (OSError, subprocess.SubprocessError):
        raise SystemExit("E_ADMIN_HISTORY")
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as staged:
        try:
            json.dump(decisions, staged)
            staged.write("\n")
            os.fchmod(staged.fileno(), 0o644)
            staged.flush()
            os.fsync(staged.fileno())
            subprocess.run(
                ["logger", "-t", "moongame-account-roles",
                 json.dumps({"accountId": account, "action": action, "role": role,
                             "operator": os.environ.get("SUDO_UID", "0")})],
                check=True,
            )
            os.replace(staged.name, path)
            descriptor = os.open(directory, os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
            try:
                record("ok")
            except (OSError, subprocess.SubprocessError):
                print("E_ADMIN_HISTORY_INCOMPLETE", file=sys.stderr)
        finally:
            Path(staged.name).unlink(missing_ok=True)
print(json.dumps({"accountId": account, "overrides": decisions}, indent=2))
PY
