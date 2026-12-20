# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based real-world-location multiplayer dogfighting and territory capture game inspired by DEFCON, where players own `5 km × 5 km` Earth squares, fly over Google-Terrain-style relief maps, command autopilot fleets on a dark DEFCON radar map under strict fog-of-war, and sync everything via sparse dead-reckoning events.

## Key Files
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Approved gameplay & technical design specification.
- `docs/superpowers/plans/2026-12-20-globejet.md` — 8-task TDD implementation plan covering shared kinematics, SQLite auth, authoritative world server, radar culling, and MapLibre/Canvas client.

## Current Decisions / Setup
- **Stack:** TypeScript monorepo (`shared/` deterministic kinematics + grid math, `client/` Vite + MapLibre GL JS + HTML5 Canvas, `server/` Node.js `ws` WebSocket + SQLite).
- **Core Rules:** `5 km × 5 km` squares; human-only PvP square capture (plus dev-only test bot toggle); Mach 0.9 (`1,000 km/h`) cruise + `5s` hold-to-boost (`0.5×` penalty only on full drain); tangent bullets & `±15°` cone missiles; `30s` active combat log (locks landing & forfeits main jet's square to latest living opponent on leave/disconnect); `10-min` max temporary pit-stop on secondary owned squares; `Recruit` autopilot + live text Radio Comms (`3s` hangup arming timer).

## Next Steps
- Have user review `docs/superpowers/plans/2026-12-20-globejet.md` and pick execution mode (Subagent-driven vs Native inline).
- Execute Tasks 1–8 in order, proving each task's tests before moving to the next.
