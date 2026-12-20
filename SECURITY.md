# Security Policy · Политика безопасности

Averion: Galactic War is a real-time multiplayer strategy game for browsers and
Android. Эта политика относится к основной игре Averion: Galactic War.

## Reporting a vulnerability · Как сообщить об уязвимости

**Please do NOT open a public issue, PR, or discussion for a security
vulnerability.** **Пожалуйста, НЕ создавайте публичный issue / PR / discussion
для уязвимости** — это раскроет её раньше, чем выйдет исправление.

[Report a vulnerability privately · Отправить приватный отчёт](https://github.com/MoonGameTechnology/MoonGame/security/advisories/new)

В форме GitHub укажите, где заметили проблему, на что она влияет и как её
воспроизвести. Для игровой ситуации пригодятся версия игры и номер матча.
Не отправляйте пароли, токены и персональные данные других игроков.

Please include, where possible:

- affected component (file path / HTTP endpoint / action type) and the
  version or commit SHA;
- impact and a minimal reproduction (PoC);
- for **game-integrity** exploits (cheat / resource duplication / economy
  abuse / anti-bot bypass) — reproduction steps plus the match/account context.

## Scope · Область

**In scope:**

- Server (`packages/server`), the action gate (`packages/action-layer`), the
  deterministic simulation (`packages/shared-core`), the client
  (`packages/client`, `game-client/`), the Android wrapper (`mobile/`), and the
  CI/CD workflows + infrastructure-as-code under `.github/` and `deploy/`.
- Game-integrity issues: server-authority bypass, fog-of-war / hidden-state
  leaks, resource or item duplication, economy abuse, anti-bot / anti-alliance
  bypass, and action-gate / idempotency / sequence-gate bypass.

**Out of scope** (unless chained into real, cross-account impact):

- Issues only reachable by tampering with your OWN local client, `localStorage`,
  or session (self-XSS);
- purely informational scanner/best-practice notes;
- volumetric DDoS, social engineering, and physical attacks.

## Response · Реакция

We are a small team on a pre-release project, so we work best-effort: expect an
acknowledgement within a few days. We triage, fix on a private branch, ship the
release, and — with your consent — credit you in the published advisory. There is
no paid bounty program yet, but coordinated disclosure is genuinely appreciated.

## Our security posture · Наша защита

See the [security overview](docs/security/overview.md) for the controls in place
across player accounts, multiplayer matches, operations and software releases.

[Обзор защиты Averion](docs/security/overview.md) описывает действующие меры.
Дополнительно см. [модель угроз](docs/security-a06.md) и [проверки при сборке](docs/security/pipeline.md).
Планы развития собраны в дорожных картах [безопасной разработки](docs/secure-sdlc-roadmap.md),
[серверного окружения](docs/secure-environment-roadmap.md) и
[честной игры](docs/game-integrity-roadmap.md).

Thank you for helping keep Averion and its players safe.
