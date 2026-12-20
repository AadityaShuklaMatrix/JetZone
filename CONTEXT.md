# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own natural map-snapped home territories (~24–26 km², capped at 30–32 km²) whose borders follow real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, and command a multi-jet fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Plain-English 12-milestone plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `server/wsPlugin.ts` & `src/netProtocol.ts` — Vite-hosted WebSocket server (`/ws`) with authoritative timestamped flight sync, bullet segment hit detection (`5 HP/hit`, `250m` hit radius, airborne-only damage), and `JET_HIT` broadcasts.
- `src/multiplayerClient.ts` — Auto-reconnecting browser WebSocket client.
- `src/territoryRegion.ts` — Radial ray-snap algorithm carving natural ~24–26 km² (max 30.5 km²) territory polygons from map roads, rivers, and coastlines.
- `src/flightModel.ts` — Pure jet flight physics (`100 HP`, 1,000 km/h cruise `75°/s`, 3× Space boost to 3,000 km/h `42°/s` for 15s, 5s cooldown at 600 km/h `95°/s`, autopilot waypoint + 5 km orbit).
- `src/weapons.ts` — Straight-line tangent bullets (`40` ammo, `+10/10s` refill, `4 km` range) + remote bullet simulation.
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing jets, green/amber/red health bars, hit flashes, `-5` damage sparks, explosion rings, contrails, targeting lines, 5 km orbit rings, and gold/crimson tracers.
- `src/mapController.ts` — Fast MapLibre vector map rendering blue home territory and red rival territories with drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — Base setup modal, two-tab dead-reckoning sync, fleet click controls, HP telemetry, and combat toast alerts.

## Current Project State
- **Milestones 1–5:** Complete, verified in browser, committed.
- **Milestone 6 (Health Bars & Dogfight Damage):** Complete, verified live across two browser tabs, committed.
  - Every jet has a visible green → amber → red health bar (`100 HP`) and the HUD displays color-coded `HP`.
  - Server-authoritative bullet hits deal `5 HP` to airborne enemy jets (parked jets at base are safe), trigger hit flashes and `-5` sparks, and broadcast kills with a clean respawn at base (territory capture arrives in M7).
  - Speed boost turns wider (`42°/s`) at `3,000 km/h` and tighter (`95°/s`) during the `5s` cooldown (`600 km/h`).
- **Dev server:** `npm run dev` at `http://127.0.0.1:5173/`; `npm run build` passes cleanly.

## Git Status
- **Branch:** `master` (clean working tree after Milestone 6 commit).

## Next Steps
- Have the user test Milestone 6 across two tabs (`http://127.0.0.1:5173/`) and confirm dogfighting & health bars feel great.
- **Milestone 7 (Territory Capture, Landing & Repair):** Destroying a flying enemy jet transfers its territory to the attacker and spawns a new jet; add `LAND` autopilot, base repair (`+10 HP/s`), 10-min pit-stop timer, and total wipeout respawn.
- **Milestone 8 (Missiles & Active Combat Rules):** Tracking missiles inside `±15°` cone (`35 HP`, `15 km`) and `30s` Active Combat landing lock.
