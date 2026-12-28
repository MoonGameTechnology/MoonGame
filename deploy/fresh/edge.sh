#!/bin/bash
# Called by the fresh installer with its verified release, under the install lock.
# No shell evaluation of server.env or Docker output. Keep all secrets off argv.
set -euo pipefail
umask 077
exec /usr/bin/python3 -IB - "$@" <<'PY'
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import time

import yaml

ROOT = Path("/")
deploy = ROOT / "opt/moongame-ops/deploy"
state = ROOT / "var/lib/moongame"
auth = ROOT / "etc/averion/auth"
transport = ROOT / "var/lib/moongame-transport"
prod = transport / "prod"
units = ROOT / "etc/systemd/system"
profile = transport / "profiles/prod.json"
env = state / "server.env"
extra = prod / "edge.yml"
gate = prod / "edge/access.caddy"
closed = "@installing not path /health /ready\nrespond @installing 503\n"
opened = "# Installation complete\n"
services = {"server": {"deploy_default", "deploy_database"}, "postgres": {"deploy_database"},
            "auth": {"deploy_database", "deploy_auth-out"}, "caddy": {"deploy_default"},
            "moderation": {"deploy_staff"}}
acl = "moongame-host-access"
renew = "moongame-transport-renew"
caddy = ["docker", "exec", "deploy-caddy-1"]
sys.path.insert(0, str(deploy / "transport"))
import pki


def check(ok, code):
    if not ok:
        raise SystemExit("E_EDGE_" + code)


def run(*cmd, timeout=90):
    # Compose diagnostics and HTTP responses must not be forwarded to the journal.
    result = sp.run(cmd, stdin=sp.DEVNULL, capture_output=True, timeout=timeout)
    check(result.returncode == 0, Path(cmd[0]).name.upper())
    return result.stdout.decode().strip()


def private(path):
    check(not path.is_symlink() and path.is_file() and path.stat().st_uid == os.geteuid()
          and not path.stat().st_mode & 0o077, "PRIVATE_FILE")
    return path.read_text()


def once(path, content, mode=0o600):
    check(not path.is_symlink(), "SYMLINK")
    if path.exists():
        check(path.is_file() and path.read_text() == content, "CONFIG_CHANGED")
    else:
        pki.private_file(path, content, mode)


def credentials():
    check(not auth.is_symlink(), "AUTH_KEYS")
    if not auth.exists():
        check("AUTH_DIR=" not in private(env), "AUTH_MISSING")
        auth.parent.mkdir(mode=0o700, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=auth.parent) as tmp:
            keys = Path(tmp) / "keys"
            run("bash", deploy / "auth-keys.sh", keys)
            keys.rename(auth)
    for side in ("issuer", "gateway"):
        for name in ("ca.crt", "tls.key", "tls.crt", "session.pub"):
            file = auth / side / name
            check(file.is_file() and not file.is_symlink() and file.stat().st_size, "AUTH_KEYS")
    check((auth / "issuer/session.pem").is_file() and not (auth / "gateway/session.pem").exists(),
          "AUTH_KEYS")
    lines = private(auth / "auth.env").splitlines()
    check(len(lines) == 3 and all(re.fullmatch(r"AUTH_[A-Z_]+=[a-f0-9]{64}", s) for s in lines),
          "AUTH_ENV")
    values = dict(line.split("=", 1) for line in lines)
    check(set(values) == {"AUTH_IDENTITY_PASSWORD", "AUTH_VAULT_PASSWORD", "AUTH_STATE_SECRET"}
          and len(set(values.values())) == 3, "AUTH_ENV")
    return values


def configure_env(values):
    values.update(AUTH_DIR=str(auth), COMPOSE_EXTRA_FILE=str(extra),
                  COMPOSE_TRANSPORT_FILE=str(prod / "compose.yml"), DB_NETWORK="deploy_database",
                  LOCAL_TLS_CA_FILE=str(prod / "public/ca.crt"), TLS_CERT_FILE="/transport/server.crt",
                  TLS_KEY_FILE="/transport/server.key", HEALTHCHECK_CA_FILE="/transport/ca.crt",
                  HEALTHCHECK_TLS_SERVERNAME="server")
    text = private(env)
    managed = set(values)
    for line in text.splitlines():
        key, _, value = line.partition("=")
        if key in managed:
            check(key in values and value == values.pop(key), "ENV_CHANGED")
    if values:
        pki.private_file(env, text.rstrip("\n") + "\n" +
                         "".join(f"{key}={value}\n" for key, value in values.items()))


def bind(source, target):
    return {"type": "bind", "source": str(source), "target": target,
            "read_only": True, "bind": {"create_host_path": False}}


def render(apk):
    # The stock auth overlay assumes no transport profile. Keep the upstream
    # credentials and gateway split, matching the network aliases in pki.py.
    data = yaml.safe_load((deploy / "docker-compose.auth.yml").read_text())
    rows = data["services"]
    for side in ("server", "postgres"):
        del rows[side]["networks"]  # assigned by the last, renewable transport overlay
    del data["networks"]["auth-api"], data["networks"]["auth-data"]
    issuer = rows["auth"]
    issuer["networks"] = ["transport-db", "auth-out"]
    issuer["environment"].update(PGSSLMODE="verify-full", NODE_EXTRA_CA_CERTS="/transport/ca.crt")
    issuer["volumes"].append(bind(prod / "public", "/transport"))
    mounts = [bind(state / "Caddyfile", "/etc/caddy/Caddyfile"),
              bind(gate.parent, "/etc/caddy/edge")]
    rows["caddy"] = {"networks": ["transport-front"], "volumes": mounts}
    ingress = ""
    if apk:
        public = ROOT / "var/lib/moongame-apk/public"
        check(public.is_dir() and not public.is_symlink(), "APK_PATH")
        mounts.append(bind(public, "/srv/moongame-apk"))
        ingress = run("node", "--input-type=module", "-e",
                      "const m = await import(process.argv[1]); console.log(m.apkIngress())",
                      deploy / "apk/ingress.mjs")
    for service in services:
        row = rows.setdefault(service, {})
        row.setdefault("security_opt", []).append("apparmor=moongame-container")
    once(extra, yaml.safe_dump(data, sort_keys=False))

    # Mount the directory containing the gate, so atomic replacement and reload
    # see the same version. Both APK and Game routes are downstream of the gate.
    gate.parent.mkdir(mode=0o700, exist_ok=True)
    once(gate.parent / "prod-ca.crt", (prod / "public/ca.crt").read_text(), 0o644)
    if not gate.exists():
        once(gate, closed)
    check(private(gate) in (opened, closed), "GATE")
    template = (deploy / "Caddyfile").read_text()
    old = "\trespond @operator 404\n\treverse_proxy server:8788"
    check(template.count(old) == 1 and "import /etc/caddy/security/edge.caddy" in template, "CADDY")
    upstream = (prod / "caddy-upstream.txt").read_text().replace("/data/transport/", "/etc/caddy/edge/")
    route = "route {\nrespond @operator 404\nimport /etc/caddy/edge/access.caddy\n" + ingress + "\n" + upstream + "}"
    once(state / "Caddyfile", template.replace(old, route))


def network(name, internal):
    names = run("docker", "network", "ls", "--format", "{{.Name}}").splitlines()
    if name not in names:
        run("docker", "network", "create", "--driver", "bridge", *(["--internal"] if internal else []), name)
    row, = json.loads(run("docker", "network", "inspect", name))
    check(row["Driver"] == "bridge" and row["Internal"] == internal and not row["EnableIPv6"]
          and not row.get("Options"), "NETWORK")


def install_units():
    directory = ROOT / "etc/moongame-transport"
    directory.mkdir(mode=0o700, exist_ok=True)
    uid = int(run("id", "-u", "moon-observer"))
    check(uid > 0, "OBSERVER")
    networks = " ".join(sorted(set.union(*services.values())))
    once(directory / "host-access.env",
         f'TRANSPORT_OBSERVER_UID={uid}\nTRANSPORT_NETWORKS="{networks}"\n')
    for unit, name in ((acl, "host-access"), (renew, "renew")):
        for suffix in (".service", ".timer"):
            source = (deploy / "transport" / (name + suffix)).read_text()
            once(units / (unit + suffix), source.replace("moongame-docker.service", "docker.service"), 0o644)
    # A previous compose down may have removed Caddy and the managed networks.
    # Create stopped containers first. Apply OUTPUT rules before start, then
    # refresh the addresses of published ports once Docker has assigned IPs.
    drop = units / "moongame.service.d"
    drop.mkdir(mode=0o755, exist_ok=True)
    command = "/usr/bin/python3 /opt/moongame-ops/deploy/transport/host-access.py --observer-uid ${TRANSPORT_OBSERVER_UID} $TRANSPORT_NETWORKS"
    once(drop / "90-edge.conf", "[Service]\nEnvironmentFile=/etc/moongame-transport/host-access.env\n"
         "ExecStartPre=/bin/bash /var/lib/moongame/current/deploy/stack.sh create --no-recreate --no-build --pull never\n"
         f"ExecStartPre={command}\nExecStartPost={command}\n", 0o644)
    run("systemctl", "daemon-reload")


def prepare():
    values = credentials()
    transport.mkdir(mode=0o700, exist_ok=True)
    profile.parent.mkdir(mode=0o700, exist_ok=True)
    spec = json.loads((deploy / "transport/profile.example.json").read_text())
    spec["directory"] = str(prod)
    once(profile, json.dumps(spec, indent=2) + "\n")
    first = not (prod / "ca.crt").exists()
    check(not first or "COMPOSE_TRANSPORT_FILE=" not in private(env), "PKI_MISSING")
    pki.prepare(pki.profile_from_file(profile))
    if first:
        # No consumers exist yet. Do not restart freshly created containers
        # on the first timer tick to apply the certificates they already use.
        pki.private_file(prod / "pending.json", "[]")
    render((ROOT / "etc/moongame-apk-publish/github-token").is_file())
    configure_env(values)
    run("bash", release / "stack.sh", "config", "--quiet")
    network("deploy_default", False)
    network("deploy_database", True)
    install_units()


probe = """
const fs = require('node:fs'), https = require('node:https');
const read = name => fs.readFileSync('/run/auth/'+name);
const req = https.get({hostname:'auth',port:9443,path:'/ready',timeout:4500,
  ca:read('ca.crt'),key:read('tls.key'),cert:read('tls.crt'),minVersion:'TLSv1.3',
  rejectUnauthorized:true}, res => {
  let body = '';
  res.on('data', chunk=>{body+=chunk;if(body.length>8192)process.exit(1)});
  res.on('end',()=>{if(res.statusCode!==200 || JSON.parse(body).ok!==true)process.exit(1)});
  res.on('error',()=>process.exit(1));
});
req.on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1));
"""


def status(path, expected, key=None):
    raw = run("curl", "-q", "--noproxy", "*", "--silent", "--max-time", "5",
              "--resolve", f"{domain}:443:127.0.0.1", "--write-out", "\n%{http_code}",
              f"https://{domain}{path}")
    body, _, code = raw.rpartition("\n")
    check(code == str(expected), "HTTP")
    if key:
        check(json.loads(body).get(key) is True, "HEALTH")


def verify(is_open):
    run("systemctl", "start", acl + ".service")
    run("systemctl", "enable", "--now", acl + ".timer", renew + ".timer")
    for name, networks in services.items():
        template = "{{json .NetworkSettings.Networks}}"
        current = run("docker", "inspect", "--format", template, f"deploy-{name}-1")
        check(set(json.loads(current)) == networks, "TOPOLOGY")
    deadline = time.monotonic() + 180
    while True:
        try:
            statuses = run("docker", "inspect", "--format", "{{.State.Health.Status}}",
                           *(f"deploy-{name}-1" for name in services))
            check(statuses.splitlines() == ["healthy"] * len(services), "CONTAINERS")
            run("docker", "exec", "deploy-server-1", "/nodejs/bin/node", "-e", probe, timeout=10)
            status("/health", 200, "ok")
            status("/ready", 200, "ready")
            break
        except (SystemExit, ValueError, sp.TimeoutExpired):
            if time.monotonic() >= deadline:
                raise
            time.sleep(3)
    config = run(*caddy, "curl", "-fsS", "http://127.0.0.1:2019/config/apps/http/servers/")
    check("SecRuleEngine On" in config, "WAF")
    status("/metrics", 404)
    status("/", 200 if is_open else 503)


def reload():
    for op in ("validate", "reload"):
        run(*caddy, "caddy", op, "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile")


def main():
    check(os.geteuid() == 0, "ROOT")
    check(len(sys.argv) == 3 and action in ("prepare", "protect", "verify", "open"), "ACTION")
    labels = domain.split(".")
    check(len(labels) > 1 and len(domain) <= 253 and not labels[-1].isdigit()
          and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels),
          "DOMAIN")
    check([s for s in private(env).splitlines() if s.startswith("DOMAIN=")] == [f"DOMAIN={domain}"],
          "DOMAIN")
    if action == "prepare":
        prepare()
    elif action == "protect":
        run("bash", release / "stack.sh", "create", "--no-recreate", "--no-build", "--pull", "never")
        run("systemctl", "start", acl + ".service")
    else:
        current = private(gate)
        check(current in (closed, opened), "GATE")
        if current == opened:
            # Only open writes this state, after the installer's economy check.
            # A retry starts at verify, including after a lost reload acknowledgement.
            reload()
        verify(current == opened)
        if action == "open" and current == closed:
            try:
                pki.private_file(gate, opened)
                reload()
                status("/", 200)
            except (Exception, SystemExit, KeyboardInterrupt):
                pki.private_file(gate, closed)
                reload()
                raise


action, domain = (sys.argv[1:] + ["", ""])[:2]
release = Path(os.environ.get("RELEASE_DEPLOY", state / "current/deploy"))
try:
    main()
except (OSError, ValueError, RuntimeError, TypeError, KeyError, sp.TimeoutExpired, yaml.YAMLError):
    raise SystemExit("E_EDGE_INSTALL") from None
PY
