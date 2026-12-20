# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based real-world-location multiplayer dogfighting and territory game inspired by DEFCON. Players own `5 km × 5 km` Earth squares, fly over a Google-Terrain-style physical relief map, command autopilot fleets on a dark DEFCON radar map under strict fog-of-war, and sync everything via sparse dead-reckoning WebSocket events.

## Key Files
- `shared/config.ts`, `shared/grid.ts`, `shared/kinematics.ts`, `shared/protocol.ts` — Shared constants, `5 km` Earth grid math (with `±180°` wrapping), deterministic jet/boost-burnout/missile-cone kinematics, and typed WebSocket events.
- `server/db.ts`, `server/auth.ts` — Node 24 built-in `node:sqlite` persistence (`players`, `squares`, `jets`) and Callsign + optional PIN authentication with GPS/region fallback.
- `server/world.ts` — Authoritative game rules: `30s` active combat log, square capture + `20s` wipeout respawn, Cruise landing + `10-min` pit-stop cap, and Leave/Disconnect forfeit vs. return-home.
- `server/radar.ts`, `server/autopilot.ts`, `server/comms.ts`, `server/bots.ts`, `server/systems.ts`, `server/index.ts`, `server/main.ts` — Strict `25 km`/`10 km` radar culling, `Recruit` autopilot (`2 Hz`, sparse `>6°` updates), Radio Comms (`3s` hangup arming lock), dev-only test bot spawner, and WebSocket server (`10 Hz` tick, `3s` reconnect grace).
- `client/reconciler.ts`, `client/mapView.ts`, `client/canvasOverlay.ts` — `200 ms` cubic dead-reckoning visual blend, MapLibre GL JS Google-Terrain relief + dark DEFCON map styles, and 60 FPS Canvas overlay with fog-of-war mask.
- `index.html`, `client/styles.css`, `client/net.ts`, `client/ui.ts`, `client/main.ts` — Client WebSocket/clock sync, login/GPS modal, Flight HUD + mini-radar, DEFCON fleet roster, Radio Comms drawer, Leave route modal, and mobile touch controls.
- `tests/` — 8 Vitest suites (`31` tests) covering grid, kinematics, SQLite/auth, world rules, radar/comms, reconciler, client store, and a 3-client WebSocket E2E test.

## Current Decisions / Setup
- **SQLite Engine:** Uses Node 24's built-in `node:sqlite` (`DatabaseSync`) instead of `better-sqlite3` (no Windows Node 24 prebuild or C++ build tools needed).
- **Compass Convention:** Clockwise radians from North (`0 = North`, `+π/2 = East`).
- **Map Tiles:** Free, key-free Esri World Topo Map layered over CARTO Voyager (Flight View) and CARTO Dark Matter (DEFCON View).
- **Gameplay Controls & Rules:** Boost is `2,600 km/h` (`2.6×` cruise). Clicking an owned aircraft in either view selects it as your main jet (previous jet enters autopilot). Empty-map click turning/autopilot is **DEFCON Map only** (launches landed aircraft toward clicked coordinate). `RETURN_HOME` only ever lands at the jet's own `parentSquareId` (never auto-lands on another airbase unless `LAND` is clicked).
- **Workspace Skills:** Installed `gamedev-skills/awesome-gamedev-agent-skills` (`83` skills) in `.agents/skills/`.

## Run Commands
- `npm run dev` — Starts both WebSocket server (`localhost:3001`) and Vite frontend (`localhost:5173`).
- `npm test` — Runs all 8 Vitest suites (including E2E WebSocket test).
- `npm run build` — Runs `tsc --noEmit` and Vite production build into `dist/`.

## Next Steps
- Playtest live in two browser tabs (`npm run dev`), including the **+ TEST BOT** button in Flight View and **DEFCON MAP [M]**.
- Optional polish: split MapLibre into its own Vite chunk to shrink the main bundle warning, and add higher autopilot pilot levels (`Veteran`, `Ace`) when ready.
