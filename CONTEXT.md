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
- `src/authModal.ts`, `src/hudPanels.ts` — Isolated UI controllers for Sign-In / Register / Google OAuth modal and all HUD panels (Top Command Bar, Active Aircraft Card, Other Planes Fleet List, Leaderboard, Live Event Card, Settings popover, Combat Toast, and bottom control readouts).
- `src/main.ts`, `src/flightCanvas.ts`, `src/minimap.ts`, `src/mapController.ts`, `index.html`, `src/style.css` — Thin Core Engine orchestrator, 60 FPS HiDPI canvas overlay, zero-tile global radar minimap, and fast vector map.

## Current Project State
- **Milestones 1–8 Complete & Verified Live:**
  - **M8 (Accounts, Persistent World & Cloudflare Hosting):** Secure email/password auth + Google/Gmail OAuth support, `HttpOnly` session cookies, persistent territories & jets restored on login, server-side disconnect return-to-base landing autopilot, and Cloudflare Worker + SQLite Durable Object (`wrangler.jsonc` ready for `jetzone.fun`).
- **Game Safety Update Sprint (In Progress — before HUD Category 3):**
  - Step 1 (Server Security & Logic Hardening) — **done & verified live**.
  - Step 2 (Automated Vitest Safety Suite) — **done & verified** (`29` strict tests gating `npm run build` in ~1.2s).
  - Step 3 (Split `src/main.ts` into Clean Modules) — **done & verified live** (`src/authModal.ts`, `src/hudPanels.ts`, slim `src/main.ts`; leaderboard skips redundant DOM rebuilds via signature check; 0 console/network errors).
  - Step 4 (Final Live Verification & `v0.8-safe-baseline` Git Tag) — next.
- **Tactical HUD Redesign (4 Staged Categories — Paused for Safety Sprint):**
  - Category 1 (Top Command Bar) & Category 2 (Floating Side Panels + Other Planes fleet list + parked-plane delete + `50 km` minimap zoom) — **done & verified live**.
  - Category 3 (Bottom Action Dock & Status Footer) — next after Safety Sprint.
  - Category 4 (On-Map Tactical Visuals) — pending.
- **Pre-M9 Polish, Juice, Audio & Retention Track (Planned):**
  - Contrails, muzzle flashes, hit sparks, explosions, screen shake, Web Audio SFX, zero-friction guest flight + shareable "Challenge a Friend" links.
- **Dev server & build:** `npm run dev` at `http://127.0.0.1:5173/`; `npm test` (29 Vitest tests) and `npm run build` (tests + client/Worker typecheck + Vite bundle) pass cleanly.

## Git Status
- **Branch:** `master` synced with `https://github.com/AadityaShuklaMatrix/JetZone.git`.

## Next Steps
- Complete **Game Safety Update Sprint** Step 4 (Final live verification & `v0.8-safe-baseline` Git tag).
- Resume **Tactical HUD Redesign** categories 3 → 4 one by one, showing the current state after each category.
- Implement **Polish, Juice, Audio & Retention Upgrades** (Web Audio SFX, combat juice/contrails, guest play + friend challenge links).
- Deploy to Cloudflare with `npm run deploy`, then start **Milestone 9** (Missiles & Active Combat Rules).
