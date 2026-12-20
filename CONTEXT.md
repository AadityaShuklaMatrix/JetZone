# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players start on a real 5 km × 5 km home square, fly jets over a realistic terrain map, dogfight to capture enemy squares, and grow an autopilot fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Functionality-first 12-milestone plan (Git commits compulsory at every milestone).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `index.html` & `src/style.css` — Full-screen map layout and minimal HUD.
- `src/mapController.ts` — Realistic MapLibre terrain map (OpenFreeMap Liberty + AWS Terrarium hillshading) with smooth pan, zoom, and North-Up / Free-Rotate controls.
- `src/main.ts` — Connects HUD buttons and live coordinate/zoom/bearing readout to the map controller.

## Current Status
- **Milestone 1 (Basic Map Control): Complete & verified in browser.**
- Realistic shaded terrain map renders with hills, water, highways, and upright rotating labels.
- Pan, zoom, rotation, and North-Up reset work smoothly with mouse, keyboard (`WASD`/Arrows, `Q`/`E`, `+`/`-`), and HUD buttons.

## Next Steps
- Have the user try Milestone 1 in the browser (`http://127.0.0.1:5173/`) and confirm it feels locked in.
- **Milestone 2 (Flight Over Map Controls):** Add a single jet flying smoothly at ~1,000 km/h with left/right steering and Nose-Up / North-Up view.
