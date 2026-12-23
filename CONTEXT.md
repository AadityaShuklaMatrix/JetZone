# JetZone (GlobeJet) — Project Context

## What This Project Does
**JetZone (`jetzone.fun`)** is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players sign in to a persistent account, carve natural ~24–26 km² map-snapped territories along real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, land to repair, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 13-milestone plan (Git commits compulsory).
- `docs/superpowers/plans/GameSafetyUpdateSprint.md` — Completed 4-step hardening sprint with every fixed flaw marked `[x]` and linked to its `master` commit hash (tagged `v0.8-safe-baseline`).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `AGENTS.md` & `GEMINI.md` — 100k-concurrent-player scale rules, strict exhaustive testing rules, plan/fix commit-hash tracking rule, and MapLibre 60 FPS guardrails.
- `server/gameWorld.ts` — Hardened, runtime-agnostic game simulation (`GameWorldCore`): accounts (`O(1)` `accountsByGoogleSub`), sessions, $O(1)$ per-socket WebSocket flood rate limiter (`60` burst, `40/s` refill, `4008` kick), strict `JOIN`/`JET_UPDATE`/`SHOT_FIRED`/`DELETE_JET` validation, `33ms` combat (`5 HP/hit`), `TERRITORY_CAPTURED`, `+10 HP/s` repair, true-speed offline return-to-base autopilot, and 60s disconnect grace period (`PLAYER_DESPAWNED` auto-cleanup).
- `server/auth.ts`, `server/accountStore.ts`, `worker/d1AccountStore.ts`, `migrations/0001_init_accounts.sql` — Web Crypto API auth (`PBKDF2-SHA256`, `HttpOnly` cookies, Google OAuth 2.0, `Origin` checks, `429` rate limiting, ban/suspension checks) backed by unified global Cloudflare **D1** (`jetzone-accounts` / `ACCOUNTS_DB`) in production and local JSON in dev.
- `server/wsPlugin.ts`, `worker/index.ts`, `wrangler.jsonc` — Local Vite WS/auth plugin (`data/local-world.json`) and Cloudflare Worker + D1 (`ACCOUNTS_DB`) + SQLite Durable Object (`GameWorld`) configured for `jetzone.fun` (`64 KB` WS cap, `Origin` checks, edge auth before DO routing).
- `src/netProtocol.ts`, `src/multiplayerClient.ts`, `src/netSync.ts`, `src/hexGrid.ts`, `src/territoryRegion.ts`, `src/landMask.ts`, `src/landMaskData.ts` — Shared network types, authenticated WS client, real-time sync/half-RTT prediction/wall-clock catch-up helpers, global $O(1)$ snapped World Hex Grid (`HEX_RADIUS_MERC_M = 3500`), and 0.25° Natural Earth offline $O(1)$ land mask (27.9 KB RLE).
- `src/flightModel.ts`, `src/flightInput.ts`, `src/weapons.ts` — Pure jet flight physics (1,000–3,000 km/h throttle, +3,000 km/h 15s Hold-to-Boost, waypoint + 5 km orbit, landing autopilot) and tangent guns.
- `src/authModal.ts`, `src/hudPanels.ts`, `src/main.ts` — Isolated UI controllers (`AuthModalController`, `HudPanelsController`) and slim Core Engine orchestrator (~950 lines).
- `src/flightCanvas.ts`, `src/minimap.ts`, `src/mapController.ts`, `index.html`, `src/style.css` — 60 FPS HiDPI canvas overlay, zero-tile global radar minimap, and fast vector map.
- `tests/` — **76 strict Vitest tests** (`hexGrid`, `flightModel`, `weapons`, `netSync`, `landMask`, `guestSpawn`, `gameWorld.security`, `auth.security`, `d1AccountStore`, `lockfile`) gating `npm run build` (including World Hex Grid edge-to-edge tiling & server authoritative hex snapping; Stage C.5 $O(1)$ active-zone guest spawn, 2,000-territory benchmark, & registered base relocation; Stage C offline land mask, client vector water detection, & server `JOIN` water rejection; Cloudflare D1 auth/ban/guest-promotion contracts; authoritative $O(1)$ overlap race tests; Stage B.5 P1 half-RTT prediction & wall-clock catch-up; 60s disconnect grace; Guest Mode; `package.json` ↔ `package-lock.json` sync).

## Game Safety Update Sprint — Detailed Summary (`v0.8-safe-baseline`)
1. **Server Security, Anti-Cheat & Offline Physics (`master@bfd21eb`):**
   - Locked down `JET_UPDATE` (no fake airborne spawns, 6-jet cap, speed `<= 4,200 km/h`, turn `<= 150°/s`, teleport rejection, HP read-only), `JOIN` (no territory stealing, no extra starter zones, valid geometry), `SHOT_FIRED` (ownership, airborne check, `80ms` fire-rate limit, server 40-round ammo + 10s refill, server-anchored bullet origin), and `DELETE_JET` (no enemy, airborne, or last-jet deletion).
   - Added `Origin` checks on `/ws` and `POST /api/auth/*` (CSWSH/CSRF defense), `429` rate limiting on login/register, `O(1)` `googleSub` indexing to block unverified email/Google account takeover, `64 KB` WS message cap, expired SQLite session pruning, and true 1× offline return-to-base speed on Cloudflare's `1000ms` alarm.
2. **Automated Safety Test Suite (`master@075d304`):**
   - Added Vitest (`npm test`) gating `npm run build` (`vitest run && tsc --noEmit && tsc -p tsconfig.worker.json && vite build`).
   - Added `AGENTS.md` 100k-player performance rule and strict exhaustive testing rule.
3. **O(1) WebSocket Flood Protection & Adversarial Stress Tests (`master@dddbe01`):**
   - Added per-socket token-bucket rate limiter (`60` burst, `40/s` refill, `30` violations → kick `4008`) in `GameWorldCore.handleMessage()` **before** `JSON.parse()`, with extra penalties for malformed JSON and `>64 KB` frames and immediate $O(1)$ drop once disconnected.
   - Added 3 adversarial stress tests (5,000-packet `JET_UPDATE` burst, 200 malformed + 50 oversized garbage frames, and 5s sustained 20/s normal gameplay) bringing the suite to **32/32 passing tests**.
4. **Modular Client Refactor (`master@d94cd0d`):**
   - Split 78 KB `src/main.ts` into `src/authModal.ts`, `src/hudPanels.ts` (in-place DOM fleet rows + signature-checked leaderboard), and slim `src/main.ts` (~950 lines), preserving all `GEMINI.md` MapLibre 60 FPS guardrails.
5. **Live Verification & Baseline Tag (`master@bb9d626`, refreshed after `master@dddbe01`):**
   - Verified end-to-end in live browser (`1280×800`, 0 console/page/network errors) across login, takeoff, boost, throttle, firing, minimap `50 km` zoom + recenter, landing approach, wingman add/delete, and reload persistence.

## Current Project State & Git Status
- **Branch:** `master` synced with `https://github.com/AadityaShuklaMatrix/JetZone.git`, safe baseline tagged `v0.8-safe-baseline`.
- **Tactical HUD Redesign:** Overhauled into **Avionics HUD** (Ace Combat 7 / F-35 helmet style: floating phosphor-green `#39FF88` bracketed top modules, floating compass & clock, crisp `0px` monospace telemetry, bracketed action dock & modals) + **Option B Snapped World Hex Grid** bases (`master@8314bc5`); **Category 4 (On-Map Tactical Visuals)** is next.
- **Dev server & build:** `npm run dev` at `http://127.0.0.1:5173/`; `npm test` (76 Vitest tests, Vitest 4.1.x synced for Cloudflare `npm@10.9.2 ci`) and `npm run build` pass cleanly; World Hex Grid + Avionics HUD (`master@8314bc5`), Stage C.5 (`master@889c900`), Stage C (`master@e366d60`), and Stage B.5 P2 D1 accounts (`master@32b5fd2`) are live on `jetzone.fun`.
- **Live `jetzone.fun` Network & D1 Check (`GET /api/net-info`):** Confirmed live with `accountStore: "D1"`, `doColo: "SIN"` (`world-apac-se-v1`), and `edgeColo: "SIN"` (note: some Indian ISPs still occasionally route Free-Tier Anycast via `MRS`, which Priority 4 edge-matched DO routing will address).

## Next Steps
- Execute **Gameplay, World & Admin Expansion (6 Staged Upgrades)** in `docs/superpowers/plans/2026-12-20-globejet.md` one stage at a time:
  - **Stage A (DONE — `master@b8fc0a5`):** `Shift+S` aircraft switch (chat/modal-safe) + afterburner boost ignition flash, expanding shockwave ring, and damped ~140 ms surge/kick.
  - **Stage B (DONE — `master@c5205bf`):** Play-without-login (Guest Mode via `POST /api/auth/guest`, 30-min offline guest cleanup, rate limits) + one-click in-place Email/Google upgrade (`Guest — Sign In to Save` pill) preserving live base, fleet, and WebSocket; boost bonus raised to **+3,000 km/h** (up to 6,000 km/h boosted).
  - **Stage B.5 (P1 & P2 DONE — Real-Time Sync, Low Ping & Global Scale):** 60s disconnect grace cleanup DONE (`master@9f34885`); **P1 DONE** (`master@ddc9739`, `master@95b5684`); **P2 DONE (`master@32b5fd2`):** Unified Cloudflare D1 global account DB (`jetzone-accounts`, edge auth + zero-user DO cold start + ban/suspension enforcement + `admin_audit_log` ready); **P3** (100 km spatial interest management, server-rewind lag compensation, binary packets); **P4** (seamless cross-region Earth sector handoff + edge-matched routing).
  - **Stage C (DONE — `master@e366d60`):** Land-only territory placement — client MapLibre vector water check + *"Pick a Spot on the Map"* mode + overlap-safe land relocation + authoritative server $O(1)$ offline 0.25° Natural Earth land mask (`JOIN_REJECTED` `reason: 'water'`).
  - **Stage C.5 (DONE — `master@889c900`):** Zero-friction **"▶ CLICK TO PLAY"** welcome (no login wall or GPS prompt for guests); server $O(1)$ `0.5°` activity buckets + top-16 hot-bucket cache + Cloudflare `request.cf` coarse geo auto-spawn on dry land near active players; upgrading/registering unlocks **Choose Your Home Base** (keep current, GPS, Map Pick, or region via authoritative `relocate: true`).
  - **Stage D (NEXT):** Smart supply drops (Ammo, Missiles, +15s Extra Boost; ≥25 km from new spawn, 30 km player/dedup radius, 50 km named-location broadcast + live directional arrow on floating card).
  - **Stage E:** City bombing, multi-stage realistic explosion FX, and spatially-bounded persistent ground damage.
  - **Stage F:** High-security Admin Command Panel (live $O(1)$ stats, zero-trust allowlist + 2FA/Access gate, separate short-lived sessions, live account moderation, immutable audit log).
- Then finish **Tactical HUD Redesign — Category 4** (On-Map Tactical Visuals), **SEO, Brand Authority & Anti-Clone Protection** (meta/OG/JSON-LD, `robots.txt`/`sitemap.xml`, `frame-ancestors 'self'`, site-lock, indexable How-to-Play/FAQ copy + owner Search Console/social backlinks), **Pre-M9 Polish/Audio**, Cloudflare deploy (`npm run deploy`), and **Milestone 9+** (Missiles & Active Combat).
