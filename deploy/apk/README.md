# APK на собственном HTTPS-сервере

Общий источник настроек — `mobile/distribution.json`: точный HTTPS origin,
префикс `/downloads/android`, SHA-256 действующего release-сертификата APK
(`signerSha256`) и прежнего отладочного (`previousSignerSha256`). applicationId не
меняются. Это playtest-профили; RuStore остаётся отдельным каналом. [Мобильный клиент](../../mobile/README.md), [политика версий](../../docs/versioning.md).

Игра и оба канала APK используют `https://playaverion.com`. При переносе VPS обновите DNS домена. Старые APK с закреплённым адресом загрузок можно обновить вручную через новый домен.

## Контракт публикации

- `/{alpha|player}/latest.json`: подписанный конверт `{payload, signature}`. `payload` —
  base64 манифеста (versionCode, versionName, apkUrl, notes, sha, apkSha256, appId,
  signerSha256), `signature` — Ed25519 над этими байтами. Это публичные сведения, без
  credentials.
- Плашка обновления показывает только предложение обновиться и кнопки скачивания/откладывания;
  после нажатия — статус скачивания или установки. Описание релиза и идентификатор сборки
  в неё не выводятся, в том числе из старых подписанных манифестов. Новый манифест сохраняет
  `notes: ""` для совместимости со старыми APK; история Git для этого поля не читается.
- `/{alpha|player}/latest.apk`: постоянная ссылка для кнопки и QR. При скачивании браузер сохраняет файл как `Averion-Galactic-War.apk`.
- `/{alpha|player}/VERSION-SHA/void-dominion-LANE.apk`: неизменяемый APK,
  на который указывает JSON. Оба стабильных пути переписываются на `current/`.
- Caddy публикует только эти пути. Даже если в каталоге остались диагностика,
  тестовые APK или HTML, сервер отвечает на запросы к ним кодом 404.
- Кнопки на входе и в хабе, а также QR ведут на **player/latest.apk** только при
  точном совпадении HTTPS-адреса сайта с `origin` из `mobile/distribution.json`,
  включая порт. На других доменах, внутри APK и на iPhone или iPad предложение
  скрыто. SVG генерируется локально из этой же ссылки.

`android.yml` собирает оба профиля как неподписанный release APK без флага debuggable.
На ветках сборка с правом `contents: read` проверяет неподписанные APK.
На `main` каждый профиль один раз собирает задание публикации. Оно подписывает APK
ключом из `APK_RELEASE_KEYSTORE_*`, проверяет его через apksigner/aapt и сверяет
сертификат с `signerSha256` перед созданием подписанного `version.json`. Только это
задание использует Environment `android-release`, запись релизов и OIDC.
Без Environment secret `APK_MANIFEST_SIGNING_KEY`, или если он не в паре с
`manifestPublicKey` из `mobile/distribution.json`, публикация останавливается.
Готовые APK и манифесты хранятся в GitHub Releases. Устройства скачивают их с VPS. Маркер старого
rolling release сохраняется, чтобы уже установленные старые APK могли получить
одну миграционную сборку. При недоступном GitHub эту сборку можно установить по
ссылке нашего сайта. Не удалять приложение для обычного обновления.

## Почему VPS не может подменить обновление

На VPS нет ни ключа подписи APK, ни ключа манифеста. Доверие держится на ключе
манифеста. Приложение принимает `latest.json`, только если подпись сходится с
`manifestPublicKey`, вшитым в сборку. Затем нативный мост сам скачивает APK в закрытый
кэш приложения, сверяет SHA-256 с подписанным, проверяет package name и лишь потом
открывает системную установку. Взломанный VPS может только не отдать обновление.
Первую установку по кнопке и QR это не защищает: там ещё нет приложения, которое проверит
файл.

Ключ создаёт владелец на своей машине, в репозиторий и на VPS он не попадает:

```bash
node -e "const k=require('crypto').generateKeyPairSync('ed25519');process.stdout.write(k.privateKey.export({type:'pkcs8',format:'pem'}));console.log(Buffer.from(k.publicKey.export({format:'jwk'}).x,'base64url').toString('base64'))"
```

PEM целиком — в Environment secret `APK_MANIFEST_SIGNING_KEY` окружения
`android-release`; последняя строка (44 символа base64) — в `manifestPublicKey`.
Копию PEM хранить офлайн. Потеря ключа не ломает игру, но новые обновления установленные
APK примут только после ручной установки сборки с новым публичным ключом. Смена ключа
— та же процедура: выпустить сборку с новым `manifestPublicKey`, подписанную старым.

### Однократная настройка GitHub владельцем

1. Settings → Environments → New environment → `android-release`.
2. Deployment branches and tags → **Selected branches and tags** → Add deployment
   branch or tag rule → Ref type **Branch**, Name pattern **main**. Разрешена ровно
   эта ветка; без wildcard, tag-правил и других веток. Вариант «Protected branches
   only» здесь не используется: при отсутствии classic branch protection GitHub
   допускает все ветки, даже если `main` защищён отдельным ruleset.
3. Environment secrets → Add secret → `APK_MANIFEST_SIGNING_KEY`, значение — весь
   PKCS8 PEM из офлайн-копии. Обычным релизам не нужны дополнительные ручные approvals.
4. Settings → Secrets and variables → Actions → удалить repository-копию с этим
   именем; не давать репозиторию organization-копию. Маскирование логов не ограничивает
   доступ рабочего workflow к repository secret.
5. Повторить branch APK build. Canary передаёт процессу только булево значение и
   требует отсутствия repository/org-копии. Сам private PEM доступен лишь protected
   publish-job. Кандидат проверяет SDK/Java; пользователям раздаётся только main-релиз.

### Release-ключ APK

Ключ подписи APK создаёт владелец на своей машине (нужен JDK или Android Studio):

```bash
keytool -genkeypair -storetype PKCS12 -keystore void-release.p12 -alias void-release \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Void Dominion"
base64 -w0 void-release.p12 > void-release.p12.b64      # macOS: base64 -i void-release.p12
keytool -list -v -keystore void-release.p12 -alias void-release | grep SHA256
```

В окружение `android-release` — два секрета: `APK_RELEASE_KEYSTORE_BASE64` (содержимое
`.b64`) и `APK_RELEASE_KEYSTORE_PASSWORD` (пароль, введённый в keytool; alias всегда
`void-release`). Отпечаток SHA256 — публичный: строчными буквами без двоеточий он
записывается в `signerSha256`. Копию `.p12` и пароль хранить офлайн. **Потеря ключа
означает, что всем игрокам придётся удалить приложение и поставить его заново**, как
при самом переходе с отладочного ключа.

Переход с отладочного ключа однократный. Старые APK видят новую версию, но Android
откажется ставить её поверх («конфликт с другим пакетом»): игроку нужно один раз удалить
приложение и установить его по кнопке или QR. `previousSignerSha256` нужен только
publisher на VPS, чтобы прочитать уже опубликованную отладочную сборку и заменить её.
После перехода на VPS нужно обновить `mobile/apk-manifest.mjs`, `mobile/apk-verify.mjs`,
`mobile/distribution.json` и `deploy/apk/publish.mjs` (см. «Установка на VPS»).

Политика окружения задаётся в GitHub, отдельно от YAML; одного `if: main` недостаточно.
Перед выпуском проверить выбранную branch policy и отрицательный canary. После merge
первый main publish-job подтверждает доступность Environment secret и пару ключей.
См. [правила окружений GitHub](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).

Host `publish.mjs` каждые5мин опрашивает только фиксированные GitHub release URLs.
`version.json` и APK скачиваются через GitHub Release Assets API по положительным
целым ID из одного снимка релиза, с `Accept: application/octet-stream`. Ожидаемые
`browser_download_url` по-прежнему проверяются на точный репозиторий, канал и имя;
произвольные URL из ответа не используются. Это исключает смешивание файлов при
смене rolling tag и зависимость от кеша/504 его browser download-ссылок. Для приватного
репозитория нужен fine-grained PAT: owner `MoonGameTechnology`, только репозиторий
`MoonGame`, Repository permissions → `Contents: Read-only` (Metadata read включается
автоматически). Не выдавать Packages, Actions или запись. GitHub указывает `Contents`
read как доступ для чтения release metadata и assets.

Сохранить токен на VPS скрытым интерактивным вводом (не вставлять его в чат и не добавлять
в аргументы команды):

```bash
sudo install -d -o root -g root -m 0700 /etc/moongame-apk-publish
sudo bash -c 'set -eu; umask 077; IFS= read -r -s -p "Fine-grained GitHub token: " token </dev/tty; printf "\\n"; test -n "$token"; printf "%s" "$token" > /etc/moongame-apk-publish/github-token; chmod 0600 /etc/moongame-apk-publish/github-token; unset token'
```

`LoadCredential` передаёт токен publisher’у только на время запуска. Он добавляется к
запросам GitHub API только для двух release lanes в этом репозитории; при redirect на CDN
заголовок авторизации не пересылается. Отсутствующая учётная запись даёт
`E_APK_GITHUB_CREDENTIAL`, недостаточный/отозванный доступ — `E_APK_GITHUB_AUTH`. Код
publisher и downloader работают без root, токен не даёт права менять репозиторий или образы.

HTTPS redirects ограничены GitHub/CDN allowlist, JSON≤64KiB/metadata≤32KiB,
APK≤128MiB, до 90 с на запрос. На оба канала служба отводит 720 с.
В каждом канале возможны три запроса по 90 с и две проверки по 30 с.
Остаётся 60 с на локальную работу. До switch проверяются подпись манифеста, SHA-256,
подпись apksigner, package name и обе Android версии. Публикуется ровно подписанный
конверт: то же, что потом проверит приложение. APK не исполняется на сервере.
Неизвестные JSON-поля отбрасываются. Отказ источника/проверки сохраняет прежний current.
Новый versionCode обязан расти; повтор с другими байтами под тем же кодом запрещён.
Legacy release без version.json допускается только как unchanged для уже вручную
импортированного и проверенного current с теми же versionCode/SHA. Новую legacy
сборку timer из описания релиза не импортирует.

Сначала готовится случайный staging, затем immutable directory и атомарный symlink
`current`: JSON и стабильный APK переключаются вместе. Остатки staging после kill
удаляются до первого запроса к GitHub в каждом канале. Если процесс остановился после переключения `current`,
повтор с той же версией завершит очистку без скачивания APK. Перед ответом `unchanged` служба
проверяет ссылку `latest.apk` и SHA-256 файла. Если APK повреждён или пропал,
служба заново проверяет скачанный файл и заменяет его на месте через rename.
Для этого нужны подписанные метаданные той же сборки с тем же SHA-256.
Указатель `current` и манифест сохраняются. Если подходящей версии нет,
служба сообщает `E_APK_CURRENT`. В каждом канале остаются активная сборка
и две предыдущие.
Свободное место до начала ≥6GiB+128MiB+1MiB: резерв VPS 6GiB сохраняется после
максимального скачивания, отдельно учтены staging-метаданные. При нехватке места
журнал содержит `E_APK_DISK`, прежний current сохраняется. Старый баннер может ссылаться на удалённую
старую сборку после трёх новых выпусков: повторная проверка получает свежую ссылку.
Не запускать два raw CLI процесса параллельно: сериализацию обеспечивает один
oneshot systemd unit; для ручной синхронизации использовать `systemctl start`.

## Установка на VPS

Нужны Node≥22, apksigner, aapt, публичный HTTPS Caddy и рабочий DNS/TLS.
Установить системного `moon-apk` без shell, home и Docker-группы. Root-owned код
скопировать физически в `/opt/moongame-ops/deploy/apk/`, а `apk-manifest.mjs`,
`apk-verify.mjs`, `distribution.json` — в `/opt/moongame-ops/mobile/`.

Стандартное размещение: `/var/lib/moongame-apk/public`, доступное moon-apk на запись.
Добавить readonly overlay `docker-compose.apk.yml` к Caddy. В существующий Game
HTTPS site вставить результат `apkIngress('/srv/moongame-apk')` из `ingress.mjs`.
Сохранять operator/privacy/match-creation policy и закрытый мониторинг. Под
штатным autoupdate.lock проверить candidate через `caddy validate`, затем reload.
У bind-mounted Caddyfile сохранять inode; не заменять его atomic rename.

На действующем VPS использован отдельный public-only подкаталог существующего
постоянного Caddy data volume, root file_server — `/data/moongame-apk`: Game/БД/
Caddy контейнеры для этого не пересоздавались. Отдать moon-apk только этот подкаталог.
Systemd root на этапе подготовки namespace монтирует его отдельным BindPaths в
`/var/lib/moongame-apk/public`; publisher работает непривилегированным и не получает
доступ к остальному Docker state, TLS keys или Docker socket. Пример drop-in:

```ini
[Service]
BindPaths=/ACTUAL/CADDY/DATA/moongame-apk:/var/lib/moongame-apk/public
```

ACTUAL путь берётся оператором из Docker mount inventory; он не является сетевым
параметром приложения. Для fresh-install с readonly overlay drop-in не нужен.

```bash
install -m 0644 /opt/moongame-ops/deploy/apk/moongame-apk-publish.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now moongame-apk-publish.timer
systemctl start moongame-apk-publish.service
```

Unit:384MiB/0.5CPU/64tasks,420s deadline, ProtectSystem/ProtectHome/no-new-privileges,
Docker socket закрыт. Java verifier ограничен128MiB heap. Состояние Game/readiness
отдельно; при отказе публикации нет рестартов, миграций БД или очистки данных игроков.

## Проверка

`pnpm run smoke:apk-site` после `pnpm run build:game`: реальные desktop dev/player
хабы, RU/EN, скачивание через кнопку, декодирование фактически отрисованного QR,
скрытие блока в телефоне/APK; новые/поддельные/equal/старые/offline версии обоих
APK-лейнов, настоящая проверка подписи WebCrypto (harness вшивает свой тестовый ключ),
передача URL и SHA-256 в `installVerified`, отсутствие в плашке описания релиза и идентификатора
сборки даже при наличии этих данных в подписанном манифесте. Harness включён в CI. Это WebView-подобный
браузерный сценарий, не установка на физический Android.

Vitest проверяет malformed URLs/JSON/units, timeout, чужую и испорченную подпись
манифеста на клиенте и на хосте, неверную подпись APK/identity,
atomic publication, failed download/digest/signature, orphan cleanup и отсутствие
отката current. Реальный VPS: оба APK прошли apksigner/aapt; JSON, stable и immutable
HTTPS downloads совпали по SHA-256, CORS/no-store/MIME/attachment корректны.
Unprivileged drill разместил настоящий player APK, отверг искусственно неверный
versionCode и сохранил current:2.27s,167MiB peak (точечный замер, не soak).

Установка поверх старой версии на физическом устройстве и подтверждение Android
требуют отдельного device smoke; в этой проверке они не эмулируются.
