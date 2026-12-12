# Image Pinning и обновление sha256-дайджестов

Все образы должны быть пинены по `sha256`-дайджесту, а не по тегу.
Это обеспечивает **воспроизводимость** и предотвращает **supply-chain атаки** через замену образа.

Пиненных групп четыре — правило одно, а вот кто их обновляет и что ломается при
протухании, разное:

| Группа | Где | Обновление |
|---|---|---|
| **Сканеры** | `security.yml` | ежемесячно, скилл `refresh-scanner-digests` |
| **Гейт основного CI** | `ci.yml` (`osv-scanner` в шаге SCA, сервис-контейнер `postgres`) | вместе со сканерами — тот же скилл |
| **Базы наших образов** | `Dockerfile` (`node:26-slim`, distroless) и `deploy/caddy/Dockerfile` (`caddy:2-builder-alpine`, `caddy:2-alpine`) | при бампе базы + ре-ревью `.trivyignore`; с SEC-34 протухание ловит шаг «пин против тега» |
| **Сторонние образы прода** | `deploy/docker-compose*.yml` (postgres) | при бампе; их CVE видит джоба `trivy-deps` |

_Оговорка к рантайм-базе Caddy (SEC-40)._ Пин `caddy:2-alpine` остаётся, но ПАКЕТЫ в этом
слое с SEC-40 обновляются на сборке (`apk upgrade --no-cache` в рантайм-стадии) — иначе
они ждали бы пересборки апстрима, которой нет с 2026-06-22. То есть дайджест фиксирует
«из чего собрано», но не версии apk-пакетов; воспроизводимость прода держит подписанный
дайджест ИЗ `image.yml`, а не повторяемость сборки. Там же, в `deploy/caddy/Dockerfile`,
живут и версии модулей Go, поднятых поверх `go.mod` caddy, — их сторожит блокирующая
приёмка `.github/scripts/caddy-rebuild-acceptance.sh`.

Про группу `ci.yml` стоит сказать отдельно, потому что её тут не было и правило считалось
выполненным, пока образ бежал по тегу. Шаг SCA в основном гейте — **блокирующий**: чужой
образ решает, войдёт код в `main` или нет, и подменённый тег тихо отвечал бы «чисто», не
уронив ни одного чека. Дайджест `osv-scanner` обязан совпадать с тем, что в
`security.yml` (одна и та же версия сканера в двух местах) — бампить их одним заходом.

Наши собственные образы в проде дайджестом не пинятся «в файле»: их публикует
`image.yml` (GHCR + подпись cosign), а дайджест приезжает на деплой переменной. Их ДВА
(SEC-35): сервер — `VOID_IMAGE`, см. `deploy/docker-compose.release.yml`; свой Caddy —
`VOID_CADDY_IMAGE`, см. `deploy/docker-compose.release-tls.yml`. Проверяет оба один
`deploy/verify-image.sh`.

## Исправленная libc6 поверх текущей базы (SEC-39, SEC-44)

Пока distroless не включает Debian `libc6 2.41-12+deb13u5`, `Dockerfile` готовит её в
сборочной стадии через `deploy/runtime/prepare-libc.mjs` и копирует данные пакета в
рантайм. С SEC-44 схема та же, что у libssl3t64 ниже: версия закреплена в самом скрипте
(`LIBC`), `apt-get download` принимает архив только по подписанному индексу Debian, затем
скрипт сверяет Package/Version/Architecture и распаковывает данные без maintainer scripts.
Хеш-пин пяти архитектур (`libc6.lock.json`, SEC-39) удалён: 2026-11-21 блокирующий
`trivy image` упал у всех PR на 13 находках glibc с фиксом в deb13u5, а снять размеры и
SHA-256 новой ревизии в среде фикса было нельзя, хосты Debian закрыты.

Новая ревизия: поменять версию в `LIBC` и нижнюю границу в тесте пина.

При следующем обновлении distroless прочитать версию libc6 **из нового образа**. Если база
уже включает это исправление или более новое, удалить шаг подготовки и COPY слоя вместе
с его скриптом и тестами: старый слой нельзя накладывать поверх более новой libc6.
Отдельно сверить остальные версии пакетов и удалить отработавшие исключения
`.trivyignore`; отчёт с подавлениями не доказывает, что исправлений не было.

## Исправленная libssl3t64 поверх текущей базы (SEC-42)

Пока distroless не включает Debian `libssl3t64 3.5.7-1~deb13u3`, `Dockerfile` готовит её в
сборочной стадии через `deploy/runtime/prepare-libssl.mjs` и копирует данные пакета в
рантайм следом за libc6. Версия закреплена в самом скрипте (`LIBSSL`); хеша в репозитории
нет. `apt-get download` принимает архив, только если он сходится с подписанным индексом
Debian, а ключи берутся из `debian-archive-keyring` сборочной базы `node:26-slim`, пиненной
по дайджесту. Затем скрипт сверяет Package/Version/Architecture и распаковывает данные без
maintainer scripts; SHA-256 принятого архива печатается в лог сборки. Почему не хеш-пин —
запись SEC-42 в `docs/security/pipeline.md`.

Новая ревизия: поменять версию в `LIBSSL` и нижнюю границу в тесте пина. Версии, которой
нет ни в одном индексе trixie/trixie-security, сборка не соберёт.

Удалять слой по тому же правилу, что и libc6: прочитать версию `libssl3t64` **из нового
образа** distroless. Если она не ниже пина, удалить шаг подготовки и `COPY` вместе со
скриптом и тестами.

## Исправленная zlib1g поверх текущей базы (SEC-43)

Схема та же, что у libssl3t64 выше: `deploy/runtime/prepare-zlib.mjs` получает
`zlib1g=1:1.3.dfsg+really1.3.1-1+deb13u1` через подписанный индекс Debian, сверяет
Package/Version/Architecture и распаковывает данные без maintainer scripts; `Dockerfile`
копирует слой следом за libssl. Пин закрывает CVE-2026-76844 и CVE-2026-85091 (HIGH) и
CVE-2026-27171 (MEDIUM), с которыми блокирующий `trivy image` упал 2026-11-07 у всех PR.
Новейшая пересборка тега `nodejs22-debian13:nonroot` на ту дату (`sha256:8ad9cc93…`)
по-прежнему несёт zlib1g `+b1`, поэтому бамп базы находки не закрывал. Версия закреплена
в `ZLIB`; удалять слой по тому же правилу, что и libssl.

## Исправленная libzstd1 поверх текущей базы (SEC-45)

Та же схема: `deploy/runtime/prepare-zstd.mjs` получает `libzstd1=1.5.7+dfsg-1+deb13u1`
через подписанный индекс Debian, сверяет Package/Version/Architecture и распаковывает данные
без maintainer scripts; `Dockerfile` копирует слой следом за zlib. Пин закрывает
CVE-2026-124851 (severity у Trivy `UNKNOWN`), с которой блокирующий `trivy image` упал
2026-11-25 у всех PR: закреплённая база несёт `1.5.7+dfsg-1`. Тег `nodejs22-debian13:nonroot`
к этой дате уже указывал на другую пересборку (`sha256:f991e86a…`); есть ли в ней фикс, не
проверялось — бамп базы идёт своим порядком, с чтением версий пакетов из нового образа.
Версия закреплена в `ZSTD`; удалять слой по тому же правилу, что и libssl.

## Исправленное хранилище CA поверх текущей базы (DSA-6572-1)

`deploy/runtime/prepare-ca.mjs` получает `ca-certificates=20250419+deb13u1` через
подписанный индекс Debian, как слой libssl выше, и проверяет Package/Version/Architecture
(`all`). Bundle собирается только из Mozilla-корней этого архива: корни сборщика и
локальные CA не наследуются, maintainer scripts не исполняются. Пустой набор, дубликаты,
невалидные CA и отпечатки отозванных emSign ECC Root CA - G3 / AAA Certificate Services
останавливают сборку. В рантайм копируются bundle и заменяющий прежнюю запись инвентарь.

У закреплённой distroless-базы в `/etc/ssl/certs` только `ca-certificates.crt`, без
хешированных ссылок. Node запускается через `ENTRYPOINT` с `--use-openssl-ca` и
`SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt`: встроенный набор Node тоже содержит
отозванный корень, поэтому `--use-system-ca` или `NODE_EXTRA_CA_CERTS` проблему не решают.
Адаптер удаления аккаунтов наследует тот же entrypoint.

`.github/scripts/smoke-image-ca.mjs` входит в общий image smoke перед Trivy и публикацией.
Он проверяет инвентарь/отпечатки и настоящие TLS-соединения с политикой самого образа:
CA из заданного bundle принимается, посторонний отвергается, пустой bundle отвергает оба.
Пустой результат `tls.getCACertificates('default')` сам по себе доказательством не считается:
OpenSSL загружает хранилище лениво.

При смене базы проверить её пакет, оба отпечатка и содержимое `/etc/ssl/certs`: новые
хешированные ссылки или другое хранилище не должны возвращать отозванные корни. Когда
база включает исправление, удалить ненужный слой подготовки/COPY и соответствующие
тесты; одновременно перенести используемые smoke-проверкой константы из `prepare-ca.mjs`
и обновить ожидаемую версию пакета. Политику Node и TLS-приёмку сохранить. Новую версию
пакета проверять полной сборкой, smoke и блокирующим Trivy; триаж — в
[pipeline.md](pipeline.md).

## Как получить sha256-дайджест образа

### Способ 1: используя docker (локально)

```bash
# Стандартный способ для любого образа
docker pull IMAGE:TAG
docker inspect IMAGE:TAG --format='{{index .RepoDigests 0}}'

# Пример:
docker pull zricethezav/gitleaks:v8.18.4
docker inspect zricethezav/gitleaks:v8.18.4 --format='{{index .RepoDigests 0}}'
# Output: zricethezav/gitleaks@sha256:abc123...
```

### Способ 2: используя skopeo (без Docker)

```bash
skopeo inspect docker://IMAGE:TAG --format '{{.Digest}}'

# Пример:
skopeo inspect docker://aquasec/trivy:0.58.2 --format '{{.Digest}}'
# Output: sha256:abc123...
```

### Способ 3: используя GitHub Container Registry API

⚠️ Прежний рецепт здесь был неверен дважды: `ghcr.io/v2/...` без токена отдаёт 401, а
`.config.digest` — это дайджест **конфига**, а не образа (в `image@sha256:` идёт другой).
Правильная форма — токен + заголовок `Docker-Content-Digest`, как и для Docker Hub:

```bash
IMG=google/osv-scanner; TAG=v1.9.1
tok=$(curl -s "https://ghcr.io/token?scope=repository:$IMG:pull" |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
curl -sI -H "Authorization: Bearer $tok" \
  -H "Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json" \
  "https://ghcr.io/v2/$IMG/manifests/$TAG" | tr -d '\r' |
  sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p'
```

### Способ 4: Docker Hub Registry API (без Docker и skopeo)

Для `docker.io`-образов (`postgres`, `caddy`, `node`) нужен анонимный токен, а дайджест
берётся из заголовка `Docker-Content-Digest` — **не** из `.config.digest` (то дайджест
конфига, а не образа; в `image@sha256:` идёт именно первый). Так сняты пины
postgres/caddy ниже:

```bash
repo=library/postgres; tag=16-alpine   # official-образы живут в library/
tok=$(curl -sS "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$repo:pull" |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
curl -sS -o /dev/null -D - -H "Authorization: Bearer $tok" \
  -H "Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json" \
  "https://registry-1.docker.io/v2/$repo/manifests/$tag" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p'
```

## Текущий статус пинов в security.yml

| Образ | Статус | Примечание |
|-------|--------|-----------|
| `semgrep/semgrep` | ✅ sha256 | 2 вызова в джобе `semgrep` |
| `zricethezav/gitleaks` | ✅ sha256 | `= v8.18.4` |
| `trufflesecurity/trufflehog` | ✅ sha256 | |
| `ghcr.io/google/osv-scanner` | ✅ sha256 | `= v1.9.1` |
| `aquasec/trivy` | ✅ sha256 | `= 0.58.2`, **6 использований**: `trivy-fs`, `trivy-image`, `trivy-deps`, `trivy-caddy` в `security.yml` + гейт перед пушем у обеих джоб `image.yml` (`publish`, `publish-caddy`) — бампить вместе |
| `anchore/syft` | ✅ sha256 | `= v1.20.0`, 2 использования: `trivy-image` и `sbom` |
| `ghcr.io/zaproxy/zaproxy` | ✅ sha256 | джоба `dast-zap` (SEC-6) |
| `ghcr.io/zizmorcore/zizmor` | ✅ sha256 | |
| `owasp/dependency-check` | ✅ sha256 | SEC-15 |
| `checkmarx/kics` | ✅ sha256 | `= v2.1.20-alpine`, джоба `kics`. Тег выбран осознанно: 22.04.2026 репозиторий образа компрометировали, взят дайджест, побайтово совпадающий с доинцидентной публикацией и не входящий в список отравленных |

**Четвёртая группа — релизный конвейер.** `image.yml` и `deploy/verify-image.sh` тянут
`ghcr.io/sigstore/cosign/cosign` — пинен по дайджесту, тот же, что в `android.yml`;
обновлять его вместе со сканерами. Обе публикующие джобы (`publish` и `publish-caddy`,
SEC-35) зовут его одинаково, поэтому при бампе правятся ЧЕТЫРЕ вхождения в `image.yml`
(подпись + проверка у каждой джобы) плюс `deploy/verify-image.sh` и `android.yml`. Там же
живут два из шести использований `aquasec/trivy` (скан перед пушем в GHCR у каждой джобы),
поэтому бамп версии Trivy трогает и релиз-путь.

## Сторонние образы прода (`deploy/docker-compose*.yml`)

Прод — это не только наш образ: рядом крутятся БД и (на публичном хосте) TLS-прокси;
OBS-0.2 добавляет четыре opt-in образа закрытого мониторинга.
Их пины и обновление — здесь; их CVE каждую неделю проверяет джоба `trivy-deps`
(`security.yml`), которая читает ссылки **прямо из compose-файлов**, поэтому бамп
дайджеста автоматически меняет и то, что сканируется.

| Образ | Дайджест | Снят | Файл |
|-------|----------|------|------|
| `postgres:16-alpine` | `sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6` | 2026-12-12 (PostgreSQL 16.16) | `docker-compose.yml`, `docker-compose.corporations.yml` |
| `grafana/grafana:13.4.0` | `sha256:0dcf4655bb133fe9f477dadc16c89b28d3da234b4598221ea693c391ac0d68b2` | 2026-12-12 | `docker-compose.observability.yml` |
| `prom/prometheus:v3.17.0` | `sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c` | 2026-12-12 | `docker-compose.observability.yml`; `PROBE_IMAGE` в `observability/stack.mjs` |
| `grafana/loki:3.7.11` | `sha256:4c86f2ad5003304c8da84d29da2279b04eb999d716f8089c88e4fa4a44b0781e` | 2026-12-12 | `docker-compose.observability.yml` |
| `grafana/alloy:v1.22.1` | `sha256:74a1164f67d9ca7aa08e2d83cbe757bfcc1347376f89b90ac41ab1b668881ee9` | 2026-12-12 | `docker-compose.observability.yml` |

Перепин Grafana на 13.2.8 закрывает попадание старого `brotli-libs` из записи
CVE-2026-111497 в отчёте Trivy. В пакете для linux/amd64 проверено
`brotli-libs 1.2.1-r0`, а в основном бинарнике проверено
`github.com/klauspost/compress v1.20.3`.

Новые OBS refs включены в оба прохода `trivy-deps` (freshness и scan), а две
effective monitoring Compose-комбинации — в KICS. Лицензии, проверка probe при
бампе и локальный smoke описаны в [runbook](../../deploy/observability/README.md).
Это не подпись наших образов: `verify-image.sh` не применяется к upstream refs.

_Про postgres: 2026-09-13 (SEC-40) пин был актуален, а `libuuid 2.42.1-r0` и
`libcrypto3/libssl3 3.5.7-r0` в отчёте `trivy-deps` ждали пересборки апстрима — перепин их
закрыть не мог. Апстрим пересобрал `16-alpine` 2026-09-21 (живой запрос к реестру
2026-09-26), пин передвинут на новый дайджест; какие CVE он закрыл, видно по `trivy-deps`
первого прогона после перепина. Свой postgres мы не собираем (это БД, а не прокси);
debian-варианты (`16-trixie`, `16-bookworm`) апстрим освежает чаще, но смена базы у БД —
отдельное решение со своим риском, а не обновление пина._

_Caddy из этой таблицы ушёл в SEC-31: мы собираем его сами, и обе его базы теперь живут в
`deploy/caddy/Dockerfile` — строкой выше, в группе «Базы наших образов». Пины те же
(`caddy:2-alpine` `sha256:5f5c8640…` как рантайм, `caddy:2-builder-alpine` `sha256:1a1689db…`
как сборочная стадия), сменилось только место и то, какая джоба их сканирует._

**Кто следит за протуханием (SEC-34).** Шаг «пин против тега» в джобе `trivy-deps` читает
ссылки из ОБОИХ мест — `deploy/docker-compose*.yml` И `Dockerfile`'ов (корневого и
`deploy/caddy/`, добавлен в SEC-31) — и спрашивает у реестра,
на что тег указывает сейчас. До SEC-34 он читал только compose, и пины `Dockerfile` были тем
же слепым пятном, каким до SEC-18 были пины compose: Trivy тянет замороженный дайджест, отчёт
не меняется, и отставание не видно ниоткуда. Поймано на себе — пин distroless отставал на
пересборку. Шаг информационный (`::warning::`), проверен обоими исходами: на отставшем пине
печатает предупреждение, на догнанном молчит. Docker Hub требует анонимный токен, `gcr.io`
отвечает без него — обе ветки в шаге есть.

Бамп: снять дайджест (Способ 4), заменить `image:` в compose, задеплоить, убедиться, что
`trivy-deps` на новом дайджесте зелёная. Формат — `image:tag@sha256:…`: тег остаётся
рядом с дайджестом как читаемая метка версии (Docker при таком написании тянет именно
дайджест).

**Ловушка `caddy`: снимать дайджест только по тому тегу, который стоит в compose.** На
2026-09-07 `2-alpine` = `alpine` = `2.11-alpine` = `2.11.4-alpine` = запиненный
`5f5c8640…`, и апстрим не пересобирал linux-образ с 2026-06-24. При этом дайджест тега
`caddy:2` (а также `latest` и `2.11.4`) 2026-08-12 сменился — и это НЕ пересборка: их
индекс отличается от индекса `2-alpine` ровно добавленными windows-манифестами, а
linux/amd64 в обоих указывает на один и тот же `sha256:98eb57d8…` от 2026-06-22. Снимете
по `caddy:2` — перепините образ на «свежий», которого нет, и ни одна CVE не закроется.
Разбор находок и что с ними решено — запись SEC-30 в `pipeline.md`.

## Процесс обновления дайджестов

1. **Получить новый дайджест** для версии образа (см. методы выше)
2. **Заменить в security.yml**: `image:tag` → `image@sha256:xxx`
3. **Обновить дату** в шапке `security.yml`: `#   - Last updated: YYYY-MM`
4. **Запустить pipeline** локально для проверки
5. **Коммитить с сообщением**: `sec: update scanner image digests`

## Почему это безопасно?

- **Immutability**: образ с дайджестом не может быть заменён (даже если tag будет перетегирован)
- **Audit trail**: в коммите видно, когда и на какую версию был обновлён образ
- **Supply-chain integrity**: защита от MITM и взлома registry

## Рекомендация

Обновляйте дайджесты **ежемесячно** или при выпуске новой версии сканера
для получения свежих правил обнаружения. Это не требует переписывания логики
сканирования, только обновления базы знаний.
