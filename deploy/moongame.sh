#!/bin/bash
#
# Команда `moongame` на хосте автодеплоя (ZTP-1.2).
#
# /usr/local/bin/moongame здесь — три строки, которые зовут ЭТОТ файл из текущей версии
# `deploy/` (их пишет install-autodeploy.sh). Сам хелпер поэтому обновляется вместе с
# образом, как и всё остальное: правка команды доезжает до машины без входа на неё.
#
# На хосте без автодеплоя хелпер прежний, из install-ubuntu.sh.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="${STATE_DIR:-/var/lib/moongame}"
SERVICE_NAME="moongame"
SERVICE_USER="${SERVICE_USER:-root}"
export STATE_DIR DOCKER_CONFIG="${DOCKER_CONFIG:-$STATE_DIR/docker}"

# Управление Docker — привилегированная операция; обычным сервисам оно не выдаётся.
as_service() {
  if [ "$(id -un)" = "$SERVICE_USER" ]; then
    "$@"
  else
    sudo -u "$SERVICE_USER" env STATE_DIR="$STATE_DIR" DOCKER_CONFIG="$DOCKER_CONFIG" "$@"
  fi
}

case "${1:-}" in
  start | stop | restart | status)
    sudo systemctl "$1" "$SERVICE_NAME"
    ;;
  logs)
    # Логи КОНТЕЙНЕРОВ: юнит лишь поднимает стек и выходит, сам сервер пишет в docker.
    as_service bash "$HERE/stack.sh" logs -f --tail 100
    ;;
  journal)
    sudo journalctl -u "$SERVICE_NAME" -u "$SERVICE_NAME-autoupdate" -f
    ;;
  update)
    # Выкатить свежий подписанный :main СЕЙЧАС, мимо окна тихих часов: для срочной починки.
    # Тот же путь, что у таймера (подпись, здоровье, откат), и та же строка в журнале.
    as_service bash "$HERE/autoupdate.sh" --now
    ;;
  cleanup-images)
    case "${2:-}" in
      "") as_service bash "$HERE/autoupdate.sh" --cleanup ;;
      --dry-run) as_service bash "$HERE/autoupdate.sh" --cleanup-dry-run ;;
      *) echo 'usage: moongame cleanup-images [--dry-run]' >&2; exit 2 ;;
    esac
    ;;
  roles)
    shift
    as_service bash "$HERE/account-roles.sh" "$@"
    ;;
  history)
    # Последние выкатки и откаты (ZTP-1.3). Полный файл — $STATE_DIR/deploy-history.
    as_service tail -n "${2:-20}" "$STATE_DIR/deploy-history"
    ;;
  integrity)
    if systemctl is-active --quiet averion-witness.timer &&
       systemctl show averion-witness.service -p Result --value | grep -qx success &&
       awk -v now="$(date +%s)" '
          $1=="moongame_history_verified" && $2=="1" { ok++ }
          $1=="moongame_history_checked_seconds" && $2~/^[0-9]+$/ && now>=$2 && now-$2<=360 { recent++ }
          END { exit !(NR==2 && ok==1 && recent==1) }
       ' /run/averion-witness/history.prom; then
      if [[ -f /etc/systemd/system/averion-witness.service.d/admission.conf ]]; then
        if ! systemctl is-active --quiet averion-asset-refresh.timer ||
           ! systemctl show averion-asset-refresh.service -p Result --value | grep -qx success ||
           ! systemctl show averion-asset-verifier.service -p Result --value | grep -qx success; then
          echo 'Проверьте журнал averion-asset-verifier и averion-asset-refresh.' >&2
          exit 1
        fi
        echo 'Службы проверки происхождения предметов работают.'
      fi
      echo 'Проверка истории и подписей пройдена.'
    else
      echo 'Нет актуального подтверждения. Проверьте журнал averion-witness и averion-seal.' >&2
      exit 1
    fi
    ;;
  security)
    shift
    as_service /usr/bin/node "$HERE/security/control.mjs" "$@"
    ;;
  version)
    # Что запущено: дайджест из точки отката и то, что сервер сам говорит о сборке.
    if pair="$(as_service cat "$STATE_DIR/last-good-release" 2>/dev/null)"; then
      printf 'пара релиза:\n%s\n' "$pair"
    else
      echo "образ:   $(as_service cat "$STATE_DIR/last-good-image" 2>/dev/null || echo '—')"
    fi
    echo "/health: $(curl -fsS --max-time 3 "http://127.0.0.1:${PORT:-8788}/health" 2>/dev/null || echo 'не отвечает')"
    systemctl list-timers "$SERVICE_NAME-autoupdate.timer" --no-pager 2>/dev/null | sed -n '1,2p' || true
    ;;
  *)
    echo "Void Dominion — управление сервером (автодеплой)"
    echo ""
    echo "Использование: moongame [команда]"
    echo ""
    echo "  start | stop | restart | status — systemd-юнит сервера"
    echo "  logs        — логи сервера (Ctrl+C для выхода)"
    echo "  journal     — журнал юнитов сервера и автообновления"
    echo "  update      — выкатить свежую подписанную сборку сейчас, мимо окна"
    echo "  cleanup-images [--dry-run] — очистить старые образы или показать план"
    echo "  integrity   — состояние проверки истории и подписей"
    echo "  roles       — выдача и отзыв прав на создание"
    echo "  history [N] — последние выкатки и откаты"
    echo "  security status | incidents | events — аудит и расследование (оператор)"
    echo "  version     — что сейчас запущено"
    echo ""
    echo "Выключить автообновление: AUTODEPLOY=0 в $STATE_DIR/server.env."
    echo "Окно выкатки: AUTODEPLOY_WINDOW=ЧЧ:ММ-ЧЧ:ММ там же (время хоста, пусто — сразу)."
    ;;
esac
