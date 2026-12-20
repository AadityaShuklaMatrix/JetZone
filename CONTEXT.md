# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own natural map-snapped home territories (~24–26 km², capped at 30–32 km²) whose borders follow real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 12-milestone plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `server/wsPlugin.ts` & `src/netProtocol.ts` — Lightweight Vite-hosted WebSocket server (`/ws`) and minimal timestamped multiplayer protocol (`WELCOME`, `PLAYER_JOINED`, `JET_STATE`, `SHOT_FIRED`, `PLAYER_LEFT`).
- `src/multiplayerClient.ts` — Auto-reconnecting browser WebSocket client.
- `src/territoryRegion.ts` — Fast radial ray-snap algorithm carving natural ~24–26 km² (max 30.5 km²) territory polygons from map roads, rivers, and coastlines.
- `src/flightModel.ts` — Pure jet flight physics (parked base, 1,000 km/h cruise, 3× Space boost for 15s + 5s cooldown, autopilot waypoint + 5 km arrival orbit).
- `src/weapons.ts` — Straight-line tangent bullets (`40` ammo, `+10/10s` refill, `4 km` range) plus remote bullet simulation.
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing owned/remote jets, contrails, targeting lines, 5 km orbit rings, and gold/crimson tracers.
- `src/mapController.ts` — Fast MapLibre vector map rendering blue home territory and red rival territories with drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — Base setup modal, two-tab live dead-reckoning sync, single-click main-jet switching, double-click destination-lock, and HUD.

## Current Project State
- **Milestones 1–4:** Complete, verified in browser, committed.
- **Milestone 5 (Two-Tab Multiplayer & Click-to-Command Fleet):** Complete, verified live across two browser tabs, committed.
  - Open two tabs at `http://127.0.0.1:5173/` to see each other's territories (blue vs. red), smooth dead-reckoned jets, and real-time gunfire.
  - Single-click any owned jet to make it your main aircraft; double-click any owned jet (or click your active main jet) → click any map point to lock destination & 5 km orbit.
  - Includes `＋ Add Wingman` button (up to 4 owned jets) to test fleet switching right away.
- **Dev server:** `npm run dev` at `http://127.0.0.1:5173/` (serves both app and `/ws`); `npm run build` passes cleanly.

## Git Status
- **Branch:** `master` (clean working tree after Milestone 5 commit).

## Next Steps
- Have the user test Milestone 5 across two tabs (`http://127.0.0.1:5173/`) and confirm multiplayer + fleet controls feel solid.
- **Milestone 6 (Health Bars & Dogfight Damage):** Visible HP bars on every jet and proportional bullet damage synced across both tabs.
- **Milestone 7 (Territory Capture, Landing & Repair):** Shooting down airborne enemy jets captures their territory; landing repairs jets with 10-min pit-stop timer.
