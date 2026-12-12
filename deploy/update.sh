#!/bin/bash
#
# Обновление живого прода: подтянуть код/образ, перезапустить сервер, проверить
# здоровье, откатиться если не поднялся.
#
# ПОЧЕМУ ЭТОТ ФАЙЛ ЛЕЖИТ В РЕПОЗИТОРИИ (OPS-1). Раньше скрипт обновления жил в
# heredoc внутри `install-ubuntu.sh` и писался на диск ОДИН раз, при установке
# (`/opt/moongame/update-dev.sh`). Отсюда ловушка целого класса: любая починка самого
# механизма обновления до уже развёрнутой машины не доезжала — `moongame update`
# тянул свежий код, но продолжал исполнять свою старую копию скрипта. Ровно на этом
# поймались на живой машине: `git pull` падал на «dubious ownership», фикс уехал в
# репозиторий, а на хосте остался прежний сломанный файл. Теперь механизм обновления
# обновляется вместе с кодом, как и всё остальное, а вопрос «какая версия скрипта у
# меня на хосте» отвечается одним `git log`.
#
# Три вещи, которых здесь когда-то не было и без которых «обновление» было прыжком с
# завязанными глазами:
#   1. ПРОВЕРКА ПОДПИСИ на образном пути — верификация обязательна, а не по желанию
#      оператора: непроверенный образ до рестарта не доходит.
#   2. ПРОВЕРКА ЗДОРОВЬЯ после рестарта — раньше скрипт печатал «Обновление
#      завершено!» ровно после `systemctl restart`, то есть радостно рапортовал об
#      успехе, даже если сервер немедленно падал в цикл перезапуска.
#   3. ОТКАТ на предыдущий образ, если здоровье не поднялось.
set -euo pipefail

# Пути считаются ОТ САМОГО СКРИПТА, а не от `/opt/moongame`: скрипт — файл репозитория,
# и клон может лежать где угодно (плейтест-хост, машина разработчика, CI).
DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
SERVICE_NAME="moongame"
COMPOSE_BASE="$DEPLOY_DIR/docker-compose.yml"
RELEASE_OVERLAY="$DEPLOY_DIR/docker-compose.release.yml"
LAST_GOOD="$REPO_DIR/.last-good-image"
# Тот же файл, что EnvironmentFile у systemd-юнита. Прямые вызовы compose (в отличие
# от `systemctl restart`) его не видят — передаём явно, иначе POSTGRES_PASSWORD
# схлопнется в дефолт `void`.
ENV_FILE="$DEPLOY_DIR/server.env"
HEALTH_TRIES="${HEALTH_TRIES:-30}"

# АВТОДЕПЛОЙ (ZTP-1.2): на таком хосте этот файл — одна из нескольких версий `deploy/`,
# извлечённых из подписанных образов, а не каталог git-клона. Состояние машины
# (`server.env`, точка отката) тогда живёт в постоянном каталоге, который передают
# явно, — иначе каждая версия видела бы свой пустой `server.env`, а точка отката
# терялась бы при переключении версии.
STATE_DIR="${STATE_DIR:-}"
if [ -n "$STATE_DIR" ]; then
  ENV_FILE="$STATE_DIR/server.env"
  LAST_GOOD="$STATE_DIR/last-good-image"
fi

# Учётка мигратора (`DB_MIGRATION_URL`, docs/security/zero-trust-rollout.md) лежит в
# отдельном файле рядом с `server.env`, но игровому контейнеру не передаётся.
MIGRATION_ENV="${MIGRATION_ENV:-$(dirname "$ENV_FILE")/migration.env}"
# shellcheck source=deploy/release-state.sh
. "$DEPLOY_DIR/release-state.sh"
TLS=0
DOMAIN="$(release_effective "$ENV_FILE" DOMAIN)"
if [ -n "$DOMAIN" ]; then
  TLS=1
  [ -n "$STATE_DIR" ] || { echo E_DEPLOY_TLS_STATE >&2; exit 1; }
  [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]] || { echo E_DEPLOY_TLS_DOMAIN >&2; exit 1; }
fi
PAIR_FILE="${STATE_DIR:-$REPO_DIR}/last-good-release"


# Подъём стека на подписанном образе. На хосте автодеплоя — тем же stack.sh, которым его
# поднимает юнит после ребута: два разных способа собрать стек рано или поздно разъехались
# бы, и перезагрузка поднимала бы не то, что выкатили.
release_up() {
  if [ -n "$STATE_DIR" ]; then
    VOID_IMAGE="$1" VOID_CADDY_IMAGE="${2:-}" STATE_DIR="$STATE_DIR" bash "$DEPLOY_DIR/stack.sh" up
  else
    VOID_IMAGE="$1" docker compose --env-file "$ENV_FILE" -f "$COMPOSE_BASE" -f "$RELEASE_OVERLAY" up -d --no-build
  fi
}

# Точку отката читает юнит при каждом старте машины, поэтому запись атомарная: оборванная
# на полуслове строка подняла бы после ребута образ, которого не существует.
write_last_good() {
  printf '%s\n' "$1" > "$LAST_GOOD.tmp" && mv -f "$LAST_GOOD.tmp" "$LAST_GOOD"
}

# This runs in the NEW signed release, including its first rollout by an old
# agent. Only a healthy changed release may replace the previous-successful pin.
# Persist it before switching the current checkpoint; cleanup then sees both.
write_previous_good() {
  [ -n "$STATE_DIR" ] && [ -n "$PREV_IMAGE" ] || return 0
  if [ "$TLS" = 1 ]; then
    if [ "$PREV_IMAGE" = "$VOID_IMAGE" ] && [ "$PREV_CADDY" = "$VOID_CADDY_IMAGE" ]; then return 0; fi
    release_pair_write "$STATE_DIR/previous-good-release" "$PREV_IMAGE" "$PREV_CADDY"
  else
    [ "$PREV_IMAGE" != "$VOID_IMAGE" ] || return 0
    release_ref_valid "$PREV_IMAGE" || return 1
    local temporary
    temporary="$(mktemp "$STATE_DIR/previous-good-image.XXXXXX")" || return 1
    if ! printf '%s\n' "$PREV_IMAGE" > "$temporary" || ! mv -f "$temporary" "$STATE_DIR/previous-good-image"; then
      rm -f "$temporary"
      return 1
    fi
  fi
}

# Конфигурация ОТКАТЫВАЕТСЯ ВМЕСТЕ С ОБРАЗОМ.
#
# Добор ключей ниже меняет постуру: дописанный `AUTH_JWT_SECRET` переводит сервер с
# позывных на аккаунты. Если новая версия не поднялась и мы вернули ПРЕЖНИЙ образ, а
# `server.env` оставили новым, откат прошёл бы «успешно» — health отвечает — но игроки
# больше не вошли бы прежним способом. Откат обязан возвращать машину туда, где она
# была, целиком, а не наполовину.
# shellcheck disable=SC2317  # вызывается из веток отката ниже
ENV_BACKUP=""
backup_env() {
  [ -f "$ENV_FILE" ] || return 0
  ENV_BACKUP="$(mktemp)" && cp "$ENV_FILE" "$ENV_BACKUP" || ENV_BACKUP=""
}
restore_env() {
  [ -n "$ENV_BACKUP" ] && [ -f "$ENV_BACKUP" ] || return 0
  cp "$ENV_BACKUP" "$ENV_FILE"
  echo "[*] server.env возвращён к состоянию до обновления." >&2
}

# Последнее значение ключа из server.env, без кавычек вокруг.
env_value() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'
}

# Миграция схемы образом, который сейчас поднимется (SE-3.1). Сервер с
# `DB_AUTO_MIGRATE=0` схему сам не меняет и при несовпадении отпечатка не стартует,
# поэтому без этого шага каждое изменение схемы откатывало бы выкатку. При
# `DB_AUTO_MIGRATE` по умолчанию (1) миграцию делает сам сервер — здесь ничего.
migrate_db() {
  local transport_args=() transport_ca network
  [ "$(env_value DB_AUTO_MIGRATE)" = "0" ] || return 0
  if [ ! -f "$MIGRATION_ENV" ]; then
    echo "[✗] DB_AUTO_MIGRATE=0, а файла мигратора $MIGRATION_ENV нет (DB_MIGRATION_URL)." >&2
    return 1
  fi
  # Stopping the legacy systemd unit stops the database as well. Wait for
  # PostgreSQL alone before running the migration; never boot Game prematurely.
  if [ -n "$STATE_DIR" ]; then
    if ! STATE_DIR="$STATE_DIR" VOID_IMAGE="$1" VOID_CADDY_IMAGE="${2:-${VOID_CADDY_IMAGE:-}}" \
      bash "$DEPLOY_DIR/stack.sh" db-up; then echo E_DEPLOY_DATABASE_UNAVAILABLE >&2; return 1; fi
  else
    if ! VOID_IMAGE="$1" docker compose --env-file "$ENV_FILE" -f "$COMPOSE_BASE" -f "$RELEASE_OVERLAY" \
      up -d --no-build --pull missing --wait --wait-timeout 60 postgres; then echo E_DEPLOY_DATABASE_UNAVAILABLE >&2; return 1; fi
  fi
  echo "[*] Миграция схемы образом $1..."
  transport_ca="$(release_effective "$ENV_FILE" LOCAL_TLS_CA_FILE)"
  network="$(release_effective "$ENV_FILE" DB_NETWORK)"; network="${network:-deploy_default}"
  if [ -n "$transport_ca" ]; then
    [[ "$transport_ca" = /* && -f "$transport_ca" && ! -L "$transport_ca" ]] || { echo E_DEPLOY_TRANSPORT_CA >&2; return 1; }
    transport_args=(--mount "type=bind,src=$transport_ca,dst=/run/moongame-db-ca.pem,readonly"
      --env PGSSLMODE=verify-full --env NODE_EXTRA_CA_CERTS=/run/moongame-db-ca.pem)
  fi
  docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 512m --pids-limit 64 --network "$network" "${transport_args[@]}" \
    --env-file "$MIGRATION_ENV" "$1" packages/server/dist/database-admin.mjs migrate
}

health_ok() {
  local i
  for ((i = 1; i <= HEALTH_TRIES; i++)); do
    if release_local_probe "$ENV_FILE" /health >/dev/null 2>&1 \
      && release_local_probe "$ENV_FILE" /ready >/dev/null 2>&1; then
      if [ "$TLS" = 0 ] || curl -fsS --max-time 5 "https://${DOMAIN}/ready" >/dev/null 2>&1; then return 0; fi
    fi
    sleep 2
  done
  return 1
}

# ---- путь 1: подписанный образ из реестра (VOID_IMAGE=ghcr.io/...@sha256:...) ----
if [ -n "${VOID_IMAGE:-}" ]; then
  echo "[*] Проверяем подпись образа (гейт — без неё дальше не идём)..."
  if ! "$DEPLOY_DIR/verify-image.sh" "$VOID_IMAGE"; then
    echo "[✗] Подпись не подтверждена — обновление ОТМЕНЕНО, сервер не тронут." >&2
    exit 1
  fi

  PREV_IMAGE="$(cat "$LAST_GOOD" 2>/dev/null || true)"
  PREV_CADDY=""
  if [ "$TLS" = 1 ]; then
    release_ref_valid "${VOID_CADDY_IMAGE:-}" || { echo E_DEPLOY_RELEASE_PAIR >&2; exit 1; }
    "$DEPLOY_DIR/verify-image.sh" "$VOID_CADDY_IMAGE" || { echo E_DEPLOY_EDGE_SIGNATURE >&2; exit 1; }
    if [ -e "$PAIR_FILE" ]; then
      release_pair_read "$PAIR_FILE" || { echo E_DEPLOY_RELEASE_PAIR >&2; exit 1; }
      PREV_IMAGE="$RELEASE_SERVER"; PREV_CADDY="$RELEASE_CADDY"
    elif [ "${DEPLOY_BOOTSTRAP:-0}" != 1 ]; then
      echo E_DEPLOY_NO_PAIR_ROLLBACK >&2; exit 1
    else
      PREV_IMAGE="" # The root installer owns the initial legacy-unit recovery.
    fi
  fi

  # Добор ключей нужен и здесь — это РЕКОМЕНДОВАННЫЙ путь обновления, и без него OPS-2
  # чинил бы только менее безопасную сборку из исходников. Оговорка: этот путь намеренно
  # не трогает checkout (в прод уезжает подписанный образ, а не то, что тут собралось),
  # поэтому список ключей берётся тот, что уже лежит на машине. Это всё равно строго
  # лучше, чем не добирать вовсе; принести свежий список сюда — задача обновления
  # checkout'а, а не подъёма образа.
  # shellcheck source=deploy/env-keys.sh
  . "$DEPLOY_DIR/env-keys.sh"
  backup_env
  ensure_env_keys "$ENV_FILE"

  # shellcheck source=deploy/production-preflight.sh
  . "$DEPLOY_DIR/production-preflight.sh"
  if ! production_preflight "$ENV_FILE"; then restore_env; exit 1; fi

  echo "[*] Забираем образ и поднимаем на нём стек..."
  docker pull "$VOID_IMAGE"
  if [ "$TLS" = 1 ]; then docker pull "$VOID_CADDY_IMAGE"; fi
  if ! node "$DEPLOY_DIR/ruleset-cache.mjs" "$VOID_IMAGE" "${STATE_DIR:-$REPO_DIR}"; then
    echo E_RULESET_CACHE >&2; restore_env; exit 1
  fi
  if ! migrate_db "$VOID_IMAGE"; then
    echo "[✗] Миграция не прошла — обновление ОТМЕНЕНО, сервер не тронут." >&2
    restore_env
    exit 1
  fi
  rollout_ok=0
  if release_up "$VOID_IMAGE" "${VOID_CADDY_IMAGE:-}" && health_ok; then rollout_ok=1; fi
  if [ "$rollout_ok" = 1 ]; then
    if write_previous_good; then
      if [ "$TLS" = 1 ]; then
        release_pair_write "$PAIR_FILE" "$VOID_IMAGE" "$VOID_CADDY_IMAGE"
      else
        write_last_good "$VOID_IMAGE"
      fi
      echo "[✓] Обновление завершено, /health отвечает."
      exit 0
    fi
    echo E_IMAGE_CLEANUP_ROLLBACK_PIN >&2
  fi

  echo "[✗] Сервер не поднялся после обновления." >&2
  restore_env
  if [ -n "$PREV_IMAGE" ]; then
    echo "[*] Откатываемся на предыдущий проверенный образ: $PREV_IMAGE" >&2
    # Порядок отката из runbook: мигратор прежнего образа, потом прежний сервер.
    migrate_db "$PREV_IMAGE" "$PREV_CADDY" || echo "[!] Миграция прежним образом не прошла." >&2
    release_up "$PREV_IMAGE" "$PREV_CADDY"
    health_ok && echo "[✓] Откат удался, работает предыдущая версия." >&2 \
      || echo "[✗] Откат НЕ помог — смотри логи: moongame logs" >&2
  else
    echo "[!] Отката нет: предыдущий образ неизвестен ($LAST_GOOD пуст)." >&2
  fi
  exit 1
fi

# ---- путь 2: сборка из исходников (историческое поведение) ----
# На хосте автодеплоя этого пути нет вовсе: каталог версии не git-клон, собирать в нём
# нечего, а сборка мимо подписи выкинула бы машину из цепочки, в которой она стоит.
if [ -n "$STATE_DIR" ]; then
  echo "[✗] Хост на автодеплое принимает только подписанный образ: передайте VOID_IMAGE=…@sha256:…" >&2
  echo "    Обычное обновление здесь — moongame update (берёт свежий подписанный :main)." >&2
  exit 2
fi
# У этого пути нет ни сканирования, ни подписи: в прод уезжает то, что собралось на
# этой машине из текущего main. Оставлен рабочим для плейтест-хостов, но теперь честно
# об этом говорит и хотя бы проверяет здоровье с откатом.
echo "[!] Путь без гейта: сборка на хосте — образ не сканирован и не подписан."
echo "[!] Проверяемый путь: VOID_IMAGE=ghcr.io/moongametechnology/moongame@sha256:... moongame update"

# Каталог установки принадлежит служебному пользователю, а `moongame update` набирают
# из-под своей учётки. git на такое отвечает «detected dubious ownership» и не делает
# НИЧЕГО — обновление тихо останавливается на первом же шаге (поймано на живой машине).
# Поэтому git и docker зовём ОТ ВЛАДЕЛЬЦА каталога, а не от того, кто набрал команду.
# Глобальный `safe.directory` тут не годится: он маскирует ту же ошибку в следующий раз
# и засоряет ~/.gitconfig у root.
OWNER="$(stat -c %U "$REPO_DIR")"
run_as_owner() {
  if [ "$(id -un)" = "$OWNER" ]; then "$@"; else sudo -u "$OWNER" "$@"; fi
}

# Обновляемся по ТЕКУЩЕЙ ветке, а не по прибитому гвоздями main: плейтест-хост
# регулярно стоит на ветке с ещё не примёрженным фиксом, и `git pull origin main`
# на нём молча привозит не то, что просили. Переопределяется явно: BRANCH=... moongame update.
BRANCH="${BRANCH:-$(run_as_owner git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD)}"
echo "[*] Обновляем код из репозитория (ветка $BRANCH)..."
run_as_owner git -C "$REPO_DIR" fetch origin "$BRANCH"
# --ff-only: деплой-хост не место для сюрпризных merge-коммитов. Разошлось — пусть
# падает здесь, до пересборки, а не оставляет полугибрид в проде.
run_as_owner git -C "$REPO_DIR" merge --ff-only "origin/$BRANCH"

# Добор ключей `server.env` — ПОСЛЕ обновления кода и ДО пересборки: список ключей
# приезжает тем же `git merge` выше, поэтому дописывается уже новый список, а не тот,
# что лежал на машине. До этого ключ, добавленный в установщик, не доезжал до
# развёрнутой машины никогда — установщик пишет файл один раз, а обновление его только
# читало. Существующие значения не трогаются; подробности и правила — в env-keys.sh.
# shellcheck source=deploy/env-keys.sh
. "$DEPLOY_DIR/env-keys.sh"
backup_env
ensure_env_keys "$ENV_FILE"

# shellcheck source=deploy/production-preflight.sh
. "$DEPLOY_DIR/production-preflight.sh"
if ! production_preflight "$ENV_FILE"; then restore_env; exit 1; fi

# Образ, на котором сервер работает ПРЯМО СЕЙЧАС — единственная точка отката.
PREV_IMAGE_ID="$(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_BASE" ps -q server 2>/dev/null \
  | head -1 | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null || true)"
BUILT_IMAGE="$(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_BASE" config --images server)"
if [ -z "$PREV_IMAGE_ID" ]; then
  PREV_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$BUILT_IMAGE" 2>/dev/null || true)"
fi
# Preserve the last local capsule BEFORE rebuilding its mutable image tag.
if [ -n "$PREV_IMAGE_ID" ] && ! node "$DEPLOY_DIR/ruleset-cache.mjs" --local "$PREV_IMAGE_ID" "$REPO_DIR"; then
  echo E_RULESET_CACHE >&2; restore_env; exit 1
fi

echo "[*] Пересобираем образ (сервер пока работает, ~1-3 мин)..."
# Тоже от владельца: в группе docker состоит служебный пользователь (его туда завёл
# установщик), а не тот, кто набрал `moongame update`.
run_as_owner docker compose --env-file "$ENV_FILE" -f "$COMPOSE_BASE" build
BUILT_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$BUILT_IMAGE")"
if ! node "$DEPLOY_DIR/ruleset-cache.mjs" --local "$BUILT_IMAGE_ID" "$REPO_DIR"; then
  echo E_RULESET_CACHE >&2; restore_env; exit 1
fi

# The source-build path also needs a separate migration before the runtime starts.
if [ "$(env_value DB_AUTO_MIGRATE)" = 0 ]; then
  if [ -z "$BUILT_IMAGE" ] || ! migrate_db "$BUILT_IMAGE"; then
    restore_env
    echo '[✗] Миграция не прошла — работающий сервер не перезапущен.' >&2
    exit 1
  fi
fi

echo "[*] Перезапускаем сервер на новом образе..."
sudo systemctl restart "$SERVICE_NAME"

if health_ok; then
  echo "[✓] Обновление завершено, /health отвечает."
  echo "[*] Логи: sudo journalctl -u $SERVICE_NAME -f"
  exit 0
fi

echo "[✗] Сервер не отвечает на /health после обновления." >&2
restore_env
if [ -n "$PREV_IMAGE_ID" ]; then
  IMAGE_NAME="$(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_BASE" config --images 2>/dev/null | head -1)"
  if [ -n "$IMAGE_NAME" ]; then
    echo "[*] Откатываемся на предыдущий образ ($PREV_IMAGE_ID)..." >&2
    docker tag "$PREV_IMAGE_ID" "$IMAGE_NAME"
    sudo systemctl restart "$SERVICE_NAME"
    health_ok && echo "[✓] Откат удался, работает предыдущая версия." >&2 \
      || echo "[✗] Откат НЕ помог — смотри логи: moongame logs" >&2
  fi
else
  echo "[!] Отката нет: не удалось определить предыдущий образ." >&2
fi
exit 1
