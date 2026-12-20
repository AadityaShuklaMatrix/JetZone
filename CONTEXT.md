# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own natural map-snapped home territories (~24–26 km², capped at 30–32 km²) whose borders follow real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 12-milestone plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `server/wsPlugin.ts` & `src/netProtocol.ts` — Vite-hosted WebSocket server (`/ws`) with authoritative flight sync, bullet hit detection (`5 HP/hit`, airborne-only), and `TERRITORY_CAPTURED` ownership transfer + jet spawning.
- `src/multiplayerClient.ts` — Auto-reconnecting browser WebSocket client.
- `src/territoryRegion.ts` — Radial ray-snap algorithm carving natural ~24–26 km² (max 30.5 km²) territory polygons from map roads, rivers, and coastlines.
- `src/flightModel.ts` & `src/flightInput.ts` — Pure jet flight physics (`100 HP`, 1,000 km/h cruise `75°/s`, **Hold-to-Boost** on `Space` up to `15s` at `3,000 km/h` `42°/s` with smooth recharge on early release and `5s` cooldown at `600 km/h` `95°/s` **only** if drained to `0s`), autopilot waypoint + 5 km orbit.
- `src/weapons.ts` — Straight-line tangent bullets (`40` ammo, `+10/10s` refill, `4 km` range) + remote bullet simulation.
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing jets, green/amber/red health bars, hit flashes, `-5` damage sparks, explosion rings, contrails, targeting lines, 5 km orbit rings, and gold/crimson tracers.
- `src/mapController.ts` — Fast MapLibre vector map rendering multiple blue owned territories and red rival territories with drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — Base setup modal, two-tab sync, fleet click controls, HP/zones telemetry, capture toasts, and total-wipeout respawn countdown.

## Current Project State
- **Milestones 1–6:** Complete, verified in browser, committed.
- **Milestone 7 — Stage 7A (Hold-to-Boost + Territory Capture & Wipeout Respawn):** Complete, verified live across two browser tabs, committed.
  - Hold `Space` (or Boost button) to boost; releasing early stops boost immediately with no cooldown and recharges fuel smoothly. Cooldown (`5s` at `600 km/h`) only triggers if you hold boost for the full `15s`.
  - Shooting down a flying enemy jet captures its home territory (flips color to blue, increments `ZONES`) and deploys a fresh parked `100 HP` jet there for the winner.
  - Losing your main jet switches automatically to your nearest surviving jet; losing all territories/jets shows a `15s` respawn countdown and deploys a fresh base.
- **Dev server:** `npm run dev` at `http://127.0.0.1:5173/`; `npm run build` passes cleanly.

## Git Status
- **Branch:** `master` (clean working tree after Stage 7A commit).

## Next Steps
- Have the user test **Stage 7A** (`http://127.0.0.1:5173/`) and confirm Hold-to-Boost + territory capture feel great.
- **Milestone 7 — Stage 7B (Landing, Base Repair & 10-Min Pit-Stop Timer):** Add `LAND` (`L`) autopilot to closest unoccupied owned territory, `+10 HP/s` repair while landed, and `10:00` pit-stop timer when landed on a non-home owned territory.
- **Milestone 8 (Missiles & Active Combat Rules):** Tracking missiles (`±15°` cone, `35 HP`, `15 km`) and `30s` Active Combat landing lock.
