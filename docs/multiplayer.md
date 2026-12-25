# Multiplayer slice

This is the server-authoritative multiplayer slice (Stage 3; the critical path to an online session is closed). **Implemented and code-verified:** per-player fog-of-war deltas (filtered before broadcast) + event visibility filtering; durable, bounded, rate-limited idempotency receipts; a Postgres match/receipt store with strict commit-before-broadcast; a **v1 offline scheduler** (`MatchRoom.tick()`/`msUntilNextEvent()` + `clockDriver.ts`) so the world advances 24/7 with nobody connected; a **multi-match registry** with hibernation (`LazyRoomRegistry`); JWT join-token auth + Origin allowlist at the WS handshake (opt-in via env); and the `@void/action-layer` gate (envelope validation → payload schemas → authorization → dedup → sequence) in front of the reducer. The `pnpm dev:server` entry (`packages/server/src/main.ts`) hosts all of it; auth/gate switch on via `AUTH_JWT_SECRET`/`GATE=1`. **Still missing for production:** OIDC identity on create/join, the durable cross-process scheduler (pg-boss, v2), and TLS termination in front. (The envelope client exists: `MultiplayerClient` self-configures on the `welcome.gated` handshake and wraps every intent in an `action.v1` envelope — SV-1.1-live.) The live, code-verified status is in `state.md`.

## What exists now

- `@void/server` exposes `MatchRoom` — an in-memory authoritative room around a `shared-core` `Kernel` and `GameState`.
- Clients connect through `createMultiplayerServer()` over WebSocket at:
  `ws://host:port/matches/<matchId>?player=<playerId>`.
- A connected player receives a full authoritative snapshot:
  `welcome { matchId, playerId, seq, serverTime, state }`.
- Client actions are submitted as:
  `action { action: Action }`.
- The room serializes action handling:
  `advanceTo(serverNow)` → authorize player/action owner → `applyAction()` → broadcast a `delta`.
- Broadcasts are **deltas**, not full snapshots: only the entities/fields that changed since the room's last broadcast (a full `state` is sent only on join and idempotent resync). The codec lives in `shared-core` (`diffState`/`applyDelta`), so the client reconstructs state from `welcome` + deltas; `applyDelta(prev, diffState(prev,next))` deep-equals `next`.
- Retried action IDs are idempotent: the same action ID is not applied twice (the retry gets a full `state` resync).
- Cross-player spoofing is rejected with `E_FORBIDDEN`.
- Durable commands commit their snapshot and receipt together through `commitMatch`:
  one PostgreSQL transaction, or one synchronous publication of prepared memory values.
  A receipt-write failure rolls back the snapshot; unsupported or mismatched adapter
  pairs fail closed. Tick-only snapshot saves retain their ordinary optimistic path.
- An awaited arsenal read rechecks its connection before syncing ownership or applying
  the original command. A transient read failure releases the reserved sequence number
  and returns `E_UNAVAILABLE`, allowing the same command to be retried.
- Explicit seat release clears that seat's buffered direct messages before another
  account can inherit its backlog. Ordinary disconnect/logout keeps the seat and history.
- `@void/client` exposes `MultiplayerClient`, a small transport adapter that sends actions and consumes `welcome`/`state`/`delta`/`rejection` messages (applying deltas onto its last snapshot).

## Running a two-player test

A runnable dev harness boots the **real** simulation core (the full base-module
manifest) as a two-player match — `green` and `red`, each with a homeworld and an
idle fleet — and serves it over WebSocket. State is in-memory and the `?player=`
handshake is unauthenticated, so this is for local testing, not production.

```bash
pnpm dev:server                          # 127.0.0.1:8787, match id "dev"
HOST=0.0.0.0 PORT=9000 pnpm dev:server   # reachable from other LAN devices
```

It prints the connect URLs and a health route:

```
health : http://127.0.0.1:8787/health
green  : ws://127.0.0.1:8787/matches/dev?player=green
red    : ws://127.0.0.1:8787/matches/dev?player=red
```

Connecting as an unknown player is refused at the upgrade (HTTP 403). For a test
across the internet, bind `HOST=0.0.0.0` and tunnel the port, or host the server
(see the [production deployment guide](../deploy/README.md)).

The wire is covered headlessly by `packages/server/src/scenario.test.ts` (part of
`pnpm test`): it connects two real WebSocket clients to the dev match, has each
issue a `fleet.orbit` order, and asserts every action is broadcast to **both**
peers and that a peer reconstructs the exact authoritative state from `welcome` +
deltas. The construction (data loader + `createDevMatch`) lives in
`packages/server/src/scenario.ts`, reused by both the runner and the test.

## Playing the real game client together

The section above connects to a minimal core harness (`dev:server`, green/red). To
play the **actual game client** — the map, the HUD, the whole console — as a
multiplayer session, use the game client dev server. It hosts the game client's _own_
world (same `kernel` + `data` + `newGame()`), takes its seats from the map (the default
`duel-1` has two chairs; a match created from the browser can pick any of the six maps,
2–50 chairs), and **serves the game HTML at `/`** so peers need no file at all. While entry is open, free seats develop and fortify their capitals
without reserving a place or creating a bot account.

### One command to host

```bash
pnpm host        # builds the game client HTML, serves it + the match on 0.0.0.0:8788
```

It prints the URLs and detects your LAN IP, e.g.:

```
  game   : http://localhost:8788/   (player client · dev client with test tools: http://localhost:8788/dev)
  map    : duel-1 — 2 claimable chairs; empty chairs are AI-driven
  Multiplayer test:
   • You:     open http://localhost:8788/   → enter a callsign → join
   • Friends: open http://192.168.1.23:8788/  → enter unique callsigns → join
```

(Under the hood that's `pnpm run build:game` + `HOST=0.0.0.0 pnpm dev:game-server`;
`PORT=… pnpm host` changes the port.)

`/` serves the **player client** (`dist/void-dominion-player.html`): no dev test
mode, no single-player skirmish, no time-acceleration controls — a regular player
lands on the welcome screen, enters a callsign and picks a running session from
the match browser. The full **dev client** (everything, including «Тесты» and the
local skirmish) stays at **`/dev`** for the host.

The game opens on a **connect overlay**:

- **Single player** — the local skirmish vs the AI (dev client only).
- **Connect** — the server URL is **pre-filled from the page's origin**, so just
  enter a unique callsign and join. The server assigns the first free chair and
  maps that callsign back to the same chair on reconnect. The URL is remembered
  (the APK reconnects in one tap).

```bash
pnpm host                    # one session on the default map
MATCHES=3 pnpm host          # seed three independent sessions in ONE process
```

The map owns the seat count and the sides: `duel-1` 2, `ffa-4` 4, `team-2v2` 4,
`team-3v3` 6, `ffa-20` 20, `ffa-50` 50. `TEAMS` (`ffa`, `1v1`…`5v5`, `pve`) is a legacy
setting: it seats only the retired maps that old saved sessions still use
(`networkSeats` in `game-client/src/matchSetup.ts`).

`MATCHES=N` (default 1, up to 16) seeds N sessions on an EMPTY store — the first keeps
the historical id `proto`, the rest get random eight-digit ids; after that the store,
not the variable, lists the sessions (ADDR-1). Every one appears in the in-game match
browser («Доступные»), players pick a row; each session runs from the moment it is created (SES-2.1, Iron Order
model — no lobby, no host, no Start press: a join lands in a live world), with its
own empty-seat AI and its own durable snapshot, so a restart resumes them all.
`TIME_SCALE` applies to every session alike.

Unsupported `TEAMS` values fail at startup. A durable saved match keeps its
original roster; remove the saved `proto` snapshot or use an empty database before
expecting a new mode.

### Path A — same Wi-Fi, zero install (easiest)

1. Host runs `pnpm host` and reads off the local and LAN URLs.
2. **You** open the `localhost` URL and enter a callsign.
3. **Friends** on the same Wi-Fi open `http://<LAN-IP>:8788/` and enter
   different callsigns.
4. Everyone lands straight in the running world — the session clock started when
   the server created it. (If a friend can't reach it, allow port 8788 through
   the host's firewall.)

### Path B — same Wi-Fi, via the APK

The Capacitor APK (`mobile/`) wraps this same game client and ships net mode built in;
the debug build allows cleartext (`usesCleartextTraffic`), so it connects over plain
`ws://` on a LAN — no tunnel needed.

1. Host runs `pnpm host`.
2. Get the APK — for regular players use the **player** build:
   https://github.com/MoonGameTechnology/MoonGame/releases/download/player/void-dominion-player.apk
   (dev build with test tools: the `alpha` release, or the
   `void-dominion-debug-apk` / `void-dominion-player-apk` CI artifacts from
   **Actions → "Android APK (Averion)"**).
3. Players sideload it. In the overlay each types `ws://<host-LAN-IP>:8788` (the
   host can use `ws://localhost:8788`), enters a unique callsign, and connects.

### Path C — remote friend (different network)

Keep `pnpm host` running and expose the port with a tunnel — it gives a `wss://` URL
that works from anywhere (and from a mobile WebView):

```bash
cloudflared tunnel --url http://localhost:8788   # or: ngrok http 8788
```

Every player (browser **or** APK) pastes the printed
`wss://…trycloudflare.com` URL and enters a unique callsign.

Keep the server (and tunnel) running for the session — state is in-memory, so a restart
loses the match. Do **not** leave an unauthenticated server tunnelled long-term (enable
the JWT handshake — `AUTH_JWT_SECRET`, SE-0.1 — for anything beyond a throwaway session).

### Path D — hosted, truly "just a link" (no local server)

Deploy the server once and share its HTTPS URL; players need no local server.
Use the [production deployment guide](../deploy/README.md): provision durable
PostgreSQL and separate runtime/migration roles, configure authentication and TLS,
and provide a real independent backup/restore readiness verifier before starting
the stack through its launcher. The image serves the game at `/`; the overlay
auto-fills same-origin `wss://`.

The former free Render one-click blueprint has been removed: it did not provision
the durable database, restricted roles or host recovery preflight now required by
`PROD=1`. A bare `docker run -p 8788:8788` also refuses incomplete production
configuration. Managed hosting needs an equivalent verified deployment workflow;
there is no supported one-click Render path in this repository. Keep `PROD=1` for
public hosting.

### Troubleshooting — "the server won't open / we can't connect"

First, on the host machine run the one-command preflight — it names the problem:

```bash
pnpm doctor   # is the port bindable? which of my IPs are reachable? what URL do I share?
```

It enumerates every IPv4 and classifies each (loopback / **vm-nat** / link-local /
**cgnat** / lan / public), flags a loopback-only bind, and either prints the exact URL
to share or tells you to tunnel when nothing is reachable. The server itself prints the
same warning at boot when the only address it can advertise is a dead end (e.g. a
VirtualBox `10.0.2.x`). If you're still stuck, walk this top-to-bottom and stop at the
first failing step:

1. **Launched the right way?** Use `pnpm host` (binds `0.0.0.0`); **never**
   `pnpm dev:game-server` for a LAN test (it binds `127.0.0.1` = loopback only,
   so only the host machine can connect — the literal "works for me, friend can't join").
   On Windows the POSIX prefix `HOST=0.0.0.0 pnpm …` is **ignored** — use `pnpm host`, or
   PowerShell `$env:HOST='0.0.0.0'; $env:PORT='8788'; pnpm dev:game-server`.

2. **Did the port open?** On the host: `curl -sS http://localhost:8788/health` → expects
   `{"ok":true,…}`. If it refuses, read the console: an esbuild `[ERROR]` (no banner) means
   fix the bundle / `pnpm install`; a clean `Port 8788 is already in use` means a stale
   server holds it — free it (`PORT=8789 pnpm host`, or kill the old process: Linux
   `lsof -tiTCP:8788 -sTCP:LISTEN | xargs -r kill`; Windows `netstat -ano | findstr :8788`
   then `taskkill /PID <pid> /F`).

3. **Reachable from another box?** From a _second_ device on the same network:
   `curl -sS http://<host-ip>:8788/health`. Connection **refused** ⇒ loopback-only bind
   (step 1). **Timeout** ⇒ a firewall is dropping 8788 — open it: Linux
   `sudo ufw allow 8788/tcp`; Windows (elevated PowerShell)
   `New-NetFirewallRule -DisplayName "Void 8788" -Direction Inbound -Protocol TCP -LocalPort 8788 -Action Allow`.

4. **Is the IP you're sharing even routable?** A `10.0.2.x`/`10.0.3.x` (VM-NAT), `169.254.x`
   (link-local), or any `192.168.x`/`10.x`/`172.16–31.x` (private LAN) address works **only**
   on the same LAN — **never** for a friend on another network. A `100.64–127.x` address is
   carrier-grade NAT, unreachable inbound even with port-forwarding. For a remote friend, go
   to step 6.

5. **Public-IP host (e.g. the friend's Windows box):** after `pnpm host` + the firewall rule,
   the router must **port-forward** TCP 8788 → that PC's LAN IP, and the WAN IP must be a real
   public one. Check for CGNAT: compare the router's WAN IP to `curl -s https://api.ipify.org`
   — if they differ, port-forwarding can't work; tunnel instead (step 6). From the other side:
   `nc -vz <public-ip> 8788` (Linux) / `Test-NetConnection <public-ip> -Port 8788` (Windows).

6. **Remote friend / VM-NAT / CGNAT → tunnel** (dials outbound, ignores NAT & firewalls).
   This is the recommended path for anyone not on your LAN (see Path C / Path D above):
   `cloudflared tunnel --url http://localhost:8788` and share the printed `https://…` URL.

7. **Page loads but the WebSocket won't connect?** Open DevTools → Console/Network (filter WS).
   A **403** on raw `?player=` means the id is not a seat of that match (the default
   `duel-1` has `p1`–`p2`); normal clients should enter a callsign instead.
   A **404** means a stray path — the connect field wants an **origin only** (`ws://host:8788`),
   not a `/matches/…` URL. A **mixed-content** block means an `https` page tried `ws://` — the
   overlay now auto-upgrades to `wss://`, but a stale saved value can linger:
   `localStorage.removeItem('void.server')` then reload.

### Sessions run from creation — no lobby (SES-2.1)

The Iron Order model: a session's world clock starts when the server CREATES the
session and never freezes — there is no lobby, no host role and no Start press.
However you connect, you land in the live world (the match browser shows which
game day each session is on). Until a seat is claimed, the host places at most one order per two game hours.
It pays normal prices, keeps at least half of each resource per order and improves five
economic buildings up to level 2. At the capital it can research field fortifications
and militia training, build one level 1 fort and barracks and train one militia at a time.
The garrison target scales with local development within the strength of seven to eight
militia. Existing ground troops and the fort's defenders count toward it. Orders use
ordinary timers and survive handover along with the remaining balance and units.

For confirmed human seats the host waits five real days from the last disconnect in
this match. The same helper then runs until the owner reconnects. Every subsequent
disconnect starts a fresh interval. The deadline survives restarts through the server's
match clock and is independent of simulation speed. Corporate battles keep their own rules.

### Net mode: one rule set

Single-player, the game client host and the production entry run the same kernel (one module
list, `GAME_MODULES`), so a rule that works offline works on the server:

- **Capture:** orbit **near** → **assault**; walking into an undefended neutral sector takes
  it on arrival — a kernel rule (`captureOnArrival`), not a client shortcut.
- **Builds:** the build queue lives in the core (`construction.queued` / `construction.started`),
  so a queued order keeps running while the player is offline.
- **Capital defense** never moves troops, starts wars, signs treaties or spends premium items.
  A live player commands their own seat unless they explicitly delegate it to the Steward.

## Preparing for a live multiplayer test

### Automated production-like rehearsal (no public IP required)

Before inviting people, run the real WebSocket/action-gate path locally:

```bash
pnpm run rehearsal
```

The rehearsal starts an ephemeral authoritative server, connects four JWT-authenticated
clients, submits their gated actions concurrently with configurable outbound latency,
re-delivers one action to verify idempotency, reconnects a seat, and sends one schema-valid
sample of **every** `CLIENT_ACTION_TYPES` entry through WebSocket → envelope parser → gate →
authoritative reducer. Both a successful apply and a game-rule rejection prove traversal;
`E_BAD_PAYLOAD`/`E_UNKNOWN_ACTION` or catalog drift fail the run. It then recreates the server
from the snapshot and receipts accepted by a delayed commit-before-broadcast persistence
seam. Every live client reconstructs the whole catalog's successful changes from deltas;
before and after restart, the rehearsal compares all client states with their authoritative
fog views and fails on a leaked enemy fleet or state-hash mismatch. Every counter in the
printed report is measured, not assumed; a broken invariant prints `result … FAIL` with the
reason and exits `1`.

```bash
PLAYERS=10 LATENCY_MS=200 PERSIST_DELAY_MS=50 TIMEOUT_MS=20000 pnpm run rehearsal
```

`PLAYERS` is 2–10. All delay values are non-negative milliseconds. This is deliberately
self-contained: it needs neither a white IP nor Docker/Postgres and therefore verifies the
**wire/persistence protocols**, not every mechanic's successful game-state setup, the
PostgreSQL adapter or a real process crash. Focused module tests remain the source of truth for
success semantics of each rule. The ordinary CI
suite exercises the PostgreSQL store when `DATABASE_URL` is present; the manual checklist
below remains the acceptance test for an actual database restart, mobile backgrounding and
an internet tunnel.

**Seat more than two players.** `createDevMatch(data, { players: ['green', 'red', 'blue', 'gold'] })`
seats N players — each gets a homeworld (spread around the neutral `nexus`) and an idle fleet
`<id>_1`. The default is `['green', 'red']`.

**Expose the server.**

- _Same machine:_ open two browser contexts (two tabs / a private window) as `green` and `red`.
- _LAN (two devices):_ `HOST=0.0.0.0 PORT=9000 pnpm dev:server`, then dial
  `ws://<this-machine-LAN-IP>:9000/matches/dev?player=green`.
- _Internet (throwaway):_ tunnel the port — `cloudflared tunnel --url http://localhost:8787`
  (or `ngrok http 8787`) — and use the printed `wss://…` URL; or host it ([deploy/README.md](../deploy/README.md)). Do
  **not** expose an unauthenticated dev server long-term — enable the JWT handshake
  (`AUTH_JWT_SECRET`, SE-0.1) for anything beyond a LAN playtest.

**Headless coverage (runs in `pnpm test`):**

- `scenario.test.ts` — the two-player wire (action → broadcast to both → exact reconstruction).
- `restart.test.ts` — graceful restart: `close()` drains active clients (clean 1001) and a fresh
  server resumes a client from preserved state (crash-safe restart over the durable store is
  covered by `f8-persistence.test.ts`).
- `soak.test.ts` — N clients fire K actions concurrently; the room serializes all N×K and every
  client converges on the same authoritative state. (This caught a real JSON-stability bug: a `-0`
  coordinate desynced reconstruction, since JSON has no `-0`.)
- `rehearsal.test.ts` — the rehearsal above on two seats. The three tests above speak the **bare**
  `{type:'action'}` wire; this one is the gated `action.v1` path (envelope → `ActionGate` →
  per-session `clientSeq`), so a reconnect there mints a fresh session and restarts the sequence.

**Manual checklist for a human two-player test:**

1. Both clients connect and receive a `welcome` snapshot.
2. An action from one player is reflected on the **other** within the broadcast.
3. An unknown `?player=` is refused (HTTP 403).
4. Kill the server mid-session → clients disconnect cleanly; restart → they reconnect and resync
   from `welcome` (with `DATABASE_URL` set the match resumes from the durable snapshot; without
   it, memory-only state is lost — expected for a throwaway dev run).
5. Bad / oversized messages are rejected (`E_BAD_MESSAGE` / `E_PAYLOAD_TOO_LARGE`), not crashing.

### Accounts on the playable path (SES-2.5)

With `AUTH_JWT_SECRET` set, the game client host runs the FULL account flow — the same
SE-1.x contour as the production entry: `POST /auth/register` / `/auth/login` (Argon2id
hashes, uniform 401 + decoy timing, per-IP rate limit) hand out a session JWT (days);
`GET /matches/:id/join` (Bearer) exchanges it for a short-lived join token (15 min);
the WS handshake then requires `?token=` and REFUSES the nick/ticket dev handshakes.
The seat belongs to the session's login (nobody joins as somebody else), a rejoin
returns the same seat, and the entry window (SES-2.3) gates a first-time login's claim
in the join route (403 `E_ENTRY_CLOSED`) with the same non-assigning `seatOf` check.
The bundled client self-configures via `GET /auth/status`: it shows the password field,
logs in (or auto-registers a fresh login — registration IS the first login), stores
only the session JWT per server, and re-fetches a fresh join token on every reconnect.
Unset ⇒ the zero-setup nick+ticket flow below stays as-is.

The per-IP attempt budget is sized for a whole lobby arriving from ONE address (shared
Wi-Fi, carrier NAT): a first-time player costs TWO requests — the client tries login first,
because the uniform 401 is what tells it to register, and there is deliberately no
"does this login exist" oracle — so ten seats is twenty requests. The default is 40 per
minute; `AUTH_RATE_MAX` / `AUTH_RATE_WINDOW_MS` retune it if a proxy collapses everyone
onto one source address. (It used to be 10, which stopped the fifth new player of a
ten-browser run — measured, not theorised.)

### Admin console — the roster and the kick (ADM-1)

A seat becomes permanent the moment its player reaches the map (`seat.confirm`), and
`seat.release` refuses to break that promise. That is right for a player and wrong for
whoever is running a live session with real people in it, so the power to undo it is
named and narrow. Set `ADMIN_LOGINS=alice,bob` (alongside `AUTH_JWT_SECRET`) and the host
serves a SEPARATE admin client at `/admin`: sign in with a normal account, see who holds
each seat (callsign, confirmed, online), and take a seat back. The kicked player's socket
closes with an `E_KICKED` frame instead of a silent drop, their empire stays on the map
and a newcomer can claim the freed seat while entry is open, inheriting the empire. Every kick is logged with the admin's login. Each listed login is
bound to its account id when the server starts; a login registered later commands nothing
until the next start. With `ADMIN_LOGINS` unset, none of those routes and no `/admin` page
exist at all.

**Known constraints before this is "real" multiplayer** (see limitations below): auth and the
action gate are opt-in (env-switched, default off for dev), identity is login+password (no
OIDC), and the scheduler is single-process (pg-boss v2 is the multi-process step).

> The line "the client does not yet send `action.v1` envelopes on the production entry" used
> to stand here and was WRONG — a stale claim that argued against ever turning `GATE=1` on.
> Verified by running it: with `AUTH_JWT_SECRET` + `GATE=1` + `SEAT_LOCK=1` the bundled client
> detects the gate from `welcome.gated`, seats itself and plays; the server counted 19 actions,
> 19 accepted, 0 rejected, 0 desyncs across ten browsers, while a bare `?player=` handshake was
> refused with HTTP 403. The release posture is usable today.

## Protocol

Client → server:

```ts
{ type: 'action', action: Action }            // bare action (refused by a gated room)
{ type: 'action.v1', envelope }               // gated envelope (requires GATE=1)
{ type: 'ping', clientTime?: number }
{ type: 'start' }                             // manual-start rooms only (unused: sessions auto-start, SES-2.1)
{ type: 'ping.place', ping: PingDraft }       // tactical ally ping
{ type: 'ping.clear', pingId?: string }
```

Server → client:

```ts
{ type: 'welcome', matchId, playerId, seq, serverTime, state, sessionId?, … }  // full snapshot (join)
{ type: 'state',   matchId, seq, serverTime, state, events, … }                // full snapshot (resync)
{ type: 'delta',   matchId, seq, serverTime, delta, events, … }                // incremental update
{ type: 'rejection', matchId, seq, actionId, code }
{ type: 'pong',    matchId, serverTime, clientTime? }
{ type: 'error',   matchId, code }
{ type: 'ping.added',   matchId, ping }
{ type: 'ping.removed', matchId, pingId, reason }
```

`welcome`/`state`/`delta` additionally carry the fog extras (`signatures`, `remembered`), the
lobby fields (`waiting?`, `lobby?` — only from rooms configured with a lobby gate; the
auto-started sessions of both hosts never send them) and an optional desync `hash`
(see `protocol.ts`).

Broadcasts are entity-level deltas (changed entities per collection + removed ids + changed top-level fields), **diffed per player against their own `visibleState` baseline** — hidden worlds/fleets are physically never sent.

## Important limitations before real production multiplayer

- **Persistence:** ✅ a Postgres `GameState`+receipts store exists (`store/postgres.ts`) and is wired in **both** hosts (`packages/server/src/main.ts` via `createStores` + strict commit-before-broadcast, and the game client host `netserver.ts`; opt-in via `DATABASE_URL`); durable matches survive restart.
- **Scheduling:** ✅ a v1 offline scheduler exists — `MatchRoom.tick()`/`msUntilNextEvent()` + the shared single-process wakeup driver (`clockDriver.ts`; both hosts use `startClockDriver` — the game client host's old inline `setTimeout` driver was removed in NETA2-6) fire due events with nobody connected. ⚠️ a durable, cross-process wake-up (pg-boss, v2 — NOT Redis/BullMQ) is needed for >1 server process.
- **Auth:** ✅ opt-in JWT join-token handshake (`auth.ts`, `?token=`; `?player=`/`?nick=` refused when enabled) + Origin allowlist. ⚠️ default-off for dev (`PROD=1` refuses to start without it); TLS terminates at Caddy or natively (`TLS_KEY_FILE`/`TLS_CERT_FILE`); OIDC identity on create/join is the remaining production step.
- **Fog of war:** ✅ done — deltas are diffed per player against `visibleState(playerId)` and events are fog-filtered; nothing a player can't see leaves the server.
- **Action gate:** ✅ `@void/action-layer` is wired (`MatchRoom.gate`, `GATE=1`): `action.v1` envelopes pass validate → payload schema → authorize → dedup → sequence before the reducer, and bare `action` is refused on a gated room. ✅ the client sends envelopes: `MultiplayerClient` flips to `action.v1` on the `welcome.gated` handshake (strict per-session `clientSeq`, reset on reconnect).
- **Diffs:** ✅ deltas are sent (full snapshots only on join/resync). Reconnect works via the `welcome`/`state` full snapshot.
- **Queues:** JavaScript message handling is serialized in one process (per-room actor mailbox on the committed path). ✅ a multi-match registry hosts N isolated matches per process (`RoomRegistry`/`LazyRoomRegistry` with hibernation). ⚠️ multi-instance deployment still needs DB optimistic locking / a cross-process per-match queue.

### Password migration and auth process

The default game host with PostgreSQL starts `auth-service.mjs` over private
IPC and waits for readiness. The service runs registration, login, reset, session
renewal and OAuth with its own event loop and a pool of up to four connections.
The parent validates game sessions and join tickets and closes revoked connections.
Both processes share the container, database role and signing secret. The in-memory
test host mounts the same routes in process.

New passwords use Argon2id v19, 32 MiB, three iterations, one lane and a fresh
16-byte salt. A successful legacy login upgrades scrypt with a conditional update.
Concurrent password changes take precedence. The changed fingerprint expires old
sessions, join tickets and reset links. Dormant accounts keep their existing hash.
After the first Argon2id write, roll back only to a build that can verify both
formats. Never restore an older password table to undo an application rollout.

The service runs one password derivation at a time with 16 waiting slots and a
30 ms pause between queued jobs. Overload returns HTTP 503 with Retry-After.
On a service exit the gateway fails pending requests and restarts the process
after three seconds. Pending registration challenges and in-memory rate counters
reset on restart. The game loop and existing sockets stay in the parent.

The [isolated deployment](../deploy/auth.md) uses a separate container, mTLS, Ed25519 session signatures and a dedicated password database.
