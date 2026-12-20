# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own natural map-snapped home territories (~24–26 km², capped at 30–32 km²) whose borders follow real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, land to repair, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 12-milestone plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `server/wsPlugin.ts` & `src/netProtocol.ts` — Vite-hosted WebSocket server (`/ws`) with authoritative flight sync, bullet hit detection (`5 HP/hit`, airborne-only), `TERRITORY_CAPTURED` ownership transfer + jet spawning, and `+10 HP/s` server-side base repair (`JET_REPAIR`).
- `src/multiplayerClient.ts` — Auto-reconnecting browser WebSocket client.
- `src/territoryRegion.ts` — Radial ray-snap algorithm carving natural ~24–26 km² (max 30.5 km²) territory polygons from map roads, rivers, and coastlines + `isPointInRing` check.
- `src/flightModel.ts` & `src/flightInput.ts` — Pure jet flight physics (`100 HP`, 1,000 km/h cruise `75°/s`, Hold-to-Boost on `Space` up to `15s` at `3,000 km/h` `42°/s` with smooth recharge and `5s` cooldown only if drained to `0s`), autopilot waypoint + 5 km orbit, landing autopilot, and 10-minute pit-stop timer.
- `src/weapons.ts` — Straight-line tangent bullets (`40` ammo, `+10/10s` refill, `4 km` range) + remote bullet simulation.
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing jets, green/amber/red health bars, repair pulses, hit flashes, `-5` sparks, explosion rings, contrails, targeting/landing lines, 5 km orbit rings, and gold/crimson tracers.
- `src/mapController.ts` — Fast MapLibre vector map rendering multiple blue owned territories and red rival territories with drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — Base setup modal, two-tab sync, fleet click controls, HP/zones telemetry, `LAND (L)` button, capture toasts, and total-wipeout respawn countdown.

## Current Project State
- **Milestones 1–7 (including 7A & 7B):** Complete, verified live across two browser tabs, committed.
  - **Stage 7A:** Hold-to-Boost fuel meter, territory capture on airborne kill (flips blue, increments `ZONES`, deploys fresh parked `100 HP` jet), auto-switch to nearest surviving jet, and 15s wipeout respawn.
  - **Stage 7B:** `LAND (L)` autopilot routes to the closest unoccupied owned territory; touching down makes the jet safe and repairs `+10 HP/s` authoritatively (`REPAIRING` → `PARKED`). Landing on a non-home owned territory starts a `10:00` pit-stop countdown (`PIT M:SS`) that auto-launches the jet back to its home base when it expires (or if that territory is captured).
- **Dev server:** `npm run dev` at `http://127.0.0.1:5173/`; `npm run build` passes cleanly.

## Git Status
- **Branch:** `master` (clean working tree after Milestone 7 / Stage 7B commit).

## Next Steps
- Have the user test **Stage 7B** (`http://127.0.0.1:5173/`) and confirm landing, `+10 HP/s` base repair, and the 10-minute pit-stop timer feel right.
- **Milestone 8 (Missiles & Active Combat Rules):** Add tracking missiles (`4` capacity, `+1/20s`, `35 HP`, `15 km`, `±15°` cone) and the `30s` Active Combat timer (blocks `LAND` while in active combat).
- **Milestone 9 (Leave & Disconnect Protocol):** Cruise return-to-base vs. active-combat territory forfeit to the last living opponent in the 30s combat log.
