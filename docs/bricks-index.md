# Индекс кирпичей — что где лежит и в каком статусе

<!-- ГЕНЕРИРУЕТСЯ scripts/docs-check.mjs. Руками не править: гейт сверяет этот файл с
     разбором бэклога и роадмапов и краснеет на расхождении. Перегенерировать —
     node scripts/docs-check.mjs --write-index -->

> **Зачем файл нужен.** «Есть ли уже кирпич про X?» — вопрос ПЕРЕД тем, как завести
> новый. Без индекса ответ стоил перебора двенадцати тысяч строк бэклога и полутора
> десятков роадмапов, и дубль ловился везением. Здесь он находится одним поиском.

> **Источник правды — не этот файл.** Тело кирпича, его условие готовности и разбор
> живут в файле из колонки «Где» — ищи там по id кирпича, он уникален. Номера строки
> здесь нет намеренно (WIKI-2): с ним индекс конфликтовал почти в каждом параллельном
> PR, потому что вставка кирпича в середину бэклога сдвигала адреса у всего, что ниже.

> Статусы: ✅ ⏳ 🔶 🔒 🗑 — легенда в разделе «## Статусы» бэклога.

| ID | Ст. | Зоны | Где | Заголовок |
| --- | --- | --- | --- | --- |
| B4 | 🗑 |  | `docs/backlog.md` | вырезано: |
| G2 | 🗑 |  | `docs/backlog.md` | Skia-рендер карты (зум / скролл / culling) — RN-вариант, снят вместе с RN. |
| H4 | 🗑 |  | `docs/backlog.md` | Конструктор наземной армии: пехота в 3 вариантах (militia — дешёвое мясо, |
| LARS-2 | 🔒 | srv | `docs/backlog.md` | (EC-1.2, EC-2/EC-3 — economy-roadmap.md) Цепочка валют → фронт |
| CON-3 | 🗑 | proto | `docs/backlog.md` | Армия |
| SHIP-5 | 🔒 | srv | `docs/backlog.md` | предметы мета-экономики |
| ONB-5 | 🔶 | proto srv | `docs/backlog.md` | Async-модель + дневной дайджест. |
| BAL-3 | 🔶 | proto data | `docs/backlog.md` | Кредиты, энергия и еда — декорации, а не ресурсы. |
| BAL-20 | ⏳ | data | `docs/backlog.md` | Бонус добычи стал сильнее остальных пассивок домов. |
| BAL-4 | 🗑 | core proto | `docs/backlog.md` | Захват прилётом обесценивает армию. |
| BAL-10 | 🔶 | proto data core | `docs/backlog.md` | Восемь дней сессии ничего не решают — что с этим |
| BAL-16 | 🔶 | core proto | `docs/backlog.md` | Бои за планеты дают очки, порог считается от карты. |
| BAL-6 | 🔶 | core data proto | `docs/backlog.md` | Ветки дерева технологий были взаимозаменяемы. |
| SEC-8 | 🔒 |  | `docs/backlog.md` | OWASP Top 10 2021 |
| SEC-36 | ⏳ | sec ops | `docs/backlog.md` | увести Caddy с root внутри контейнера. |
| REFP-13 | 🗑 | proto | `docs/backlog.md` | division.ts |
| REFM-8 | 🗑 | proto | `docs/backlog.md` | divisionDesigner.ts |
| AUD-8 | 🗑 | proto | `docs/backlog.md` | сведён в CONV-12 |
| AUD-21 | ⏳ | docs proto | `docs/backlog.md` | Цвета редкости героя (HERO-12) расходятся с решением |
| TXT-8 | 🔒 | proto docs | `docs/backlog.md` | (LORE-1) Досье кораблей и зданий: описание о роли, числа в |
| TXT-9 | 🔒 | proto | `docs/backlog.md` | (LORE-1) Лорный оборот там, где после чистки остались одни числа: |
| LORE-1 | ⏳ | docs | `docs/backlog.md` | Документ сеттинга: опора для лорных строк. |
| UX-SEL-1 | 🗑 | proto | `docs/backlog.md` | На ПК выделять рамкой обычным ЛКМ — снято решением |
| AUDM-3 | ⏳ | data | `docs/backlog.md` | Дальность удара шаттлов против длины проходов. |
| AUDM-5 | 🗑 | docs | `docs/backlog.md` | Карта механик устарела. |
| TRN-4 | 🔶 | proto | `docs/backlog.md` | Стартовый пакет и бонусы задач (§14.7). |
| TRN-5 | ⏳ | proto | `docs/backlog.md` | Повтор упражнения с начала этапа (§14.8). |
| TRN-6 | ⏳ | proto docs | `docs/backlog.md` | Матрица «механика → упражнение → результат» (§14.4, §14.10). |
| UIX-8.2 | 🔶 | proto | `docs/backlog.md` | Настройка матча и совет учёных. |
| UIX-13.2 | ⏳ | docs | `docs/backlog.md` | Плейтест с секундомером до и после. |
| UIX-18.1 | ✅ | proto | `docs/backlog.md` | Приказ есть, но не пройдёт — кнопка видна с причиной. |
| CORP-20 | ⏳ | core srv proto | `docs/backlog.md` | Битва четырёх корпораций. |
| CORP-21 | ⏳ | data | `docs/backlog.md` | Карта для битвы четырёх корпораций. |
| SPM-0 | ✅ | docs | `docs/backlog.md` | Развилки решены владельцем (2026-11-20). |
| SPM-1 | ✅ | core proto | `docs/backlog.md` | Шпион на карте. |
| SPM-1a | ✅ | core | `docs/backlog.md` | Сетевой матч гасил задания против мира, где стоит шпион. |
| SPM-1b | ✅ | proto | `docs/backlog.md` | Кнопки шпионажа игровые, а не телефонного приложения. |
| SPM-1c | ✅ | proto | `docs/backlog.md` | Шпион заходил в узел промежуточного мира. |
| SPM-2 | ✅ | core | `docs/backlog.md` | Опыт по веткам вместо общего уровня. |
| SPM-3 | ✅ | proto | `docs/backlog.md` | Ветки в окне шпионажа. |
| SPM-4 | ⏳ | core proto | `docs/backlog.md` | Умения 3-го ранга. |
| SPM-5 | ⏳ | core proto | `docs/backlog.md` | Новые задания 5-го ранга. |
| SPM-6 | ⏳ | core | `docs/backlog.md` | Боты шпионят. |
| SPM-7 | ⏳ | core proto | `docs/backlog.md` | Шпион следит за флотом. |
| SPM-8 | 🔒 | core proto | `docs/backlog.md` | Саботаж флота и охрана своего флота. |
| SPM-9 | ⏳ | core proto | `docs/backlog.md` | «Остаться на этом слое». |
| SPM-10 | ✅ | core proto | `docs/backlog.md` | Задания шпионов дороже, сложные берут микроэлектронику. |
| SIEGE-2 | ✅ | data proto cli | `docs/backlog.md` | Корпуса «Осадная пика» в игре нет. |
| SCOUT-OPTICS | ✅ | data | `docs/backlog.md` | «Дальняя оптика» доступна разведчику и дозорному фрегату. |
| A1 | ✅ |  | `docs/backlog-archive.md` | Проекция visibleState(state, viewerId, data) — identify (1 прыжок) + |
| A1m | ✅ |  | `docs/backlog-archive.md` | Память последнего увиденного (вариант B): GameState.fog (per-player |
| A2 | ✅ |  | `docs/backlog-archive.md` | радар-постройка с 3 уровнями |
| A3 | ✅ |  | `docs/backlog-archive.md` | Разведка флотом: транзитный флот опознаёт ближайший узел по ходу (fleetNode), |
| A4 | ✅ |  | `docs/backlog-archive.md` | Хелпер isVisibleTo(state, viewer, {planetId/fleetId}, data) — «видим ли объект |
| A5 | ✅ |  | `docs/backlog-archive.md` | Общая видимость союза/коалиции: coverageFor объединяет покрытие по «блоку |
| A6 | ✅ |  | `docs/backlog-archive.md` | Зрение — только круги (решение владельца 2026-09-24 после плейтеста: «вижу |
| FOG-11 | ✅ | core srv proto | `docs/backlog-archive.md` | Свой бой виден целиком. |
| FOG-12 | ✅ | proto | `docs/backlog-archive.md` | Чужой захват и гибель чужого флота — не новость. |
| FOG-13 | ✅ | proto | `docs/backlog-archive.md` | Первый шаг партии журнал судит по её же зрению. |
| FOG-14 | ✅ | srv | `docs/backlog-archive.md` | Чужая стройка и производство не уходят по сети. |
| FOG-15 | ✅ | srv | `docs/backlog-archive.md` | Сервер не пересказывает событием спрятанное туманом. |
| B1 | ✅ |  | `docs/backlog-archive.md` | Расширить FactionDef: стартовый лоадаут (startingLoadout: ресурсы/флот/ |
| B2 | ✅ |  | `docs/backlog-archive.md` | factionModule: пассивы фракции через хуки economy.production/fleet.speed/ |
| B3 | ✅ |  | `docs/backlog-archive.md` | factionStart(data, faction) — чистая детерминированная сборка старта из |
| C1 | ✅ |  | `docs/backlog-archive.md` | Схема TechnologyDef + data/technologies.json (анлоки/бонусы/стоимость/время). |
| C2 | ✅ |  | `docs/backlog-archive.md` | technologyModule + действие technology.research, состояние анлоков (Player.technologies). |
| C3 | ✅ |  | `docs/backlog-archive.md` | Предматчевый выбор: SlotAssignment.technologies (buildFromMap) — стартовые |
| C4 | ✅ |  | `docs/backlog-archive.md` | Бонусы тех на хуках (производство/скорость/бой) + гейт постройки юнитов/зданий. |
| RQ-1 | ✅ | core proto | `docs/backlog-archive.md` | Очередь исследований |
| D1 | ✅ |  | `docs/backlog-archive.md` | Состояние дипломатии в GameState: diplomacy?: Record<pairKey, DiplomaticStance> |
| D2 | ✅ |  | `docs/backlog-archive.md` | diplomacyModule (modules/diplomacy.ts): действие diplomacy.declare |
| D3 | ✅ |  | `docs/backlog-archive.md` | Consent-протокол смягчения — то же действие diplomacy.declare, взаимно: |
| D4 | ✅ | proto | `docs/backlog-archive.md` | Миграция прототипа на ядровый diplomacyModule завершена. Игровая |
| E1 | ✅ |  | `docs/backlog-archive.md` | Зод-схемы на каждый тип действия (закрыт SV-1.2: |
| E2 | ✅ |  | `docs/backlog-archive.md` | Стор receipts с интерфейсом под персистентность (закрыт сервером: |
| E3 | ✅ |  | `docs/backlog-archive.md` | Интеграционный тест: невалидное / повтор по тому же id / несанкц. |
| F1 | ✅ |  | `docs/backlog-archive.md` | Скелет Fastify + health-роут (SV-0.1: /health·/ready·/metrics, pino, drain). |
| F2 | ✅ |  | `docs/backlog-archive.md` | Postgres JSONB: load/save GameState + квитанции (store/postgres.ts), |
| F3 | ✅ |  | `docs/backlog-archive.md` | (переопределён): будилка по scheduled-событиям — v1 без Redis/BullMQ |
| F4 | ✅ |  | `docs/backlog-archive.md` | WebSocket-слой: пуш per-player дельт (wsServer.ts + protocol.ts). |
| F5 | ✅ |  | `docs/backlog-archive.md` | Последовательная обработка действий: per-room актор-mailbox на durable-пути |
| F6 | ✅ |  | `docs/backlog-archive.md` | перед |
| F7 | ✅ |  | `docs/backlog-archive.md` | JWT в WS-handshake (SE-0.1: join-токен в ?token=, auth.ts, пин алгоритма, |
| F8 | ✅ |  | `docs/backlog-archive.md` | Persist + драйвер пробуждения в packages/server/src/main.ts (паритет с |
| G1 | ✅ |  | `docs/backlog-archive.md` | (в PWA-варианте, G1→CP1) Оболочка — Vite-shell вместо RN (решение |
| G3 | ✅ |  | `docs/backlog-archive.md` | (в @void/client: applyDelta-применение серверных diff'ов уже зашиплено; RN-вариант не нужен). |
| G4 | ✅ |  | `docs/backlog-archive.md` | Превью через shared-core («если атакую — что будет?»): ядровая половина — |
| H1 | ✅ |  | `docs/backlog-archive.md` | victoryModule подключён в кернел прототипа (game.ts MODULES — а значит и в |
| H2 | ✅ |  | `docs/backlog-archive.md` | орбитальное |
| H3 | ✅ |  | `docs/backlog-archive.md` | фракции |
| H5 | ✅ |  | `docs/backlog-archive.md` | Шпионаж играбелен (SPY-1 → прототип): ядровый espionageModule в MODULES |
| SPY-2 | ✅ | core | `docs/backlog-archive.md` | Контрразведка: каждый оплаченный espionage.spy дополнительно |
| SPY-UX | ✅ | proto | `docs/backlog-archive.md` | Весь шпионаж в одном месте (фидбек плейтеста 2026-07-18): |
| H6 | ✅ |  | `docs/backlog-archive.md` | Локализация прототипа (1 язык = 1 файл): prototype/src/i18n.ts — |
| LOC-1 | ✅ | proto docs | `docs/backlog-archive.md` | Локализация на КЛЮЧАХ, единая папка /localization |
| LOC-2 | ✅ | proto | `docs/backlog-archive.md` | Этап 2: домиграция остальных вызовов на ключи — ЗАКРЫТ. |
| LOC-3 | ✅ | cli | `docs/backlog-archive.md` | Подключить packages/client к /localization. |
| LOC-4 | ✅ | proto | `docs/backlog-archive.md` | Разъединить смёрженные ключи локализации — ПРОВЕРЕНО, работы нет. |
| LOC-5 | ✅ | proto cli | `docs/backlog-archive.md` | Один рантайм локализации вместо двух копий. |
| LOC-6 | ✅ | cli | `docs/backlog-archive.md` | Локаль грузится по требованию, а не обе сразу. |
| LOC-7 | ✅ | proto | `docs/backlog-archive.md` | Отказы ядра без текста: 67 кодов из 116 доезжают до игрока |
| REL-5 | ✅ | srv cli proto ops | `docs/backlog-archive.md` | Замок мест: посадочный билет на ник-логине |
| REL-4 | ✅ | srv ops | `docs/backlog-archive.md` | Action-гейт включён на играбельном пути (netserver). |
| REL-3 | ✅ | ops | `docs/backlog-archive.md` | Сервер одной командой + отказоустойчивая инфраструктура. |
| REL-2 | ✅ | core proto | `docs/backlog-archive.md` | Полнота гейт-схем — вся игра играбельна через |
| REL-1 | ✅ | proto | `docs/backlog-archive.md` | Цепочка приказов УДАЛЕНА к релизу |
| CC-6 | ✅ |  | `docs/backlog-archive.md` | Лимит очереди по ПРИКАЗАМ игрока (не шагам) + подписка: один enqueue = |
| CC-srv-2 | ✅ |  | `docs/backlog-archive.md` | Стоячие приказы серверно-авторитетны (CC-2 авто-штурм + CC-4 дежурный |
| ECON-1 | ✅ |  | `docs/backlog-archive.md` | Набор ресурсов → 5: credits(деньги)/metal/food/energy/microelectronics |
| ECON-2 | ✅ |  | `docs/backlog-archive.md` | Сессионная биржа (marketModule, GameState.market): market.list |
| ECON-3 | ✅ |  | `docs/backlog-archive.md` | Производители energy/microelectronics (здания): powerplant (Fusion |
| ECON-4 | ✅ |  | `docs/backlog-archive.md` | (прототип) UI биржи: окно «Рынок» в рельсе — вкладки ресурсов, продажа/покупка с эскроу, листинг/от… |
| ECON-5 | ✅ |  | `docs/backlog-archive.md` | Экономика зданий (содержание + brownout): BuildingDef/BuildingLevel |
| SES-1 | ✅ | core proto | `docs/backlog-archive.md` | Коалиционный порог победы (GDD §3.3). |
| AVA-0 | ✅ | core proto | `docs/backlog-archive.md` | Играбельный командный бой (2v2 и т.п.) — первый шаг к |
| SES-2 | ✅ | core srv | `docs/backlog-archive.md` | Награды по итогам сессии (GDD §3.4). |
| SES-3 | ✅ | core data | `docs/backlog-archive.md` | Премиум-добыча (GDD §4.3). |
| EFX-1 | ✅ | core | `docs/backlog-archive.md` | Универсальный движок трейтов/эффектов. |
| CORP-0 | ✅ | srv | `docs/backlog-archive.md` | База корпораций (членство/роли RBAC + store + REST). |
| AVA-1 | ✅ | srv core | `docs/backlog-archive.md` | Командная дипломатия на серверном пути. |
| AVA-2 | ✅ | srv | `docs/backlog-archive.md` | Очки влияния корпорации. |
| AVA-3 | ✅ | srv | `docs/backlog-archive.md` | Флаги готовности к AvA. |
| AVA-4 | ✅ | srv | `docs/backlog-archive.md` | Вызов/принятие (S0–S2). |
| AVA-5 | ✅ | core data | `docs/backlog-archive.md` | Пул AvA-карт + eligibility. |
| AVA-6 | ✅ | srv | `docs/backlog-archive.md` | Сбор ростера + лок (S3). |
| AVA-7 | ✅ | srv | `docs/backlog-archive.md` | Оркестратор: сессия из ростера (S4). |
| AVA-8 | ✅ | srv | `docs/backlog-archive.md` | Мир→война→итог (S5–S7). |
| AVA-9 | ✅ | srv | `docs/backlog-archive.md` | Публичная лента корпораций. |
| CORP-SVC-1 | ✅ | srv | `docs/backlog-archive.md` | Независимый сервис корпораций. |
| ARS-0 | ✅ | docs | `docs/backlog-archive.md` | Развилки решены владельцем (2026-07-14): |
| ARS-1 | ✅ | data core | `docs/backlog-archive.md` | Схема предмета/чертежа. |
| ARS-2 | ✅ | srv | `docs/backlog-archive.md` | ArsenalStore |
| ARS-3 | ✅ | core srv | `docs/backlog-archive.md` | Снапшот в матч. |
| ARS-4 | ✅ | srv | `docs/backlog-archive.md` | Дроп по месту + сальваж. |
| ARS-5 | ✅ | proto srv | `docs/backlog-archive.md` | Витрина + фильтр Верфи. |
| ARS-6 | ✅ | srv | `docs/backlog-archive.md` | Корп-склад + аренда. |
| ARS-7 | ✅ | srv | `docs/backlog-archive.md` | Ролл помнит версию таблицы, которая его произвела. |
| ARS-8 | ✅ | core | `docs/backlog-archive.md` | Гейт владения спрашивает ТОЛЬКО ПРО КОРАБЛИ. |
| ARS-9 | ✅ | proto srv | `docs/backlog-archive.md` | Арсенал хаба переделан по макету. |
| LARS-0 | ✅ | docs | `docs/backlog-archive.md` | Решено владельцем (2026-07-14): |
| LARS-1 | ✅ | core srv | `docs/backlog-archive.md` | Живая авторизация постройки. |
| LARS-3 | ✅ | srv data | `docs/backlog-archive.md` | Баланс и гайки честности. |
| LARS-4 | ✅ | proto | `docs/backlog-archive.md` | Живая Верфь в матче. |
| META-1 | ✅ |  | `docs/backlog-archive.md` | Деревья прокачки + меню: prototype/src/meta.ts — 3 прямые ветки |
| HERO-0 | ✅ |  | `docs/backlog-archive.md` | Скелет: герой-позиция (GameState.heroes/tempLanes/topology), |
| HERO-1 | ✅ | data | `docs/backlog-archive.md` | Схемы + data/heroes.json (архетипы: commander/ravager/vanguard/warden, |
| HERO-2 | ✅ |  | `docs/backlog-archive.md` | корабль |
| HERO-3 | ✅ |  | `docs/backlog-archive.md` | своём |
| HERO-4 | ✅ |  | `docs/backlog-archive.md` | Обобщённый hero.ability {heroId, abilityId, target?}: генерические гейты из |
| HERO-5 | ✅ |  | `docs/backlog-archive.md` | Пассивки из данных → хуки. data/heroPassives.json + HeroPassiveDefSchema |
| HERO-6 | ✅ |  | `docs/backlog-archive.md` | Фитинги корабля: data/heroFittings.json (HeroFittingDef {statMods, |
| HERO-7 | ✅ |  | `docs/backlog-archive.md` | Дерево навыков: data/heroSkillTrees.json (HeroSkillNode {name, branch?, |
| HERO-8 | ✅ |  | `docs/backlog-archive.md` | на флоте / у союзника |
| HERO-9 | ✅ |  | `docs/backlog-archive.md` | Ростер: SlotAssignment.heroes?: string[] (buildFromMap) — пред-матч |
| HERO-FX1 | ✅ | core | `docs/backlog-archive.md` | Первый провайдер шва hero.effect.<type> — heroEffectsModule |
| HERO-FX2 | ✅ | core | `docs/backlog-archive.md` | Второй провайдер — hero.effect.aura (rally/bulwark): |
| HERO-FX3 | ✅ | core | `docs/backlog-archive.md` | Третий провайдер шва — hero.effect.reveal (scan): |
| HERO-10 | ✅ | core | `docs/backlog-archive.md` | Каждый герой ведёт СВОЙ флот |
| HERO-11 | ✅ | data | `docs/backlog-archive.md` | Разделение на трансгуманизм и псионику убрано ИЗ |
| HERO-12 | ✅ | proto | `docs/backlog-archive.md` | Обводка героя — по редкости. |
| HERO-AURA-R | ✅ | data | `docs/backlog-archive.md` | Радиус ауры: начать маленьким и растить навыком |
| HERO-PASS-R | ✅ | data | `docs/backlog-archive.md` | Пассивные ауры героя тоже опущены до 42 — |
| HERO-REQ-T | ✅ | proto | `docs/backlog-archive.md` | Имена узлов в списке требований переведены: |
| SHIP-1 | ✅ | proto | `docs/backlog-archive.md` | Модель: prototype/src/ships.ts — корпуса (SHIPHULLS: cruiser 3 · |
| SHIP-2 | ✅ | proto | `docs/backlog-archive.md` | →♻ UI «Верфь». Первая версия — pre-match вкладка в setup — была |
| CON-1 | ✅ | proto | `docs/backlog-archive.md` | Единый таб-конструктор «Верфь» |
| CON-2 | ✅ | proto | `docs/backlog-archive.md` | Эскадрильи |
| CON-4 | ✅ | proto | `docs/backlog-archive.md` | Герои |
| CON-5 | ✅ | proto | `docs/backlog-archive.md` | Мобильная адаптация «Верфи» |
| SHIP-3 | ✅ | core | `docs/backlog-archive.md` | Эффекты живые: util/loadout.ts (effectiveStats) читается боем |
| SHIP-4 | ✅ | core | `docs/backlog-archive.md` | Обобщён фиттинг-движок: один генерик инсталл-гейт |
| SHIP-6 | ✅ |  | `docs/backlog-archive.md` | Типизированные слоты: корпуса в data/units.json несут |
| NETP0-1 | ✅ | proto | `docs/backlog-archive.md` | (PR #128) Порог победы в сети: netserver не передаёт config в |
| NETP0-2 | ✅ | proto | `docs/backlog-archive.md` | (PR #128) Совет учёных для p2: DEFAULTSETUP помечает p2 как AI и |
| NETP0-3 | ✅ | cli proto | `docs/backlog-archive.md` | (PR #128) Доменные события по сети: сервер уже шлёт |
| NETP0-4 | ✅ | proto srv cli | `docs/backlog-archive.md` | Сетевой чат: relay по образцу ally-пингов — |
| NETP0-5 | ✅ | proto | `docs/backlog-archive.md` | Переговоры между людьми: consent-офферы в прототипной |
| NETP0-6 | ✅ | proto | `docs/backlog-archive.md` | (PR #128) EN-локализация свежих окон: steward («Хранитель») и |
| ONB-0 | ✅ | proto | `docs/backlog-archive.md` | Флаг первого запуска + воронка. |
| ONB-1 | ✅ | proto | `docs/backlog-archive.md` | Движок гайд-марок (spotlight). |
| ONB-2 | ✅ | proto | `docs/backlog-archive.md` | Гайдовый первый матч. |
| ONB-3 | ✅ | proto | `docs/backlog-archive.md` | Just-in-time интро механик. |
| ONB-4 | ✅ | proto | `docs/backlog-archive.md` | Help/кодекс-хаб («?» везде). |
| ONB-6 | ✅ | core proto | `docs/backlog-archive.md` | Combat-preview. |
| ONB-7 | ✅ | proto | `docs/backlog-archive.md` | Цели первой сессии. |
| ONB-8 | ✅ | proto | `docs/backlog-archive.md` | Онбординг в соц/мета-слой (корпорации/AvA) — ONB-3-механизмом, |
| ONB-9 | ✅ | proto | `docs/backlog-archive.md` | Состав мира — списком, у групп есть описание по удержанию |
| ONB-10 | ✅ | proto | `docs/backlog-archive.md` | Обучение показывало в пустоту: «постройте корабль» — а нажимать |
| ONB-11 | ✅ | proto | `docs/backlog-archive.md` | Обучение не объясняло, КАК смотреть на мир. |
| ST-3.1 | ✅ | core | `docs/backlog-archive.md` | Доля потерь по прогнозу + трипваер «враг близко». |
| ST-3.2 | ✅ | srv proto | `docs/backlog-archive.md` | Эвакуация под угрозой (поза defend). |
| THREAT-HUD | ✅ | proto | `docs/backlog-archive.md` | «Враг у ваших рубежей» живому игроку. |
| ST-3.4 | ✅ | srv proto | `docs/backlog-archive.md` | Анти-шаттл гистерезис. |
| ST-2.4 | ✅ | core srv cli | `docs/backlog-archive.md` | SITREP — журнал решений + утренний рапорт. |
| ST-3.3 | ✅ | core srv proto | `docs/backlog-archive.md` | Поза «Активная оборона». |
| ST-2.1 | ✅ | core srv proto | `docs/backlog-archive.md` | Guard-режим: точки удержания. |
| ST-4 | ✅ | proto | `docs/backlog-archive.md` | Окно «Хранителя» не закрывается по Back/Escape. |
| SES-2.1 | ✅ | srv proto | `docs/backlog-archive.md` | Автостарт сессий — мир живёт с создания. |
| SES-2.2 | ✅ | srv | `docs/backlog-archive.md` | ИИ-заместитель после 3 РЕАЛЬНЫХ дней отсутствия. |
| SES-2.3 | ✅ | srv | `docs/backlog-archive.md` | Окно входа 4 реальных дня. |
| SES-2.4 | ✅ | proto | `docs/backlog-archive.md` | Лента сессий в главном меню. |
| SES-2.5 | ✅ | srv proto | `docs/backlog-archive.md` | Регистрация/логин на игровом пути. |
| SES-2.6 | ✅ | srv ops | `docs/backlog-archive.md` | Плейтест-цикл ×24 — полный цикл живьём. |
| BRW-0 | ✅ | srv proto | `docs/backlog-archive.md` | Разные сессии — предпосылка ВСЕХ трёх фильтров. |
| BRW-1 | ✅ | srv | `docs/backlog-archive.md` | Режим в read-model. |
| BRW-2 | ✅ | proto | `docs/backlog-archive.md` | Чистый модуль фильтрации matchFilter.ts (без UI). |
| BRW-3 | ✅ | proto | `docs/backlog-archive.md` | Панель фильтров над списком «Доступные». |
| BRW-4 | ✅ | proto | `docs/backlog-archive.md` | Режим на карточке. |
| ENTRY-1 | ✅ | srv | `docs/backlog-archive.md` | join в боевом сервере теряет slot и faction — молча. |
| ENTRY-2 | ✅ | proto | `docs/backlog-archive.md` | Экран сетевого входа по образцу «Настройки схватки». |
| ENTRY-3 | ✅ | srv | `docs/backlog-archive.md` | Совет учёных доезжает до сетевого матча. |
| ENTRY-4 | ✅ | proto | `docs/backlog-archive.md` | Строка «Совет учёных» на экране сетевого входа. |
| ADDR-1 | ✅ | srv | `docs/backlog-archive.md` | Партия как сущность, а не комната из MATCHES=N. |
| ADDR-2 | ✅ | srv proto | `docs/backlog-archive.md` | Развести адрес партии и приглашение. |
| ADDR-3 | ✅ | proto srv | `docs/backlog-archive.md` | Путь вместо параметра. |
| ADDR-4 | ✅ | proto | `docs/backlog-archive.md` | «Мои партии» в хабе. |
| ADDR-5 | ✅ | proto | `docs/backlog-archive.md` | Чужой или неизвестный id сессии не должен давать пустой экран. |
| ADDR-6 | ✅ | srv proto | `docs/backlog-archive.md` | GET /matches/:id/seats отдаёт расклад партии кому угодно (IDOR, A01). |
| OPS-1 | ✅ | ops | `docs/backlog-archive.md` | update-dev.sh генерируется установщиком, поэтому не может обновить сам себя. |
| ADM-0 | ✅ | srv | `docs/backlog-archive.md` | Лобби целиком регистрируется с одного адреса. |
| ADM-1 | ✅ | srv core proto | `docs/backlog-archive.md` | Кик: названная власть над ЗАКРЕПЛЁННЫМ местом. |
| ADM-2 | ✅ | srv core | `docs/backlog-archive.md` | Кресло, сменившее владельца, несёт поколение. |
| ADM-3 | ✅ | core | `docs/backlog-archive.md` | Крыло эскадрильи: чистый состав и одна координата. |
| ADM-4 | ✅ | proto | `docs/backlog-archive.md` | Песочница: открыть все технологии одной кнопкой. |
| CONV-1 | ✅ | proto | `docs/backlog-archive.md` | Мгновенный ремонт и форс-марш: копии удаляются, ядро включается. |
| CONV-2 | ✅ | proto | `docs/backlog-archive.md` | Доковый ремонт (econScrews → fleetRepair). |
| CONV-3 | ✅ | proto | `docs/backlog-archive.md` | Гражданский налог. |
| CONV-4 | ✅ | proto | `docs/backlog-archive.md` | Столица (capital.designate). |
| CONV-5 | ✅ | core proto | `docs/backlog-archive.md` | Слоты совета учёных: прототип начинает грузить scientistModule. |
| CONV-6 | ✅ | proto | `docs/backlog-archive.md` | Хелперы крыла (src/shuttle.ts → state/shuttle.ts). |
| CONV-7 | ✅ | proto | `docs/backlog-archive.md` | Постоянные приказы. |
| CONV-8 | ✅ | proto | `docs/backlog-archive.md` | Операции с флотом (fleetLaunch → fleetOps). |
| CONV-10 | ✅ | core | `docs/backlog-archive.md` | Авто-сбора построенного нет в каноне — это пробел, а не дубль. |
| CONV-9 | ✅ | core proto | `docs/backlog-archive.md` | Рынок — единственный кирпич, где сводить придётся В ЯДРО. |
| CONV-11 | ✅ | proto data | `docs/backlog-archive.md` | Дрейф двух каталогов контента ничем не остановлен. |
| CONV-12 | ✅ | proto data | `docs/backlog-archive.md` | Свести контент к одному каталогу. |
| CORE-PARITY | ✅ | srv | `docs/backlog-archive.md` | Канон не грузил четыре модуля, которые прототип грузил — |
| CONV-13 | ✅ | docs | `docs/backlog-archive.md` | Статус кирпича врал, и проверить это было нечем. |
| CONV-14 | ✅ | docs | `docs/backlog-archive.md` | Та же гниль в роадмапах — и её оказалось вдвое больше, чем видел |
| CONV-15 | ✅ | data | `docs/backlog-archive.md` | Дефолт схемы молча менял правила: в шипнутом каталоге флот |
| CONV-16 | ✅ | proto | `docs/backlog-archive.md` | Три технологии прототипа не может открыть никто. |
| CONV-17 | ✅ | data | `docs/backlog-archive.md` | В каноническом каталоге лежала готовая проза вместо ключа — |
| CONV-18 | ✅ | docs | `docs/backlog-archive.md` | Эталон приёмки протух, и на него ссылались два кирпича. |
| CONV-19 | ✅ | docs | `docs/backlog-archive.md` | Индексация проверяла только ИСХОДЯЩИЕ ссылки: док мог лежать в |
| AI-BAL-1 | ✅ | proto | `docs/backlog-archive.md` | Бот исследует технологии + харнес их видит. |
| AI-BAL-2 | ✅ | proto | `docs/backlog-archive.md` | Бот строит оборону и держит миры. |
| AI-BAL-3 | ✅ | proto | `docs/backlog-archive.md` | Наземная армия и десант. |
| AI-BAL-4 | ✅ | proto | `docs/backlog-archive.md` | Эскадрильи, артиллерия, герой. |
| AI-BAL-6 | ✅ | proto | `docs/backlog-archive.md` | Сессия фиксированной длины вместо гонки к порогу очков |
| AI-BAL-5 | ✅ | proto | `docs/backlog-archive.md` | Разброс между сидами — прибор НЕ ДАВАЛ статистики. |
| AI-BAL-7 | ✅ | proto | `docs/backlog-archive.md` | Бот умеет проигрывать бой. |
| AI-BAL-8 | ✅ | proto core | `docs/backlog-archive.md` | Герой вошёл в измерение. |
| AI-BAL-9 | ✅ | proto | `docs/backlog-archive.md` | Рынок ожил в обе стороны. |
| AI-BAL-10 | ✅ | proto core | `docs/backlog-archive.md` | Отчёт смешивал три вида «мёртвого» — теперь называет каждый. |
| AI-BAL-11 | ✅ | proto | `docs/backlog-archive.md` | Отступление не удешевило размен — выигрыш кто-то съедает. |
| AI-BAL-12 | ✅ | proto | `docs/backlog-archive.md` | Две фракции из четырёх вне измерения. |
| CORE-DMG-1 | ✅ | core | `docs/backlog-archive.md` | Все каналы урона идут через хук combat.damage. |
| CORE-DMG-2 | ✅ | core | `docs/backlog-archive.md` | Пропустить хук combat.damage всё ещё МОЖНО — примитив урона |
| CORE-DMG-3 | ✅ | core | `docs/backlog-archive.md` | Ауры и пассивы героя не доходят до неближнего боя — асимметрия, |
| AI-BAL-13 | ✅ | proto | `docs/backlog-archive.md` | Бот не знает правила «один герой на флот» — и от этого стоит |
| AI-BAL-1.1 | ✅ | proto | `docs/backlog-archive.md` | Тест-боты отделены от игровых. |
| CORE-DMG-4 | ✅ | core | `docs/backlog-archive.md` | Пси-зона героя (лестница scan) работает только в свалке — |
| BAL-1 | ✅ | proto | `docs/backlog-archive.md` | Стартовые позиции больше не решают матч — карта-«колесо». |
| BAL-2 | ✅ | proto data | `docs/backlog-archive.md` | Фракции: перекос есть, но ВДВОЕ МЕНЬШЕ и в другую сторону. |
| BAL-5 | ✅ | proto core | `docs/backlog-archive.md` | Снежный ком: 71–75%, камбэк есть у каждого четвёртого. |
| BAL-11 | ✅ | proto data | `docs/backlog-archive.md` | Скорость флота — сильнейший пассив, а «сбалансированный» |
| BAL-8 | ✅ | proto data | `docs/backlog-archive.md` | Типы планет вернулись на карту — но только косметически. |
| BAL-9 | ✅ | proto | `docs/backlog-archive.md` | Карта была честной ценой того, что стала плоской. |
| BAL-12 | ✅ | proto | `docs/backlog-archive.md` | Прибор не достаёт до слоя hasscientist — ни один такой узел |
| BAL-13 | ✅ | proto data | `docs/backlog-archive.md` | Достроить ростер учёных: три ветки из пяти без |
| BAL-14 | ✅ | proto | `docs/backlog-archive.md` | Бот исследует псевдоузлы мета-прокачки — и получает даром то, |
| BAL-15 | ✅ | core | `docs/backlog-archive.md` | Бот не исследует НИЧЕГО: запрет грант-узлов поставлен в |
| BAL-7 | ✅ | proto data | `docs/backlog-archive.md` | У heavyinfantry нет ниши. |
| BAL-17 | ✅ | proto | `docs/backlog-archive.md` | Пираты — местная угроза, а не завоеватель карты. |
| BAL-18 | ✅ | core proto | `docs/backlog-archive.md` | Раны лечит госпиталь, ремонта за металл больше нет. |
| BAL-19 | ✅ | core proto | `docs/backlog-archive.md` | Лимит управления вместо налога на рост. |
| PC-UI | ✅ | proto | `docs/backlog-archive.md` | Десктоп-полировка правой панели (consolidation, ветка |
| PERF-2 | ✅ |  | `docs/backlog-archive.md` | Оптимизационный проход по shared-core (3-линзовый агент-ревью: горячие пути |
| PERF-1 | ✅ |  | `docs/backlog-archive.md` | Сведено и проверено |
| WIKI-1 | ✅ | docs | `docs/backlog-archive.md` | найти, в каком из 98 доков искать правило про X, можно только |
| WIKI-2 | ✅ | docs | `docs/backlog-archive.md` | bricks-index.md конфликтует почти в каждом параллельном PR — |
| SEC-0 | ✅ |  | `docs/backlog-archive.md` | Базовый DevSecOps-пайплайн: SAST (Semgrep) + SCA (pnpm audit + osv-scanner) |
| SEC-1 | ✅ |  | `docs/backlog-archive.md` | Триаж + baseline: находок — ноль (Gitleaks v8.18.4 локально + pnpm audit + |
| SEC-2 | ✅ |  | `docs/backlog-archive.md` | Кастомные Semgrep-правила под инварианты ядра: запрет Math.random/ |
| SEC-3 | ✅ |  | `docs/backlog-archive.md` | Безопасность самого пайплайна: пин образов сканеров по sha256, |
| SEC-4 | ✅ |  | `docs/backlog-archive.md` | (аудитом доков — GitHub Code Scanning половина уже была реализована, не |
| SEC-5 | ✅ |  | `docs/backlog-archive.md` | Container scanning: Dockerfile (multi-stage, пин distroless-базы) + |
| SEC-6 | ✅ |  | `docs/backlog-archive.md` | DAST: dast-zap-джоба в security.yml (не было закомментированной |
| SEC-7 | ✅ |  | `docs/backlog-archive.md` | (SEC-5 — замок снят) Supply-chain integrity (A08): подпись |
| SEC-10 | ✅ | sec | `docs/backlog-archive.md` | Еженедельный ре-скан: security.yml получил schedule: cron |
| SEC-11 | ✅ | sec | `docs/backlog-archive.md` | Сканирование сторонних образов прода: джоба trivy-deps. |
| SEC-12 | ✅ | sec | `docs/backlog-archive.md` | Хардненинг рантайма контейнеров + честная запись о том, что на |
| SEC-14 | ✅ | sec | `docs/backlog-archive.md` | Триаж 71 находки, накопившейся после посадки trivy-deps/SEC-11. |
| SEC-18 | ✅ | sec | `docs/backlog-archive.md` | Поимённый триаж десяти находок Trivy в бинаре caddy + починка |
| SEC-22 | ✅ | sec | `docs/backlog-archive.md` | две LOW в glibc закрыли очередь мержа всему репозиторию. |
| SEC-23 | ✅ | sec | `docs/backlog-archive.md` | красный trivy-image теперь объясняет себя в логе. |
| SEC-29 | ✅ | sec ops | `docs/backlog-archive.md` | пин postgres отстал на пересборку, и предупреждение об |
| SEC-30 | ✅ | sec | `docs/backlog-archive.md` | триаж caddy протух: набор вырос вдвое, в нём CRITICAL, а два |
| SEC-32 | ✅ | sec | `docs/backlog-archive.md` | разобран весь остаток находок: postgres 35, TruffleHog 10, и |
| SEC-33 | ✅ | srv sec | `docs/backlog-archive.md` | личный JSON игрока оседал в кэше браузера: cache-control |
| SEC-34 | ✅ | sec ops | `docs/backlog-archive.md` | за пинами в Dockerfile не следил никто, и пин рантайм-базы |
| SEC-35 | ✅ | sec ops | `docs/backlog-archive.md` | свой образ Caddy публикуется и подписывается, как серверный. |
| SEC-39 | ✅ | sec ops | `docs/backlog-archive.md` | исправленная libc6 в серверном образе без новых исключений. |
| SEC-40 | ✅ | sec ops | `docs/backlog-archive.md` | 43 🔴 сводного отчёта были протухшими базами, а не нашим |
| SEC-37 | ✅ | sec proto | `docs/backlog-archive.md` | браузерный сторож был мёртв с 2026-08-15 и молчал об |
| SEC-31 | ✅ | sec ops | `docs/backlog-archive.md` | собственная сборка Caddy: закрыты ВСЕ СЕМЬ достижимых CVE, |
| SEC-24 | ✅ | sec | `docs/backlog-archive.md` | неоценённая CVE в glibc снова закрыла очередь мержа. |
| SEC-27 | ✅ | sec ops | `docs/backlog-archive.md` | гейт trivy image фильтрует по ЧИНИМОСТИ, а не по |
| SEC-28 | ✅ | sec | `docs/backlog-archive.md` | вычищены подавления, ставшие после SEC-27 избыточными и |
| SEC-26 | ✅ | sec | `docs/backlog-archive.md` | пятый за две недели красный trivy-image на пустом месте, и |
| SEC-25 | ✅ | sec ops | `docs/backlog-archive.md` | бамп дайджеста базового образа + ревизия подавлений. |
| SEC-19 | ✅ | sec | `docs/backlog-archive.md` | Находки trivy-deps не доезжали до Code Scanning вообще. |
| SEC-20 | ✅ | sec | `docs/backlog-archive.md` | Триаж всего остатка находок: KICS 23, ZAP 4, TruffleHog 2. |
| SEC-21 | ✅ | srv sec | `docs/backlog-archive.md` | HTTP-периметр не уважал Origin-allowlist — теперь уважает. |
| SEC-15 | ✅ | sec | `docs/backlog-archive.md` | Второй SCA-движок: джоба dependency-check (OWASP Dependency-Check, |
| SEC-17 | ✅ | sec ops | `docs/backlog-archive.md` | [sec/ops] Прод-образ больше не везёт дев-тулчейн + гейт «образ вообще |
| SEC-13 | ✅ | sec ops | `docs/backlog-archive.md` | [sec/ops] Closed loop «просканировано → то же самое в проде»: воркфлоу |
| SEC-9 | ✅ |  | `docs/backlog-archive.md` | Ремедиация Code Scanning (dashboard-триаж 2026-07-24): CodeQL-варнинги |
| H4-REVERT | ✅ | core srv proto data | `docs/backlog-archive.md` | Снос системы дивизий, возврат к |
| GRND-1 | ✅ | proto | `docs/backlog-archive.md` | Десант — кнопка в ряду команд + меню «кого и сколько». |
| CHAIN-UX | ✅ | proto | `docs/backlog-archive.md` | Режим «Приказ» — цепочка тапами по карте с иконками и |
| SND-1 | ✅ | proto | `docs/backlog-archive.md` | Синтезированные звуки интерфейса. |
| SND-2 | ✅ | proto | `docs/backlog-archive.md` | Пинг гидролокатора: развёртка засекла цель. |
| HUD-DOCK | ✅ | proto | `docs/backlog-archive.md` | Низ экрана ведёт себя как одно целое. |
| BACK-1 | ✅ | proto | `docs/backlog-archive.md` | Реестр слоёв Back/Escape достроен — и закрыт как КЛАСС. |
| H4-TAIL | ✅ | proto | `docs/backlog-archive.md` | Уборка мёртвого кода за снесёнными фичами. |
| RANGE-UX | ✅ | proto core | `docs/backlog-archive.md` | Радиусы огня видно, и они РАВНЫ ядерным. |
| CAST-UX | ✅ | proto | `docs/backlog-archive.md` | Прицел каста: хаб уходит, дальность и область видны. |
| RECAP-FOG | ✅ | proto sec | `docs/backlog-archive.md` | Сводка перестала раскрывать чужую экономику. |
| HERO-CORRIDOR | ✅ | core data | `docs/backlog-archive.md` | Коридор стал ЛИЧНЫМ: дыра в общий граф закрыта. |
| HERO-CORRIDOR-2 | ✅ | core proto | `docs/backlog-archive.md` | Коридор стало ВИДНО, и посреди него больше |
| AIM-PAN | ✅ | proto | `docs/backlog-archive.md` | При вооружённом приказе камеру снова можно двигать. |
| MAPSHARE-1 | ✅ | core proto | `docs/backlog-archive.md` | Договор об обмене картами + высадка к своим. |
| PING-PANEL | ✅ | proto | `docs/backlog-archive.md` | Окно «Метки коалиции»: свои и союзные в одном списке. |
| UI-STD | ✅ | proto | `docs/backlog-archive.md` | Кнопки окна меток — стандартные; дерево технологий — |
| CMD-VIS | ✅ | core proto | `docs/backlog-archive.md` | Стоп в коридоре запрещён; «нет приказа — нет |
| FRIENDS-1 | ✅ | srv proto | `docs/backlog-archive.md` | Вкладка «Друзья» в хабе — с настоящим сервером. |
| FRIENDS-2 | ✅ | srv proto | `docs/backlog-archive.md` | Войти к другу, позвать друга, скрыть свои партии. |
| BUILD-1 | ✅ | proto | `docs/backlog-archive.md` | Окно построек мира + карточка здания с уровнями. |
| ABIL-RING | ✅ | proto | `docs/backlog-archive.md` | Радиусы способностей — фиолетовым пунктиром, и не только |
| SENSOR-1 | ✅ | data core proto | `docs/backlog-archive.md` | Сенсорный фрегат: носитель радара — и сам радар |
| TABS-GRID | ✅ | proto | `docs/backlog-archive.md` | Вкладки штаба героев и дерева технологий — сеткой, |
| CORP-HUB | ✅ | proto | `docs/backlog-archive.md` | Хаб корпорации по макету: вкладки сеткой, «Штаб», «Битвы», |
| UI-RES2 | ✅ | proto | `docs/backlog-archive.md` | Ресурс нигде не печатается словом — везде иконка и цвет. |
| TT-4 | ✅ | proto | `docs/backlog-archive.md` | Вкладка технологий в матче — список ярусами вместо сетки. |
| RANK-1 | ✅ | srv proto | `docs/backlog-archive.md` | Вкладка «Рейтинги» в хабе — с настоящим сервером. |
| RETASK | ✅ | core | `docs/backlog-archive.md` | Флоту в пути можно дать новый «Курс». |
| ORBIT-ORIGIN | ✅ | proto | `docs/backlog-archive.md` | Кольцо — картинка, отсчёт — от центра мира. |
| RULES-5 | ✅ | core proto | `docs/backlog-archive.md` | Туман карты спрашивается у ядра, а не выводится |
| RULES-4 | ✅ | core proto | `docs/backlog-archive.md` | Клиентские предикаты: решение — ядру, подача — |
| RULES-3 | ✅ | core srv proto | `docs/backlog-archive.md` | Драйверы постоянных приказов спрашивают |
| RULES-2 | ✅ | core data proto | `docs/backlog-archive.md` | Правила про контент стали данными. |
| RULES-2.1 | ✅ | core proto | `docs/backlog-archive.md` | Довести maxPerPlanet > 1 до рабочего состояния. |
| RULES-1 | ✅ | core proto | `docs/backlog-archive.md` | «Можно ли?» — один вопрос к одним правилам. |
| SEC-16 | ✅ | core srv | `docs/backlog-archive.md` | Два сторожа под авто-мердж: правила, которые до сих пор |
| SEC-41 | ✅ | sec ops | `docs/backlog-archive.md` | весь наш security-контур смотрит в репозиторий; на |
| SEC-42 | ✅ | sec ops | `docs/backlog-archive.md` | исправленная libssl3t64 в серверном образе: trivy image |
| NETA2-0a | ✅ | srv | `docs/backlog-archive.md` | Начисление XP на reject-but-advanced: observeEndIfNeeded не |
| NETA2-0b | ✅ | cli | `docs/backlog-archive.md` | Клиент ре-шлёт конверт и на EUNAVAILABLE (сервер откатывает |
| NETA2-0c | ✅ | proto | `docs/backlog-archive.md` | playerOrder в net-матче на реконнекте отклоняет приказ с |
| NETA2-0d | ✅ | srv | `docs/backlog-archive.md` | ping.clientTime требует Number.isFinite (как desync/perf). |
| NETA2-1 | ✅ | srv cli | `docs/backlog-archive.md` | Прозрачные причины отказа хендшейка |
| NETA2-2 | ✅ | proto | `docs/backlog-archive.md` | Бюджет реконнекта > окна reap'а сокета |
| NETA2-3 | ✅ | srv | `docs/backlog-archive.md` | netserver не дублирует запись квитанций |
| NETA2-4 | ✅ | srv cli | `docs/backlog-archive.md` | Единый источник wire-протокола — контракт объявлен ОДИН раз. |
| NETA2-5 | ✅ | proto cli | `docs/backlog-archive.md` | Прототип использует outbox транспорта на |
| NETA2-6 | ✅ | srv proto | `docs/backlog-archive.md` | Один оффлайн-шедулер |
| NETA2-7 | ✅ | srv | `docs/backlog-archive.md` | Один джойн-хендшейк |
| NETA2-8 | ✅ | srv | `docs/backlog-archive.md` | Единое apply-ядро |
| NETA2-9 | ✅ | srv cli | `docs/backlog-archive.md` | Полировка протокола |
| NETA2-10 | ✅ | srv | `docs/backlog-archive.md` | Восстановление seat-ticket под SEATLOCK |
| NETA2-mon | ✅ | srv | `docs/backlog-archive.md` | Сигналы сбоев наружу + durable-логи |
| REFP-1 | ✅ | proto | `docs/backlog-archive.md` | prototypeData.ts |
| REFP-2 | ✅ | proto | `docs/backlog-archive.md` | map.ts |
| REFP-3 | ✅ | proto | `docs/backlog-archive.md` | fleetStacks.ts |
| REFP-4 | ✅ | proto | `docs/backlog-archive.md` | tax.ts |
| REFP-5 | ✅ | proto | `docs/backlog-archive.md` | formations.ts |
| REFP-6 | ✅ | proto | `docs/backlog-archive.md` | botFavour.ts |
| REFP-7 | ✅ | proto | `docs/backlog-archive.md` | shuttle.ts |
| REFP-8 | ✅ | proto | `docs/backlog-archive.md` | chain.ts |
| REFP-9 | ✅ | proto | `docs/backlog-archive.md` | hunger.ts |
| REFP-10 | ✅ | proto | `docs/backlog-archive.md` | fleetLaunch.ts |
| REFP-11 | ✅ | proto | `docs/backlog-archive.md` | botDiplomacy.ts |
| REFP-12 | ✅ | proto | `docs/backlog-archive.md` | sessionMarket.ts |
| REFP-14 | ✅ | proto | `docs/backlog-archive.md` | capital.ts |
| REFP-15 | ✅ | proto | `docs/backlog-archive.md` | standingOrders.ts |
| REFP-16 | ✅ | proto | `docs/backlog-archive.md` | forcedMarch.ts |
| REFP-17 | ✅ | proto | `docs/backlog-archive.md` | instantRepair.ts |
| REFP-18 | ✅ | proto | `docs/backlog-archive.md` | econScrews.ts |
| REFP-19 | ✅ | proto | `docs/backlog-archive.md` | economy.ts |
| REFP-20 | ✅ | proto | `docs/backlog-archive.md` | matchSetup.ts |
| REFP-21 | ✅ | proto | `docs/backlog-archive.md` | protoKernel.ts |
| REFP-22 | ✅ | proto | `docs/backlog-archive.md` | actions.ts |
| REFP-23 | ✅ | proto | `docs/backlog-archive.md` | patrol.ts |
| REFP-24 | ✅ | proto | `docs/backlog-archive.md` | serverDrivers.ts |
| REFP-25 | ✅ | proto | `docs/backlog-archive.md` | stewardGuard.ts |
| REFP-26 | ✅ | proto | `docs/backlog-archive.md` | ai.ts |
| REFP-27 | ✅ | proto | `docs/backlog-archive.md` | canTraverse |
| REFP-28 | ✅ | proto | `docs/backlog-archive.md` | Финальная очистка |
| REFM-0 | ✅ | proto | `docs/backlog-archive.md` | Страховка: typecheck прототипа в гейте. |
| REFM-0.1 | ✅ | proto | `docs/backlog-archive.md` | ESLint для prototype/ |
| REFM-1 | ✅ | proto | `docs/backlog-archive.md` | Инвентаризация main.ts |
| REFM-2 | ✅ | proto | `docs/backlog-archive.md` | format.ts |
| REFM-3 | ✅ | proto | `docs/backlog-archive.md` | icons.ts |
| REFM-4 | ✅ | proto | `docs/backlog-archive.md` | dossiers.ts |
| REFM-5 | ✅ | proto | `docs/backlog-archive.md` | arsenalScreen.ts |
| REFM-6 | ✅ | proto | `docs/backlog-archive.md` | marketScreen.ts |
| REFM-7 | ✅ | proto | `docs/backlog-archive.md` | stewardScreen.ts |
| REFM-9 | ✅ | proto | `docs/backlog-archive.md` | techTree.ts |
| REFM-10 | ✅ | proto | `docs/backlog-archive.md` | profileScreen.ts |
| REFM-11 | ✅ | proto | `docs/backlog-archive.md` | corpScreen.ts |
| REFM-12 | ✅ | proto | `docs/backlog-archive.md` | chatWindow.ts |
| UI-RES | ✅ | proto | `docs/backlog-archive.md` | Единая семья иконок ресурсов + «сколько не хватает». |
| REFM-13 | ✅ | proto | `docs/backlog-archive.md` | «Верфь» |
| REFM-14 | ✅ | proto | `docs/backlog-archive.md` | «Штаб героев» |
| REFM-15 | ✅ | proto | `docs/backlog-archive.md` | Конверсации |
| REFM-16 | ✅ | proto | `docs/backlog-archive.md` | prefs.ts — клиентские настройки одним правилом. |
| REFM-17 | ✅ | proto | `docs/backlog-archive.md` | sideColors.ts — цвет стороны: одна палитра, два |
| REFM-18 | ✅ | proto | `docs/backlog-archive.md` | Выбор совета учёных |
| REFM-19 | ✅ | proto | `docs/backlog-archive.md` | Сброс пароля |
| REFM-20 | ✅ | proto | `docs/backlog-archive.md` | Экран итогов матча |
| REFM-21 | ✅ | proto | `docs/backlog-archive.md` | Графические настройки |
| REFM-22 | ✅ | proto | `docs/backlog-archive.md` | Оверлей настроек |
| REFM-23 | ✅ | proto | `docs/backlog-archive.md` | Самообновление APK |
| REFM-24 | ✅ | proto | `docs/backlog-archive.md` | Вьюпорт и звёздный фон |
| REFM-25 | ✅ | proto | `docs/backlog-archive.md` | Витрина меток провинций |
| REFM-26 | ✅ | proto | `docs/backlog-archive.md` | Соло-драйверы |
| REFM-27 | ✅ | proto | `docs/backlog-archive.md` | Конец матча и награда |
| REFM-28 | ✅ | proto | `docs/backlog-archive.md` | Окна краденой разведки |
| REFM-29 | ✅ | proto | `docs/backlog-archive.md` | Политика оповещений и радарная память |
| REFM-30 | ✅ | proto | `docs/backlog-archive.md` | Сравнение дипломатии снимков |
| REFM-31 | ✅ | proto | `docs/backlog-archive.md` | Ход стройки |
| REFM-32 | ✅ | proto | `docs/backlog-archive.md` | Клиентская очередь стройки |
| REFM-33 | ✅ | proto | `docs/backlog-archive.md` | Геометрия ввода |
| REFM-34 | ✅ | proto | `docs/backlog-archive.md` | Геометрия фигур карты |
| REFM-35 | ✅ | proto | `docs/backlog-archive.md` | Кирпичики боковой панели |
| REFM-36 | ✅ | proto | `docs/backlog-archive.md` | Конвейер стройки |
| REFM-37 | ✅ | proto | `docs/backlog-archive.md` | Сводка армии |
| REFM-38 | ✅ | proto | `docs/backlog-archive.md` | Сводка мира |
| REFM-39 | ✅ | proto | `docs/backlog-archive.md` | Выбор карточки панели |
| REFM-40 | ✅ | proto | `docs/backlog-archive.md` | Карточка флота: пулы и порог хромоты из одного места |
| REFM-41 | ✅ | proto | `docs/backlog-archive.md` | Вкладки карточки мира |
| REFM-42 | ✅ | proto | `docs/backlog-archive.md` | Плитка каталога и замок повторного заказа |
| REFM-43 | ✅ | proto | `docs/backlog-archive.md` | Память разведки |
| REFM-44 | ✅ | proto | `docs/backlog-archive.md` | Раскладка мест сетапа |
| REFM-45 | ✅ | proto | `docs/backlog-archive.md` | Мини-карта экрана сетапа |
| UI-BLD | ✅ | proto | `docs/backlog-archive.md` | Плитки зданий и ряд скорости на телефоне |
| UI-BLD2 | ✅ | proto | `docs/backlog-archive.md` | Построенные здания — снова списком в столбик |
| REFM-46 | ✅ | proto | `docs/backlog-archive.md` | Хранение сессии |
| REFM-47 | ✅ | proto | `docs/backlog-archive.md` | Правила учётных данных и разбор ответов auth |
| REFM-48 | ✅ | proto | `docs/backlog-archive.md` | Обмен сессии на место в матче |
| REFM-49 | ✅ | proto | `docs/backlog-archive.md` | Выбор дома при входе в матч |
| REFM-50 | ✅ | proto | `docs/backlog-archive.md` | Строка обозревателя матчей |
| REFM-51 | ✅ | proto | `docs/backlog-archive.md` | Отложенный вход в матч |
| REFM-52 | ✅ | proto | `docs/backlog-archive.md` | Форма регистрации и подсказка позывного |
| REFM-53 | ✅ | proto | `docs/backlog-archive.md` | Зеркало опыта командующего |
| REFM-54 | ✅ | proto | `docs/backlog-archive.md` | Припуск камеры под открытой панелью |
| REFM-55 | ✅ | proto | `docs/backlog-archive.md` | Разбор нажатия на карту |
| REFM-56 | ✅ | proto | `docs/backlog-archive.md` | Стартовый вид карты |
| REFM-57 | ✅ | proto | `docs/backlog-archive.md` | Сборка окна войны |
| REFM-58 | ✅ | proto | `docs/backlog-archive.md` | Очередь «штурм по прилёте» |
| REFM-59 | ✅ | proto | `docs/backlog-archive.md` | Порядок подтверждения войны и марш по лейну |
| REFM-60 | ✅ | proto | `docs/backlog-archive.md` | Решение о перепечке статического слоя |
| REFM-61 | ✅ | proto | `docs/backlog-archive.md` | Семена политической карты и её рамка |
| REFM-62 | ✅ | proto | `docs/backlog-archive.md` | Уровень видимости узла под туманом |
| REFM-63 | ✅ | proto | `docs/backlog-archive.md` | Источники радарного покрытия |
| REFM-64 | ✅ | proto | `docs/backlog-archive.md` | Приоритет тапа по карте |
| REFM-65 | ✅ | proto | `docs/backlog-archive.md` | Выбор под тапом и перебор стопки |
| REFM-66 | ✅ | proto | `docs/backlog-archive.md` | Точка плана: прицел и вид точки |
| REFM-67 | ✅ | proto | `docs/backlog-archive.md` | Время в пути с форс-маршем |
| REFM-68 | ✅ | proto | `docs/backlog-archive.md` | Способности героя-флагмана |
| REFM-69 | ✅ | proto | `docs/backlog-archive.md` | Якорь DOM над точкой карты |
| REFM-70 | ✅ | proto | `docs/backlog-archive.md` | Жизнь экранной вспышки |
| REFM-71 | ✅ | proto | `docs/backlog-archive.md` | Раскладка плана на карте |
| REFM-72 | ✅ | proto | `docs/backlog-archive.md` | Пульс метки и сонарные кольца |
| REFM-73 | ✅ | proto | `docs/backlog-archive.md` | Отбор и группировка планов (◎-бейджи) |
| REFM-74 | ✅ | proto | `docs/backlog-archive.md` | Политика брифинга возвращения |
| REFM-75 | ✅ | proto | `docs/backlog-archive.md` | Размещение подсказок и политика удержания |
| REFM-76 | ✅ | proto | `docs/backlog-archive.md` | Арифметика деления флота |
| REFM-77 | ✅ | proto | `docs/backlog-archive.md` | Живые числа панели — свести к одной формуле |
| REFM-78 | ✅ | proto | `docs/backlog-archive.md` | Доступность командных кнопок |
| REFM-79 | ✅ | proto | `docs/backlog-archive.md` | Состояние полоски режима «Приказ» |
| REFM-80 | ✅ | proto | `docs/backlog-archive.md` | Жизнь долгого нажатия |
| REFM-81 | ✅ | proto | `docs/backlog-archive.md` | Источники ⇅-меню десанта |
| REFM-82 | ✅ | proto | `docs/backlog-archive.md` | Досье под указателем |
| REFM-83 | ✅ | proto | `docs/backlog-archive.md` | Подъём камеры из-под нижнего листа |
| REFM-84 | ✅ | proto | `docs/backlog-archive.md` | Время жизни всплывающих меню командного ряда |
| REFM-85 | ✅ | proto | `docs/backlog-archive.md` | Быстрый заказ стройки правым кликом |
| REFM-86 | ✅ | proto | `docs/backlog-archive.md` | Видимость событий в журнале |
| REFM-87 | ✅ | proto | `docs/backlog-archive.md` | Часы кадра: когда мир идёт и на сколько |
| REFM-88 | ✅ | proto | `docs/backlog-archive.md` | Судьба вооружённого приказа при тапе |
| REFM-89 | ✅ | proto | `docs/backlog-archive.md` | Пометки о долгах владельца |
| REFM-90 | ✅ | proto | `docs/backlog-archive.md` | Условия кнопок ремонта |
| REFM-91 | ✅ | proto | `docs/backlog-archive.md` | Предложения панели мира: столица и точка удержания |
| REFM-92 | ✅ | proto | `docs/backlog-archive.md` | Предложение шпионажа на панели мира |
| REFM-93 | ✅ | proto | `docs/backlog-archive.md` | Семантический зум карты: что растворяется на схеме |
| REFM-94 | ✅ | proto | `docs/backlog-archive.md` | Геометрия орбитального кольца |
| REFM-95 | ✅ | proto | `docs/backlog-archive.md` | Пунктирный маршрут идущего флота |
| REFM-96 | ✅ | proto | `docs/backlog-archive.md` | Кто может стать радарной отметкой |
| REFM-97 | ✅ | proto | `docs/backlog-archive.md` | Очередь часовой погрузки десанта |
| REFM-98 | ✅ | proto | `docs/backlog-archive.md` | Постановка стоек: авто-штурм и дежурный вылет |
| REFM-99 | ✅ | proto | `docs/backlog-archive.md` | Чем меряется прогресс первых целей ONB-7 |
| REFM-100 | ✅ | proto | `docs/backlog-archive.md` | Когда приказ поднимает обучающую вставку ONB-3 |
| REFM-101 | ✅ | proto | `docs/backlog-archive.md` | Как сообщение попадает в журнал матча |
| REFM-102 | ✅ | proto | `docs/backlog-archive.md` | Что теряет силу, когда состояние сменилось |
| REFM-103 | ✅ | proto | `docs/backlog-archive.md` | Видимость ФЛОТА под туманом |
| REFM-104 | ✅ | proto | `docs/backlog-archive.md` | Когда песочница возвращает ресурсы за стройку |
| REFM-105 | ✅ | proto | `docs/backlog-archive.md` | Всплывающее уведомление над картой |
| REFM-106 | ✅ | proto | `docs/backlog-archive.md` | Какие миры обводятся при взведённом ШТУРМЕ |
| REFM-107 | ✅ | proto | `docs/backlog-archive.md` | Догоняющее слияние флотов |
| REFM-108 | ✅ | proto | `docs/backlog-archive.md` | Переход камеры к точке карты |
| REFM-109 | ✅ | proto | `docs/backlog-archive.md` | Дальномер выбранного мира |
| REFM-110 | ✅ | proto | `docs/backlog-archive.md` | Координатная сетка фона |
| REFM-111 | ✅ | proto | `docs/backlog-archive.md` | Расписание баллистического залпа |
| REFM-112 | ✅ | proto | `docs/backlog-archive.md` | Два тира зенитного огня |
| REFM-113 | ✅ | proto | `docs/backlog-archive.md` | Послесвечение радарной развёртки |
| REFM-114 | ✅ | proto | `docs/backlog-archive.md` | У каких узлов есть орбитальное кольцо |
| REFM-115 | ✅ | proto | `docs/backlog-archive.md` | Из чего складывается эмблема флота |
| REFM-116 | ✅ | proto | `docs/backlog-archive.md` | Читаемая вместимость трюмов флота. |
| REFM-117 | ✅ | proto | `docs/backlog-archive.md` | Подпись узла на карте |
| REFM-117.1 | ✅ | proto | `docs/backlog-archive.md` | Ветка «нет телеметрии» у подписи узла — МЁРТВЫЙ КОД. |
| REFM-118 | ✅ | proto | `docs/backlog-archive.md` | Отметка боя на карте |
| REFM-119 | ✅ | proto | `docs/backlog-archive.md` | Лучи радарной развёртки |
| REFM-120 | ✅ | proto | `docs/backlog-archive.md` | Сводная граница видимости |
| REFM-120.1 | ✅ | proto | `docs/backlog-archive.md` | Гейты «прозрачность > 0» и «толщина > 0» внутри тира — |
| REFM-121 | ✅ | proto | `docs/backlog-archive.md` | Голографический бейдж типа провинции |
| REFM-122 | ✅ | proto | `docs/backlog-archive.md` | Ряд значков построек под узлом |
| REFM-123 | ✅ | proto | `docs/backlog-archive.md` | Дальность артиллерии рисовалась ДВАЖДЫ |
| REFM-124 | ✅ | proto | `docs/backlog-archive.md` | Вспышка захвата строила клетку СВОЕЙ копией формул мозаики |
| REFM-125 | ✅ | proto | `docs/backlog-archive.md` | Прицельное превью ловило узел СВОЕЙ копией радиуса захвата |
| REFM-126 | ✅ | proto | `docs/backlog-archive.md` | Тап по мини-карте расстановки |
| REFM-126.1 | ✅ | proto | `docs/backlog-archive.md` | Окно выбора совета учёных перекрывает мини-карту |
| REFM-127 | ✅ | proto | `docs/backlog-archive.md` | Сеть путей большой карты рисовалась своим циклом |
| REFM-128 | ✅ | proto | `docs/backlog-archive.md` | Точка на трассе под пальцем считалась своей геометрией |
| REFM-129 | ✅ | proto | `docs/backlog-archive.md` | Модификаторы постера считались дважды, разными числами |
| REFM-130 | ✅ | proto | `docs/backlog-archive.md` | Форма дуги осадного залпа считалась в кадровом цикле |
| REFM-131 | ✅ | proto | `docs/backlog-archive.md` | У карты была СВОЯ КОПИЯ долгого нажатия |
| REFM-132 | ✅ | proto | `docs/backlog-archive.md` | Перевод «дальность карты → пиксели» существовал в ПЯТИ |
| REFM-133 | ✅ | proto | `docs/backlog-archive.md` | Поправки посадки применяла только ОДНА из двух коробок над |
| REFM-134 | ✅ | proto | `docs/backlog-archive.md` | Обратный перевод «страница → холст» жил двумя копиями в |
| REFM-135 | ✅ | proto | `docs/backlog-archive.md` | Панель и обработчики по-разному понимали, что такое |
| REFM-136 | ✅ | proto | `docs/backlog-archive.md` | Перевод игрового времени в часы стоял ЧЕТЫРЬМЯ выражениями |
| REFM-137 | ✅ | proto | `docs/backlog-archive.md` | «Дыхание» живых слоёв фазировалось четырьмя способами, и |
| REFM-138 | ✅ | proto | `docs/backlog-archive.md` | Право вкладки хаба ходить в сеть стояло ПЯТЬЮ байт-в-байт |
| REFM-139 | ✅ | proto | `docs/backlog-archive.md` | Разбор дипломатического клика стоял ДВАЖДЫ |
| REFM-140 | ✅ | proto | `docs/backlog-archive.md` | Развилка «пустить в матч или послать на вход» стояла тремя |
| REFM-141 | ✅ | proto | `docs/backlog-archive.md` | Связка приказов штурма была выписана дважды |
| REFM-142 | ✅ | proto | `docs/backlog-archive.md` | Адрес дозвона в матч собирался прямо в connect() |
| REFM-143 | ✅ | proto | `docs/backlog-archive.md` | Жизнь сетевого сокета разбиралась прямо в обработчиках |
| REFM-144 | ✅ | proto | `docs/backlog-archive.md` | Приветственный снимок разбирался внутри connect() |
| REFM-145 | ✅ | proto | `docs/backlog-archive.md` | Политика цикла переподключения стояла внутри |
| REFM-146 | ✅ | proto | `docs/backlog-archive.md` | Разбор входящего снимка стоял хвостом внутри onSnapshot |
| REFM-147 | ✅ | proto | `docs/backlog-archive.md` | Маршрут исходящего приказа стоял тремя ветвями внутри |
| REFM-148 | ✅ | proto | `docs/backlog-archive.md` | Разбор ретранслированной строки ленты стоял двумя копиями |
| REFM-149 | ✅ | proto | `docs/backlog-archive.md` | Развилка «куда показать отказ сервера» стояла лесенкой if-ов |
| REFM-150 | ✅ | proto | `docs/backlog-archive.md` | Адреса запросов к серверу матчей собирались строкой в четырёх |
| REFM-151 | ✅ | proto | `docs/backlog-archive.md` | «Что показать вместо списка матчей» стояло тремя вложенными |
| REFM-152 | ✅ | proto | `docs/backlog-archive.md` | Что значит выбор места и во что превращается «Играть» |
| REFM-153 | ✅ | proto | `docs/backlog-archive.md` | Когда переопрашивать список матчей и что писать в строку |
| REFM-154 | ✅ | proto | `docs/backlog-archive.md` | Как клиент узнаёт, чем на этом сервере является позывной |
| REFM-155 | ✅ | proto | `docs/backlog-archive.md` | Что окно выбора места показывает вместо списка домов |
| REFM-156 | ✅ | proto | `docs/backlog-archive.md` | Что клиент кладёт в запрос к /auth и какой ответ считает |
| REFM-157 | ✅ | proto | `docs/backlog-archive.md` | Чем кончается «в архив» / «вернуть» и что игрок при этом |
| REFM-158 | ✅ | proto | `docs/backlog-archive.md` | Режим огня артиллерии |
| REFM-159 | ✅ | proto | `docs/backlog-archive.md` | Жизнь и разметка окна «Разделить» |
| REFM-160 | ✅ | proto | `docs/backlog-archive.md` | выносы по карте REFM-1, один кирпич = одна секция = один |
| REFM-161 | ✅ | proto | `docs/backlog-archive.md` | Просьба выслать ссылку для сброса пароля |
| REFM-162 | ✅ | proto | `docs/backlog-archive.md` | Как из набранного игроком получается адрес сервера |
| REFM-163 | ✅ | proto | `docs/backlog-archive.md` | Что значит выделить флот и как выделение меняется по |
| REFM-164 | ✅ | proto | `docs/backlog-archive.md` | Какие флоты попадают под тап по карте и в каком порядке |
| REFM-165 | ✅ | proto | `docs/backlog-archive.md` | Что значит приказ «слить флоты» |
| REFM-166 | ✅ | proto | `docs/backlog-archive.md` | Что происходит с выделением, когда тап выбрал объект |
| REFM-167 | ✅ | proto | `docs/backlog-archive.md` | Что значит «штурмовать» для каждого флота группы |
| REFM-168 | ✅ | proto | `docs/backlog-archive.md` | Что написано в запросе «объявить войну?» и что на его |
| REFM-169 | ✅ | proto | `docs/backlog-archive.md` | «тревога „враг у ваших рубежей“: когда звенит и что говорит» |
| REFM-170 | ✅ | proto | `docs/backlog-archive.md` | «сколько шума даёт флот и как далеко слышит мир» |
| REFM-171 | ✅ | proto | `docs/backlog-archive.md` | «с каким запасом крыло встаёт на дежурство и что от него |
| REFM-172 | ✅ | proto | `docs/backlog-archive.md` | «когда очередь мира пускает следующий заказ и когда сборный |
| REFM-173 | ✅ | proto | `docs/backlog-archive.md` | «когда меню десанта открывается и чьи числа в него попадают» |
| REFM-174 | ✅ | proto | `docs/backlog-archive.md` | «что игрок узнаёт о дипломатии и куда это попадает» |
| REFM-175 | ✅ | proto | `docs/backlog-archive.md` | «что стройка сообщает игроку» (prototype/src/buildLog.ts + |
| REFM-176 | ✅ | proto | `docs/backlog-archive.md` | «что „Хранитель“ сообщает при постановке, снятии и возврате |
| REFM-177 | ✅ | proto | `docs/backlog-archive.md` | «шпионаж: кому адресовано событие и что оно говорит» |
| REFM-178 | ✅ | proto | `docs/backlog-archive.md` | «куда рисовать вспышку залпа и сколько вспышек держать» |
| REFM-179 | ✅ | proto | `docs/backlog-archive.md` | «что игрок узнаёт о бое» (prototype/src/battleLog.ts + |
| REFM-180 | ✅ | proto | `docs/backlog-archive.md` | «военный счёт и ведомость потерь» (prototype/src/warTally.ts |
| REFM-181 | ✅ | proto | `docs/backlog-archive.md` | «кому есть дело до флотских новостей» |
| REFM-182 | ✅ | proto | `docs/backlog-archive.md` | «кому адресована дипломатия в СОЛО» |
| REFM-183 | ✅ | proto | `docs/backlog-archive.md` | «подача списка первых целей и награда за него» |
| REFM-184 | ✅ | proto | `docs/backlog-archive.md` | «что игрок узнаёт о приобретениях: мир и открытие» |
| REFM-185 | ✅ | proto | `docs/backlog-archive.md` | «какие команды появляются в ряду, а какие просто гаснут» |
| REFM-186 | ✅ | proto | `docs/backlog-archive.md` | «какая кнопка ряда горит и почему» |
| REFM-187 | ✅ | proto | `docs/backlog-archive.md` | «кого можно взять целью взведённого приказа» |
| REFM-188 | ✅ | proto | `docs/backlog-archive.md` | «когда лист перестраивается и что при этом нельзя потерять» |
| REFM-189 | ✅ | proto | `docs/backlog-archive.md` | «кого зовут значки внимания и куда ложится цифра» |
| REFM-190 | ✅ | proto | `docs/backlog-archive.md` | «как число на фишке ресурса говорит правду» |
| REFM-191 | ✅ | proto | `docs/backlog-archive.md` | «живое положение игрока в верхней строке» |
| REFM-192 | ✅ | proto | `docs/backlog-archive.md` | «служебное наложение: FPS, задержка и десинк» |
| REFM-193 | ✅ | proto | `docs/backlog-archive.md` | «чем кадр даёт выйти из матча и начать заново» |
| REFM-194 | ✅ | proto | `docs/backlog-archive.md` | «как часто живёт открытое окно и почему сроки разные» |
| REFM-195 | ✅ | proto | `docs/backlog-archive.md` | «что гаснет от СОСЕДНЕЙ команды ряда» |
| REFM-196 | ✅ | proto | `docs/backlog-archive.md` | «превью взведённого „Хода“: куда идёт линия и что она обещает» |
| REFM-197 | ✅ | proto | `docs/backlog-archive.md` | «что карточка флота признаёт о его состоянии» |
| REFM-198 | ✅ | proto | `docs/backlog-archive.md` | «что ЗНАЧИТ нажатие „Назад“» |
| REFM-199 | ✅ | proto | `docs/backlog-archive.md` | «что означает ЕДУЩИЙ палец» |
| REFM-200 | ✅ | proto | `docs/backlog-archive.md` | «что карточка пришвартованного флота ПРЕДЛАГАЕТ сделать» |
| REFM-201 | ✅ | proto | `docs/backlog-archive.md` | «чей сейчас ход в переговорах» |
| REFM-202 | ✅ | proto | `docs/backlog-archive.md` | «как подписано место в списке» + починка того, что подпись |
| REFM-203 | ✅ | proto | `docs/backlog-archive.md` | missionPanel.ts |
| REFM-204 | ✅ | proto | `docs/backlog-archive.md` | smoke:net — сетевая партия в живом браузере |
| REFM-205 | ✅ | proto | `docs/backlog-archive.md` | Выход из партии — одна дверь. |
| REFM-206 | ✅ | proto | `docs/backlog-archive.md` | Перерисовка по имени. |
| REFM-207 | ✅ | proto | `docs/backlog-archive.md` | Владелец прицелов и поповеров |
| REFM-208 | ✅ | proto | `docs/backlog-archive.md` | Владелец выбора |
| REFM-209 | ✅ | proto | `docs/backlog-archive.md` | Профиль Sector Zero: хранение, облако, вкладка-хозяйка |
| REFM-210 | ✅ | proto | `docs/backlog-archive.md` | Забег: сохранение, восстановление, флаги |
| REFM-211 | ✅ | proto | `docs/backlog-archive.md` | Оболочка Sector Zero |
| REFM-212 | ✅ | proto | `docs/backlog-archive.md` | Экран настройки схватки |
| REFM-213 | ✅ | proto | `docs/backlog-archive.md` | Сохранение схватки |
| REFM-214 | ✅ | proto | `docs/backlog-archive.md` | Дипломатия и связь |
| REFM-215 | ✅ | proto | `docs/backlog-archive.md` | Сессия аккаунта |
| REFM-216 | ✅ | proto | `docs/backlog-archive.md` | Сетевой жизненный цикл |
| REFM-217 | ✅ | proto | `docs/backlog-archive.md` | Обзор партий и выбор места |
| REFM-218 | ✅ | proto | `docs/backlog-archive.md` | Страницы входа |
| REFM-221 | ✅ | proto | `docs/backlog-archive.md` | Обучение и справка |
| REFM-222 | ✅ | proto | `docs/backlog-archive.md` | Верхняя полоса |
| REFM-223 | ✅ | proto | `docs/backlog-archive.md` | Карточка мира |
| REFM-224 | ✅ | proto | `docs/backlog-archive.md` | Карточка флота |
| REFM-225 | ✅ | proto | `docs/backlog-archive.md` | Хозяин боковой панели |
| REFM-226 | ✅ | proto | `docs/backlog-archive.md` | Ряд команд: разметка и поповеры |
| REFM-227 | ✅ | proto | `docs/backlog-archive.md` | Ряд команд: нажатия и мобильные приказы |
| REFM-228 | ✅ | proto | `docs/backlog-archive.md` | Приказы группе |
| REFM-229 | ✅ | proto | `docs/backlog-archive.md` | Композер цепочек «Приказ» |
| REFM-230 | ✅ | proto | `docs/backlog-archive.md` | Реакция на события мира и лента |
| REFM-231 | ✅ | proto | `docs/backlog-archive.md` | Камера и туман |
| REFM-232 | ✅ | proto | `docs/backlog-archive.md` | Статический голографический слой |
| REFM-233 | ✅ | proto | `docs/backlog-archive.md` | Наложения |
| REFM-234 | ✅ | proto | `docs/backlog-archive.md` | Эффекты и метки |
| REFM-235 | ✅ | proto | `docs/backlog-archive.md` | render() по слоям |
| REFM-236 | ✅ | proto | `docs/backlog-archive.md` | Ввод на канвасе |
| REFM-237 | ✅ | proto | `docs/backlog-archive.md` | Палитра сторон и константы карты |
| REFM-238 | ✅ | proto | `docs/backlog-archive.md` | Геометрия флотов на карте |
| REFM-239 | ✅ | proto | `docs/backlog-archive.md` | Радар |
| REFM-240 | ✅ | proto | `docs/backlog-archive.md` | Конвейер приказа |
| REFM-241 | ✅ | proto | `docs/backlog-archive.md` | Экран загрузки карты |
| REFM-242 | ✅ | proto | `docs/backlog-archive.md` | Запросы к миру и очередь стройки |
| REFM-243 | ✅ | proto | `docs/backlog-archive.md` | Остатки Sector Zero |
| REFM-219 | ✅ | proto | `docs/backlog-archive.md` | Жизненный цикл матча |
| REFM-220 | ✅ | proto | `docs/backlog-archive.md` | Хаб и настройки |
| REFM-244 | ✅ | proto | `docs/backlog-archive.md` | Точка сборки |
| REFM-245 | ✅ | proto | `docs/backlog-archive.md` | Поток расчёта соло-мира |
| REFM-246 | ✅ | proto | `docs/backlog-archive.md` | Проводка окна боя |
| REFM-247 | ✅ | proto | `docs/backlog-archive.md` | Экран подключения |
| REFM-248 | ✅ | proto | `docs/backlog-archive.md` | Проводка настроек |
| REFM-249 | ✅ | proto | `docs/backlog-archive.md` | Окна забега: торговец, союзник, подсказка пиратов, комиксы |
| MIG-1 | ✅ | cli proto | `docs/backlog-archive.md` | Вход в сетевой матч переехал в /decisions. |
| MIG-2 | ✅ | cli srv | `docs/backlog-archive.md` | Клиент ПОТРЕБЛЯЕТ переехавшее: вход, обзор, место, отказы. |
| MIG-3 | ✅ | cli | `docs/backlog-archive.md` | HUD-модели наконец РИСУЮТСЯ, и интентов стало три. |
| MIG-4 | ✅ | cli proto | `docs/backlog-archive.md` | Цепочка «приказ выделенному флоту» переехала в /decisions. |
| MIG-5 | ✅ | cli proto | `docs/backlog-archive.md` | ВСЕ строители приказов переехали в /decisions — и клиент бросил свои копии. |
| MIG-6 | ✅ | cli proto | `docs/backlog-archive.md` | Словарь ЖЕСТОВ переехал в /decisions — третья, последняя недостающая половина. |
| MIG-7 | ✅ | cli | `docs/backlog-archive.md` | КНОПКИ: панель состава наконец отдаёт приказы, интентов стало семь. |
| MIG-8 | ✅ | cli core | `docs/backlog-archive.md` | ПАНЕЛЬ МИРА: тап по миру перестал уходить в пустоту, интентов девять. |
| MIG-9 | ✅ | cli | `docs/backlog-archive.md` | ДЕЛЕНИЕ и СЛИЯНИЕ флотов: интентов одиннадцать. |
| MIG-10 | ✅ | cli proto | `docs/backlog-archive.md` | Ворота стройки: зеркало заменено решением. |
| AUD-1 | ✅ | cli | `docs/backlog-archive.md` | клиент собирал 11 фрагментов из 18. |
| AUD-2 | ✅ | srv core | `docs/backlog-archive.md` | фог-роутинг событий не покрыт тестом. |
| AUD-11 | ✅ | core | `docs/backlog-archive.md` | effect.applied всегда называет адресата. |
| AUD-15 | ✅ | srv | `docs/backlog-archive.md` | сканер фог-контракта больше не слеп к комментариям. |
| AUD-3 | ✅ | data | `docs/backlog-archive.md` | 28 непереводимых имён игровых данных вычищены. |
| AUD-4 | ✅ | proto | `docs/backlog-archive.md` | гейт локализации увидел шипнутый контент. |
| AUD-14 | ✅ | proto | `docs/backlog-archive.md` | имена домов доезжают до игрока переводом. |
| AUD-12 | ✅ | proto | `docs/backlog-archive.md` | шапка досье героя больше не показывает игроку сам ключ. |
| AUD-13 | ✅ | core proto | `docs/backlog-archive.md` | hero.name — отображаемый текст, вшитый в |
| AUD-5 | ✅ | core | `docs/backlog-archive.md` | экспортирован runUntil(kernel, state, ctx, opts?). |
| AUD-6 | ✅ | core | `docs/backlog-archive.md` | actionPayloadSchemas и CLIENTACTIONTYPES публичны. |
| AUD-7 | ✅ | proto | `docs/backlog-archive.md` | SELFPLAYJSON отдаёт всё, что печатает человеку. |
| AUD-9 | ✅ | sec | `docs/backlog-archive.md` | merge-queue выбрасывал PR с CIFAILURE при зелёном коде. |
| AUD-10 | ✅ | sec | `docs/backlog-archive.md` | зелёный PR не вставал в очередь: у автомержа один шанс, и он |
| AUD-16 | ✅ | proto | `docs/backlog-archive.md` | Герой больше не гибнет молча. |
| AUD-17 | ✅ | proto | `docs/backlog-archive.md` | Корабельное ПВО стало видно. |
| AUD-18 | ✅ | core | `docs/backlog-archive.md` | Сняты наследные hero.move и planet.annihilate — второй |
| AUD-19 | ✅ | docs | `docs/backlog-archive.md` | Сводка решений ГДД (п. 8) описывала артиллерию, |
| AUD-20 | ✅ | srv proto | `docs/backlog-archive.md` | Адаптация Роя (AD-01) не подключена ни к одному живому |
| AUD-22 | ✅ | core proto | `docs/backlog-archive.md` | Пустые покупки в дереве навыков. |
| AUD-23 | ✅ | proto cli | `docs/backlog-archive.md` | Разрыв кадра выигрывал главу без боя. |
| AUD-24 | ✅ | proto cli | `docs/backlog-archive.md` | «Продолжить» на втором устройстве стирало |
| AUD-25 | ✅ | proto | `docs/backlog-archive.md` | Двойной тап на экране подготовки — два ролика. |
| AUD-26 | ✅ | cli | `docs/backlog-archive.md` | Лут забега выбирался прокруткой попыток. |
| AUD-27 | ✅ | core | `docs/backlog-archive.md` | Перезарядка шаттлов стоит, пока рядом идут бои. |
| AUD-28 | ✅ | core data | `docs/backlog-archive.md` | Карта молча теряет модули стартовых флотов. |
| AUD-29 | ✅ | proto cli | `docs/backlog-archive.md` | Две вкладки затирали прогресс друг друга. |
| AUD-30 | ✅ | cli | `docs/backlog-archive.md` | Служебные имена JavaScript в профиле. |
| AUD-31 | ✅ | cli | `docs/backlog-archive.md` | Откат версии стирал купленное. |
| AUD-32 | ✅ | cli proto | `docs/backlog-archive.md` | Номер главы вне диапазона. |
| AUD-33 | ✅ | proto | `docs/backlog-archive.md` | Меню и старт ждали SDK и сохранение вечно. |
| AUD-34 | ✅ | proto cli | `docs/backlog-archive.md` | Реклама и облако зависали на молчащем SDK. |
| FSPLIT-1 | ✅ | core act proto | `docs/backlog-archive.md` | Отбор при делении адресует СТЕК, а не тип корабля. |
| FSPLIT-2 | ✅ | core act proto | `docs/backlog-archive.md` | Десант делится вместе с кораблями, по трюму обеих половин. |
| FSPLIT-3 | ✅ | proto | `docs/backlog-archive.md` | «Делить» не молчит: герой остаётся, серая кнопка объясняет. |
| FSPLIT-4 | ✅ | core proto | `docs/backlog-archive.md` | Флот делится и в пути. |
| AIDIFF-1 | ✅ | proto | `docs/backlog-archive.md` | Строка места переключается «выкл → слабый → сильный». |
| RESIL-1 | ✅ | proto | `docs/backlog-archive.md` | Фоновые промисы браузерного клиента. |
| RESIL-2 | ✅ | proto | `docs/backlog-archive.md` | Цикл подсветки обучающего тура. |
| RESIL-3 | ✅ | srv | `docs/backlog-archive.md` | Именованный фатал процесса. |
| RESIL-4 | ✅ | srv | `docs/backlog-archive.md` | Соак проверяет, что мир не встал. |
| RESIL-5 | ✅ | srv proto | `docs/backlog-archive.md` | Генеральная репетиция: весь стек разом, и |
| RESIL-6 | ✅ | srv proto | `docs/backlog-archive.md` | Достоверность генералки: настоящая база, |
| ADDR-7 | ✅ | sec proto | `docs/backlog-archive.md` | Ссылка на партию не пускает по незнанию: |
| OPS-2 | ✅ | ops sec | `docs/backlog-archive.md` | Обновление доносит до машины новые ключи |
| REL-6 | ✅ | srv | `docs/backlog-archive.md` | Возврат на своё место мгновенный: перехват вместо |
| CMB-4 | ✅ | core | `docs/backlog-archive.md` | Первый раунд боя — на самой встрече, а не через |
| BLD-1 | ✅ | core proto | `docs/backlog-archive.md` | Очередь строительства: заказы встают в |
| UI-14 | ✅ | proto | `docs/backlog-archive.md` | Осмотр чужого флота должен быть находимым. |
| CMB-5 | ✅ | core | `docs/backlog-archive.md` | Вражда началась — стоящие рядом флоты сходятся |
| ATK-1 | ✅ | proto | `docs/backlog-archive.md` | Кнопка «Атака» и честный гейт кнопки ШТУРМ. |
| ATK-2 | ✅ | proto | `docs/backlog-archive.md` | «Атака» видна: цели в красных уголках, путь красным пунктиром. |
| SHIPART-1 | ✅ | proto cli | `docs/backlog-archive.md` | Реалистичные портреты в постройке и описаниях, |
| SHIPART-2 | ✅ | cli proto | `docs/backlog-archive.md` | Десантный корабль — в десантной семье |
| SHIPART-3 | ✅ | proto | `docs/backlog-archive.md` | Портреты Роя — в карточках кораблей |
| HEROART-1 | ✅ | proto cli | `docs/backlog-archive.md` | Портреты, досье и читаемый счёт флота |
| SHIPART-6 | ✅ | proto cli | `docs/backlog-archive.md` | Портрет и голограмма неподвижной мины |
| SHIPART-5 | ✅ | data proto cli | `docs/backlog-archive.md` | Наземные портреты и отдельный состав пиратов |
| SHIPART-4 | ✅ | proto cli | `docs/backlog-archive.md` | Отдельные корпуса четырёх юнитов Sector Zero |
| YARD-1 | ✅ | data proto srv | `docs/backlog-archive.md` | Корабли строит ВЕРФЬ, челноки — |
| YARD-2 | ✅ | data | `docs/backlog-archive.md` | У верфи два яруса: дешёвый строит, дорогой |
| CMB-7 | ✅ | core | `docs/backlog-archive.md` | Перемирие посреди боя не останавливало бой. |
| RLY-1 | ✅ | proto | `docs/backlog-archive.md` | Сбор построенного: соло и сеть играли по РАЗНЫМ |
| CARGO-1 | ✅ | core proto | `docs/backlog-archive.md` | Часовая погрузка десанта жила в |
| MRG-1 | ✅ | core proto | `docs/backlog-archive.md` | «Слиться по прибытии» — вторая половина |
| ART-0 | ✅ | core data proto | `docs/backlog-archive.md` | Артиллерия снята из игры целиком |
| ORB-1 | ✅ | core data proto | `docs/backlog-archive.md` | Орбитальный слой объявлен в |
| ORB-4 | ✅ | core data proto | `docs/backlog-archive.md` | в астероидном поле строилось всё, что угодно: |
| ORB-2 | ✅ | data proto | `docs/backlog-archive.md` | «Изучается технология, строится здание» не |
| ORB-3 | ✅ | proto | `docs/backlog-archive.md` | Звёздный форт выдавал орбитальное ПКО мимо |
| CMB-6 | ✅ | core | `docs/backlog-archive.md` | После ничьей третий враждебный флот получает свой |
| ORD-2 | ✅ | proto | `docs/backlog-archive.md` | Нацеленный ШТУРМ теперь переживает закрытую |
| FOG-10 | ✅ | proto core | `docs/backlog-archive.md` | Память разведки перестала жить только |
| FOG-9 | ✅ | core | `docs/backlog-archive.md` | Приостановленная стройка чужого мира была видна |
| TEST-4 | ✅ | srv | `docs/backlog-archive.md` | topXp падал на живой базе разработчика. |
| PHONE-STRATEGY | ✅ |  | `docs/backlog-archive.md` | Технологии, постройки, производство, рынок и дипломатия |
| MAP-PERF | ✅ |  | `docs/backlog-archive.md` | Ускорение движения раскрытой голографической карты и подготовка |
| BOOT-1 | ✅ | proto | `docs/backlog-archive.md` | Первый кадр сразу в новом виде — без вспышки старого |
| BOOT-1.1 | ✅ | proto | `docs/backlog-archive.md` | Роботы снова видят игру под покровом BOOT-1. |
| PERK-0.1 | ✅ | docs | `docs/backlog-archive.md` | Резолюция владельца: два класса бонусов + третья группа |
| PERK-1.1 | ✅ | core | `docs/backlog-archive.md` | Три группы вместо одной цепочки. |
| PERK-1.2 | ✅ | core | `docs/backlog-archive.md` | Массовые перки переехали в параллельную корзину — |
| PERK-2.1 | ✅ | core | `docs/backlog-archive.md` | Снижение урона: один пул, одна форма, один кап. |
| PERK-3.1 | ✅ | core data | `docs/backlog-archive.md` | Последовательный множитель выдаётся за |
| PERK-3.3 | ✅ | core cli proto | `docs/backlog-archive.md` | Надбавка ветерана стала видимой: |
| PERK-3.2 | ✅ | core | `docs/backlog-archive.md` | Случайный промоушен: редкая партия выходит |
| OBJP-1 | ✅ | proto | `docs/backlog-archive.md` | Значок боя наконец открывает окно, а окно даёт |
| OBJP-2 | ✅ | proto | `docs/backlog-archive.md` | Подробности объекта встают РЯДОМ с карточкой, а не |
| OBJP-3 | ✅ | proto | `docs/backlog-archive.md` | Каталог юнитов уехал в окно производства — туда же, |
| CMD-VIS-2 | ✅ | proto | `docs/backlog-archive.md` | Кнопка штурма появляется только когда есть кем |
| CMD-VIS-3 | ✅ | proto | `docs/backlog-archive.md` | «Слить» и «Десант» появляются, только когда есть |
| CMD-VIS-4 | ✅ | core proto | `docs/backlog-archive.md` | Штурм и бомбардировка в ряду приказов, отмена |
| EVT-1 | ✅ | core data proto | `docs/backlog-archive.md` | Тёмные события наконец видны игроку, |
| EVT-2 | ✅ | core data proto | `docs/backlog-archive.md` | Трофеи за бой: победитель |
| EVT-3 | ✅ | core data | `docs/backlog-archive.md` | Пассивка героя «мародёр»: лестница из пяти |
| RETR-1 | ✅ | core | `docs/backlog-archive.md` | Отступление получило ТОЧКУ: уводит, а не только |
| RETR-2 | ✅ | core srv proto | `docs/backlog-archive.md` | Авто-отступление: порог по остатку |
| RETR-3 | ✅ | proto | `docs/backlog-archive.md` | Авто-отход в интерфейсе, проверенный браузером. |
| TXT-0.1 | ✅ | docs | `docs/backlog-archive.md` | Канон формулировок: записать правило и эталон, пока чистка не |
| TXT-3 | ✅ | proto | `docs/backlog-archive.md` | Тавтологии и дубли в досье — чистая вырезка, самый дешёвый |
| TXT-6 | ✅ | proto | `docs/backlog-archive.md` | Кодекс: 7 статей, средн. 187 симв. — тренерский хвост в |
| TXT-1 | ✅ | proto | `docs/backlog-archive.md` | Досье зданий: 14 ключей, 2505 → 1064 симв., проза вместо |
| TXT-2 | ✅ | proto | `docs/backlog-archive.md` | Досье юнитов: самый раздутый домен локали. |
| TXT-4 | ✅ | proto | `docs/backlog-archive.md` | Герои: описание способности не называло величину. |
| TXT-5 | ✅ | proto | `docs/backlog-archive.md` | Онбординг: 36 ключей, 5019 симв. — учит законно, но |
| TXT-7 | ✅ | proto docs | `docs/backlog-archive.md` | Сторож в гейте: чтобы вода не вернулась. |
| UX-KEYS-1 | ✅ | proto | `docs/backlog-archive.md` | Раздел «Управление» в настройках: какие клавиши и жесты есть. |
| UX-SET-1 | ✅ | proto | `docs/backlog-archive.md` | Окно настроек — вкладками: Звук · Графика · Карта · Управление. |
| ROS-SUP-1 | ✅ | proto data | `docs/backlog-archive.md` | Корабли поддержки — своей вкладкой. |
| SIEGE-1 | ✅ | data proto | `docs/backlog-archive.md` | Юнита siege в игре нет, урон по постройкам — модулем. |
| BRWH-1 | ✅ | proto docs | `docs/backlog-archive.md` | Три рабочих харнеса получили команды, каталог |
| BRWH-2 | ✅ | proto | `docs/backlog-archive.md` | Четыре сгнивших харнеса починены — и два из них ловили |
| BRWH-3 | ✅ | proto docs | `docs/backlog-archive.md` | Общая база харнесов и снимок экрана одной |
| BRWH-4 | ✅ | proto | `docs/backlog-archive.md` | Штурм через «Ещё» снова под браузерной проверкой. |
| AUDM-1 | ✅ | proto | `docs/backlog-archive.md` | «Отступить» уводит в выбранную точку. |
| AUDM-2 | ✅ | data | `docs/backlog-archive.md` | Разведдрон больше не тормозит флот. |
| AUDM-6 | ✅ | core data proto | `docs/backlog-archive.md` | Ветерана видно, и он не растворяется. |
| AUDM-4 | ✅ | proto | `docs/backlog-archive.md` | Погрузка десанта отменяется молча. |
| AUDM-6 | ✅ | core proto | `docs/backlog-archive.md` | Приказ флоту с погрузкой и граница в тумане |
| TRN-1 | ✅ | data proto | `docs/backlog-archive.md` | Каркас полигона: карта, режим, кнопка, задачи. |
| TRN-2 | ✅ | proto data | `docs/backlog-archive.md` | Этапы §14.4 с подсказками «что, зачем, где». |
| TRN-7 | ✅ | proto | `docs/backlog-archive.md` | Пошаговый полигон по действующему интерфейсу. |
| TRN-3 | ✅ | proto data core | `docs/backlog-archive.md` | Учебные соединения и объявленная контратака (§14.2, §14.9). |
| ONB-12 | ✅ | proto | `docs/backlog-archive.md` | Пошаговый первый матч: шахта, исследование, постройка |
| APK-SITE-1 | ✅ |  | `docs/backlog-archive.md` | Один HTTPS source на VPS для sideload update и desktop |
| MSVC-0 | ✅ | srv | `docs/backlog-archive.md` | Фундамент межсервисных вызовов. |
| OBS-0.1 | ✅ |  | `docs/backlog-archive.md` | [Контракт v1](observability-contract-v1.md): матрица |
| OBS-2.4 | ✅ | srv proto ops | `docs/backlog-archive.md` | активность аккаунтов и время онлайн |
| UIX-1.1 | ✅ | proto | `docs/backlog-archive.md` | Сторож размеров в браузере. |
| UIX-1.2 | ✅ | proto cli | `docs/backlog-archive.md` | Шкала текста 12 · 14 · 16 · 20 px. |
| UIX-1.3 | ✅ | proto | `docs/backlog-archive.md` | Цели нажатия 44 × 44 px на телефоне. |
| UIX-1.4 | ✅ | proto | `docs/backlog-archive.md` | Цели 44 px — и на экранах вне сторожа. |
| UIX-2.1 | ✅ | proto | `docs/backlog-archive.md` | ПК: голографический интерфейс растёт с окном. |
| UIX-2.2 | ✅ | proto | `docs/backlog-archive.md` | «Размер интерфейса» 80–150 % в настройках ПК. |
| UIX-3.1 | ✅ | proto | `docs/backlog-archive.md` | Телефон: нижняя панель из пяти пунктов. |
| UIX-3.2 | ✅ | proto | `docs/backlog-archive.md` | Скорость — одна кнопка. |
| UIX-3.3 | ✅ | proto | `docs/backlog-archive.md` | Своя нижняя панель телефона. |
| UIX-4.1 | ✅ | proto | `docs/backlog-archive.md` | Доход в час на телефоне и отклик «+N». |
| UIX-4.2 | ✅ | proto | `docs/backlog-archive.md` | «События»: сверху то, что ждёт решения. |
| UIX-4.3 | ✅ | srv | `docs/backlog-archive.md` | Push только о своём и срочном. |
| UIX-4.4 | ✅ | proto srv | `docs/backlog-archive.md` | Подписка на push в клиенте. |
| UIX-4.5 | ✅ | proto | `docs/backlog-archive.md` | Без падающих цифр у ресурсов. |
| UIX-5.1 | ✅ | proto data | `docs/backlog-archive.md` | Ключ вместо слова в верфи. |
| UIX-5.2 | ✅ | proto | `docs/backlog-archive.md` | Провинция по имени и одна запись скорости. |
| UIX-5.3 | ✅ | proto | `docs/backlog-archive.md` | Английский в русской версии и грамматика. |
| UIX-5.4 | ✅ | proto | `docs/backlog-archive.md` | Словарь терминов. |
| UIX-6.1 | ✅ | proto | `docs/backlog-archive.md` | Прогноз космического боя в прицеле «Атака». |
| UIX-6.2 | ✅ | proto | `docs/backlog-archive.md` | Прогноз в окне боя. |
| UIX-6.3 | ✅ | core proto | `docs/backlog-archive.md` | Прогноз боя трёх сторон и больше. |
| ATK-3 | ✅ | core proto | `docs/backlog-archive.md` | «Атака» у того же мира заводит бой мимо втягивания. |
| UIX-7.1 | ✅ | proto | `docs/backlog-archive.md` | Касание по своему миру с флотом — одна карточка. |
| UIX-7.2 | ✅ | proto | `docs/backlog-archive.md` | Прицел «Курс» показывает досягаемые миры. |
| UIX-7.3 | ✅ | proto | `docs/backlog-archive.md` | Производство на телефоне — в два экрана, а не в 3,8. |
| UIX-8.1 | ✅ | proto | `docs/backlog-archive.md` | Обучение: одна мысль на шаг. |
| UIX-9.1 | ✅ | proto | `docs/backlog-archive.md` | ПК: горячие клавиши. |
| UIX-9.2 | ✅ | proto | `docs/backlog-archive.md` | ПК: правый клик по миру — «Курс сюда». |
| UIX-9.3 | ✅ | proto | `docs/backlog-archive.md` | ПК: «Сводка армии» обрезана справа. |
| UIX-9.4 | ✅ | proto | `docs/backlog-archive.md` | ПК: подписи значков и термины. |
| UIX-10.1 | ✅ | proto | `docs/backlog-archive.md` | Хаб: одна главная дверь. |
| UIX-10.2 | ✅ | proto | `docs/backlog-archive.md` | Хаб: кошелёк и дверь в аукцион. |
| UIX-11.1 | ✅ | proto | `docs/backlog-archive.md` | Три стиля кнопок и без КАПС-лейблов. |
| UIX-11.2 | ✅ | proto | `docs/backlog-archive.md` | Три стиля кнопок — на остальные экраны. |
| UIX-12.1 | ✅ | proto | `docs/backlog-archive.md` | Свой и чужой не только цветом. |
| UIX-13.1 | ✅ | proto | `docs/backlog-archive.md` | Верфь: свернуть неподходящие модули и дать группе свою строку. |
| UIX-13.3 | ✅ | proto cli | `docs/backlog-archive.md` | Верфь: редкость и уровень прокачки модулей. |
| UIX-14.1 | ✅ | proto | `docs/backlog-archive.md` | Окно мира без дублей: шапка фактов и одно число на вкладку. |
| UIX-14.2 | ✅ | proto | `docs/backlog-archive.md` | Окно выбора на ПК — по содержимому. |
| UIX-15.1 | ✅ | proto | `docs/backlog-archive.md` | Настройка схватки и выбор места — в палитре хаба. |
| UIX-15.2 | ✅ | proto | `docs/backlog-archive.md` | Совет учёных — в палитре хаба. |
| UIX-15.3 | ✅ | proto | `docs/backlog-archive.md` | Профиль командира — вкладками и в палитре хаба. |
| UIX-15.4 | ✅ | proto | `docs/backlog-archive.md` | Sector Zero — в палитре хаба. |
| UIX-16.1 | ✅ | proto | `docs/backlog-archive.md` | Стартовое меню — одним экраном. |
| UIX-17.1 | ✅ | proto | `docs/backlog-archive.md` | Страница «Матчи» — без полей адреса и позывного. |
| UIX-10.3 | ✅ | proto | `docs/backlog-archive.md` | Хаб: шапка только на «Домой», отступы плотнее. |
| UIX-10.4 | ✅ | proto | `docs/backlog-archive.md` | Карточка партии без повторов, поля 4 px, целый ромбик. |
| UIX-10.5 | ✅ | proto | `docs/backlog-archive.md` | Лист выбора на телефоне: «Сведения» значком, приказы |
| UIX-10.6 | ✅ | proto | `docs/backlog-archive.md` | Карточки мира и флота без повторов и подсказок-прозы. |
| UIX-10.7 | ✅ | proto | `docs/backlog-archive.md` | Окно науки без повторов. |
| UIX-10.8 | ✅ | proto | `docs/backlog-archive.md` | Окно производства без подсказок-прозы. |
| UIX-10.9 | ✅ | proto | `docs/backlog-archive.md` | Журнал «Событий» без повторов дня. |
| UIX-10.10 | ✅ | proto | `docs/backlog-archive.md` | Карточка провинции: хозяин кнопкой, «Построить» рядом |
| UIX-10.11 | ✅ | proto | `docs/backlog-archive.md` | Приказы шпионов в меню «Шпионаж». |
| UIX-10.12 | ✅ | proto | `docs/backlog-archive.md` | Окно «i» мира — только сведения. |
| UIX-10.13 | ✅ | proto | `docs/backlog-archive.md` | Эскадра на стоянке — с карты. |
| UIX-10.14 | ✅ | proto | `docs/backlog-archive.md` | Приказы эскадре — только в её карточке. |
| UIX-10.15 | ✅ | proto | `docs/backlog-archive.md` | Список «◇ Авиация». |
| UIX-10.16 | ✅ | proto | `docs/backlog-archive.md` | Приказы эскадры — плитками, как у флота. |
| UIX-10.17 | ✅ | proto | `docs/backlog-archive.md` | Доводка управления эскадрой по тесту со стороны игрока. |
| CORP-1 | ✅ | srv | `docs/backlog-archive.md` | Лента новостей на сервере: события корпораций и объявления. |
| CORP-2 | ✅ | proto | `docs/backlog-archive.md` | Лента на «Домой» вместо «Сводки». |
| CORP-3 | ✅ | proto | `docs/backlog-archive.md` | Вкладка «Корпорация» в хабе вместо «Альянсов». |
| CORP-4 | ✅ | srv | `docs/backlog-archive.md` | Битва корпораций загружается и считает победу по сторонам. |
| CORP-5 | ✅ | srv proto | `docs/backlog-archive.md` | Битвы корпораций на хосте игроков. |
| CORP-6 | ✅ | data srv proto | `docs/backlog-archive.md` | Уровни корпорации 4 и 5. |
| CORP-7 | ✅ | data srv | `docs/backlog-archive.md` | Форматы битв от 2 на 2 до 10 на 10. |
| CORP-8 | ✅ | core data srv proto | `docs/backlog-archive.md` | Карта под формат. |
| CORP-9 | ✅ | srv | `docs/backlog-archive.md` | Данные вкладки «Битвы». |
| CORP-10 | ✅ | proto | `docs/backlog-archive.md` | «Битвы» в пять вкладок. |
| CORP-11 | ✅ | data srv proto | `docs/backlog-archive.md` | Склад, зал славы и монумент. |
| CORP-12 | ✅ | srv proto | `docs/backlog-archive.md` | Медали игроков в ленте. |
| CORP-13 | ✅ | proto | `docs/backlog-archive.md` | Картинки базы. |
| CORP-14 | ✅ | data srv proto | `docs/backlog-archive.md` | Стили базы в магазине. |
| CORP-15 | ✅ | data srv proto | `docs/backlog-archive.md` | Фоны базы в магазине. |
| CORP-16 | ✅ | data srv proto | `docs/backlog-archive.md` | Материалы для зданий корпораций. |
| CORP-17 | ✅ | proto | `docs/backlog-archive.md` | Сцена базы в хабе. |
| CORP-18 | ✅ | srv proto | `docs/backlog-archive.md` | Отзыв вызова и маркер битвы. |
| CORP-19 | ✅ | srv data proto | `docs/backlog-archive.md` | Экономика влияния в битвах. |
| SPY-6 | ✅ | core proto | `docs/backlog-archive.md` | Сеть из 3 агентов. |
| SPY-7 | ✅ | core data proto | `docs/backlog-archive.md` | Бюро контрразведки |
| SPY-8 | ✅ | core srv proto | `docs/backlog-archive.md` | Цель — планета, операция 12 ч, разведка |
| SPY-9 | ✅ | core srv proto | `docs/backlog-archive.md` | Саботаж и кража ресурсов. |
| SPY-10 | ✅ | core proto | `docs/backlog-archive.md` | Кража исследований. |
| SPY-11 | ✅ | core srv proto | `docs/backlog-archive.md` | Контрразведчик и война. |
| SPY-12 | ✅ | core proto | `docs/backlog-archive.md` | Разная цена операций. |
| SPY-13 | ✅ | core srv proto | `docs/backlog-archive.md` | Разведка, которая копится. |
| SPY-14 | ✅ | core proto | `docs/backlog-archive.md` | Саботаж очереди. |
| SPY-15 | ✅ | core proto | `docs/backlog-archive.md` | Подрыв экономики. |
| SPY-16 | ✅ | srv proto | `docs/backlog-archive.md` | Провал шпиона — новость для всех. |
| SPY-17 | ✅ | core proto | `docs/backlog-archive.md` | До 3 агентов на одном мире. |
| SPY-18 | ✅ | core data | `docs/backlog-archive.md` | Перевербовка. |
| SPY-19 | ✅ | proto | `docs/backlog-archive.md` | Шанс на кнопке операции. |
| SPY-20 | ✅ | proto | `docs/backlog-archive.md` | Архив докладов. |
| SPY-21 | ✅ | core | `docs/backlog-archive.md` | Кража по развитости мира. |
| SPY-22 | ✅ | core proto | `docs/backlog-archive.md` | Раскрытие без войны. |
| SPY-23 | ✅ | core | `docs/backlog-archive.md` | Шпион добирается до мира. |
| PROG-2 | ✅ | proto data | `docs/backlog-archive.md` | Убрать три силовые ветки командующего. |
| SLIM-1 | ✅ | proto srv core | `docs/backlog-archive.md` | Сторож размеров. |
| SLIM-2 | ✅ | proto | `docs/backlog-archive.md` | CSS из build.mjs в файлы. |
| SLIM-3 | ✅ | proto | `docs/backlog-archive.md` | Мозг ботов по фазам. |
| SLIM-4 | ✅ | core srv proto | `docs/backlog-archive.md` | Один список модулей ядра. |
| SLIM-5 | ✅ | srv | `docs/backlog-archive.md` | Хранилища сервера по доменам. |
| SLIM-6 | ✅ | proto core | `docs/backlog-archive.md` | Длинные функции — по месту. |
| SLIM-7 | ✅ | proto core docs | `docs/backlog-archive.md` | Мелкая уборка. |
| BLD-2.1 | ✅ | core | `docs/backlog-archive.md` | Полоса юнита — его производственная постройка. |
| BLD-2.2 | ✅ | proto | `docs/backlog-archive.md` | Конвейер на каждую полосу. |
| AC-0.1 | ✅ | srv data | `docs/accounts-roadmap.md` | Сущность Account + связь с Player |
| AC-0.2 | ⏳ | srv | `docs/accounts-roadmap.md` | Сессии и refresh |
| AC-0.3 | ⏳ | srv data | `docs/accounts-roadmap.md` | Уровень/опыт аккаунта |
| AC-1.1 | ⏳ | srv sec | `docs/accounts-roadmap.md` | OAuth/OIDC-вход |
| AC-1.2 | ⏳ | srv sec | `docs/accounts-roadmap.md` | Email magic-link (без пароля) |
| AC-1.3 | ✅ | srv sec | `docs/accounts-roadmap.md` | JWT для WS-рукопожатия |
| AC-2.1 | 🔒 | srv | `docs/accounts-roadmap.md` | Привязка нескольких identity к аккаунту |
| AC-2.2 | 🔶 | srv sec | `docs/accounts-roadmap.md` | Восстановление доступа и защита от захвата |
| AC-2.3 | 🔶 | srv docs | `docs/accounts-roadmap.md` | Приватность аккаунта (GDPR-база) |
| ARS-0 | ✅ | docs | `docs/arsenal-roadmap.md` | Развилки за владельцем — решено (2026-07-14) |
| ARS-1 | ✅ | data core | `docs/arsenal-roadmap.md` | Схема предмета/чертежа — реализовано |
| ARS-2 | ✅ | srv | `docs/arsenal-roadmap.md` | ArsenalStore + стартовый набор — реализовано |
| ARS-3 | ✅ | srv | `docs/arsenal-roadmap.md` | Снапшот в матч — реализовано |
| ARS-4 | ✅ | srv | `docs/arsenal-roadmap.md` | Источники: дроп по месту + сальваж — реализовано |
| ARS-5 | ✅ | proto srv | `docs/arsenal-roadmap.md` | UI: витрина + фильтр Верфи — реализовано |
| ARS-6 | ✅ | srv | `docs/arsenal-roadmap.md` | Корп-склад + аренда — реализовано |
| AVA-1 | ✅ | srv core | `docs/ava-lifecycle-roadmap.md` | Командная дипломатия на серверном пути [srv/core] — реализовано |
| AVA-2 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Очки влияния корпорации |
| AVA-3 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Флаги готовности к AvA |
| AVA-4 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Вызов / принятие (S0→S2) |
| AVA-5 | ✅ | core data | `docs/ava-lifecycle-roadmap.md` | Пул AvA-карт + eligibility [core/data] — реализовано |
| AVA-6 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Сбор ростера + лок (S3) — реализовано |
| AVA-7 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Оркестратор: создание сессии (S4) ★ — реализовано |
| AVA-8 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Мир → война → итог (S5–S7) ★ — реализовано |
| AVA-9 | ✅ | srv | `docs/ava-lifecycle-roadmap.md` | Публичная лента корпораций — реализовано |
| CC-0.1 | ✅ | core data | `docs/command-chains-roadmap.md` | Схема цепочки + каталог блоков (частично, прототип) |
| CC-0.2 | ✅ | docs core | `docs/command-chains-roadmap.md` | РЕШЕНИЕ: где исполняется |
| CC-1.1 | ✅ | core | `docs/command-chains-roadmap.md` | Завершение шага → следующий шаг (прототип) |
| CC-2.1 | ⏳ | core data | `docs/command-chains-roadmap.md` | Курируемые триггеры (сделаны: on-arrival, at-time, 🔁) |
| CC-3.1 | ⏳ | core data | `docs/command-chains-roadmap.md` | Ограниченные предикаты + повтор (повтор + стоячие приказы ) |
| CC-4.1 | ⏳ | srv cli | `docs/command-chains-roadmap.md` | Итог/инцидент цепочки → лента + push (минимум ) |
| CC-5.1 | ✅ | core srv | `docs/command-chains-roadmap.md` | Лимиты + конфликт-резолюция (базово) |
| CC-6 | ✅ | core srv cli | `docs/command-chains-roadmap.md` | Лимит по ПРИКАЗАМ игрока + подписка |
| CC-5.2 | ⏳ |  | `docs/command-chains-roadmap.md` | Конструктор цепочек (клиент) (список-версия ) |
| CR-0.1 | ⏳ | core data | `docs/core-roadmap.md` | Версия данных/правил per-match + миграции |
| CR-0.2 | ✅ | core | `docs/core-roadmap.md` | Детерминированный реплей-тулинг 🚧 (ядро 2026-07-21) |
| CR-1.1 | ✅ | core data | `docs/core-roadmap.md` | Расширить FactionDef + данные |
| CR-1.2 | ✅ | core | `docs/core-roadmap.md` | factionModule: пассивы через хуки |
| CR-1.3 | ✅ | core | `docs/core-roadmap.md` | Сборка старта матча по фракции |
| CR-2.1 | ✅ | core | `docs/core-roadmap.md` | Память «последнего увиденного» |
| CR-2.2 | ⏳ | core data | `docs/core-roadmap.md` | Сенсорная/радарная дальность от зданий (частично) |
| CR-2.3 | ✅ | core | `docs/core-roadmap.md` | Разведка флотом + хелпер видимости |
| CR-3.1 | ✅ | core data | `docs/core-roadmap.md` | Предматчевый выбор технологий + бусты |
| CR-3.2 | ✅ | core | `docs/core-roadmap.md` | Состояние дипломатии |
| CR-3.3 | ✅ | core | `docs/core-roadmap.md` | diplomacyModule |
| CR-4.1 | ⏳ | core data | `docs/core-roadmap.md` | Движок трейтов (универсальный триггер→эффект) |
| CP0.1 | ✅ | cli | `docs/cross-platform-roadmap.md` | Каркас веб-клиента |
| CP0.2 | ⏳ | cli proto | `docs/cross-platform-roadmap.md` | Вынести рендер-слой из прототипа |
| CP0.3 | ✅ | cli core | `docs/cross-platform-roadmap.md` | Общий загрузчик данных |
| CP1.1 | ✅ | cli | `docs/cross-platform-roadmap.md` | Реальный WS-транспорт |
| CP1.2 | ✅ | cli proto | `docs/cross-platform-roadmap.md` | Снять локальную авторитетность |
| CP1.3 | 🔶 | cli | `docs/cross-platform-roadmap.md` | Интенты из UI |
| CP1.4 | ✅ | cli | `docs/cross-platform-roadmap.md` | Реконнект и резюме |
| CP2.1 | ✅ | cli | `docs/cross-platform-roadmap.md` | Web App Manifest |
| CP2.2 | ✅ | cli | `docs/cross-platform-roadmap.md` | Service Worker + app-shell |
| CP2.3 | ✅ | cli | `docs/cross-platform-roadmap.md` | Кэш снапшота (IndexedDB) |
| CP2.4 | ⏳ | cli | `docs/cross-platform-roadmap.md` | Install UX и Lighthouse-бюджет |
| CP2.5 | ⏳ | cli srv | `docs/cross-platform-roadmap.md` | Авто-обновление + force-update handshake |
| CP3.1 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Предпросмотр-прогон |
| CP3.2 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Сверка предпросмотр ↔ сервер |
| CP3.3 | 🔒 | cli | `docs/cross-platform-roadmap.md` | «Что будет, если…» |
| CP4.1 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Интеграция Pixi v8 (слой карты) |
| CP4.2 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Камера, culling, DPI |
| CP4.3 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Off-thread рендер/симуляция (опц.) |
| CP4.4 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Перф-бюджет в CI |
| CP5.1 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Pointer vs touch |
| CP5.2 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Жесты и хаптика |
| CP5.3 | 🔒 | cli | `docs/cross-platform-roadmap.md` | Адаптивные раскладки |
| CP6.1 | 🔒 | cli sec | `docs/cross-platform-roadmap.md` | Android TWA |
| CP6.2 | 🔒 | cli | `docs/cross-platform-roadmap.md` | iOS (и альт-Android) через Capacitor |
| CP6.3 | 🔒 | sec | `docs/cross-platform-roadmap.md` | CI-артефакты сборок |
| CP7.1 | ⏳ | cli | `docs/cross-platform-roadmap.md` | Web Push (браузеры / Android PWA) |
| CP7.2 | 🔒 | cli | `docs/cross-platform-roadmap.md` | iOS native push через Capacitor |
| CP7.3 | ⏳ |  | `docs/cross-platform-roadmap.md` | Серверные триггеры пушей [→F3] |
| DFOG-0 | 🔶 | docs | `docs/dark-fog-roadmap.md` | Развилки тёмного тумана |
| DFOG-1 | 🔒 | core srv | `docs/dark-fog-roadmap.md` | Проекция: сервер не отдаёт неизвестную часть карты |
| DFOG-2 | 🔒 | proto | `docs/dark-fog-roadmap.md` | Клиент на неполной карте |
| DFOG-3 | 🔒 | proto data | `docs/dark-fog-roadmap.md` | Включатель опции |
| DFOG-4 | 🔒 | core | `docs/dark-fog-roadmap.md` | Бот в тёмном тумане |
| EC-0.1 | ✅ | docs | `docs/economy-roadmap.md` | Жанровое решение — решено (см. «Зафиксированные решения» выше) |
| EC-0.2 | ✅ | docs | `docs/economy-roadmap.md` | Денежная модель на бумаге — решено (2026-07-19) |
| EC-0.3 | ✅ | docs sec | `docs/economy-roadmap.md` | RMT/фрод threat-model — решено (2026-07-19) |
| EC-0.4 | ⏳ | docs sec | `docs/economy-roadmap.md` | Юридический/сторовый ревью |
| EC-0.5 | ✅ | docs | `docs/economy-roadmap.md` | Зависимость от платформенного стека — решено (см. «Жёсткий гейт» выше) |
| EC-1.1 | ⏳ | data core | `docs/economy-roadmap.md` | Data-driven модель предметов/модулей/чертежей |
| EC-1.2 | ⏳ | srv | `docs/economy-roadmap.md` | Две валюты: серверный кошелёк |
| EC-1.3 | 🔒 | srv | `docs/economy-roadmap.md` | Персистентный инвентарь финансового качества |
| EC-2.1 | ✅ | srv core | `docs/economy-roadmap.md` | Заточка: гарант низа + серверный RNG выше — реализовано |
| EC-2.2 | ⏳ | srv data | `docs/economy-roadmap.md` | Осколки → сборка soulbound-модуля |
| EC-2.3 | ✅ | srv cli | `docs/economy-roadmap.md` | Раскрытие шансов — реализовано |
| EC-3.1 | 🔒 | srv sec | `docs/economy-roadmap.md` | Леджер аукциона |
| EC-3.2 | 🔒 | srv | `docs/economy-roadmap.md` | Листинг/покупка за рыночную валюту + комиссия-бёрн |
| EC-3.3 | ⏳ | srv sec | `docs/economy-roadmap.md` | Анти-абьюз рынка |
| EC-4.1 | 🔒 | srv sec | `docs/economy-roadmap.md` | Платежи/биллинг сторов |
| EC-4.2 | 🔒 | srv | `docs/economy-roadmap.md` | Бонусные варранты с покупки — осознанно |
| EC-4.3 | 🔒 | srv cli | `docs/economy-roadmap.md` | Подписка + косметика + донат-предметы (soulbound) |
| EC-5.1 | 🔒 | srv | `docs/economy-roadmap.md` | Экономическая телеметрия |
| EC-5.2 | 🔒 | data | `docs/economy-roadmap.md` | Балансные рычаги через данные (live-ops) |
| EC-6.1 | 🔒 | srv sec | `docs/economy-roadmap.md` | Детекция RMT-паттернов |
| EC-6.2 | 🔒 | srv docs | `docs/economy-roadmap.md` | Модерация торговли и споры |
| FORT-0.1 | 🗑 | data | `docs/fortress-roadmap.md` | Узлы empty в картах канона — снято 2026-09-15 |
| FORT-0.2 | ✅ | core proto | `docs/fortress-roadmap.md` | Крепость в прототипе: модуль, правило, кнопка |
| FORT-1.1 | 🗑 |  | `docs/fortress-roadmap.md` | Технический юнит + технология — снято 2026-09-15 |
| FORT-1.2 | 🗑 |  | `docs/fortress-roadmap.md` | Конверсия расходует техюнит — снято 2026-09-15 |
| FORT-1.3 | 🗑 |  | `docs/fortress-roadmap.md` | Вкладка технических юнитов в «Верфи» — снято 2026-09-15 |
| FORT-1.4 | ✅ | proto | `docs/fortress-roadmap.md` | Недостающие ключи отказов |
| FORT-2.1 | ✅ | data | `docs/fortress-roadmap.md` | Юнит «Гарнизон» |
| FORT-2.2 | ✅ | core data | `docs/fortress-roadmap.md` | Форт выдаёт и забирает гарнизон |
| FORT-2.3 | ✅ | data core | `docs/fortress-roadmap.md` | Потолок гарнизона и фракционный модификатор |
| FORT-3.1 | ✅ | data | `docs/fortress-roadmap.md` | Уровни зенитных батарей |
| FORT-3.2 | ✅ |  | `docs/fortress-roadmap.md` | Выполнен ЧУЖОЙ работой; остаток снят как противоречащий более позднему решению |
| FORT-4.1 | ✅ | core data | `docs/fortress-roadmap.md` | Какие ещё узлы конвертируются |
| FORT-5.1 | ✅ | data core | `docs/fortress-roadmap.md` | Технологию крепости надо ИЗУЧИТЬ |
| FORT-5.2 | ✅ | data core | `docs/fortress-roadmap.md` | Ядро крепости: starfort дорос до пяти уровней |
| FORT-5.3 | ✅ | core data | `docs/fortress-roadmap.md` | Слоты построек |
| FORT-5.4 | ✅ | core data | `docs/fortress-roadmap.md` | Крепость ВСТУПАЕТ В БОЙ |
| FORT-5.12 | ✅ | core data | `docs/fortress-roadmap.md` | Крепость под ударом: не обстреливают, и бой глушит работу |
| FORT-5.5 | ✅ | data core | `docs/fortress-roadmap.md` | Класс корпуса у кораблей |
| FORT-5.6 | ✅ | data | `docs/fortress-roadmap.md` | Верфь крепости: три уровня |
| FORT-5.7 | ✅ | data core | `docs/fortress-roadmap.md` | Ангар крепости |
| FORT-5.8 | ✅ | core | `docs/fortress-roadmap.md` | Док чинит СОЮЗНИКУ |
| FORT-5.9 | ✅ | core data | `docs/fortress-roadmap.md` | Госпиталь лечит ТРЮМ |
| FORT-5.10 | ✅ | core data | `docs/fortress-roadmap.md` | Щиты крепости |
| FORT-5.11 | ✅ | data | `docs/fortress-roadmap.md` | Технологии открывают постройки крепости |
| FORT-5.13 | ✅ | core | `docs/fortress-roadmap.md` | Сбитая крепость уничтожается |
| FORT-5.14 | ✅ | proto | `docs/fortress-roadmap.md` | Кнопка крепости: знает о технологии и не показывает разметку |
| FORT-5.15 | ✅ | core data proto | `docs/fortress-roadmap.md` | Защита построек мира: форт 15/30/45%, каждая постройка 5%, потолок 90% |
| FORT-5.16 | ✅ | core | `docs/fortress-roadmap.md` | Прикрытие построек: обстрел пересчитывает его по ходу сноса, орудия крепости его получают |
| FORT-5.17 | ✅ | core | `docs/fortress-roadmap.md` | Обстрел и флак мира по отрезку: залпы ложатся в порядке времени |
| FORT-5.18 | ✅ | core sec | `docs/fortress-roadmap.md` | Орудия крепости не сливаются и не делятся, прикрытие — только им |
| FORT-6.1 | ✅ | core data proto | `docs/fortress-roadmap.md` | Крепость на развилке — новая точка постройки |
| FORT-6.2 | ✅ | proto | `docs/fortress-roadmap.md` | Крепость на карте — неподвижный юнит в точке постройки |
| GI-0.1 | ✅ | srv sec | `docs/game-integrity-roadmap.md` | Rate-limiting действий |
| GI-0.2 | ⏳ | srv | `docs/game-integrity-roadmap.md` | Per-player очередь (анти-double-spend) |
| GI-0.3 | ✅ | srv | `docs/game-integrity-roadmap.md` | Туман как граница (анти-maphack) (в основном) |
| GI-1.1 | 🔒 | srv sec | `docs/game-integrity-roadmap.md` | Сигналы и метрики честности |
| GI-1.2 | 🔒 | sec | `docs/game-integrity-roadmap.md` | Алерты на аномалии |
| GI-1.3 | 🔒 | srv | `docs/game-integrity-roadmap.md` | Аудит-реплей подозрительного матча |
| GI-2.1 | ⏳ | srv sec | `docs/game-integrity-roadmap.md` | Анти-мультиаккаунт / связи |
| GI-2.2 | 🔒 | srv | `docs/game-integrity-roadmap.md` | Поведенческая bot-detection |
| GI-2.3 | 🔒 | srv core | `docs/game-integrity-roadmap.md` | Защита экономики/обменов |
| GI-3.1 | 🔒 | srv docs | `docs/game-integrity-roadmap.md` | Санкции и апелляции |
| GM-0.1 | ✅ | core data | `docs/game-modes-roadmap.md` | config.mode + реестр режимов |
| GM-0.2 | ⏳ | core | `docs/game-modes-roadmap.md` | Мульти-исход и приоритет |
| GM-0.3 | ⏳ | srv | `docs/game-modes-roadmap.md` | Выбор режима в лобби [client] |
| GM-1.1 | ✅ | data | `docs/game-modes-roadmap.md` | Пресет standard (score/domination/timeout) |
| GM-1.2 | ✅ | core | `docs/game-modes-roadmap.md` | Коалиционный порог очков (SES-1: реализовано и покрыто тестами) |
| GM-2.1 | ✅ | core data | `docs/game-modes-roadmap.md` | Сущность столицы |
| GM-2.2 | ✅ | core | `docs/game-modes-roadmap.md` | Победа захватом столиц |
| GM-2.3 | 🔶 |  | `docs/game-modes-roadmap.md` | UX столицы [client] |
| GM-3.1 | ⏳ | core data | `docs/game-modes-roadmap.md` | Контрольные точки в данных |
| GM-3.2 | 🔒 | core | `docs/game-modes-roadmap.md` | holdPointsModule: таймеры удержания |
| GM-3.3 | 🔒 |  | `docs/game-modes-roadmap.md` | UX точек и прогресса [client] |
| GM-4.5 | 🔶 | core | `docs/game-modes-roadmap.md` | Командные варианты (2v2v2 / фракционные блоки) |
| GM-4.6 | ✅ |  | `docs/game-modes-roadmap.md` | Кооп против ИИ (PvE «волны») [core+data] |
| GM-4.7 | 🔒 | srv | `docs/game-modes-roadmap.md` | Связка с метой (AvA как режим) — Контур 2 |
| HC-0.1 | ✅ | docs | `docs/hero-collection-roadmap.md` | Откуда берутся слоты: архетип или редкость 2026-09-07 |
| HC-1.1 | 🗑 | core | `docs/hero-collection-roadmap.md` | Ядро применяет слоты по редкости — перенесено в HPR-1.1/HPR-1.2 |
| HC-1.2 | ⏳ | core data | `docs/hero-collection-roadmap.md` | Герой как пустая болванка |
| HC-1.3 | 🔒 | data core | `docs/hero-collection-roadmap.md` | Предрасположенность |
| HC-1.4 | ⏳ | core data | `docs/hero-collection-roadmap.md` | Губернатор и наземный герой |
| HC-2.1 | 🔒 | srv data | `docs/hero-collection-roadmap.md` | Способности как предметы инвентаря |
| HC-2.2 | 🔒 | srv | `docs/hero-collection-roadmap.md` | Герой как собственность аккаунта |
| HC-2.3 | 🔒 | srv data | `docs/hero-collection-roadmap.md` | Детальки → повышение редкости |
| HC-2.4 | 🔒 | srv | `docs/hero-collection-roadmap.md` | Герои и детальки на аукционе |
| HC-3.1 | ✅ | data | `docs/hero-collection-roadmap.md` | Пассив «скорость флота в радиусе» 2026-09-07 |
| HC-3.2 | ✅ | core data | `docs/hero-collection-roadmap.md` | Варп-прыжок: hero.effect.jump 2026-09-07 |
| HC-3.3 | ✅ | core data | `docs/hero-collection-roadmap.md` | Фантомный радарный сигнал 2026-09-07 |
| HC-3.4 | ⏳ | core data | `docs/hero-collection-roadmap.md` | «Опытный командир»: юниты союзника под управление |
| HPR-0.1 | ✅ | docs | `docs/hero-progression-roadmap.md` | Кому принадлежат звёзды: только главному или всем 2026-09-07 |
| HPR-0.2 | ✅ | docs | `docs/hero-progression-roadmap.md` | Ресурс прогрессии: что это, откуда берётся, куда уходит |
| HPR-0.3 | ⏳ | docs data | `docs/hero-progression-roadmap.md` | Лестница редкости скилла и её ЦВЕТА |
| HPR-0.4 | 🔒 | docs sec | `docs/hero-progression-roadmap.md` | Заточка скиллов включена в лутбокс-ревью |
| HPR-1.1 | ⏳ | core data | `docs/hero-progression-roadmap.md` | Четвёртая редкость, main вон из лестницы, слоты ОТ РЕДКОСТИ |
| HPR-1.2 | ✅ | core | `docs/hero-progression-roadmap.md` | Ядро применяет бюджет слотов скиллов 2026-09-07 |
| HPR-1.3 | 🔒 | core data | `docs/hero-progression-roadmap.md` | Звёзды: поле и слот |
| HPR-1.4 | 🔒 | proto | `docs/hero-progression-roadmap.md` | Витрина редкости и звёзд в штабе героев |
| HPR-1.5.1 | ✅ | data | `docs/hero-progression-roadmap.md` | Корабль героя берёт обычные модули 2026-09-08 |
| HPR-1.5.2 | ✅ | core | `docs/hero-progression-roadmap.md` | Лоадаут корабля живёт на герое 2026-09-08 |
| HPR-1.5.3 | ✅ | data | `docs/hero-progression-roadmap.md` | Два «скилла в обёртке» переезжают в скиллы 2026-09-08 |
| HPR-1.5.4 | ✅ | core proto | `docs/hero-progression-roadmap.md` | Снос hero.fit и вкладки фиттингов 2026-09-08 |
| HPR-1.6.1 | ✅ | core data | `docs/hero-progression-roadmap.md` | Гейты переоснащения для скиллов И модулей 2026-12-09 |
| HPR-1.6.2 | ✅ | proto | `docs/hero-progression-roadmap.md` | Экран переоснащения говорит, ГДЕ и ПОЧЁМ 2026-12-09 |
| HPR-1.7.1 | ✅ | core data proto | `docs/hero-progression-roadmap.md` | Снос ветки «Развитие» |
| HPR-1.7.2 | ✅ | data core | `docs/hero-progression-roadmap.md` | Линейка флагманских корпусов |
| HPR-1.7.3 | ✅ | srv | `docs/hero-progression-roadmap.md` | Осколки корпусов в арсенале |
| HPR-1.7.4 | ✅ | srv data | `docs/hero-progression-roadmap.md` | Источники осколков: сезон, бои |
| HPR-1.7.5 | 🔶 | data core | `docs/hero-progression-roadmap.md` | Геройские модули |
| HPR-1.8.1 | ✅ | core data | `docs/hero-progression-roadmap.md` | «Капсула возрождения» 2026-12-09 |
| HPR-1.8.2 | ✅ | core | `docs/hero-progression-roadmap.md` | Мобилизация героя на своём таймере 2026-12-09 |
| HPR-1.8.3 | ✅ | proto | `docs/hero-progression-roadmap.md` | Окно «Герои» с карты 2026-12-09 |
| HPR-2.1 | 🔒 | data core | `docs/hero-progression-roadmap.md` | Редкость у СКИЛЛА — поле и лестница |
| HPR-2.2 | 🔒 | srv data | `docs/hero-progression-roadmap.md` | heroskill как вид предмета арсенала |
| HPR-2.3 | 🔒 | srv | `docs/hero-progression-roadmap.md` | Дубликаты: инвентарь умеет считать количество |
| HPR-2.4 | 🔒 | data srv | `docs/hero-progression-roadmap.md` | Скиллы и дубликаты в пуле дропа |
| HPR-3.1 | 🔒 | data core | `docs/hero-progression-roadmap.md` | Уровень скилла: данные и кривая |
| HPR-3.2 | 🔒 | srv | `docs/hero-progression-roadmap.md` | Заточка скилла на движке EC-2.1 |
| HPR-3.3 | 🔒 | core srv | `docs/hero-progression-roadmap.md` | Уровень доезжает в матч через снапшот |
| HPR-3.4 | 🔒 | srv cli | `docs/hero-progression-roadmap.md` | Сток, раскрытие шансов и честный UI |
| HPR-4.1 | ⏳ | srv data | `docs/hero-progression-roadmap.md` | Ресурсы прогрессии: кран и сток |
| HPR-4.2 | 🔒 | srv cli | `docs/hero-progression-roadmap.md` | Ритуал повышения звезды |
| HTTPS-0.1 | ⏳ | docs | `docs/https-roadmap.md` | Зафиксировать «TLS терминирует прокси» как стандарт — S → SE-1.2 |
| HTTPS-1.1 | ✅ | srv sec | `docs/https-roadmap.md` | Доверие прокси: X-Forwarded-Proto/Host + Origin — M → SE-6.1, SE-1.2 |
| HTTPS-1.2 | ⏳ | srv | `docs/https-roadmap.md` | (Опц.) In-process TLS как запасной путь — S → SE-1.2 |
| HTTPS-2.1 | ✅ | ops sec | `docs/https-roadmap.md` | Caddy/Nginx-пример с ACME перед сервером (код; домен — deploy-time вход) — M → SE-1.2 |
| HTTPS-2.2 | ✅ | ops sec | `docs/https-roadmap.md` | Жизненный цикл сертификата (авто-продление + staging via Caddy) / (мониторинг истечения) — S → SE-1… |
| HTTPS-3.1 | ⏳ | ops | `docs/https-roadmap.md` | Render: совместимый production-путь — S → SE-1.2 |
| HTTPS-3.2 | ✅ | ops sec | `docs/https-roadmap.md` | Cloudflare/туннель: TLS на крае + скрытие origin (туннель) / (Cloudflare-перед-origin) — M → SE-1.1… |
| HTTPS-4.1 | ✅ | cli sec | `docs/https-roadmap.md` | wss по умолчанию + блок mixed-content (частично) / — S → SE-7.1 |
| HTTPS-4.2 | ⏳ | cli docs | `docs/https-roadmap.md` | Сообщения о URL: печатать https/wss |
| HTTPS-5.1 | 🔒 | cli sec | `docs/https-roadmap.md` | Убрать cleartext в release, отделить debug-LAN профиль — M → SE-7.2 |
| HTTPS-6.1 | ⏳ | srv docs | `docs/https-roadmap.md` | localhost остаётся ws, опц. mkcert для https-dev |
| HTTPS-7.1 | ⏳ | sec | `docs/https-roadmap.md` | Проверка «нет plaintext, TLS корректен» — S → SE-1.2 |
| LARS-0 | ✅ | docs | `docs/live-arsenal-roadmap.md` | Решение: живой билд-каталог — решено (2026-07-14) |
| LARS-1 | ✅ | core srv | `docs/live-arsenal-roadmap.md` | Живая авторизация постройки [core/srv] — реализовано |
| LARS-2 | 🔒 | srv | `docs/live-arsenal-roadmap.md` | Цепочка валют → живой фронт end-to-end |
| LARS-3 | ✅ | srv data | `docs/live-arsenal-roadmap.md` | Баланс и гайки честности [srv/data] — реализовано (частично осознанно) |
| LARS-4 | ✅ | proto | `docs/live-arsenal-roadmap.md` | UI: живая Верфь в матче — реализовано |
| M0.1 | ✅ | docs | `docs/map-roadmap.md` | Зафиксировать модель в дизайн-доках — |
| M0.2 | ✅ | core | `docs/map-roadmap.md` | Развести sectorType → terrain — |
| M1.1 | ✅ | data | `docs/map-roadmap.md` | Схема карты data/maps/.json — |
| M1.3 | ✅ | core | `docs/map-roadmap.md` | Валидация путей: только к соседям — |
| M2.1 | ✅ | core data | `docs/map-roadmap.md` | Виды секторов (kind) в данные — |
| M2.2 | ✅ | core | `docs/map-roadmap.md` | «Захват заходом» как правило ядра — |
| M2.3 | ✅ | core cli | `docs/map-roadmap.md` | Масштаб / вес сектора (планета = меньше) — (интерактивный ресайз — в M3.1) |
| M2.4 | ✅ | core data | `docs/map-roadmap.md` | Связность — свойство местности, а не координат — |
| M2.5 | ✅ | core data | `docs/map-roadmap.md` | Параллельные пути через провинцию — |
| M2.6 | ✅ | core data | `docs/map-roadmap.md` | Непроходимость перестала быть декоративной — |
| M2.7 | 🗑 | cli proto | `docs/map-roadmap.md` | Граница, через которую нет пути, видна как барьер — 2026-09-24 |
| M2.8 | ✅ | core data | `docs/map-roadmap.md` | Сродство к семейству местности — 2026-09-22 |
| M2.9 | ✅ | cli proto data | `docs/map-roadmap.md` | Космос без прямых углов: волнистые границы и неровные области — 2026-09-22 |
| M2.10 | ✅ | data | `docs/map-roadmap.md` | Развилка — не провинция: обе карты Сектора Зеро переложены — 2026-09-22 |
| M2.11 | ✅ | cli proto | `docs/map-roadmap.md` | Живая граница провинций — 2026-09-24 |
| M2.12 | ✅ | cli proto | `docs/map-roadmap.md` | Край карты — линия карты, а не провинций; пунктир барьера снят — 2026-09-24 |
| M2.13 | ✅ | cli proto | `docs/map-roadmap.md` | Ореол края карты на телефоне и слабое горение рамки — 2026-09-25 |
| M2.14 | ✅ | data core | `docs/map-roadmap.md` | Тестовая дуэльная карта «Колыбель у мёртвой звезды» — 2026-09-25 |
| M2.15 | ✅ | data core proto | `docs/map-roadmap.md` | Полигон основной игры: все области, весь каталог, имена областей — 2026-09-30 |
| M3.1 | 🔒 |  | `docs/map-roadmap.md` | Редактор карты [tools] |
| M3.2 | 🗑 |  | `docs/map-roadmap.md` | Процедурный пресет → формат карты [tools] — 2026-12-02 |
| M4.1 | ✅ | cli | `docs/map-roadmap.md` | Рендер из данных сектора — /🚧 |
| M4.3 | ✅ | core data cli | `docs/map-roadmap.md` | Соседство выводится из мозаики — |
| M4.2 | ⏳ | docs | `docs/map-roadmap.md` | Сверка с метаигрой и отложенным регионом |
| M5.1 | ✅ | core proto srv | `docs/map-roadmap.md` | Развилки — не провинции — 2026-12-02 |
| M5.2 | ✅ | proto core data | `docs/map-roadmap.md` | Валидатор ключевых объектов, исправление FFA-4/14 — 2026-12-02 |
| M5.3 | ✅ | srv proto | `docs/map-roadmap.md` | Генерация вне главного потока, предпросмотр с сервера — 2026-12-03 |
| M5.4 | ✅ | proto data | `docs/map-roadmap.md` | FFA-20 и FFA-50 — перетасовка опубликованных карт — 2026-12-03 |
| M5.5 | ✅ | proto data | `docs/map-roadmap.md` | Дуэль из генератора — 2026-12-02 |
| M5.6 | ✅ | proto data | `docs/map-roadmap.md` | 2 на 2 и 3 на 3 из генератора — 2026-12-02 |
| M5.7 | ✅ | srv proto | `docs/map-roadmap.md` | Бои корпораций из генератора — 2026-12-03 |
| MM-0.1 | ⏳ | srv | `docs/matchmaking-roadmap.md` | Состояния матча: lobby→active→ended→archived |
| MM-0.2 | ✅ | core proto srv | `docs/matchmaking-roadmap.md` | Подключить victoryModule + баннер |
| MM-1.1 | 🔒 | srv | `docs/matchmaking-roadmap.md` | Лобби (создание/присоединение) |
| MM-1.2 | 🔒 | cli srv | `docs/matchmaking-roadmap.md` | Предматчевый экран: фракция/технологии |
| MM-2.1 | 🔒 | srv | `docs/matchmaking-roadmap.md` | Базовый подбор |
| MM-2.2 | 🔒 | srv | `docs/matchmaking-roadmap.md` | Регион/латентность |
| MM-3.1 | ⏳ | srv | `docs/matchmaking-roadmap.md` | Подведение итогов и счёт |
| MM-3.2 | 🔒 | srv cli | `docs/matchmaking-roadmap.md` | История матчей и реплеи |
| M0 | ✅ | cli docs | `docs/metrics-roadmap.md` | Снятие данных с ручных тестов [server] — реализовано |
| M1 | ✅ | core | `docs/metrics-roadmap.md` | Инструментирование ядра (детерминизм-safe) [server] — реализовано |
| M2 | ✅ | cli | `docs/metrics-roadmap.md` | Клиентская перф-телеметрия + перф-гейт [tools] — реализовано |
| M3 | ✅ |  | `docs/metrics-roadmap.md` | Сборщик телеметрии + отчёт по матчу [server][tools] — реализовано |
| M4 | ✅ | core | `docs/metrics-roadmap.md` | Балансная аналитика + self-play [tools] — реализовано |
| M5 | 🔒 |  | `docs/metrics-roadmap.md` | Ops-дашборды и алерты [server] |
| M6 | ⏳ |  | `docs/metrics-roadmap.md` | Продуктовая аналитика (категория H) [server][tools] |
| MS-0.1 | ✅ | data core | `docs/missiles-roadmap.md` | Тип missile + пусковой модуль 2026-11-09 |
| MS-1.1 | ✅ | core | `docs/missiles-roadmap.md` | launchMissile(targetNode) 2026-11-09 |
| MS-1.2 | ✅ | core | `docs/missiles-roadmap.md` | Полёт (неуправляемый) + детект 2026-11-09 |
| MS-2.1 | ✅ | core | `docs/missiles-roadmap.md` | Перехват ближним ПВО (pointDefense) 2026-11-09 |
| MS-2.2 | ⏳ | core data | `docs/missiles-roadmap.md` | Детонация |
| MS-3.1 | ⏳ | core data | `docs/missiles-roadmap.md` | Пусковой/ракеты как предмет + P2W-guardrail |
| MS-4.1 | ✅ | cli | `docs/missiles-roadmap.md` | Рендер полёта/перехвата/удара 2026-11-09 |
| MS-4.2 | ✅ | cli | `docs/missiles-roadmap.md` | Боты строят и пускают ракеты 2026-11-09 |
| MS-5.1 | ✅ | core data cli | `docs/missiles-roadmap.md` | Легендарная способность «Ракетная мина» 2026-09-27 |
| MSB-0 | ✅ | docs | `docs/multiside-combat-roadmap.md` | Решение владельца: (а), (б) или (в) |
| MSB-1 | ✅ | core | `docs/multiside-combat-roadmap.md` | Battle стал СПИСКОМ сторон |
| MSB-2 | ✅ | core | `docs/multiside-combat-roadmap.md` | Правило деления урона |
| MSB-3 | ✅ | core | `docs/multiside-combat-roadmap.md` | Вступление в идущий бой |
| MSB-4 | ✅ | core | `docs/multiside-combat-roadmap.md` | Совместный штурм и чей мир |
| MSB-5 | ✅ | core | `docs/multiside-combat-roadmap.md` | Что делает бой при смене владельца стороны |
| MSB-6 | ✅ | proto cli | `docs/multiside-combat-roadmap.md` | Панель боя на N сторон |
| MSB-7 | ✅ | core | `docs/multiside-combat-roadmap.md` | Зенитки и обстрел при N сторонах |
| MSB-8 | ✅ | core | `docs/multiside-combat-roadmap.md` | Штурм не стоит, подмога не ждёт |
| MSB-9 | ✅ | core proto | `docs/multiside-combat-roadmap.md` | Штурм не запирает флот: высадка по таймеру, потом плацдарм |
| MSB-10 | ✅ | core | `docs/multiside-combat-roadmap.md` | Остаток залпа уходит в живые цели |
| MSB-11 | ✅ | core | `docs/multiside-combat-roadmap.md` | Одна линия на державу |
| MSB-12 | ✅ | proto | `docs/multiside-combat-roadmap.md` | Окно боя рядами |
| MSB-13 | ✅ | core proto | `docs/multiside-combat-roadmap.md` | Линия флотов державы |
| ONB-0 | ✅ | proto srv | `docs/onboarding-roadmap.md` | Состояние первого запуска + воронка [proto/srv] (proto) |
| ONB-1 | ✅ | proto | `docs/onboarding-roadmap.md` | Движок гайд-марок (spotlight) ★ |
| ONB-2 | ✅ | proto | `docs/onboarding-roadmap.md` | Гайдовый первый матч (соло без соперников) |
| ONB-12 | ✅ | proto | `docs/onboarding-roadmap.md` | Пошаговое обучение Galactic War по действующему интерфейсу |
| ONB-13 | ✅ | proto srv | `docs/onboarding-roadmap.md` | Операция урока и медаль за обучение [proto/srv] |
| ONB-14 | ✅ | proto | `docs/onboarding-roadmap.md` | Отмеченный мир не прячется под окном |
| ONB-15 | ✅ | proto | `docs/onboarding-roadmap.md` | Цель первой сессии на каждую главу урока |
| ONB-16 | ✅ | srv proto data | `docs/onboarding-roadmap.md` | Награды за медали профиля |
| ONB-17 | ✅ | proto | `docs/onboarding-roadmap.md` | Обучение по текущей игре |
| ONB-18 | ✅ | proto | `docs/onboarding-roadmap.md` | Новые механики в уроке и вводные к ним |
| TRN-7 | ✅ | proto | `docs/onboarding-roadmap.md` | Пошаговый полигон Sector Zero |
| ONB-3 | ✅ | proto | `docs/onboarding-roadmap.md` | Just-in-time интро механик (прогрессивное раскрытие) |
| ONB-4 | ✅ | proto | `docs/onboarding-roadmap.md` | Help/кодекс-хаб («?» везде) |
| ONB-7 | ✅ | proto | `docs/onboarding-roadmap.md` | Цели первой сессии / чек-лист успеха |
| ONB-8 | ✅ | proto | `docs/onboarding-roadmap.md` | Онбординг в соц/мета-слой |
| ONB-19 | ✅ | proto | `docs/onboarding-roadmap.md` | Один рекомендованный путь |
| ONB-20 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт I — эталон цепочки |
| ONB-21 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт «Бой в космосе» |
| ONB-22 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт «Третья сторона» |
| ONB-23 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт «Тайная война» |
| ONB-24 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт «Торговый путь» |
| ONB-25 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт «Империя» |
| ONB-26 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт предлагается при первой встрече его механики |
| ONB-27 | ✅ | proto | `docs/onboarding-roadmap.md` | Акт X «Выпускной» — дуэль с ботом |
| ONB-28 | ✅ |  | `docs/onboarding-roadmap.md` | Награда акта X: чертёж и осколки учёного на выбор [server] |
| OPS-0.1 | 🔶 | srv sec | `docs/operations-roadmap.md` | Структурные логи + трейсинг |
| OPS-0.2 | 🔒 | srv sec | `docs/operations-roadmap.md` | Метрики и трекинг ошибок |
| OPS-0.3 | 🔒 | srv | `docs/operations-roadmap.md` | Игровая телеметрия/аналитика |
| OPS-1.1 | ⏳ | srv sec | `docs/operations-roadmap.md` | Деплой при долгих WS-соединениях |
| OPS-1.2 | 🔒 | sec | `docs/operations-roadmap.md` | Нагрузочное и хаос-тестирование |
| OPS-1.3 | 🔒 | docs sec | `docs/operations-roadmap.md` | Статус-страница и инцидент-комм |
| OPS-2.1 | ⏳ | srv | `docs/operations-roadmap.md` | Шардинг по матчу + горизонт |
| OPS-2.2 | 🔒 | srv sec | `docs/operations-roadmap.md` | Мульти-регион |
| OPS-2.3 | ⏳ | docs | `docs/operations-roadmap.md` | Стоимостная модель |
| OPS-3.1 | 🔒 | data sec | `docs/operations-roadmap.md` | Пайплайн публикации контента + версии |
| OPS-3.2 | ⏳ | srv | `docs/operations-roadmap.md` | Feature-flags и A/B |
| OPS-3.3 | 🔒 | docs core | `docs/operations-roadmap.md` | Тулинг баланса экономики |
| OPS-4.1 | ⏳ | srv sec | `docs/operations-roadmap.md` | Модерация и анти-абьюз |
| OPS-4.2 | ⏳ | srv sec | `docs/operations-roadmap.md` | Транзакционная почта/коммуникации |
| OPS-4.3 | ⏳ | srv cli sec | `docs/operations-roadmap.md` | Сервис заявок и два служебных пульта |
| OPS-4.4 | 🔒 | srv sec | `docs/operations-roadmap.md` | Временные полномочия по делу |
| OPS-4.5 | 🔒 | srv sec ops | `docs/operations-roadmap.md` | Аудит и проверки злоупотреблений сотрудников |
| PA-0.1 | 🔶 | sec srv | `docs/persistence-accounts-roadmap.md` | Честная аутентификация (ник → JWT/сессии) |
| PA-0.3 | 🔶 | sec ops | `docs/persistence-accounts-roadmap.md` | (= SE-3) |
| PA-0.4 | 🔶 | sec ops | `docs/persistence-accounts-roadmap.md` | (= PE-3.1 / SE-9) |
| PA-1.1 | ✅ | data srv | `docs/persistence-accounts-roadmap.md` | Схема матчей + мест — реализовано |
| PA-1.2 | ✅ | srv data | `docs/persistence-accounts-roadmap.md` | (= PE-0.2 / E2) |
| PA-1.3 | 🔒 | data core | `docs/persistence-accounts-roadmap.md` | (= PE-1.2) |
| PA-2.1 | ✅ | srv | `docs/persistence-accounts-roadmap.md` | Store-слой + снапшоты — реализовано |
| PA-2.2 | ⏳ | srv core | `docs/persistence-accounts-roadmap.md` | (= PE-1.1 / CR-0.2) |
| PA-2.3 | 🔒 | srv | `docs/persistence-accounts-roadmap.md` | (= PE-0.3) |
| PA-3.1 | ✅ | srv cli | `docs/persistence-accounts-roadmap.md` | Ник-логин + возврат за свою сторону — реализовано |
| PA-3.2 | 🔒 | srv sec | `docs/persistence-accounts-roadmap.md` | (= accounts-roadmap) |
| PA-3.3 | ⏳ | srv core | `docs/persistence-accounts-roadmap.md` | Семантика возврата и offline |
| PA-4.1 | ✅ | srv | `docs/persistence-accounts-roadmap.md` | v1 (одно-процессная) |
| PA-4.2 | 🔶 | core srv | `docs/persistence-accounts-roadmap.md` | (= PE-2.2) |
| PA-5.1 | ✅ | ops | `docs/persistence-accounts-roadmap.md` | Self-hosted Postgres на VPS — реализовано |
| PA-5.2 | ⏳ | ops srv | `docs/persistence-accounts-roadmap.md` | (↔ metrics-roadmap) |
| PE-0.1 | ✅ | srv | `docs/persistence-roadmap.md` | Схема и load/save GameState |
| PE-0.2 | ✅ | srv act | `docs/persistence-roadmap.md` | Стор квитанций (идемпотентность) |
| PE-0.3 | 🔒 | srv | `docs/persistence-roadmap.md` | Hot/cold: Redis горячее, Postgres холодное |
| PE-1.1 | ⏳ | srv | `docs/persistence-roadmap.md` | Журнал действий + снапшоты |
| PE-1.2 | 🔒 | srv data | `docs/persistence-roadmap.md` | Миграция сейв-формата в хранилище |
| PE-2.1 | ✅ | srv | `docs/persistence-roadmap.md` | Будилка по scheduled-событиям — v1 (одно-процессная), v2 |
| PE-2.2 | 🔶 | srv core | `docs/persistence-roadmap.md` | Корректный offline-catch-up |
| PE-3.1 | 🔶 | srv sec | `docs/persistence-roadmap.md` | Зашифрованные бэкапы + PITR + учение restore |
| PE-3.2 | 🔶 | srv | `docs/persistence-roadmap.md` | Переживание рестарта посреди матча |
| OBS-0.1 | ✅ | docs ops | `docs/playtest-observability-roadmap.md` | Контракты и baseline |
| OBS-0.2 | ✅ | ops sec | `docs/playtest-observability-roadmap.md` | Закрытый стек и provisioning |
| OBS-0.4 | ✅ | ops sec | `docs/playtest-observability-roadmap.md` | Первый VPS и защищённый браузерный вход |
| OBS-0.3 | 🔶 | srv ops | `docs/playtest-observability-roadmap.md` | Lifecycle журналов и redaction |
| OBS-1.1 | ✅ | srv ops | `docs/playtest-observability-roadmap.md` | Game exporter и процессные метрики |
| OBS-1.2 | 🔶 | ops | `docs/playtest-observability-roadmap.md` | Хост, БД и backup health |
| OBS-1.3 | 🔶 | ops docs | `docs/playtest-observability-roadmap.md` | Grafana и алерты первого выпуска |
| OBS-2.1 | 🔒 | ops sec | `docs/playtest-observability-roadmap.md` | Alloy → Loki |
| OBS-2.2 | 🔒 | srv ops | `docs/playtest-observability-roadmap.md` | Поведение в Grafana |
| OBS-2.3 | ⏳ | srv | `docs/playtest-observability-roadmap.md` | Честные гистограммы и backlog |
| OBS-2.4 | ✅ | srv proto ops | `docs/playtest-observability-roadmap.md` | Активность аккаунтов по дням |
| OBS-3.1 | 🔒 | srv proto sec | `docs/playtest-observability-roadmap.md` | Список и карточка партии |
| OBS-3.2 | 🔒 | ops sec | `docs/playtest-observability-roadmap.md` | Отдельная площадка и восстановление |
| OBS-4.1 | 🔒 | ops docs | `docs/playtest-observability-roadmap.md` | Приёмка и handoff |
| OBS-5.1 | 🔒 | docs ops | `docs/playtest-observability-roadmap.md` | Error tracker или аналитическое хранилище |
| PTM-0.1 | ✅ | srv proto | `docs/playtest-telemetry-roadmap.md` | Журнал по дням, отчёт по партии, сводка не теряется |
| PTM-0.2 | ✅ | srv ops | `docs/playtest-telemetry-roadmap.md` | Псевдоним игрока в журнале партии |
| PTM-1.1 | ✅ | srv proto | `docs/playtest-telemetry-roadmap.md` | Приёмник клиентских событий |
| PTM-1.2 | ✅ | proto cli | `docs/playtest-telemetry-roadmap.md` | События пути входа и связи |
| PTM-1.3 | ✅ | proto | `docs/playtest-telemetry-roadmap.md` | Ошибки браузера |
| PTM-2.1 | ✅ | proto | `docs/playtest-telemetry-roadmap.md` | Отчёт по поведению pnpm run analytics |
| PTM-2.2 | 🔶 | docs ops | `docs/playtest-telemetry-roadmap.md` | Порядок теста: до, во время, после |
| PTM-2.3 | ✅ | srv | `docs/playtest-telemetry-roadmap.md` | Счётчики приёмника в /metrics/summary |
| PTM-3.1 | ⏳ | srv docs | `docs/playtest-telemetry-roadmap.md` | Хранение и удаление |
| PTM-3.2 | ⏳ | srv proto | `docs/playtest-telemetry-roadmap.md` | Назначение экспериментов |
| PTM-3.3 | 🔒 | srv ops | `docs/playtest-telemetry-roadmap.md` | Хранилище вместо файлов и дашборды |
| PTM-3.4 | 🔒 | srv proto | `docs/playtest-telemetry-roadmap.md` | Пуш как канал возврата: замер с контролем |
| PANEL-0.1 | ⏳ | docs ops | `docs/private-ops-panel-roadmap.md` | Каталог источников и владельцев полей |
| PANEL-0.2 | ⏳ | docs sec | `docs/private-ops-panel-roadmap.md` | Границы доступа и сценарии потери управления |
| PANEL-0.3 | 🔒 | cli docs | `docs/private-ops-panel-roadmap.md` | Мобильный прототип на фиктивных данных |
| PANEL-1.1 | 🔒 | ops sec | `docs/private-ops-panel-roadmap.md` | Отдельная точка входа |
| PANEL-1.2 | 🔒 | srv sec | `docs/private-ops-panel-roadmap.md` | Личные сессии, второй фактор и отзыв устройства |
| PANEL-1.3 | 🔒 | srv ops | `docs/private-ops-panel-roadmap.md` | Снимки состояния и изоляция сборщиков |
| PANEL-1.4 | 🔒 | srv sec | `docs/private-ops-panel-roadmap.md` | API сводок и журнал чтения |
| PANEL-2.1 | 🔒 | cli ops | `docs/private-ops-panel-roadmap.md` | Обзор и состояние хоста |
| PANEL-2.2 | 🔒 | cli ops | `docs/private-ops-panel-roadmap.md` | Активность и качество связи |
| PANEL-2.3 | 🔒 | cli ops | `docs/private-ops-panel-roadmap.md` | История доставки сервера и APK |
| PANEL-2.4 | 🔒 | ops sec | `docs/private-ops-panel-roadmap.md` | Резервные копии и пригодность восстановления |
| PANEL-2.5 | 🔒 | cli ops | `docs/private-ops-panel-roadmap.md` | Инциденты и подсказки оператору |
| PANEL-2.6 | 🔒 | cli sec | `docs/private-ops-panel-roadmap.md` | Вход с телефона и доступность интерфейса |
| PANEL-2.7 | 🔒 | ops sec docs | `docs/private-ops-panel-roadmap.md` | Приёмка версии только для чтения |
| PANEL-3.1 | 🔒 | cli sec | `docs/private-ops-panel-roadmap.md` | Поиск и карточка партии |
| PANEL-3.2 | 🔒 | srv cli | `docs/private-ops-panel-roadmap.md` | Диагностика автоматического открытия карт |
| PANEL-3.3 | 🔒 | cli sec | `docs/private-ops-panel-roadmap.md` | Переход к разбору жалоб |
| PANEL-4.1 | 🔒 | docs sec | `docs/private-ops-panel-roadmap.md` | Каталог операций и запрет по умолчанию |
| PANEL-4.2 | 🔒 | srv cli sec | `docs/private-ops-panel-roadmap.md` | Предпросмотр и повторное подтверждение |
| PANEL-4.3 | 🔒 | srv sec | `docs/private-ops-panel-roadmap.md` | Журнал операций, дедупликация и сверка |
| PANEL-4.4 | 🔒 | ops srv sec | `docs/private-ops-panel-roadmap.md` | Первая команда на тестовом стенде |
| PANEL-5.1 | 🔒 | srv cli sec | `docs/private-ops-panel-roadmap.md` | Создание одной партии по профилю |
| PANEL-5.2 | 🔒 | srv cli sec | `docs/private-ops-panel-roadmap.md` | Закрытие одной партии только с ботами |
| PANEL-5.3 | 🔒 | srv sec | `docs/private-ops-panel-roadmap.md` | Временное право по заявке |
| PANEL-5.4 | 🔒 | ops sec | `docs/private-ops-panel-roadmap.md` | Запрос штатной выкладки сервера |
| PANEL-5.5 | 🔒 | ops sec | `docs/private-ops-panel-roadmap.md` | Проверка копии на изолированной площадке |
| PANEL-6.1 | 🔒 | ops docs | `docs/private-ops-panel-roadmap.md` | Чистая установка и перенос без двух активных владельцев |
| PANEL-6.2 | 🔒 | ops sec | `docs/private-ops-panel-roadmap.md` | Независимый аварийный доступ и отключение управления |
| PANEL-6.3 | 🔒 | ops sec docs | `docs/private-ops-panel-roadmap.md` | Допуск одной операции и возврат к чтению |
| PVE-0.1 | ✅ | core data | `docs/pve-team-modes-roadmap.md` | GameModeDef zod-схема + modes в GameData |
| PVE-0.2 | ✅ | core srv | `docs/pve-team-modes-roadmap.md` | modeId в MatchConfig + консервация |
| PVE-0.3 | ✅ | data | `docs/pve-team-modes-roadmap.md` | Пресет standard |
| PVE-1.1 | ✅ | proto | `docs/pve-team-modes-roadmap.md` | Командные форматы в NetworkMatchMode |
| PVE-1.2 | ✅ | data | `docs/pve-team-modes-roadmap.md` | Пресеты командных режимов |
| PVE-1.3 | ✅ | data | `docs/pve-team-modes-roadmap.md` | Локализация режимов |
| PVE-2.1 | ✅ | data | `docs/pve-team-modes-roadmap.md` | swarm в data/factions.json — уже в контенте |
| PVE-2.2 | ✅ | data | `docs/pve-team-modes-roadmap.md` | Локализация Роя — уже в обеих локалях |
| PVE-2.3 | ✅ | data | `docs/pve-team-modes-roadmap.md` | Bump data/manifest.json — сделано в PVE-0.1 |
| PVE-3.1 | ✅ | core | `docs/pve-team-modes-roadmap.md` | state.pve в GameState |
| PVE-3.2 | ✅ | core | `docs/pve-team-modes-roadmap.md` | pveModule — спавн волн |
| PVE-3.3 | ✅ | core srv | `docs/pve-team-modes-roadmap.md` | Регистрация в DEVMODULES + bump манифеста |
| PVE-3.4 | ✅ | core | `docs/pve-team-modes-roadmap.md` | Кооп-враждебность NPC — правок не потребовалось |
| PVE-4.1 | ✅ | core | `docs/pve-team-modes-roadmap.md` | MatchEndReason расширение |
| PVE-4.2 | ✅ | core | `docs/pve-team-modes-roadmap.md` | PvE-чек в victoryModule |
| PVE-4.3 | ✅ | data | `docs/pve-team-modes-roadmap.md` | Пресет pvewaves |
| PVE-5.1 | ✅ | srv | `docs/pve-team-modes-roadmap.md` | pveOrchestrator скелет |
| PVE-5.2 | ✅ | srv | `docs/pve-team-modes-roadmap.md` | Интеграция через serverOrders |
| PVE-6.1 | ✅ | docs | `docs/pve-team-modes-roadmap.md` | Обновить docs/game-modes-roadmap.md |
| PVE-6.2 | ✅ | docs | `docs/pve-team-modes-roadmap.md` | Обновить docs/state.md |
| PVE-6.3 | ✅ | docs | `docs/pve-team-modes-roadmap.md` | Обновить CODE-MAP.md |
| PVE-6.4 | ✅ | docs | `docs/pve-team-modes-roadmap.md` | ADR 05/06 → accepted |
| ROADS-0 | ✅ | docs | `docs/roads-roadmap.md` | Модель и решения владельца — 2026-09-23 |
| ROADS-1 | ✅ | core data | `docs/roads-roadmap.md` | Сеть дорог в ядре — 2026-09-23 |
| ROADS-2 | ✅ | core proto | `docs/roads-roadmap.md` | Движение по дорогам — 2026-09-23 |
| ROADS-3 | ✅ | core proto | `docs/roads-roadmap.md` | Встречи на дорогах и засада на развилке — 2026-09-23 |
| ROADS-4 | ✅ | proto cli | `docs/roads-roadmap.md` | Засада на рисунке — 2026-09-23 |
| ROADS-5 | ✅ | proto data | `docs/roads-roadmap.md` | Прогоны глав по дорогам — 2026-09-23 |
| ROADS-6 | ✅ | proto | `docs/roads-roadmap.md` | ИИ сторожит развилки — 2026-09-23 |
| ROADS-7 | ✅ | proto core | `docs/roads-roadmap.md` | Дороги на соло-картах прототипа — 2026-09-23 |
| ROADS-8 | ✅ | core | `docs/roads-roadmap.md` | Победитель боя на дороге продолжает марш — 2026-09-24 |
| ROS-0.1 | ✅ | data proto core | `docs/roster-roadmap.md` | ПКО и зональное ПВО: имя насквозь 2026-09-09 |
| ROS-0.2 | ✅ | proto | `docs/roster-roadmap.md` | «Верфь» → «Производство» 2026-09-09 |
| ROS-1.1 | ✅ | core data proto | `docs/roster-roadmap.md` | Пехота и техника: два рода наземных войск 2026-09-09 |
| ROS-1.2 | ✅ | data proto | `docs/roster-roadmap.md` | Фрегат: корабль поддержки под модули 2026-09-09 |
| ROS-1.3 | ✅ | core data | `docs/roster-roadmap.md` | Осадная платформа осаждает планету, а не флот 2026-09-09 |
| ROS-1.4 | ✅ | core data proto | `docs/roster-roadmap.md` | Бомбардировщик и профили урона челноков 2026-09-09 |
| ROS-1.5 | ✅ | core data proto | `docs/roster-roadmap.md` | Десантный челнок: высадка вместо удара 2026-09-09 |
| ROS-1.6 | ✅ | core proto | `docs/roster-roadmap.md` | Корабли и шаттлы бьют наземные войска 2026-10-12 |
| ROS-1.6a | ✅ | core | `docs/roster-roadmap.md` | Огонь сверху делит урон поровну внутри эшелона 2026-10-24 |
| ROS-1.6b | ✅ | core proto | `docs/roster-roadmap.md` | Огонь сверху бьёт пехоту и технику разной долей 2026-10-24 |
| ROS-2.1 | ✅ | core data proto | `docs/roster-roadmap.md` | Три линии 50/30/20, артиллерия без ответного огня 2026-09-09 |
| ROS-2.1a | ✅ | proto | `docs/roster-roadmap.md` | Управление огнём показывается только тем, кто может стрелять 2026-09-09 |
| ROS-2.2 | ✅ | core data proto | `docs/roster-roadmap.md` | Челнок — сторона боя: ответный урон и зональное ПВО 2026-09-09 |
| ROS-3.1 | ✅ | proto | `docs/roster-roadmap.md` | Экран «Производство»: пять типов, модули, количество, планета 2026-09-09 |
| ROS-3.2 | ✅ | proto | `docs/roster-roadmap.md` | Шаттл — корабль во всём интерфейсе 2026-09-09 |
| SZE-0.1 | ✅ | docs | `docs/sector-zero-economy-roadmap.md` | Свести §4.5 с магазином |
| SZE-0.2 | ✅ | docs data | `docs/sector-zero-economy-roadmap.md` | Цена звезды и потолок |
| SZE-0.3 | ✅ | docs proto | `docs/sector-zero-economy-roadmap.md` | Детерминизм заточки без сервера |
| SZE-1.1 | ✅ | data core proto | `docs/sector-zero-economy-roadmap.md` | Звезда у модуля: поле и потолок |
| SZE-1.2 | ✅ | proto | `docs/sector-zero-economy-roadmap.md` | Экран Мастерской |
| SZE-1.3 | ✅ | data proto | `docs/sector-zero-economy-roadmap.md` | Осколки и pity |
| SZE-2.1 | 🔒 | proto | `docs/sector-zero-economy-roadmap.md` | Экран Академии на движке Мастерской |
| SZE-3.1 | ✅ | data proto | `docs/sector-zero-economy-roadmap.md` | Витрина и три способа оплаты |
| SZE-3.2 | ✅ | data proto | `docs/sector-zero-economy-roadmap.md` | Ассортимент |
| SZE-3.4 | ✅ | proto | `docs/sector-zero-economy-roadmap.md` | Обновление витрины за рекламу |
| SZE-3.5 | ✅ | proto data | `docs/sector-zero-economy-roadmap.md` | Суверены за рекламу |
| SZE-3.6 | ✅ | core proto data | `docs/sector-zero-economy-roadmap.md` | Пакет снабжения забега за Суверены |
| SZE-3.3 | ⏳ | docs sec | `docs/sector-zero-economy-roadmap.md` | Покупки в Sector Zero и площадка |
| SZE-4.1 | ✅ | data | `docs/sector-zero-economy-roadmap.md` | Уровень у модуля Роя |
| SZE-4.2 | ✅ | core | `docs/sector-zero-economy-roadmap.md` | Контригра против уровня |
| SZE-5.1 | ✅ | data core | `docs/sector-zero-economy-roadmap.md` | Редкость в данных и в бою |
| SZE-5.2 | ✅ | proto | `docs/sector-zero-economy-roadmap.md` | Повышение редкости в профиле |
| SZE-5.3 | ✅ | proto data | `docs/sector-zero-economy-roadmap.md` | Откуда дубли и чертежи |
| SZE-5.4 | ✅ | proto | `docs/sector-zero-economy-roadmap.md` | Экран редкости в Мастерской |
| PVR-0.1 | ✅ | data | `docs/sector-zero-roadmap.md` | Карта pve-1 снова строится |
| PVR-0.2 | ✅ | proto | `docs/sector-zero-roadmap.md` | pveModule в ядре прототипа |
| PVR-0.3 | ✅ | proto | `docs/sector-zero-roadmap.md` | Сохранение: сперва мета, потом забег |
| PVR-0.4 | ✅ | data | `docs/sector-zero-roadmap.md` | Карта — развилки из линий |
| PVR-1.1 | ✅ | proto core data cli | `docs/sector-zero-roadmap.md` | Соло-запуск задаёт modeId |
| PVR-1.2 | ✅ | proto | `docs/sector-zero-roadmap.md` | HUD забега: волна N из M и время до следующей |
| PVR-1.3 | ✅ | data | `docs/sector-zero-roadmap.md` | Состав волны перестаёт быть одним дроном |
| PVR-1.4 | 🗑 | proto core | `docs/sector-zero-roadmap.md` | Выбор между волнами |
| PVR-1.5 | ✅ | core | `docs/sector-zero-roadmap.md` | Волны Роя враждебны и доходят до боя |
| PVR-1.6 | ✅ | core data | `docs/sector-zero-roadmap.md` | Забег доходит до вердикта |
| PVR-1.7 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Пиратская база для первого боя |
| PVR-2.1 | ✅ | proto | `docs/sector-zero-roadmap.md` | Выбор сложности на запуске забега |
| PVR-2.2 | ✅ | proto | `docs/sector-zero-roadmap.md` | У забега свой темп и ускорение |
| PVR-2.3 | ✅ | core proto | `docs/sector-zero-roadmap.md` | Корабли забега впятеро быстрее |
| PVR-2.4 | ✅ | data | `docs/sector-zero-roadmap.md` | Крепкий старт игрока в главах |
| PVR-2.5 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Победа в главе — выстоять |
| PVR-3.1 | ✅ | docs | `docs/sector-zero-roadmap.md` | Резолюция: чем PvE-прокачка НЕ является |
| PVR-3.2 | ✅ | proto | `docs/sector-zero-roadmap.md` | Хранилище PvE-прогресса |
| PVR-3.3 | ✅ | proto | `docs/sector-zero-roadmap.md` | Награда за забег |
| PVR-4.1 | ✅ | docs | `docs/sector-zero-roadmap.md` | Резолюция: что из §3 входит в первую версию |
| PVR-4.2 | ✅ | core | `docs/sector-zero-roadmap.md` | Память Роя как состояние |
| PVR-4.3 | ✅ | core data | `docs/sector-zero-roadmap.md` | Одна читаемая адаптация от сигнала до формы |
| PVR-4.4 | ✅ | data | `docs/sector-zero-roadmap.md` | Структуры первого набора |
| PVR-4.5 | ✅ | proto | `docs/sector-zero-roadmap.md` | Журнал адаптаций |
| PVR-4.6 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Органы Роя у захватчика: не работают, гарнизон их зачищает |
| PVR-4.7 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Левиафан — босс матёрого Роя; «Поглощение мира» после 4 ч осады |
| PVR-5.1 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Карта второй главы и дверь к ней |
| PVR-5.2 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Задачи на карте и награда за них |
| PVR-5.3 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Рост числа задач по главам |
| PVR-5.4 | ✅ | proto cli | `docs/sector-zero-roadmap.md` | Экран итогов забега |
| PVR-5.5 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Карта третьей главы и дверь к ней |
| PVR-5.6 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Глава I: две новые провинции, логово дальше, задача на логово |
| PVR-6.1 | ✅ | proto | `docs/sector-zero-roadmap.md` | Инструменты мультиплеера не едут в забег |
| PVR-6.2 | ✅ | proto | `docs/sector-zero-roadmap.md` | Список корпусов — только то, что игрок строит |
| PVR-6.3 | ✅ | proto | `docs/sector-zero-roadmap.md` | Валюты: цвет и «фишка» |
| PVR-6.4 | ✅ | data proto | `docs/sector-zero-roadmap.md` | Карточка предмета: рамка редкости и звёзды |
| PVR-6.5 | ✅ | proto | `docs/sector-zero-roadmap.md` | Сравнение «до/после» |
| PVR-6.6 | ✅ | proto | `docs/sector-zero-roadmap.md` | Академия и Мастерская для «взрослых детей» |
| PVR-6.7 | ✅ | proto | `docs/sector-zero-roadmap.md` | Магазин-витрина |
| PVR-6.8 | ✅ | proto | `docs/sector-zero-roadmap.md` | Живое главное меню |
| PVR-6.9 | ✅ | proto | `docs/sector-zero-roadmap.md` | Выбор главы — маршрут от края сектора к эпицентру |
| PVR-6.10 | ✅ | proto | `docs/sector-zero-roadmap.md` | Досье Роя — справа, сворачивается, читается вопросами |
| PVR-6.11 | ✅ | proto | `docs/sector-zero-roadmap.md` | Портреты героев в Академии |
| PVR-6.12 | ✅ | proto | `docs/sector-zero-roadmap.md` | Шапка забега: кошелёк профиля вместо счёта, места и дня |
| PVR-6.13 | ✅ | proto | `docs/sector-zero-roadmap.md` | Часы забега — реальные минуты вместо игровых часов |
| PVR-6.14 | ✅ | proto | `docs/sector-zero-roadmap.md` | Комиксы глав — основа под арт владельца |
| PVR-6.15 | ✅ | proto | `docs/sector-zero-roadmap.md` | Карта главы — красивее, крестик ровный |
| PVR-6.16 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Пятый герой — Учёный, награда главы I |
| PVR-6.17 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Дерево технологий забега — без дней, «Хранителя» и совета учёных |
| PVR-6.18 | ✅ | proto | `docs/sector-zero-roadmap.md` | Экспедиция на телефоне — слово, полоса скорости, кошелёк, досье |
| PVR-6.19 | ✅ | proto | `docs/sector-zero-roadmap.md` | Имена провинций, кольцо радара, ▶▶ вдвое |
| PVR-6.20 | ✅ | core proto | `docs/sector-zero-roadmap.md` | Итоги экспедиции: сколько потеряно и уничтожено |
| PVR-6.21 | ✅ | core data | `docs/sector-zero-roadmap.md` | Обзор провинции: вокруг себя видят только колонии и крепости |
| PVR-6.22 | ✅ | proto | `docs/sector-zero-roadmap.md` | Кольцо цели задачи живёт, как метка-пинг |
| PVR-6.23 | ✅ | proto | `docs/sector-zero-roadmap.md` | Мастерская — внутри «Кораблей» |
| PVR-6.24 | ✅ | core proto | `docs/sector-zero-roadmap.md` | Корабль героя: модули и слоты за звёзды |
| PVR-6.25 | ✅ | proto | `docs/sector-zero-roadmap.md` | Академия: страница героя вкладками, навыки деревом |
| PVR-6.26 | ✅ | proto | `docs/sector-zero-roadmap.md` | Варрант за каждого уничтоженного врага |
| PVR-6.27 | ✅ | proto | `docs/sector-zero-roadmap.md` | Взятое логово пиратов не встаёт заново |
| PVR-6.28 | ✅ | core data | `docs/sector-zero-roadmap.md` | Рой в экспедиции на четверть медленнее |
| PVR-6.30 | ✅ | proto | `docs/sector-zero-roadmap.md` | Окно боя показывает итог |
| PVR-6.29 | ✅ | core proto | `docs/sector-zero-roadmap.md` | «Флот потерян» и «Завершить экспедицию» |
| PVR-6.31 | ✅ | proto | `docs/sector-zero-roadmap.md` | Гарнизон и наземные части — плитками с полоской и числами |
| PVR-6.32 | ✅ | data core proto | `docs/sector-zero-roadmap.md` | Старт главы I на обычном Рое: гарнизон 6, +6 крейсеров |
| PVR-6.33 | ✅ | data | `docs/sector-zero-roadmap.md` | Радары забега меньше: множитель ×2,5 → ×1,5 |
| PVR-6.34 | ✅ | proto | `docs/sector-zero-roadmap.md` | Описание навыка по долгому нажатию в меню приказов |
| PVR-6.35 | ✅ | proto | `docs/sector-zero-roadmap.md` | ⌂ в экспедиции спрашивает и называет награду |
| PVR-6.36 | ✅ | proto | `docs/sector-zero-roadmap.md` | Вкладка «Флот» — орбита, без наземных частей |
| PVR-6.37 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Торговец в экспедиции: живой курс |
| PVR-6.38 | ✅ | proto | `docs/sector-zero-roadmap.md` | Награда экспедиции — за волны, а не за сам забег |
| PVR-6.39 | ✅ | proto | `docs/sector-zero-roadmap.md` | «Корабли» подготовки — по окну производства |
| PVR-6.40 | ✅ | proto cli core | `docs/sector-zero-roadmap.md` | Купленные слоты — на арте и в забеге |
| PVR-6.41 | ✅ | proto | `docs/sector-zero-roadmap.md` | Очков победы в забеге нет нигде |
| PVR-7.1 | ✅ | data | `docs/sector-zero-roadmap.md` | Карта главы IV |
| PVR-7.2 | ✅ | core data | `docs/sector-zero-roadmap.md` | Сценарный союзник: контакт, союз, общий обзор |
| PVR-7.3 | ✅ | core data | `docs/sector-zero-roadmap.md` | Накопитель: извлечение, носитель, победа доставкой |
| PVR-7.4 | ✅ | core proto | `docs/sector-zero-roadmap.md` | Союзный бот: «Охранять», «Атаковать», «Разведать» |
| PVR-7.5 | ✅ | proto | `docs/sector-zero-roadmap.md` | Панель «Связь с союзником» и интерфейс главы |
| PVR-7.6 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Дверь главы IV: маршрут, имена, сквозной прогон |
| PVR-7.7 | ✅ | data | `docs/sector-zero-roadmap.md` | Глава IV крупнее: старт с одной планеты, фанатики Завета, двенадцать задач |
| PVR-8.1 | ✅ | data | `docs/sector-zero-roadmap.md` | Карта главы VI |
| PVR-8.2 | ✅ | core data | `docs/sector-zero-roadmap.md` | Союзник с первой минуты |
| PVR-8.3 | ✅ | core data | `docs/sector-zero-roadmap.md` | Контракт операции: производство, главные силы, эвакуация |
| PVR-8.4 | ✅ | core proto | `docs/sector-zero-roadmap.md` | «Последний приют» и последний контрудар |
| PVR-8.5 | ✅ | proto | `docs/sector-zero-roadmap.md` | Интерфейс главы и совместный зачёт |
| PVR-8.6 | ✅ | proto | `docs/sector-zero-roadmap.md` | Комиксы главы VI |
| PVR-8.7 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Дверь главы VI: маршрут, имена, сквозной прогон |
| PVR-9.1 | ✅ | data | `docs/sector-zero-roadmap.md` | Карта главы V |
| PVR-9.2 | ✅ | data proto | `docs/sector-zero-roadmap.md` | Союзник с первой минуты |
| PVR-9.3 | ✅ | core proto | `docs/sector-zero-roadmap.md` | Контракт операции из одних очагов |
| PVR-9.4 | ✅ | data | `docs/sector-zero-roadmap.md` | Общие задачи с союзником |
| PVR-9.5 | ✅ | core data proto | `docs/sector-zero-roadmap.md` | Пленный «Голос Единения» |
| PVR-9.6 | ✅ | core | `docs/sector-zero-roadmap.md` | Рой держит и чинит сеть |
| PVR-9.7 | ✅ | proto | `docs/sector-zero-roadmap.md` | Цепочка главы и комиксы |
| PVR-9.8 | ✅ | data cli | `docs/sector-zero-roadmap.md` | Дверь главы V: маршрут, имена, сквозной прогон |
| SE-0.1 | ✅ | srv sec | `docs/secure-environment-roadmap.md` | JWT в WebSocket-рукопожатии |
| SE-0.2 | ✅ | srv | `docs/secure-environment-roadmap.md` | Авторизация на соединении и на сообщении |
| SE-0.3 | ⏳ | sec | `docs/secure-environment-roadmap.md` | Сервисные идентичности и scoped-токены |
| SE-1.1 | ⏳ | sec | `docs/secure-environment-roadmap.md` | Cloudflare: DDoS / WAF / rate-limit на краю |
| SE-1.2 | ⏳ | srv sec | `docs/secure-environment-roadmap.md` | TLS 1.3 везде + приватная сеть [A02] |
| SE-1.3 | 🔒 | sec | `docs/secure-environment-roadmap.md` | Скрытие origin + egress-контроль |
| SE-2.1 | ⏳ | sec | `docs/secure-environment-roadmap.md` | Секрет-стор + инъекция в рантайме |
| SE-2.2 | 🔒 | sec | `docs/secure-environment-roadmap.md` | Ротация и аудит доступа к секретам |
| SE-3.1 | 🔶 | srv sec | `docs/secure-environment-roadmap.md` | Least-privilege роли БД |
| SE-3.2 | ⏳ | srv | `docs/secure-environment-roadmap.md` | Шифрование at-rest + in-transit [A02] |
| SE-3.3 | ⏳ | srv | `docs/secure-environment-roadmap.md` | RLS как defense-in-depth |
| SE-3.4 | 🔶 | srv sec | `docs/secure-environment-roadmap.md` | Бэкапы + PITR + проверенный restore |
| SE-3.5 | 🔶 | ops sec | `docs/secure-environment-roadmap.md` | Независимый backup repository и restore-площадка |
| SE-4.1 | 🔒 | srv sec | `docs/secure-environment-roadmap.md` | ACL / TLS / приватный bind |
| SE-5.1 | ✅ | srv sec | `docs/secure-environment-roadmap.md` | Минимальный non-root read-only образ |
| SE-5.2 | ✅ | sec | `docs/secure-environment-roadmap.md` | Сканирование образа сервера |
| SE-6.1 | ⏳ | srv | `docs/secure-environment-roadmap.md` | Лимиты соединений и сообщений |
| SE-6.2 | ⏳ | srv sec | `docs/secure-environment-roadmap.md` | Rate-limiting действий |
| SE-6.3 | ⏳ | srv | `docs/secure-environment-roadmap.md` | Per-player очередь (анти-double-spend) |
| SE-6.4 | ✅ | srv | `docs/secure-environment-roadmap.md` | Фильтр видимости перед отправкой |
| SE-6.5 | ⏳ | srv | `docs/secure-environment-roadmap.md` | Масштаб WS без поломки auth/видимости |
| SE-7.1 | 🔶 | cli sec | `docs/secure-environment-roadmap.md` | CSP + Trusted Types + HSTS 2026-09-21 |
| SE-7.2 | ⏳ | cli sec | `docs/secure-environment-roadmap.md` | SRI и безопасные куки |
| SE-8.1 | 🔶 | srv sec | `docs/secure-environment-roadmap.md` | Структурное аудит-логирование |
| SE-8.2 | 🔶 | sec | `docs/secure-environment-roadmap.md` | Алерты на аномалии |
| SE-8.3 | ⏳ | srv sec | `docs/secure-environment-roadmap.md` | Метрики и трекинг ошибок |
| SE-8.4 | 🔒 | sec ops | `docs/secure-environment-roadmap.md` | SIEM в отдельном security-контуре |
| SE-8.5 | ⏳ | sec ops | `docs/secure-environment-roadmap.md` | Независимое incident admission и scoped-реагирование |
| SE-9.1 | 🔶 | srv | `docs/secure-environment-roadmap.md` | Переживание рестарта посреди матча |
| SE-9.2 | 🔒 | docs sec | `docs/secure-environment-roadmap.md` | DR: RTO/RPO, runbooks, kill-switch |
| SE-10.1 | 🔒 | docs | `docs/secure-environment-roadmap.md` | Минимизация данных и GDPR-база |
| SD-0.1 | ⏳ | docs sec | `docs/secure-sdlc-roadmap.md` | Цель ASVS L2 + threat-model-кадэнс |
| SD-0.2 | ✅ | sec | `docs/secure-sdlc-roadmap.md` | SEC-1: триаж и baseline сканеров |
| SD-1.1 | ⏳ | core act srv | `docs/secure-sdlc-roadmap.md` | Валидация на каждой границе доверия |
| SD-1.2 | ⏳ | cli proto | `docs/secure-sdlc-roadmap.md` | Вывод/экранирование — XSS в клиенте |
| SD-1.3 | ✅ | srv | `docs/secure-sdlc-roadmap.md` | Инъекции — БД 2026-09-22 |
| SD-1.4 | ⏳ | core | `docs/secure-sdlc-roadmap.md` | Prototype pollution и безопасная десериализация |
| SD-1.5 | ⏳ | core act srv | `docs/secure-sdlc-roadmap.md` | ReDoS-гигиена |
| SD-2.1 | ✅ | sec | `docs/secure-sdlc-roadmap.md` | Кастомные Semgrep-правила под инварианты ядра |
| SD-2.2 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | ESLint security-плагины + типизованные правила |
| SD-2.3 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | CodeQL default setup |
| SD-2.4 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | Секреты: Gitleaks + GitHub push protection |
| SD-3.1 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | pnpm: блокировка lifecycle-скриптов + cooldown |
| SD-3.2 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | SCA-гейт + автообновления с политикой |
| SD-3.3 | ✅ | sec | `docs/secure-sdlc-roadmap.md` | Провенанс артефактов + проверка (SEC-5 ) |
| SD-3.4 | ✅ | sec | `docs/secure-sdlc-roadmap.md` | SBOM в IR-поток → |
| SD-4.1 | ⏳ | docs sec | `docs/secure-sdlc-roadmap.md` | Threat-model-as-code в репо |
| SD-4.2 | 🔒 | docs | `docs/secure-sdlc-roadmap.md` | Кадэнс per-feature |
| SD-5.1 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | CODEOWNERS + защита ветки |
| SD-5.2 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | Pre-commit хуки + подпись коммитов |
| SD-6.1 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | SHA-пин экшенов и образов + least-priv токены |
| SD-6.2 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | OIDC вместо долгоживущих секретов |
| SD-6.3 | ✅ | sec | `docs/secure-sdlc-roadmap.md` | Агрегация находок (SARIF) |
| SD-7.1 | ⏳ | act | `docs/secure-sdlc-roadmap.md` | Расширить abuse-тесты слоя действий |
| SD-7.2 | ⏳ | core srv | `docs/secure-sdlc-roadmap.md` | Фаззинг валидаторов и парсеров (частично ) |
| SD-7.3 | ✅ | core | `docs/secure-sdlc-roadmap.md` | Property-based тесты детерминизма |
| SD-8.1 | 🔒 | docs sec | `docs/secure-sdlc-roadmap.md` | ASVS L2 self-verification |
| SD-8.2 | ⏳ | sec | `docs/secure-sdlc-roadmap.md` | DAST против живого сервера |
| SD-8.3 | ⏳ | docs | `docs/secure-sdlc-roadmap.md` | Процесс реакции на уязвимости |
| SV-0.1 | ✅ | srv | `docs/server-roadmap.md` | Fastify-скелет + health/readiness |
| SV-0.2 | ✅ | srv | `docs/server-roadmap.md` | Match-actor модель |
| SV-1.1 | ✅ | srv act | `docs/server-roadmap.md` | Подключить @void/action-layer к WS-потоку |
| SV-1.2 | ✅ | act | `docs/server-roadmap.md` | zod-схемы на каждый тип действия |
| SV-2.1 | ✅ | srv | `docs/server-roadmap.md` | Прод-WS поверх Fastify |
| SV-2.2 | ✅ | srv | `docs/server-roadmap.md` | Монотонный seq + ресинк |
| SV-2.3 | ⏳ | srv | `docs/server-roadmap.md` | Per-player очередь (анти-double-spend) |
| SV-2.5 | ✅ | srv | `docs/server-roadmap.md` | Фабрика матчей + лента открытых |
| SV-3.1 | ✅ | srv | `docs/server-roadmap.md` | Фильтр видимости перед broadcast |
| SV-3.2 | ⏳ | srv | `docs/server-roadmap.md` | Interest management при масштабе |
| SV-4.1 | ⏳ | srv | `docs/server-roadmap.md` | Фан-аут между инстансами |
| MSVC-0 | ✅ | srv | `docs/service-resilience-roadmap.md` | Фундамент исходящих вызовов |
| MSVC-1 | ⏳ | srv | `docs/service-resilience-roadmap.md` | Контракт Meta/Economy и совместимость |
| MSVC-2 | 🔒 | srv | `docs/service-resilience-roadmap.md` | Самостоятельный Meta/Economy |
| MSVC-3 | ⏳ | srv sec | `docs/service-resilience-roadmap.md` | Отдельный Commerce service |
| MSVC-4 | ⏳ | srv | `docs/service-resilience-roadmap.md` | Фоновые потребители по измеренной нагрузке |
| MSVC-5 | ⏳ | ops | `docs/service-resilience-roadmap.md` | Автоматизированное учение отказов |
| MSVC-6 | ⏳ | srv | `docs/service-resilience-roadmap.md` | Доменные правила и границы слоёв |
| MSVC-7 | ⏳ | ops sec | `docs/service-resilience-roadmap.md` | Сегменты и разрешённые соединения |
| MSVC-8 | ⏳ | ops sec | `docs/service-resilience-roadmap.md` | Отдельный административный канал |
| MSVC-9 | ⏳ | srv sec ops | `docs/service-resilience-roadmap.md` | Проверки компрометации и ограниченных полномочий |
| SH-0.1 | ✅ | data core | `docs/shields-roadmap.md` | Стат shield + двойной пул в UnitStack |
| SH-0.2 | ✅ | core | `docs/shields-roadmap.md` | applyDamage двухслойно |
| SH-1.1 | ✅ | core | `docs/shields-roadmap.md` | Реген щита на time.advanced |
| SH-1.2 | ⏳ | core | `docs/shields-roadmap.md` | Щит восстанавливается В БОЮ |
| SH-2.1 | ✅ | core data | `docs/shields-roadmap.md` | Ремонт в порту |
| SH-2.2 | 🔒 | core | `docs/shields-roadmap.md` | Ремонтные дроны — единственный in-combat ремонт |
| SH-2.3 | 🔒 | core data | `docs/shields-roadmap.md` | Ремонтный модуль |
| SM-0.1 | ✅ | data | `docs/ship-modules-roadmap.md` | Схема ModuleDef + каталог data/modules.json |
| SM-0.2 | ✅ | data core | `docs/ship-modules-roadmap.md` | Стат moduleSlots + поле UnitStack.modules |
| SM-0.3 | ✅ | core | `docs/ship-modules-roadmap.md` | Лоадаут-aware идентичность стека |
| SM-0.4 | ✅ | core | `docs/ship-modules-roadmap.md` | Хелпер effectiveStats(def, stack, data) |
| SM-0.5 | ✅ | core | `docs/ship-modules-roadmap.md` | Маршрутизация cargoCapacity через эффективный лукап |
| SM-0.6 | 🗑 | core | `docs/ship-modules-roadmap.md` | Действие loadout.equip / loadout.unequip |
| SM-0.7 | 🗑 | cli | `docs/ship-modules-roadmap.md` | CLI лоадаута |
| SM-0.8 | ✅ | proto | `docs/ship-modules-roadmap.md` | Карточка корабля в матче: отсеки и надетые модули |
| SM-0.9 | ✅ | data core proto | `docs/ship-modules-roadmap.md` | Универсальные отсеки: усиленный крейсер берёт четыре модуля любых типов |
| SM-1.1 | 🔶 | data | `docs/ship-modules-roadmap.md` | Модуль +N cargoCapacity (плоский, тиры) |
| SM-1.2 | 🔒 | data srv | `docs/ship-modules-roadmap.md` | Фейрнес расширителя (F2P + soulbound) |
| SM-2.1 | ⏳ | data | `docs/ship-modules-roadmap.md` | Семейство «дройды» (новый контент) |
| SM-2.2 | 🔒 | data | `docs/ship-modules-roadmap.md` | Трейт transport + модуль-фабрика |
| SM-2.3 | 🔒 | core | `docs/ship-modules-roadmap.md` | fleet.assembleDroids — fleet-scoped производство |
| SM-2.4 | 🔒 | core | `docs/ship-modules-roadmap.md` | Завершение + бой-фриз + ОГРАНИЧЕННЫЙ re-defer |
| SM-2.5 | 🔒 | cli | `docs/ship-modules-roadmap.md` | Рендер фабрики |
| SM-2.6 | 🔒 | data srv | `docs/ship-modules-roadmap.md` | Фейрнес/P2W-гард фабрики |
| SM-3.1 | ✅ | core data | `docs/ship-modules-roadmap.md` | Тяговый луч: отступать от него дороже |
| SM-3.2 | ✅ | core data | `docs/ship-modules-roadmap.md` | Сборщик обломков: больше трофеев с боя |
| SM-3.3 | ✅ | core data | `docs/ship-modules-roadmap.md` | Ремонтный тендер: чинит соседей по флоту |
| SM-3.4 | ✅ | core data | `docs/ship-modules-roadmap.md` | Минный заградитель: мины на дорогах |
| SM-3.5 | ✅ | proto | `docs/ship-modules-roadmap.md` | Мины на карте прототипа |
| SM-3.6 | ✅ | core data proto | `docs/ship-modules-roadmap.md` | Мина — неподвижный отряд: выделяется, подрыв при встрече, флот летит дальше |
| SM-3.7 | ⏳ | core proto | `docs/ship-modules-roadmap.md` | Ракетная мина и её ракета — тоже отряды |
| SM-3.7a | ✅ | core data proto | `docs/ship-modules-roadmap.md` | Ракетная мина — неподвижный отряд |
| SM-3.7b | ✅ | core data proto | `docs/ship-modules-roadmap.md` | Ракета — отряд без приказов, полёт по прямой, обычный туман |
| SM-3.7c | ✅ | core | `docs/ship-modules-roadmap.md` | Челноки бьют ракету |
| SM-3.7d | ✅ | core | `docs/ship-modules-roadmap.md` | Чем и когда челноки сбивают ракету |
| SM-4.1 | ✅ | data | `docs/ship-modules-roadmap.md` | Боевые и защитные модули вдвое, эффекты флота — флагману героя |
| SM-4.2 | ✅ | data | `docs/ship-modules-roadmap.md` | Перехватная турель |
| SM-4.3 | ✅ | core | `docs/ship-modules-roadmap.md` | Маскировочное поле |
| SM-4.4 | ✅ | data | `docs/ship-modules-roadmap.md` | Пологая лестница звёзд |
| SHU-0.1 | ✅ | core data proto | `docs/shuttles-roadmap.md` | Переименование: эскадрильи → челноки |
| SHU-1.1 | ✅ | core data | `docs/shuttles-roadmap.md` | Ангар космопорта |
| SHU-1.2 | ✅ | core proto | `docs/shuttles-roadmap.md` | Удар и возврат |
| SHU-1.3 | ✅ | core data | `docs/shuttles-roadmap.md` | Перехват |
| SHU-2.1 | ✅ | core data | `docs/shuttles-roadmap.md` | Носитель как мобильный космопорт |
| SHU-2.2 | ✅ | core srv proto | `docs/shuttles-roadmap.md` | Снос старой машинерии 2026-09-11 |
| SHU-2.3 | ✅ | core proto | `docs/shuttles-roadmap.md` | Вылет с ИДУЩЕГО носителя 2026-09-16 |
| SHU-3.1 | ✅ | proto | `docs/shuttles-roadmap.md` | Интерфейс 2026-09-10 |
| SHU-3.2 | ✅ | proto | `docs/shuttles-roadmap.md` | Бот умеет челноки 2026-09-09 |
| SHU-3.3 | ✅ | proto | `docs/shuttles-roadmap.md` | Носитель у бота 2026-09-15 |
| SHU-3.4 | ✅ | proto core data | `docs/shuttles-roadmap.md` | Наземная война бота: разведка, уверенность, высадка 2026-09-16 |
| SHU-3.5 | ✅ | proto data | `docs/shuttles-roadmap.md` | Гарнизон по развитости: подвоз и производство 2026-09-16 |
| SHU-4.1 | ✅ | proto | `docs/shuttles-roadmap.md` | Словарь: эскадра у мира, флот у кораблей 2026-09-10 |
| SHU-4.2 | ✅ | core data | `docs/shuttles-roadmap.md` | Эскадра как соединение ангара 2026-09-10 |
| SHU-4.3 | ✅ | proto | `docs/shuttles-roadmap.md` | Панель мира: эскадры как флоты 2026-09-10 |
| SHU-4.4 | ✅ | core | `docs/shuttles-roadmap.md` | Погоня: удар по движущейся цели 2026-09-13 |
| SHU-5.1 | ✅ | core data | `docs/shuttles-roadmap.md` | Общий трюм: шаттлы в трюме любого корабля |
| SHU-5.2 | ✅ | core data | `docs/shuttles-roadmap.md` | Десантный челнок строится с десантом |
| SHU-5.3 | ✅ | core | `docs/shuttles-roadmap.md` | Урон шаттлов между вылетами |
| SHU-5.4 | ✅ | core data | `docs/shuttles-roadmap.md` | Ремонтный ангар |
| SHU-5.5 | ✅ | proto | `docs/shuttles-roadmap.md` | Интерфейс фазы 5 |
| SHU-5.6 | ✅ | proto | `docs/shuttles-roadmap.md` | Бот и фаза 5 |
| SHU-5.7 | ✅ | core | `docs/shuttles-roadmap.md` | Подбитый шаттл слабее и медленнее |
| SHU-6.1 | ✅ | core proto | `docs/shuttles-roadmap.md` | Радиус на виду |
| SHU-6.2 | ✅ | core data | `docs/shuttles-roadmap.md` | Патруль в точке |
| SHU-6.3 | ✅ | proto | `docs/shuttles-roadmap.md` | Патруль в интерфейсе |
| SHU-6.4 | ✅ | core | `docs/shuttles-roadmap.md` | Перебазирование и посадка без базы |
| SHU-6.5 | ✅ | proto | `docs/shuttles-roadmap.md` | Перебазирование в интерфейсе |
| SHU-6.6 | ✅ | core proto srv | `docs/shuttles-roadmap.md` | «Держать патруль» вместо дежурного вылета |
| SHU-6.7 | ✅ | core | `docs/shuttles-roadmap.md` | Обзор в круге патруля |
| SHU-6.10 | ✅ | core proto | `docs/shuttles-roadmap.md` | Чужой патруль в обзоре |
| SHU-6.12 | ✅ | core | `docs/shuttles-roadmap.md` | Патруль союзника — глаза и в сети |
| SHU-6.8 | ✅ | proto | `docs/shuttles-roadmap.md` | Бот: патруль и перелёт |
| SHU-6.9 | ✅ | data | `docs/shuttles-roadmap.md` | Баланс фазы 6 |
| SHU-6.11 | ✅ | core proto | `docs/shuttles-roadmap.md` | Удар шаттлов на карте и в журнале |
| SHU-6.13 | ✅ | core | `docs/shuttles-roadmap.md` | Эскадра в воздухе: приказы |
| SHU-6.14 | ✅ | proto | `docs/shuttles-roadmap.md` | Эскадра в воздухе: выделение и карточка |
| SHU-6.15 | ✅ | data | `docs/shuttles-roadmap.md` | Авиация медленнее, круг патруля меньше |
| SHU-6.16 | ✅ | core proto | `docs/shuttles-roadmap.md` | Чужой вылет в полёте: глазами и радаром |
| SHU-6.17 | ✅ | core data proto | `docs/shuttles-roadmap.md` | Заправка у эскадры вместо запаса вылетов базы |
| SHU-6.18 | ✅ | core proto | `docs/shuttles-roadmap.md` | Патруль бросается на цель, круг патруля — радар |
| SHU-6.19 | ✅ | core data proto | `docs/shuttles-roadmap.md` | Закрытое небо над звездой и чёрной дырой |
| ST-3.1 | ✅ | core | `docs/steward-roadmap.md` | Ядро: доля потерь по прогнозу + трипваер «враг близко» |
| ST-3.2 | ✅ | srv proto | `docs/steward-roadmap.md` | Драйвер: эвакуация под угрозой (поза defend) |
| ST-3.3 | ✅ | core srv proto | `docs/steward-roadmap.md` | Поза «Активная оборона» — контрудар при приемлемых потерях |
| ST-2.1 | ✅ | core srv proto | `docs/steward-roadmap.md` | Guard-режим: точки удержания |
| ST-2.2 | ⏳ | srv core | `docs/steward-roadmap.md` | PvE-экспансия (платный тир) |
| ST-2.3 | ⏳ | srv | `docs/steward-roadmap.md` | Сим-гейт по порогу потерь |
| ST-3.4 | ✅ | srv proto | `docs/steward-roadmap.md` | Анти-шаттл гистерезис эвакуации |
| THREAT-HUD | ✅ | proto | `docs/steward-roadmap.md` | «Враг у ваших рубежей» — трипваер живому игроку |
| ST-2.4 | ✅ | core srv cli | `docs/steward-roadmap.md` | SITREP (журнал решений + утренний рапорт) |
| ST-2.5 | ⏳ | srv | `docs/steward-roadmap.md` | Мета-гейт тиров (free / paid) |
| TT-0.1 | ✅ | data core | `docs/tech-tree-roadmap.md` | Ветки branch |
| TT-0.2 | ✅ | data core | `docs/tech-tree-roadmap.md` | День-гейт dayGate |
| TT-0.3 | ✅ | data core | `docs/tech-tree-roadmap.md` | Условия conditions[] |
| TT-1.1 | ✅ | core | `docs/tech-tree-roadmap.md` | Правило доступности |
| TT-1.2 | ✅ | core | `docs/tech-tree-roadmap.md` | Исследование → завершение (reuse) |
| TT-1.3 | ✅ | core | `docs/tech-tree-roadmap.md` | Слоты исследований (РЕШЕНО: 2 → до 3) |
| TT-2.1 | 🔒 | srv core | `docs/tech-tree-roadmap.md` | Анлок узлов уровнем аккаунта |
| TT-3.1 | ✅ | cli | `docs/tech-tree-roadmap.md` | Вкладки веток + состояния узлов |
| TT-4.1 | 🔶 | data core | `docs/tech-tree-roadmap.md` | Слот учёного + выбор на старте |
| TT-4.2 | ⏳ | data core | `docs/tech-tree-roadmap.md` | Капстоун: супер-юнит / особое здание (лейт-гейм) |
| TT-4.3 | ✅ | data core | `docs/tech-tree-roadmap.md` | Учёный «+слот» |
| TT-5.1 | ✅ | data | `docs/tech-tree-roadmap.md` | Исследование окупается 2026-12-10 |
| TT-5.2 | 🔶 | data core proto | `docs/tech-tree-roadmap.md` | Капстоун индустрии «Звёздная кузня» |
| TT-5.3 | ⏳ | data core | `docs/tech-tree-roadmap.md` | Капстоун космоса «Левиафан» |
| TT-5.4 | ⏳ | data core | `docs/tech-tree-roadmap.md` | Капстоун ракет «Орбитальная пушка» |
| TT-5.5 | ⏳ | core | `docs/tech-tree-roadmap.md` | Капстоун земли «Планетарный щит» |
| TT-5.6 | ⏳ | data core | `docs/tech-tree-roadmap.md` | Капстоун шаттлов «Улей» |
| TT-5.7 | ⏳ | core | `docs/tech-tree-roadmap.md` | Капстоун командования «Имперский указ» |
| TEC-0 | ✅ | docs | `docs/time-economy-roadmap.md` | Модель экономики времени и резолюции владельца |
| TEC-1 | ✅ | data core | `docs/time-economy-roadmap.md` | Матрица времени: опоры в данных |
| TEC-1.1 | ✅ | data | `docs/time-economy-roadmap.md` | Вес энергии под пол цены рынка партии |
| TEC-2 | ✅ | docs | `docs/time-economy-roadmap.md` | Сверка нынешних цен основной игры в ЭЧ |
| TEC-3 | ✅ | core | `docs/time-economy-roadmap.md` | Ускорение очередей: правила ядра |
| TEC-3.1 | ✅ | srv sec | `docs/time-economy-roadmap.md` | Списание ◆ за ускорение на сервере |
| TEC-3.2 | ✅ | proto | `docs/time-economy-roadmap.md` | Кнопки ускорения и остаток бюджета |
| TEC-4 | ✅ | core srv proto | `docs/time-economy-roadmap.md` | Ресурсы за ◆ в партии |
| TEC-5 | ✅ | srv data | `docs/time-economy-roadmap.md` | Карточки в инвентаре аккаунта |
| TEC-6 | ✅ | core srv proto | `docs/time-economy-roadmap.md` | Применение карточки в партии |
| TEC-7 | ✅ | srv data proto | `docs/time-economy-roadmap.md` | Дневные задания дают карточки |
| TEC-8 | ✅ | srv data proto | `docs/time-economy-roadmap.md` | Реклама за карточку ускорения |
| TEC-9 | ✅ | srv | `docs/time-economy-roadmap.md` | Заработанные карточки на аукционе |
| TEC-9.1 | ✅ | proto | `docs/time-economy-roadmap.md` | Полка «Карточки» на аукционе |
| TEC-10 | ✅ | srv data | `docs/time-economy-roadmap.md` | Цены пакетов ◆ в ₽ / $ / € и первая покупка |
| TEC-11 | ✅ | srv | `docs/time-economy-roadmap.md` | [tools] — Телеметрия «часы до цели» |
| VET-1 | ✅ | core | `docs/unit-medals-roadmap.md` | Вклад стека в залп перестаёт выбрасываться |
| VET-2 | ✅ | core | `docs/unit-medals-roadmap.md` | Счётчики ветерана на стеке |
| VET-3 | ✅ | core data | `docs/unit-medals-roadmap.md` | Грейды и пороги |
| VET-4 | ✅ | core data | `docs/unit-medals-roadmap.md` | Выплата, растущая со степенью |
| VET-5 | ✅ | proto cli | `docs/unit-medals-roadmap.md` | Медали в карточке юнита |
| VET-6 | ✅ | core data proto cli | `docs/unit-medals-roadmap.md` | Сила ветерана — правило хоста, и у неё есть корпус |
| VET-7 | ✅ | proto | `docs/unit-medals-roadmap.md` | Выплата за медали в итог забега |
| VET-8 | ✅ | proto | `docs/unit-medals-roadmap.md` | Песочница прототипа платит за медали |
| YAG-0.1 | ✅ | docs | `docs/yandex-games-roadmap.md` | Сверить требования с первоисточником 2026-09-22 |
| YAG-0.2 | ✅ | docs | `docs/yandex-games-roadmap.md` | Сверить страницы SDK с первоисточником 2026-09-22 |
| YAG-1.1a | ✅ | proto | `docs/yandex-games-roadmap.md` | Контракты GamePlatform и WebPlatformAdapter |
| YAG-1.1b | ✅ | proto | `docs/yandex-games-roadmap.md` | Платформенная цель сборки и раскладка архива 2026-09-22 |
| YAG-1.1c | ✅ | proto | `docs/yandex-games-roadmap.md` | В архиве площадки — только Sector Zero 2026-09-23 |
| YAG-1.1d | ✅ | proto | `docs/yandex-games-roadmap.md` | В архиве — тексты одного языка 2026-09-24 |
| YAG-1.2 | ✅ | proto | `docs/yandex-games-roadmap.md` | YandexGamesAdapter: инициализация и жизненный цикл 2026-09-22 |
| YAG-1.2a | ✅ | proto | `docs/yandex-games-roadmap.md` | Разметка геймплея на забеге 2026-09-22 |
| YAG-1.4 | 🔶 | proto | `docs/yandex-games-roadmap.md` | Гость и повышение до аккаунта площадки 2026-09-23 |
| YAG-2.1 | ✅ | proto | `docs/yandex-games-roadmap.md` | PortableMetaSave: компактный дескриптор забега 2026-09-23 |
| YAG-2.2 | ✅ | proto | `docs/yandex-games-roadmap.md` | PlatformSave в адаптере Яндекса 2026-09-24 |
| YAG-3.1 | ✅ | proto | `docs/yandex-games-roadmap.md` | PlatformAds в адаптере Яндекса |
| YAG-3.2 | ✅ | proto | `docs/yandex-games-roadmap.md` | Четыре добровольных placement'а |
| YAG-4.1 | ⏳ | srv | `docs/yandex-games-roadmap.md` | Эндпойнт проверки подписи |
| YAG-4.2 | 🔒 | proto | `docs/yandex-games-roadmap.md` | PlatformIAP в адаптере Яндекса |
| YAG-4.3 | ✅ | srv proto | `docs/yandex-games-roadmap.md` | Где живёт кошелёк Суверенов — решение до покупок 2026-09-25 |
| YAG-4.4 | ✅ | proto cli | `docs/yandex-games-roadmap.md` | Печать профиля: правка руками не приживается 2026-09-25 |
| YAG-4.5 | ⏳ | cli | `docs/yandex-games-roadmap.md` | Журнал кошелька Суверенов |
| YAG-4.6 | 🔒 | srv | `docs/yandex-games-roadmap.md` | Кошелёк на сервере |
| YAG-5.1 | 🔶 | proto | `docs/yandex-games-roadmap.md` | PlatformAnalytics: словарь событий |
| YAG-5.2 | 🔶 | docs proto | `docs/yandex-games-roadmap.md` | Карточка игры и подача в модерацию 2026-09-24 |
| YAG-6.1 | ⏳ | proto | `docs/yandex-games-roadmap.md` | Серверное время для суток витрины и дневных лимитов |
| YAG-6.2 | ✅ | proto | `docs/yandex-games-roadmap.md` | Пауза площадки: что делает мир 2026-09-24 |
| YAG-6.3 | ✅ | proto | `docs/yandex-games-roadmap.md` | Удалённый конфиг баланса 2026-09-26 |
| YAG-6.4 | ✅ | proto | `docs/yandex-games-roadmap.md` | Кнопка «назад» и выход 2026-09-24 |
| YAG-7.1 | ✅ | proto | `docs/yandex-games-roadmap.md` | Долгий тап, меню под сообщениями, единицы в угрозах 2026-09-25 |
| YAG-7.2 | ✅ | proto | `docs/yandex-games-roadmap.md` | Карточка обучения закрывает стартовый флот на 1024×576 2026-09-25 |
| YAG-7.3 | ✅ | proto | `docs/yandex-games-roadmap.md` | На старте забега — служебная строка дипломатии 2026-09-25 |
| ZTP-1.1 | ✅ | srv | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Версия сборки на /health |
| ZTP-1.2 | ✅ | ops | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Агент автообновления на хосте |
| ZTP-1.3 | ✅ | ops | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Журнал выкаток |
| ZTP-1.4 | ✅ | docs | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Доки и ручные шаги вне репо |
| ZTP-1.5 | ✅ | ops srv sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Автодоставка подписанной TLS-пары |
| ZTP-2.1 | ⏳ | ops | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Закрыть сборку на хосте |
| ZTP-2.2 | ⏳ | ops sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Желаемая версия в репо (GitOps) |
| ZTP-2.3 | ⏳ | docs sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Владельцы зон |
| ZTP-3.1 | ⏳ | ops | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Несекретный конфиг в репо |
| ZTP-3.2 | 🔒 | ops sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Секреты зашифрованными в репо (SOPS + age) |
| ZTP-3.3 | ⏳ | srv | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Ручные операции с БД → админ-команды |
| ZTP-4.1 | ⏳ | ops | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Идемпотентная настройка хоста |
| ZTP-4.2 | 🔒 | ops sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Автоматическая проверка дрейфа |
| ZTP-4.3 | ⏳ | ops sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Break-glass доступ |
| ZTP-4.4 | ⏳ | ops sec | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Docker без root и контейнеры без root |
| ZTP-5.1 | 🔒 | ops | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Откат по метрикам |
| ZTP-5.2 | 🔒 | srv | `docs/zero-touch-prod/zero-touch-prod-roadmap.md` | Выкатка без разрыва матчей |
