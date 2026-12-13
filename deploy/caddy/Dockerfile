# Void Dominion — собственная сборка Caddy (SEC-31).
#
# ЗАЧЕМ. Апстримные образы caddy пересобираются реже, чем в Go и его модулях выходят фиксы:
# с 2026-06 по 2026-09 апстрим стоял на v2.11.4 и go1.26.3, и находки с опубликованным
# фиксом копились в отчёте (разбор — записи SEC-30 и SEC-31 в docs/security/pipeline.md).
# Ждать апстрима оказалось нерабочим планом, поэтому бинарь собираем сами: тулчейн и модули
# берём не ниже тех, что закрывают известные находки.
#
# ЧТО ЗАКРЫТО СВЕРХ ТУЛЧЕЙНА (SEC-40). Обе группы — решением владельца, а не побочным
# эффектом:
#   · пакеты базового образа (curl, libcurl, libcrypto3/libssl3, c-ares) — `apk upgrade`
#     в рантайм-стадии, разбор размена у самой инструкции;
#   · модули Go поверх `go.mod` caddy — в аргументах `xcaddy build` ниже.
#
# Обе стадии пинены по дайджесту (A08) и попадают под шаг «пин против тега» (SEC-34) —
# он читает `Dockerfile` любого уровня, так что протухание этих пинов будет видно.
#
# КТО ЭТОТ ФАЙЛ СОБИРАЕТ. Три места, и правка здесь задевает все три: джоба `trivy-caddy`
# (`security.yml`) — сканирует и проверяет приёмку на каждом пуше; джоба `publish-caddy`
# (`image.yml`, SEC-35) — та же приёмка плюс смоук, потом пуш подписанного дайджеста в
# GHCR; и `build:` в `deploy/docker-compose.tls.yml` — сборка на хосте для плейтеста.
# В прод едет только образ из второй: `deploy/docker-compose.release-tls.yml`.

# Builder содержит Go 1.27.5, GOTOOLCHAIN=local и xcaddy v0.4.7.
# Go 1.27.5 включает исправления стандартной библиотеки из декабрьского патча.
FROM caddy:2-builder-alpine@sha256:eb9c50343f779a125fd9d5fc3fbafcde2bafb6d61454af0bdad174f3a4eb6ae6 AS builder

# Caddy v2.11.9 включает go-jose/v4 v4.1.6 с исправлением CVE-2026-116587.
# Версия Caddy задана явно и не зависит от CADDY_VERSION образа сборки.
# Smallstep certificates из caddyserver/caddy#8368 переводит встроенный PKI на go-jose/v4.
# Убрать этот пин, когда релиз Caddy сам включит переход с go-jose/v3.
# x/net v0.64.0 закрывает CVE-2026-78661, CVE-2026-97044 и CVE-2026-97047.
# SDK Log v1.47.0 обновляет SDK и Trace с исправлением CVE-2026-128085.
# Smallstep требует chi v5.5.0, которая включает исправление CVE-2026-114437.
# compress v1.20.2 закрывает CVE-2026-116591.
# xcaddy добавляет blank-импорты из --with. Передаём уже используемые пакеты,
# в том числе x/net/http2, поскольку в корне x/net нет пакета Go.
# Pin the reviewed connector, Coraza engine and rules. Reuse the evaluation
# patch so rule events contain IDs rather than matched request data.
COPY waf-evaluation/connector.patch /tmp/waf-connector.patch
RUN git --version && \
  git clone --quiet --depth 1 --branch v2.6.2 https://github.com/corazawaf/coraza-caddy.git /tmp/coraza-caddy && \
  test "$(git -C /tmp/coraza-caddy rev-parse HEAD)" = 82b47274c867754b5c91285b2671dfb2f6e2690f && \
  git -C /tmp/coraza-caddy apply /tmp/waf-connector.patch && \
  curl --proto =https --tlsv1.2 --fail --silent --show-error --max-time 60 --max-filesize 2097152 \
    -o /tmp/crs.tar.gz https://codeload.github.com/coreruleset/coreruleset/tar.gz/e03a4f6dabc7a30ebd8c52c97d28a154f590a48f && \
  echo 'bdd0dec65d47fcae5aaa48aa681e0f4c151a8c1d9eb3040f6f65ebb8b2273c75  /tmp/crs.tar.gz' > /tmp/crs.sha256 && sha256sum -c /tmp/crs.sha256 && \
  mkdir /tmp/crs && tar -xzf /tmp/crs.tar.gz --strip-components=1 -C /tmp/crs

RUN GOMAXPROCS=2 GOFLAGS=-p=2 xcaddy build v2.11.9 \
  --with github.com/corazawaf/coraza-caddy/v2@v2.6.2=/tmp/coraza-caddy \
  --with github.com/corazawaf/coraza/v3@v3.8.1 \
  --with github.com/smallstep/certificates/authority@v0.30.3-0.20261105213751-6d5a251fbe01 \
  --with golang.org/x/net/http2@v0.64.0 \
  --with go.opentelemetry.io/otel/sdk/log@v1.47.0 \
  --with github.com/go-chi/chi/v5@v5.5.0 \
  --with github.com/klauspost/compress/zstd@v1.20.2

# Рантайм — тот же апстримный образ, что стоял в compose до SEC-31: он несёт конфиг,
# каталоги данных, entrypoint и штатный curl для пробы здоровья. Меняем в нём две вещи:
# обновляем пакеты базы и подменяем бинарь (до SEC-40 менялся только бинарь).
FROM caddy:2-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f

# ПАКЕТЫ БАЗЫ (SEC-40). Апстрим пересобирает этот образ реже, чем Alpine выпускает фиксы:
# с 2026-06-22 по 2026-10-06 в нём лежали curl/libcurl 8.19.0-r0, libcrypto3/libssl3
# 3.5.7-r0 и c-ares 1.34.6-r0 при опубликованных в бранче фиксах. Перепин базы приносит
# только то, что было в бранче в день её сборки, поэтому пакеты обновляем здесь.
#
# ЧЕМ ПЛАТИМ, честно. Образ перестаёт быть побитово воспроизводимым: `apk upgrade` берёт
# то, что лежит в бранче НА МОМЕНТ СБОРКИ, и две сборки в разные дни дадут разные слои.
# Размен принят сознательно: в проде не должен жить заведомо дырявый `curl`, который
# исполняется каждые 10 секунд пробой здоровья ниже. Воспроизводимость при этом держится
# на другом уровне и не потеряна — в прод едет ОДИН подписанный дайджест из `image.yml`
# (SEC-35), а не обещание «пересоберём так же».
#
# Пины версий пакетов тут не помогли бы: apk-репозиторий бранча хранит только ПОСЛЕДНЮЮ
# версию пакета, и `apk add curl=8.22.0-r0` сломает сборку в день следующего обновления.
# `--no-cache` — чтобы индекс не оседал слоем в образе.
#
# Порядок важен: upgrade идёт ДО копирования нашего бинаря. `caddy` в этом образе не
# apk-пакет (апстрим кладёт его из своей сборочной стадии), но если апстрим когда-нибудь
# переедет на пакет, наш бинарь всё равно ляжет последним.
RUN apk upgrade --no-cache
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY edge.caddy /etc/caddy/security/edge.caddy
COPY --from=builder /tmp/crs/crs-setup.conf.example /etc/caddy/security/crs/crs-setup.conf
COPY --from=builder /tmp/crs/rules/ /etc/caddy/security/crs/rules/
COPY waf.caddy /etc/caddy/security/waf.caddy
COPY shop-banner.caddy /etc/caddy/shop-banner.caddy
COPY shop-banner.html shop-vk-frame.html /usr/share/moongame/ads/
COPY server-wait.html server-wait.json /usr/share/moongame/

# Проба живости (Trivy DS026). Та же, что уже стояла у сервиса в `docker-compose.tls.yml`
# (SEC-20): admin-API Caddy на 127.0.0.1:2019 наружу не публикуется, а `/config/` отвечает
# только когда конфиг загружен — то есть проба различает «процесс запустился» и «процесс
# обслуживает». Здесь она нужна ещё и потому, что compose-проба образ не сопровождает: с
# появлением своего Dockerfile тот же самый образ стал сканируемым, и без HEALTHCHECK
# внутри него `trivy-fs` был прав. `curl` в базовом образе штатный (apk-пакет).
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:2019/config/"]

# `USER` тут НЕТ намеренно, и это осознанный принятый риск (Trivy DS002), а не недосмотр:
# контейнер обязан слушать привилегированные 80/443, а под non-root это требует ambient
# capability, которую docker не выставляет. Полный разбор, чем риск закрыт сейчас
# (`cap_drop: ALL` + только NET_BIND_SERVICE + `no-new-privileges`) и что нужно, чтобы
# уйти на non-root, — в `.trivyignore-fs.yaml`; работа заведена кирпичом SEC-36.
