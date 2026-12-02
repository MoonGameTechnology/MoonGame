# Сезон «Пограничный флот»: задание на арт

Решение владельца 2026-12-01: портрет офицера сезона и медаль сезона генерируются отдельно.
До этого игра показывает временные картинки:

- `game-client/assets/season-portrait.svg` — портрет (косметика `frontier_officer_portrait`,
  1-й уровень пропуска);
- `game-client/assets/season-medal.svg` — медаль сезона (`medal:<сезон>:<степень>`: III на
  25-м уровне, II на 50-м, I на 50-м с пропуском). Степень рисует игра поверх медали.

Готовый файл кладётся вместо временного, а импорт в `game-client/src/profileArt.ts`
(`LOOK_PORTRAITS`, `SEASON_MEDAL`) меняется на новый путь. Код и данные больше трогать
не нужно. Рамку портрета и баннер профиля игра рисует сама стилями (`game-client/profile.css`,
`.look-frame` и `.look-banner`), для них арт не нужен.

## Портрет офицера сезона

Формат как у 40 портретов профиля (`art/profile/portrait-NN.webp`,
[описание и промпты](../player-profile/portraits.json)): квадрат 768 × 768, WebP с прозрачным
фоном. Положение головы и плеч такое же, потому что медали на мундир игра вешает по общей
разметке. Левая сторона груди (правая для зрителя, x 55–82 %, y 60–88 %) — ровная ткань без
деталей.

Промпт (тот же шаблон, что у портретов 11–40, плюс сезонная примета):

> Use case: stylized-concept. Asset type: one new selectable player avatar for the Averion
> space strategy game. Input image 1 is STYLE, UNIFORM and FRAMING REFERENCE ONLY, do not
> copy its person's identity. Primary request: one entirely new fictional adult space
> officer of the frontier fleet. Match the reference's realistic painterly 3D finish, detailed
> natural skin and credible dark navy woven officer jacket with restrained thin teal seam
> piping, plus a thin muted-gold trim along the collar edge (the season's mark). Same
> front-facing upright pose, shoulders square, direct eye contact, calm confidence. Square full
> upper torso portrait, top of head near 5%, chin near 40%, collar ends near 55%, both
> shoulders visible and torso continues to bottom. Wearer's left breast (viewer's right,
> x55–82%, y60–88%) must be flat uninterrupted dark fabric without seams, buttons, pockets or
> decorations, so small medals can later be pinned there by the UI. Same neutral soft key light
> and slight cool rim. Clean transparent alpha background. No scene, no rectangle behind
> person. No existing medals, badges, insignia, rank markings, logos, text, numbers, jewelry,
> weapons, hands, props, hats or helmets. One person only, no grid or collage. Subject: a
> weathered 50-year-old border-fleet commander, short dark hair greying at the temples, a
> faint scar across one eyebrow, steady grey eyes.

Референс — `art/profile/portrait-01.webp`.

## Медаль сезона

Формат как у отдельных медалей `game-client/assets/contribution-medal.svg` и
`tutorial-medal.svg`: сетка 180 × 240, лента сверху, где начало ленты — x 0,5, y 0,055 от
клетки (по нему игра выравнивает медали на мундире). Подойдёт и SVG, и PNG/WebP с прозрачным
фоном. Цвета сезона: золото (`--cur-sovereigns`) и бирюза (`--cyan`). Одна картинка на все три
степени: степень (III, II, I) игра пишет поверх.

## Медаль «Уважение командоров»

Решение владельца 2026-12-02: медаль за лайки других игроков после сетевых матчей (10 / 100 /
1000). Временная картинка — `game-client/assets/respect-medal.svg` (`RESPECT_MEDAL` в
`profileArt.ts`). Формат тот же, что у медали сезона: сетка 180 × 240, лента сверху (начало
ленты — x 0,5, y 0,055 клетки), одна картинка на три степени — степень игра пишет поверх.
Тема — признание соратников: лавровая ветвь или рукопожатие, серебро и фиолетовая лента.
