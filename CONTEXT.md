# JetZone (GlobeJet) — Project Context

## What This Project Does
**JetZone (`jetzone.fun`)** is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players sign in to a persistent account, carve natural ~24–26 km² map-snapped territories along real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, land to repair, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 13-milestone plan (Git commits compulsory).
- `docs/superpowers/plans/GameSafetyUpdateSprint.md` — 4-step hardening sprint (completed & tagged `v0.8-safe-baseline`).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `AGENTS.md` & `GEMINI.md` — 100k-concurrent-player scale rules, strict exhaustive testing rules, and MapLibre 60 FPS guardrails.
- `server/gameWorld.ts` — Hardened, runtime-agnostic game simulation (`GameWorldCore`): accounts (`O(1)` `accountsByGoogleSub`), sessions, strict `JOIN`/`JET_UPDATE`/`SHOT_FIRED` validation, `33ms` combat (`5 HP/hit`), `TERRITORY_CAPTURED`, `+10 HP/s` repair, and true-speed offline return-to-base autopilot.
- `server/auth.ts` — Web Crypto API auth (`PBKDF2-SHA256`, `HttpOnly` cookies, Google OAuth 2.0, `Origin` checks, login/register rate limiting, safe Google/email linking).
- `server/wsPlugin.ts` & `worker/index.ts` & `wrangler.jsonc` — Local Vite WS/auth plugin (`data/local-world.json`) and Cloudflare Worker + SQLite Durable Object (`GameWorld`) configured for `jetzone.fun` (`64 KB` WS cap, `Origin` checks, expired-session pruning).
- `src/netProtocol.ts`, `src/multiplayerClient.ts`, `src/territoryRegion.ts` — Shared network types, authenticated WS client, and natural ~24–26 km² territory ray-snapper.
- `src/flightModel.ts`, `src/flightInput.ts`, `src/weapons.ts` — Pure jet flight physics (1,000–3,000 km/h throttle, +1,000 km/h 15s Hold-to-Boost, waypoint + 5 km orbit, landing autopilot) and tangent guns.
- `src/authModal.ts`, `src/hudPanels.ts` — Isolated UI controllers for Sign-In / Register / Google OAuth modal and all HUD panels.
- `src/main.ts`, `src/flightCanvas.ts`, `src/minimap.ts`, `src/mapController.ts`, `index.html`, `src/style.css` — Thin Core Engine orchestrator, 60 FPS HiDPI canvas overlay, zero-tile global radar minimap, and fast vector map.
- `tests/` — 29 strict Vitest tests (`flightModel`, `weapons`, `gameWorld.security`, `auth.security`) gating `npm run build`.

## Current Project State
- **Milestones 1–8 Complete & Verified Live:** Secure persistent accounts, natural territories, dogfighting, capture, fleet controls, and Cloudflare Workers + SQLite Durable Object setup.
- **Game Safety Update Sprint — COMPLETE (`v0.8-safe-baseline`):**
  - Steps 1–4 all verified live (hardened server/auth, 29 strict Vitest tests gating builds, modular `authModal.ts` + `hudPanels.ts` + slim `main.ts`, full 8-point live playtest with 0 console/network errors, tagged `v0.8-safe-baseline`).
- **Tactical HUD Redesign (4 Staged Categories — Ready to Resume):**
  - Category 1 (Top Command Bar) & Category 2 (Floating Side Panels + Other Planes fleet list + parked-plane delete + `50 km` minimap zoom) — **done & verified live**.
  - Category 3 (Bottom Action Dock & Status Footer) — **next**.
  - Category 4 (On-Map Tactical Visuals) — pending.
- **Pre-M9 Polish, Juice, Audio & Retention Track (Planned):**
  - Contrails, muzzle flashes, hit sparks, explosions, screen shake, Web Audio SFX, zero-friction guest flight + shareable "Challenge a Friend" links.
- **Dev server & build:** `npm run dev` at `http://127.0.0.1:5173/`; `npm test` (29 Vitest tests) and `npm run build` (tests + client/Worker typecheck + Vite bundle) pass cleanly.

## Git Status
- **Branch:** `master` synced with `https://github.com/AadityaShuklaMatrix/JetZone.git`, safe baseline tagged `v0.8-safe-baseline`.

## Next Steps
- Resume **Tactical HUD Redesign** Category 3 (Bottom Action Dock & Status Footer) and Category 4 (On-Map Tactical Visuals), showing the live state after each category.
- Implement **Polish, Juice, Audio & Retention Upgrades** (Web Audio SFX, combat juice/contrails, guest play + friend challenge links).
- Deploy to Cloudflare with `npm run deploy`, then start **Milestone 9** (Missiles & Active Combat Rules).
