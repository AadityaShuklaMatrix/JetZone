# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own real 5 km × 5 km home squares, fly jets over a fast vector terrain map, dogfight to capture enemy squares, and grow an autopilot fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Human-readable 12-milestone functionality-first plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `src/flightModel.ts` — Pure jet flight physics (1,000 km/h cruise, 75°/s banking, contrail trail).
- `src/flightInput.ts` — Named-action steering (`A`/`D`, `←`/`→`, and on-screen bank buttons).
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing the fighter jet, ground shadow, and contrail.
- `src/mapController.ts` — Fast MapLibre vector map (OpenFreeMap Liberty with heavy clutter & live DEM hillshade removed, `fadeDuration: 0`), free pan/zoom/rotate, and drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — 60 FPS flight loop, Nose-Up / North-Up toggle (`V`), parabolic zoom-out → zoom-in **Center on Jet (`C`)** animation, and flight HUD.

## Current Project State
- **Milestone 1 (Basic Map Control):** Complete, browser-verified, and locked in.
- **Milestone 2 (Flight Over Map Controls):** Complete, browser-verified, and locked in.
  - Jet cruises smoothly at 1,000 km/h with shadow, contrail, keyboard/button steering, Nose-Up / North-Up view, free map dragging/exploration, animated zoom-out/zoom-in centering back on the moving jet, and fast vector map rendering.
- **Dev server:** `npm run dev` serves at `http://127.0.0.1:5173/`; `npm run build` typechecks and builds cleanly.

## Git Status
- **Branch:** `master` (clean working tree)
- **Recent commits:**
  - `31cde86` — Add workspace MapLibre camera and rendering rules (`GEMINI.md`)
  - `aa1467d` — Strip heavy vector clutter layers and live DEM hillshade for faster rendering
  - `c950a72` — Animate centering on jet with parabolic zoom-out and zoom-in arc
  - `615b02e` — Pause flight `jumpTo` during pointer drag and wheel zoom
  - `e575106` — Allow free map navigation while flying and center back on jet
  - `282bc42` — Milestone 2: Flight over map controls
  - `eade47b` — Milestone 1: Basic terrain map and camera controls

## Next Steps
- **Milestone 3 (Home Square & Geo-Markers):** Divide Earth into 5 km × 5 km squares, assign the player's home square via location/geo-marker (or region picker fallback), highlight it on the map, and start parked with a **Take Off** button.
- **Milestone 4 (Basic Weapons — Guns Only):** Straight-line bullets along flight heading with finite ammo and timed refills.
- **Milestone 5 (Two-Tab Multiplayer & Click-to-Command Fleet):** Live two-tab sync, single-click jet selection, and double-click coordinate order with 5 km orbit circle.
