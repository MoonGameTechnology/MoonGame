#!/bin/bash
# Provision only dependencies for a new game. No changes to SSH, no OS upgrade.
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
work=/var/lib/averion-fresh
state=/var/lib/moongame
ops=/opt/moongame-ops
[[ $EUID == 0 && -f $work/revision && ! -e $work/host && ! -e $state/current &&
   ! -L $state/current && $(git rev-parse HEAD) == "$(cat "$work/revision")" ]] || exit 1
export DEBIAN_FRONTEND=noninteractive
packages=(ca-certificates curl openssl nodejs apparmor apparmor-utils iptables iproute2
          python3-yaml python3-cryptography python3-venv jq sudo kmod util-linux
          age zstd rsync unzip)
if [[ -f /etc/moongame-apk-publish/github-token ]]; then
  packages+=(aapt apksigner default-jre-headless)
fi
apt-get update -qq
apt-get install -y --no-install-recommends "${packages[@]}"
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)'
install -d -m 0755 /etc/apt/keyrings
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
curl -q -fsS --proto '=https' --max-time 60 https://download.docker.com/linux/ubuntu/gpg -o "$tmp/docker.asc"
install -m 0644 "$tmp/docker.asc" /etc/apt/keyrings/averion-docker.asc
cat > /etc/apt/sources.list.d/averion-docker.sources <<'EOF'
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: resolute
Components: stable
Architectures: amd64
Signed-By: /etc/apt/keyrings/averion-docker.asc
EOF
apt-get update -qq
apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker.service
docker info --format '{{.ServerVersion}}'
docker buildx version
version=$(docker compose version --short)
dpkg --compare-versions "${version#v}" ge 2.30 || { echo E_FRESH_COMPOSE >&2; exit 1; }
[[ -z $(docker ps --all --quiet) && -z $(docker volume ls -q) ]] || { echo E_FRESH_DOCKER_STATE >&2; exit 1; }

# Only install tracked sources. This checkout also supplies the signed catalog revision.
if [[ ! -d $ops ]]; then
  install -d -m 0755 "$ops"
fi
git archive HEAD deploy mobile/apk-manifest.mjs mobile/apk-verify.mjs mobile/distribution.json |
  tar --no-same-owner --no-same-permissions -x -C "$ops"
install -d -m 0700 "$state/docker"
install -d -m 0755 "$state/account-roles" "$state/rulesets"
if [[ -f /etc/moongame-apk-publish/github-token ]]; then
  install -d -m 0755 /var/lib/moongame-apk/public
fi
if ! id moon-observer >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir /var/lib/moongame-metrics \
    --shell /usr/sbin/nologin moon-observer
fi
install -d -o moon-observer -g moon-observer -m 0755 /var/lib/moongame-metrics
install -m 0644 deploy/fresh/moongame-container /etc/apparmor.d/moongame-container
systemctl is-active --quiet apparmor.service
/usr/sbin/apparmor_parser -r -T /etc/apparmor.d/moongame-container
install -d -m 0755 /etc/systemd/system/moongame.service.d
cat > /etc/systemd/system/moongame.service.d/40-apparmor-profile.conf <<'EOF'
[Unit]
After=apparmor.service
Requires=apparmor.service

[Service]
ExecStartPre=/usr/sbin/apparmor_parser -r -T /etc/apparmor.d/moongame-container
EOF
systemctl daemon-reload
