#!/usr/bin/env bash
# Стартует ли собранный образ Caddy и обслуживает ли он? — тот же гейт, что у сервера
# (`smoke-image.sh`), но для второго публикуемого образа (SEC-35).
#
# ЗАЧЕМ ЭТО ЕСТЬ. Trivy читает ФАЙЛОВУЮ СИСТЕМУ образа и никогда не запускает то, что
# просканировал: образ, падающий на первой секунде, проходит скан идеально чисто. У сервера
# это уже ловили руками (`pnpm prune --prod` опустошал node_modules — разбор в шапке
# `smoke-image.sh`), и подписанный нерабочий образ ХУЖЕ неподписанного: подпись удостоверяет
# сломанный артефакт.
#
# У Caddy риск свой и конкретный: мы подменяем в образе бинарь, собранный СВОИМ тулчейном
# (`deploy/caddy/Dockerfile`, SEC-31). Скан подтверждает, что в новом бинаре нет целевых
# находок, но не то, что он вообще запускается и разбирает Caddyfile.
#
# Три зонда, все обязательные:
#   1. контейнер жив спустя старт;
#   2. HEALTHCHECK образа дошёл до `healthy` — а это ровно проба SEC-31 (`curl` к admin-API
#      на 127.0.0.1:2019/config/), то есть заодно проверяются наличие рабочего `curl` в
#      образе и то, что конфиг ЗАГРУЖЕН, а не «процесс запустился»;
#   3. :80 отдаёт HTTP — бинарь действительно обслуживает, а не только слушает admin-порт.
#
# Конфиг берётся ШТАТНЫЙ из базового образа (`/etc/caddy/Caddyfile`, `:80` + `file_server`),
# а НЕ `deploy/Caddyfile`: тот требует ${DOMAIN} и пошёл бы выпускать сертификат через ACME —
# в CI это сетевой поход наружу и гарантированный флейк. Для «бинарь жив и обслуживает»
# штатного конфига достаточно.
#
# Использование:  .github/scripts/smoke-caddy-image.sh <image-ref>
# Переменные:     SMOKE_PORT (порт на хосте, 18080), SMOKE_TRIES (секунд ожидания, 60).
set -uo pipefail

image="${1:?usage: smoke-caddy-image.sh <image-ref>}"
port="${SMOKE_PORT:-18080}"
tries="${SMOKE_TRIES:-60}"
base="http://127.0.0.1:$port"

# Порт публикуем только на loopback: раннер одноразовый, но открывать наружу нечего.
# Без --rm — контейнер нужен живым после падения, чтобы снять с него логи.
cid=$(docker run -d -p "127.0.0.1:$port:80" "$image")
if [ -z "$cid" ]; then
  echo "::error::smoke-caddy: образ не запустился вообще (docker run не отдал контейнер)"
  exit 1
fi
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT

fail() {
  echo "::error::smoke-caddy: $1 — образ собран и просканирован, но не работает"
  echo "--- docker logs ($cid) ---"
  docker logs "$cid" 2>&1 | tail -60
  exit 1
}

# Ждём HEALTHCHECK, но не вслепую: если контейнер уже умер, ждать нечего.
healthy=false
for _ in $(seq 1 "$tries"); do
  state=$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null)
  case "$state" in
    */healthy)
      healthy=true
      break
      ;;
    */none)
      fail "у образа НЕТ HEALTHCHECK — его ставит наш Dockerfile (SEC-31), значит собрали не то"
      ;;
    running/*) ;;
    *) fail "контейнер завершился (состояние '$state'), не дойдя до healthy" ;;
  esac
  sleep 1
done
[ "$healthy" = true ] || fail "HEALTHCHECK не дошёл до healthy за ${tries}s"

curl -fsS -o /dev/null "$base/" || fail ":80 не отдал HTTP"

echo "smoke-caddy ok: $image — HEALTHCHECK healthy и :80 отвечает"

# Exercise the rules and forwarding in the same image that will be signed.
# The fixture uses plain HTTP on the isolated smoke port and no live endpoints.
docker exec -i "$cid" sh -c 'cat > /tmp/averion-waf-smoke.caddy' <<'CADDY' || fail "could not stage WAF smoke config"
:80 {
    import /etc/caddy/security/edge.caddy
    handle_path /downloads/* {
        respond "download"
    }
    respond "game"
}
CADDY
docker exec "$cid" caddy reload --adapter caddyfile --config /tmp/averion-waf-smoke.caddy ||
  fail "WAF configuration did not load"
docker exec "$cid" curl -fsS http://127.0.0.1:2019/config/ |
  jq -e '[.. | objects | select(.handler? == "waf") | .directives] |
    length == 1 and (.[0] | contains("SecRuleEngine On") and
    contains("blocking_paranoia_level=1") and contains("detection_paranoia_level=2") and
    contains("inbound_anomaly_score_threshold=5"))' >/dev/null ||
  fail "the PL1/PL2 WAF was not installed in the HTTP route"

# Use a hostname, as in production. Numeric Host itself adds PL1 anomaly points.
check() {
  local expected=$1 path=$2 status
  shift 2
  status=$(curl -sS --max-time 10 -H 'Host: play.example.test' -o /dev/null -w '%{http_code}' "$@" "$base$path") ||
    fail "request failed on $path"
  [ "$status" = "$expected" ] || fail "$path returned $status, expected $expected"
}
json='Content-Type: application/json; charset=utf-8'
check 200 /auth/register -H "$json" -d '{"displayName":"Averion pilot"}'
check 200 /auth/login -X OPTIONS -H 'Access-Control-Request-Method: POST'
check 200 /auth/refresh -X POST -H 'Content-Length: 0'
check 200 /auth/logout -X POST -H 'Content-Length: 0'
check 200 /admin/whoami
check 200 /telemetry -H "$json" -d '{"events":[]}'
check 200 /telemetry -H 'Content-Type: text/plain;charset=UTF-8' -d '{"events":[]}'
check 400 /telemetry -H 'Content-Type: text/plain;charset=UTF-8' -d '{'
check 413 /telemetry -H "$json" --data-binary @- < <(printf '%8193s' ' ')
check 200 /auth/status
check 200 /health
check 200 /ready
check 404 /internal
check 404 /metrics
check 404 /admin/liveops
check 404 /.env.example
check 405 /auth/login
check 405 /auth/status -X POST
check 415 /auth/login -d 'pilot'
check 400 /auth/login -H "$json" -d '{'
check 413 /auth/login -H "$json" --data-binary @- < <(printf '%4097s' ' ')
check 413 /size -H "$json" -H 'Expect:' --data-binary @- < <(printf '%1048577s' ' ')
[ "$(curl -fsS --max-time 10 "$base/downloads/android/player/latest.json")" = download ] ||
  fail "download handler did not serve its route"
# Harmless method and legacy charset header exercise the two different levels.
check 403 /waf-method-check -X TRACE
check 200 /waf-pl2-check -H 'Accept-Charset: utf-8'
docker logs "$cid" 2>&1 | jq -Rse '
  split("\n") | map(fromjson?) |
  any(.msg == "waf.rule" and .rule_id == 911100) and
  any(.msg == "waf.rule" and .rule_id == 920451) and
  any(.msg == "WAF rule violation detected") and
  all(.[] | select(.msg == "WAF rule violation detected" or .msg == "waf.rule");
    (has("client_ip") or has("uri") or has("request") or has("hostname")) | not)
' >/dev/null || fail "WAF events missing or carrying request data"
echo "smoke-caddy WAF ok: game routes, PL1 denial, PL2 observation, log privacy"
