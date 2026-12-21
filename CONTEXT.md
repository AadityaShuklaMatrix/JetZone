# JetZone (GlobeJet) — Project Context

## What This Project Does
**JetZone (`jetzone.fun`)** is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players sign in to a persistent account, carve natural ~24–26 km² map-snapped territories along real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, land to repair, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 13-milestone plan (Git commits compulsory).
- `docs/superpowers/plans/GameSafetyUpdateSprint.md` — 4-step hardening sprint (server security, Vitest suite, `main.ts` split, baseline tag).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `AGENTS.md` & `GEMINI.md` — 100k-concurrent-player scale rules, strict exhaustive testing rules, and MapLibre 60 FPS guardrails.
- `server/gameWorld.ts` — Pure, runtime-agnostic game simulation (`GameWorldCore`): accounts, sessions, persistent territories/jets, `33ms` bullet hit detection (`5 HP/hit`), `TERRITORY_CAPTURED`, `+10 HP/s` base repair, and server-side disconnect return-to-base landing autopilot.
- `server/auth.ts` — Web Crypto API authentication (`PBKDF2-SHA256` email/password, `HttpOnly` session cookies, plus Google/Gmail OAuth 2.0 when `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` are set).
- `server/wsPlugin.ts` — Local Vite dev plugin hosting `/api/auth/*` and `/ws` backed by `data/local-world.json`.
- `worker/index.ts` & `wrangler.jsonc` — Cloudflare Worker + SQLite-backed `GameWorld` Durable Object serving `dist/` via Workers Static Assets, `/ws` via `WebSocketPair` (hibernating when idle), configured for `jetzone.fun`.
- `src/netProtocol.ts` & `src/multiplayerClient.ts` — Shared message types and authenticated WebSocket client.
- `src/territoryRegion.ts` — Radial ray-snap algorithm carving natural ~24–26 km² (max 30.5 km²) territory polygons.
- `src/flightModel.ts`, `src/flightInput.ts`, `src/weapons.ts` — Pure jet flight physics (1,000–3,000 km/h throttle control, +1,000 km/h 15s Hold-to-Boost, waypoint + 5 km orbit, landing autopilot, unlimited stay at any owned base) and tangent guns.
- `src/flightCanvas.ts`, `src/minimap.ts`, `src/mapController.ts`, `src/main.ts`, `index.html`, `src/style.css` — 60 FPS HiDPI canvas overlay, zero-tile global radar minimap, fast vector map, Sign-In / Create Account modal, tactical HUD panels, and fleet click controls.

## Current Project State
- **Milestones 1–8 Complete & Verified Live:**
  - **M8 (Accounts, Persistent World & Cloudflare Hosting):** Secure email/password auth + Google/Gmail OAuth support, `HttpOnly` session cookies, persistent territories & jets restored on login, server-side disconnect return-to-base landing autopilot, and Cloudflare Worker + SQLite Durable Object (`wrangler.jsonc` ready for `jetzone.fun`).
- **Game Safety Update Sprint (In Progress — before HUD Category 3):**
  - Step 1 (Server Security & Logic Hardening) — **done & verified live** (strict `JOIN`/`JET_UPDATE`/`SHOT_FIRED` validation, server-side fire rate & ammo, `Origin` checks on `/ws` & `POST /api/auth/*`, login/register rate limiting, safe Google/email account linking, expired-session cleanup, `64 KB` WS payload cap, and true-speed offline autopilot `dtSec` fix).
  - Step 2 (Automated Vitest Safety Suite) — **done & verified** (`29` strict tests in `tests/flightModel.test.ts`, `tests/weapons.test.ts`, `tests/gameWorld.security.test.ts`, `tests/auth.security.test.ts`; `npm test` now gates `npm run build` in ~1.2s; added $O(1)$ `accountsByGoogleSub` index).
  - Step 3 (Split `src/main.ts` into clean UI vs. Core Engine modules) — next.
  - Step 4 (Final Live Verification & `v0.8-safe-baseline` Git Tag) — pending.
- **Tactical HUD Redesign (4 Staged Categories — Paused for Safety Sprint):**
  - Category 1 (Top Command Bar) — **done & verified live** (JetZone logo + online status, scrolling compass tape, live clock/UTC, settings popover, telemetry toggle, sign-out icon).
  - Category 2 (Floating Side Panels) — **done & verified live** (Top-left Active Aircraft Card + clickable **Other Planes** fleet switcher list with parked-plane delete buttons, Top-right collapsible Leaderboard, Middle-right Live Event Card, Bottom-left interactive `270×144` zero-tile Global Minimap with `50 km` click zoom; any owned jet can land and stay indefinitely at any owned base center).
  - Category 3 (Bottom Action Dock & Status Footer) — next.
  - Category 4 (On-Map Tactical Visuals) — pending.
- **Pre-M8 Polish, Juice, Audio & Retention Track (Planned):**
  - Game feel ("juice": contrails, muzzle flashes, hit sparks, explosions, screen shake), Web Audio SFX (guns, boost, lock ping, capture fanfare), zero-friction guest flight + shareable "Challenge a Friend" links.
  - Guided by local skills (`game-ui-ux`, `game-feel`, `audio-design`, `create-game-assets`, `game-visuals`), open-source refs (`arwes/arwes`, `rizznme/cosmic-ui`, `DavidHDev/canvas-ui`, `openfrontio/OpenFrontIO`), and `gameuidatabase.com` / *The Gamer's Brain*.
- **Dev server & build:** `npm run dev` at `http://127.0.0.1:5173/`; `npm test` (29 Vitest tests) and `npm run build` (tests + client/Worker typecheck + Vite bundle) pass cleanly.

## Git Status
- **Branch:** `master` synced with `https://github.com/AadityaShuklaMatrix/JetZone.git`.

## Next Steps
- Complete **Game Safety Update Sprint** Steps 2 → 4 (Vitest safety suite, split `src/main.ts`, verify live & tag `v0.8-safe-baseline`).
- Resume **Tactical HUD Redesign** categories 3 → 4 one by one, showing the current state after each category.
- Implement **Polish, Juice, Audio & Retention Upgrades** (Web Audio SFX, combat juice/contrails, guest play + friend challenge links).
- Deploy to Cloudflare with `npm run deploy`, then start **Milestone 9** (Missiles & Active Combat Rules).
