#!/bin/bash
#
# Агент автообновления прода (ZTP-1.2, журнал — ZTP-1.3).
#
# Раз в 5 минут его зовёт `moongame-autoupdate.timer` (ставит install-autodeploy.sh). Он
# смотрит, на какой дайджест сейчас указывает `ghcr.io/moongametechnology/moongame:main`,
# и если это новая сборка — проверяет подпись, достаёт из образа его же `deploy/`,
# выкатывает через `update.sh` из этой новой версии (там проверка здоровья и откат) и
# только после успеха атомарно делает её текущей. Человек в цепочке не нужен: merge в
# `main` → image.yml собрал и подписал → агент забрал в окно выкатки.
#
#   autoupdate.sh               — обычный прогон по таймеру
#   autoupdate.sh --now         — сейчас, мимо окна и выключателя (`moongame update`)
#   autoupdate.sh --bootstrap   — первый перевод хоста (зовёт install-autodeploy.sh)
#
# ПОЧЕМУ PULL, А НЕ PUSH ИЗ CI. У GitHub нет ключа от прода, SSH наружу не открыт, а хост
# может стоять за домашним NAT (решение ADEP в playtest-hardening-roadmap.md).
#
# ПОЧЕМУ `deploy/` ЕДЕТ ВНУТРИ ОБРАЗА. Подписанный путь `update.sh` намеренно не трогает
# git-клон, поэтому без этого агент, юниты и сам `update.sh` навсегда остались бы на хосте
# в версии установки, и любая их починка не доезжала бы без входа на машину (та же
# болезнь, от которой OPS-1 лечил `update-dev.sh`). Здесь канал доверия один: подпись
# образа удостоверяет и сервер, и скрипты, которыми его выкатывают. Подпись же не говорит,
# что скрипты РАБОТАЮТ, поэтому новая версия кладётся рядом с текущей, выкатка идёт из
# неё, а текущей она становится только после проверки здоровья. Откат возвращает и
# образ, и прежний `deploy/`.
#
# ЧЕГО АГЕНТ НЕ ДЕЛАЕТ НИКОГДА:
#   - не катит без точки отката (первый перевод — только руками, `--bootstrap`);
#   - не катит повторно дайджест, на котором уже случился откат;
#   - не переписывает systemd-юниты при обычной выкатке. Привилегированный агент
#     читает защищённое состояние; приложения остаются в контейнерах без root.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${STATE_DIR:-/var/lib/moongame}"

ENV_FILE="$STATE_DIR/server.env"
LAST_GOOD="$STATE_DIR/last-good-image"
FAILED="$STATE_DIR/failed-images"
HISTORY="$STATE_DIR/deploy-history"
RELEASES="$STATE_DIR/releases"
CURRENT="$STATE_DIR/current"
# shellcheck source=deploy/release-state.sh
. "$HERE/release-state.sh"
TLS=0
if release_tls "$ENV_FILE"; then TLS=1; fi
PAIR_FILE="$STATE_DIR/last-good-release"

# Файлы, без которых версия `deploy/` не способна ни выкатить себя, ни подняться после
# ребута. Образ без них (собранный до автодеплоя) агент не катит: иначе следующий прогон
# таймера искал бы себя в каталоге, где его нет.
REQUIRED_FILES="autoupdate.sh update.sh stack.sh moongame.sh verify-image.sh env-keys.sh production-preflight.sh release-state.sh prune-images.sh docker-compose.yml docker-compose.release.yml"

if [ "$TLS" = 1 ]; then REQUIRED_FILES+=" docker-compose.tls.yml docker-compose.release-tls.yml"; fi
MODE=timer
case "${1:-}" in
  "") ;;
  --now) MODE=now ;;
  --bootstrap) MODE=bootstrap ;;
  --prepare-bootstrap) MODE=prepare ;;
  --cleanup) MODE=cleanup ;;
  --cleanup-dry-run) MODE=cleanup-dry-run ;;
  *)
    echo "usage: $0 [--now|--bootstrap|--prepare-bootstrap|--cleanup|--cleanup-dry-run]" >&2
    exit 2
    ;;
esac

log() { echo "autodeploy: $*"; }

# Значение ключа из server.env. Файл — ДАННЫЕ, а не скрипт: `source` исполнил бы любую
# строку, которую туда кто-то дописал, поэтому читаем ровно одну строку по имени.
env_value() {
  [ -f "$ENV_FILE" ] || return 0
  local line
  line="$(grep -m1 -E "^$1=" "$ENV_FILE" || true)"
  printf '%s' "${line#*=}"
}

# Чей образ катить. Переопределение (свой реестр или тег: стенд, форк) лежит в server.env
# рядом с окном, а не в юните: таймер и `moongame update` читают одно место и не могут
# смотреть в разные реестры. Переменная окружения сильнее файла (тесты, разовый прогон).
IMAGE_REPO="${VOID_IMAGE_REPO:-$(env_value VOID_IMAGE_REPO)}"
IMAGE_REPO="${IMAGE_REPO:-ghcr.io/moongametechnology/moongame}"
TRACK_TAG="${VOID_TRACK_TAG:-$(env_value VOID_TRACK_TAG)}"
TRACK_TAG="${TRACK_TAG:-main}"
CADDY_REPO="${VOID_CADDY_IMAGE_REPO:-$(env_value VOID_CADDY_IMAGE_REPO)}"
CADDY_REPO="${CADDY_REPO:-$IMAGE_REPO/caddy}"
CADDY_REF=""

short() {
  # Короткое имя дайджеста для журнала и каталога версии: первые 12 знаков.
  [ -n "$1" ] || {
    printf 'none'
    return 0
  }
  local digest="${1##*@sha256:}"
  printf '%s' "${digest:0:12}"
}

# ---- окно выкатки ----
# AUTODEPLOY_WINDOW=ЧЧ:ММ-ЧЧ:ММ по часам хоста; окно может переходить через полночь
# (23:00-02:00). Пусто — катить сразу. Выкатка сейчас рвёт WebSocket'ы игроков (drain
# OPS-1.1 ещё не сделан), поэтому окно и есть защита вечерней партии.
to_minutes() {
  local hh="${1%%:*}" mm="${1##*:}"
  printf '%d' $((10#$hh * 60 + 10#$mm))
}

in_window() {
  local window="$1" now="$2"
  [ -n "$window" ] || return 0
  if ! [[ "$window" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
    # Опечатка в окне не должна превращаться в «катить когда угодно» — то есть в рестарт
    # посреди вечерней партии. Не катим и говорим об этом на каждом прогоне.
    log "AUTODEPLOY_WINDOW='$window' не в формате ЧЧ:ММ-ЧЧ:ММ — выкатка остановлена до исправления"
    return 1
  fi
  local start end cur
  start="$(to_minutes "${window%-*}")"
  end="$(to_minutes "${window#*-}")"
  cur="$(to_minutes "$now")"
  if [ "$start" -eq "$end" ]; then return 0; fi
  if [ "$start" -lt "$end" ]; then
    [ "$cur" -ge "$start" ] && [ "$cur" -lt "$end" ]
  else
    [ "$cur" -ge "$start" ] || [ "$cur" -lt "$end" ]
  fi
}

# ---- журнал (ZTP-1.3) ----
# Строка в journald (вывод юнита) и строка в файле рядом с точкой отката — `moongame
# history` читает его. Снаружи видна только текущая версия (/health); полная история
# живёт на хосте.
record() {
  local from="$1" to="$2" outcome="$3" version="${4:-}"
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $MODE $(short "$from") -> $(short "$to") $outcome${version:+ version=$version}"
  log "deploy: $(short "$from") → $(short "$to") $outcome${version:+ (сборка $version)}"
  printf '%s%s\n' "$line" "${CADDY_REF:+ caddy=$(short "$CADDY_REF")}" >> "$HISTORY"
}

running_version() {
  # Что сервер сам говорит о своей сборке (ZTP-1.1). Пусто — образ старше версии на /health.
  local body
  body="$(release_local_probe "$ENV_FILE" /health 2>/dev/null || true)"
  if [[ "$body" =~ \"version\":\"([0-9a-f]{7,40})\" ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
  fi
}

# ---- реестр ----
# Пакет GHCR может быть приватным: тогда install-autodeploy.sh кладёт токен на чтение в
# `$STATE_DIR/registry.env` (0600) и логинит docker под DOCKER_CONFIG юнита. Проверке
# подписи креды нужны ФЛАГАМИ (так устроен verify-image.sh), поэтому читаем их здесь.
load_registry_creds() {
  local file="$STATE_DIR/registry.env" user token
  [ -f "$file" ] || return 0
  user="$(grep -m1 -E '^VOID_REGISTRY_USER=' "$file" | cut -d= -f2- || true)"
  token="$(grep -m1 -E '^VOID_REGISTRY_TOKEN=' "$file" | cut -d= -f2- || true)"
  if [ -n "$user" ] && [ -n "$token" ]; then
    export VOID_REGISTRY_USER="$user" VOID_REGISTRY_TOKEN="$token"
  fi
}

resolve_ref() {
  # Дайджест, на который СЕЙЧАС указывает тег. Без скачивания байтов: только манифест.
  local digest repo="${1:-$IMAGE_REPO}"
  digest="$(docker buildx imagetools inspect "$repo:$TRACK_TAG" --format '{{.Manifest.Digest}}')" || return 1
  digest="$(printf '%s' "$digest" | tr -d '[:space:]')"
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || {
    log "реестр вернул не дайджест: '$digest'"
    return 1
  }
  printf '%s@%s' "$repo" "$digest"
}

# Достать `deploy/` из образа в каталог версии. Образ НЕ запускается: `docker create`
# только заводит контейнер, `docker cp` копирует файлы, и контейнер сразу удаляется.
extract_release() {
  local ref="$1" dest="$2" cid
  rm -rf "$dest.tmp"
  mkdir -p "$dest.tmp"
  cid="$(docker create "$ref")"
  if ! docker cp "$cid:/app/deploy" "$dest.tmp/deploy" >/dev/null; then
    docker rm -f "$cid" >/dev/null 2>&1 || true
    rm -rf "$dest.tmp"
    log "в образе нет /app/deploy"
    return 1
  fi
  docker rm -f "$cid" >/dev/null 2>&1 || true
  local f
  for f in $REQUIRED_FILES; do
    if [ ! -f "$dest.tmp/deploy/$f" ]; then
      rm -rf "$dest.tmp"
      log "в deploy/ образа нет $f — образ собран до автодеплоя, не катим"
      return 1
    fi
  done
  # A host already using verified internal TLS must not boot an older controller
  # which silently omits its transport/network overlay. Reject before any restart.
  if [ -n "$(release_effective "$ENV_FILE" COMPOSE_TRANSPORT_FILE)" ] && \
     [ "$(cat "$dest.tmp/deploy/transport/version" 2>/dev/null || true)" != 1 ]; then
    rm -rf "$dest.tmp"
    log "E_RELEASE_TRANSPORT_SUPPORT: candidate predates the enabled transport profile"
    return 1
  fi
  if [ -e "$STATE_DIR/resource-guard.version" ] && \
     [ "$(cat "$dest.tmp/deploy/resources/version" 2>/dev/null || true)" != 1 ]; then
    rm -rf "$dest.tmp"
    log "E_RELEASE_RESOURCE_SUPPORT: candidate cannot preserve the disk-pressure stop"
    return 1
  fi
  # Сертификаты — состояние машины, а не версии: compose монтирует ./certs из каталога
  # версии, и он обязан смотреть в постоянный каталог.
  rm -rf "$dest.tmp/deploy/certs"
  ln -s "$STATE_DIR/certs" "$dest.tmp/deploy/certs"
  rm -rf "$dest"
  mv "$dest.tmp" "$dest"
}

# Сделать версию текущей. `mv -T` поверх ссылки атомарен: юнит, стартующий в этот момент,
# видит либо старую версию, либо новую, но никогда — отсутствие ссылки.
make_current() {
  ln -sfn "$1" "$CURRENT.tmp"
  mv -Tf "$CURRENT.tmp" "$CURRENT"
  # The unprivileged host bridge binds code from the signed release into its own
  # mount namespace. Refresh that binding after an adopted/updated release. Tests
  # and custom STATE_DIRs must never touch a real host service.
  if [ "$STATE_DIR" = /var/lib/moongame ] && [ -f "$STATE_DIR/security-monitor.version" ]; then
    if ! systemctl try-restart --no-block moongame-observer.service; then
      log E_HOST_OBSERVER_REFRESH # Game stays healthy; missing telemetry is separately alerted.
    fi
  fi
}

write_prepared() {
  if [ "$TLS" = 1 ]; then
    release_pair_write "$STATE_DIR/prepared-release" "$REF" "$CADDY_REF"
  else
    local temporary
    temporary="$(mktemp "$STATE_DIR/prepared-image.XXXXXX")"
    printf '%s\n' "$REF" > "$temporary"; mv -f "$temporary" "$STATE_DIR/prepared-image"
  fi
}

# Хранить две версии: текущую и предыдущую (на неё откатываются). Остальные — мусор.
prune_releases() {
  local keep_a="$1" keep_b="$2" dir name
  for dir in "$RELEASES"/*; do
    [ -d "$dir" ] || continue
    name="$(basename "$dir")"
    [ "$name" = "$keep_a" ] || [ "$name" = "$keep_b" ] && continue
    rm -rf "$dir"
  done
}

# Cleanup shares the deployment lock. It runs before window/registry checks so a
# disabled rollout or registry outage cannot make the local cache grow indefinitely.
prune_cached_images() {
  local mode="${1:---apply}" file value
  local -a pins=()
  if [ "$TLS" = 1 ]; then
    [ -e "$PAIR_FILE" ] || { log E_IMAGE_CLEANUP_NO_CHECKPOINT; return 1; }
    release_pair_read "$PAIR_FILE" || { log E_IMAGE_CLEANUP_CHECKPOINT; return 1; }
    pins+=("$RELEASE_SERVER" "$RELEASE_CADDY")
  else
    value="$(cat "$LAST_GOOD" 2>/dev/null)" || { log E_IMAGE_CLEANUP_NO_CHECKPOINT; return 1; }
    release_ref_valid "$value" || { log E_IMAGE_CLEANUP_CHECKPOINT; return 1; }
    pins+=("$value")
  fi
  # Pin both formats, including an installer candidate staged before a restart.
  for file in "$STATE_DIR/previous-good-release" "$STATE_DIR/prepared-release"; do
    if [ -e "$file" ] || [ -L "$file" ]; then
      release_pair_read "$file" || { log E_IMAGE_CLEANUP_CHECKPOINT; return 1; }
      pins+=("$RELEASE_SERVER" "$RELEASE_CADDY")
    fi
  done
  for file in "$STATE_DIR/previous-good-image" "$STATE_DIR/prepared-image"; do
    if [ -e "$file" ] || [ -L "$file" ]; then
      value="$(cat "$file")" || { log E_IMAGE_CLEANUP_CHECKPOINT; return 1; }
      release_ref_valid "$value" || { log E_IMAGE_CLEANUP_CHECKPOINT; return 1; }
      pins+=("$value")
    fi
  done
  IMAGE_REPO="$IMAGE_REPO" CADDY_REPO="$CADDY_REPO" \
    bash "$HERE/prune-images.sh" "$mode" "${pins[@]}" || {
      log E_IMAGE_CLEANUP_FAILED
      return 1
    }
}

# ---------------------------------------------------------------------------------------

mkdir -p "$RELEASES"
touch "$FAILED" "$HISTORY"

# Два прогона одновременно (таймер и ручной `moongame update`) подрались бы за compose.
exec 9>"$STATE_DIR/autoupdate.lock"
if ! flock -n 9; then
  log "уже идёт другая выкатка — пропускаю этот прогон"
  exit 0
fi

if [ "$MODE" = cleanup ] || [ "$MODE" = cleanup-dry-run ]; then
  cleanup_mode=--apply
  if [ "$MODE" = cleanup-dry-run ]; then cleanup_mode=--dry-run; fi
  prune_cached_images "$cleanup_mode"
  exit $?
fi
# No cleanup on an unbootstrapped host; no authoritative recovery pin exists yet.
if [ -s "$LAST_GOOD" ] || [ -e "$PAIR_FILE" ]; then
  prune_cached_images || true
fi

if [ "$MODE" = timer ] && [ "$(env_value AUTODEPLOY)" = "0" ]; then
  exit 0
fi

PREV="$(cat "$LAST_GOOD" 2>/dev/null || true)"
PREV_CADDY=""
if [ "$TLS" = 1 ]; then
  PREV=""
  if [ -e "$PAIR_FILE" ]; then
    release_pair_read "$PAIR_FILE" || { log E_DEPLOY_RELEASE_PAIR; exit 1; }
    PREV="$RELEASE_SERVER"; PREV_CADDY="$RELEASE_CADDY"
  fi
fi
if [ -z "$PREV" ] && [ "$MODE" != bootstrap ] && [ "$MODE" != prepare ]; then
  # update.sh пишет точку отката только после удачного подъёма; без неё сломанной сборке
  # некуда было бы откатиться. Первый перевод хоста делает человек, глядя на результат.
  log "нет точки отката ($LAST_GOOD пуст) — не катим. Переведите хост: deploy/install-autodeploy.sh"
  exit 0
fi

if [ "$MODE" = timer ] && ! in_window "$(env_value AUTODEPLOY_WINDOW)" "$(date +%H:%M)"; then
  exit 0
fi

load_registry_creds
if [[ ( $MODE == prepare || $MODE == bootstrap ) && ${2:-} == --reuse-pair ]]; then
  # A fresh DB is bound to the exact pair used to provision it. Never fall
  # back to a tag, even if a scheduled rebuild republished the same commit.
  if [[ $TLS != 1 ]] || ! release_pair_read "$STATE_DIR/bootstrap-release"; then
    log E_DEPLOY_BOOTSTRAP_PAIR
    exit 1
  fi
  REF="$RELEASE_SERVER"; CADDY_REF="$RELEASE_CADDY"
elif [ "$MODE" = bootstrap ] && [ "$TLS" = 1 ] && [ -e "$STATE_DIR/prepared-release" ]; then
  release_pair_read "$STATE_DIR/prepared-release" || { log E_DEPLOY_PREPARED_RELEASE; exit 1; }
  REF="$RELEASE_SERVER"; CADDY_REF="$RELEASE_CADDY"
elif [ "$MODE" = bootstrap ] && [ "$TLS" = 0 ] && [ -e "$STATE_DIR/prepared-image" ]; then
  REF="$(cat "$STATE_DIR/prepared-image")"
  release_ref_valid "$REF" || { log E_DEPLOY_PREPARED_RELEASE; exit 1; }
else
  if ! REF="$(resolve_ref)"; then
    log "не удалось узнать дайджест — реестр недоступен или нет доступа"
    exit 1
  fi
  if [ "$TLS" = 1 ]; then
    CADDY_REF="$(resolve_ref "$CADDY_REPO")" || { log E_DEPLOY_EDGE_RESOLVE; exit 1; }
  fi
fi
REF_KEY="$REF"
PREV_ID="$(short "$PREV")"
if [ "$TLS" = 1 ]; then
  REF_KEY="$REF $CADDY_REF"
  PREV_ID="$(release_pair_id "$PREV" "$PREV_CADDY")"
fi
# A crash can leave the new checkpoint with the old scripts pointer. Adopt the
# verified release below instead of treating that incomplete handoff as current.
if [ "$REF" = "$PREV" ] && [ "$CADDY_REF" = "$PREV_CADDY" ] && [ -e "$CURRENT" ] \
  && [ "$(basename "$(readlink -f "$CURRENT")")" = "$PREV_ID" ]; then
  # Re-running the installer must still pin its candidate before stopping a unit.
  if [ "$MODE" = prepare ]; then write_prepared; fi
  [ "$MODE" = timer ] || log "уже на $(short "$REF") — нового нет"
  exit 0
fi

if [ "$MODE" = timer ] && grep -qxF "$REF_KEY" "$FAILED"; then
  # Повторять бессмысленно: те же байты поведут себя так же, а каждый заход — рестарт
  # сервера на глазах у игроков. Следующий merge даст новый дайджест.
  exit 0
fi

# Гейт: подпись проверяет ТЕКУЩАЯ версия скриптов (на первом переводе — git-клон), а не
# та, что лежит в непроверенном образе. Иначе образ проверял бы сам себя.
log "новая сборка $(short "$REF") — проверяем подпись"
if ! "$HERE/verify-image.sh" "$REF"; then
  # В журнал — один раз на дайджест: следующий прогон попробует снова (сбой Rekor или
  # реестра проходит сам), и строка каждые 5 минут утопила бы историю.
  grep -qF " -> $(short "$REF") signature-rejected" "$HISTORY" || record "$PREV" "$REF" signature-rejected
  exit 1
fi

if [ "$TLS" = 1 ] && ! "$HERE/verify-image.sh" "$CADDY_REF"; then
  record "$PREV" "$REF" edge-signature-rejected
  exit 1
fi
docker pull "$REF" >/dev/null
NEW_ID="$(short "$REF")"
if [ "$TLS" = 1 ]; then
  docker pull "$CADDY_REF" >/dev/null
  app_revision="$(docker image inspect "$REF" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')"
  edge_revision="$(docker image inspect "$CADDY_REF" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')"
  if ! [[ "$app_revision" =~ ^[0-9a-f]{40}$ ]] || [ "$app_revision" != "$edge_revision" ]; then
    log E_DEPLOY_AWAIT_IMAGE_PAIR # Publication can finish at different times; do not blacklist it.
    exit 1
  fi
  NEW_ID="$(release_pair_id "$REF" "$CADDY_REF")"
fi
NEW_DIR="$RELEASES/$NEW_ID"
if ! extract_release "$REF" "$NEW_DIR"; then
  record "$PREV" "$REF" refused-no-deploy
  printf '%s\n' "$REF_KEY" >> "$FAILED"
  exit 1
fi

if [ "$MODE" = prepare ]; then
  write_prepared
  log "подписанная версия подготовлена; работающий стек не менялся"
  exit 0
fi
if [ "$REF" = "$PREV" ] && [ "$CADDY_REF" = "$PREV_CADDY" ]; then
  # Первый перевод хоста, который уже работает на этом самом образе: выкатывать нечего,
  # нужно только завести версию и ссылку на неё.
  make_current "$NEW_DIR"
  record "$PREV" "$REF" adopted "$(running_version)"
  exit 0
fi

log "выкатываем $(short "$REF") (было $(short "$PREV"))"
BOOTSTRAP_FLAG=0
if [ "$MODE" = bootstrap ]; then BOOTSTRAP_FLAG=1; fi
if STATE_DIR="$STATE_DIR" VOID_IMAGE="$REF" VOID_CADDY_IMAGE="$CADDY_REF" DEPLOY_BOOTSTRAP="$BOOTSTRAP_FLAG" bash "$NEW_DIR/deploy/update.sh"; then
  make_current "$NEW_DIR"
  if [ "$MODE" = bootstrap ]; then rm -f "$STATE_DIR/prepared-release" "$STATE_DIR/prepared-image"; fi
  record "$PREV" "$REF" ok "$(running_version)"
  prune_releases "$NEW_ID" "$PREV_ID"
  prune_cached_images || true
  exit 0
fi

# Не поднялось. update.sh новой версии уже вернул прежний образ и server.env; здесь
# возвращаем и прежний deploy/ — ещё один подъём тем, чем прод работал до выкатки.
printf '%s\n' "$REF_KEY" >> "$FAILED"
outcome=rolled-back
if [ -n "$PREV" ] && [ -e "$CURRENT/deploy/update.sh" ]; then
  if ! STATE_DIR="$STATE_DIR" VOID_IMAGE="$PREV" VOID_CADDY_IMAGE="$PREV_CADDY" bash "$CURRENT/deploy/update.sh"; then
    outcome=rollback-failed
  fi
elif [ -z "$PREV" ]; then
  outcome=failed-no-rollback
fi
rm -rf "$NEW_DIR"
record "$PREV" "$REF" "$outcome" "$(running_version)"
exit 1
