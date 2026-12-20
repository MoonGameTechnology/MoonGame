#!/bin/bash
# First installation only. No account, sudo grant, key or change to a login shell.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
cd -- "$(dirname -- "$0")"
[[ $EUID = 0 && ${1:-} = --install && $# = 1 ]] || exit 2
exec 9>/run/averion-control-install.lock
flock -n 9
shell=/usr/local/libexec/averion-control
profile=/etc/apparmor.d/averion-control
policy=/etc/sudoers.d/zz-averion-control
sshconf=/etc/ssh/sshd_config.d/40-averion-control.conf
for dst in "$shell" "$profile" "$policy" "$sshconf" /etc/averion-control; do
  [[ ! -e $dst && ! -L $dst ]] || { echo "Already exists: $dst" >&2; exit 1; }
done
roles=(averion-ops averion-sec averion-release)
for role in "${roles[@]}"; do
  if getent group "$role" >/dev/null; then echo "Group already exists: $role" >&2; exit 1; fi
done
systemctl is-active --quiet ssh
sshd -t
visudo -c >/dev/null
visudo -c -f sudoers
apparmor_parser -Q -T apparmor
preview=$(mktemp -d /run/av-sshd.XXXXXXXX)
created=()
loaded=0
cleanup() {
  local rc=$?
  trap - EXIT
  set +e
  if ((rc != 0)); then
    echo 'Rolling back command control' >&2
    if [[ -f $sshconf ]]; then
      unlink "$sshconf"
      sshd -t && systemctl reload ssh
    fi
    unlink "$policy" 2>/dev/null
    if ((loaded)); then apparmor_parser -R "$profile"; fi
    unlink "$profile" 2>/dev/null
    unlink "$shell" 2>/dev/null
    rmdir /etc/averion-control/keys /etc/averion-control 2>/dev/null
    for role in "${created[@]}"; do groupdel "$role"; done
  fi
  find "$preview" -type f -delete
  rmdir "$preview"
  exit "$rc"
}
trap cleanup EXIT
check_root() { sshd -T -C user=root,host=localhost,addr=127.0.0.1; }
check_root >"$preview/before"
# Evaluate the role match with a local stand-in, without enrolling an account.
sed 's/Group averion-ops,averion-sec,averion-release/Group nogroup/' sshd.conf >"$preview/roles"
printf 'Include %s/roles\nInclude /etc/ssh/sshd_config\n' "$preview" >"$preview/config"
sshd -T -f "$preview/config" -C user=nobody,host=localhost,addr=127.0.0.1 >"$preview/effective"
for line in "forcecommand $shell" 'disableforwarding yes' 'permittty no' 'permittunnel no' \
  'authenticationmethods publickey' 'permituserrc no' 'authorizedkeysfile /etc/averion-control/keys/%u'; do
  grep -Fqx "$line" "$preview/effective"
done
for role in "${roles[@]}"; do
  groupadd --system "$role"
  created+=("$role")
done
install -d -m 0755 /etc/averion-control/keys
install -o root -g root -m 0644 apparmor "$profile"
apparmor_parser -a -T "$profile"
loaded=1
grep -Fxq 'averion-control (enforce)' /sys/kernel/security/apparmor/profiles
install -o root -g root -m 0755 averion-control "$shell"
install -o root -g root -m 0440 sudoers "$policy"
visudo -c >/dev/null
install -o root -g root -m 0644 sshd.conf "$sshconf"
sshd -t
check_root >"$preview/after"
cmp -s "$preview/before" "$preview/after"
systemctl reload ssh
systemctl is-active --quiet ssh
echo 'Command control installed. No keys or users enrolled.'
