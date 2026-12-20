# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players start on a real 5 km × 5 km home square, fly jets over a realistic terrain map, dogfight to capture enemy squares, and grow an autopilot fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Functionality-first 12-milestone plan (Git commits compulsory at every milestone).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `src/flightModel.ts` — Pure jet flight physics (~1,000 km/h cruise, 75°/s banking, contrail history).
- `src/flightInput.ts` — Named-action steering input (`A`/`D`, `←`/`→`, and on-screen bank buttons).
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing the fighter jet, altitude shadow, and contrail.
- `src/mapController.ts` — Realistic MapLibre terrain map (OpenFreeMap Liberty + AWS Terrarium hillshading) locked smoothly to the jet.
- `src/main.ts`, `index.html`, `src/style.css` — 60 FPS flight loop, Nose-Up / North-Up toggle, zoom controls, and flight HUD.

## Current Status
- **Milestone 1 (Basic Map Control): Complete & committed.**
- **Milestone 2 (Flight Over Map Controls): Complete, verified in browser & committed.**
- Single jet flies smoothly at 1,000 km/h over scrolling terrain with ground shadow, contrail, keyboard/touch steering, zoom, and Nose-Up / North-Up switching.

## Next Steps
- Have the user test Milestone 2 in the browser (`http://127.0.0.1:5173/`) and confirm Milestones 1 & 2 are locked in.
- **Milestone 3 (Home Square & Geo-Markers):** Divide Earth into 5 km × 5 km squares, assign a home square via location/geo-marker (or region picker), highlight it on the map, and start parked with a Take Off action.
