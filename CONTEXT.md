# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own natural map-snapped home territories (~24–26 km², capped at 30–32 km²) whose borders follow real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, and grow an autopilot fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Human-readable 12-milestone functionality-first plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `src/territoryRegion.ts` — Fast radial ray-snap algorithm that carves a natural ~24–26 km² (max 30.5 km²) territory polygon from rendered map roads, rivers, coastlines, and borders.
- `src/flightModel.ts` — Pure jet flight physics (parked base state, `takeOffJet`, 1,000 km/h cruise, 3x Space boost to 3,000 km/h for 15s + 5s cooldown, click-to-lock autopilot waypoint with 5 km arrival orbit, contrail trail).
- `src/flightInput.ts` — Named-action steering (`A`/`D`, `←`/`→`, and on-screen bank buttons).
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing the parked/flying fighter jet, ground shadow, and contrail.
- `src/mapController.ts` — Fast MapLibre vector map (clutter stripped, `fadeDuration: 0`), native GeoJSON home territory fill/border + geo-marker layers, and drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — GPS + 6-region base setup modal, Take Off flow, Nose-Up / North-Up toggle (`V`), parabolic recenter arc (`C`), and flight HUD.

## Current Project State
- **Milestone 1 (Basic Map Control):** Complete, verified, committed.
- **Milestone 2 (Flight Over Map Controls):** Complete, verified, committed.
- **Milestone 3 (Home Territory, Geo-Markers, Boost & Click-to-Navigate):** Complete, verified in browser, committed.
  - GPS or 6-region picker drops a geo-marker, carves a natural road/river/coastline-snapped territory (~24.9 km² in San Francisco test, capped <= 30.5 km²), parks the jet at base, launches via **Take Off (`Space`)**, triggers **3x Speed Boost (`Space` while airborne)** for `15s`, and supports **click aircraft → live cursor targeting line → click map to lock destination** (flies straight there and orbits in a 5 km circle on arrival; manual `A`/`D` steering cancels autopilot).
- **Dev server:** `npm run dev` at `http://127.0.0.1:5173/`; `npm run build` passes cleanly.

## Git Status
- **Branch:** `master` (clean working tree after Milestone 3 commit).

## Next Steps
- Have the user test Milestone 3 in the browser (`http://127.0.0.1:5173/`) and confirm it feels locked in.
- **Milestone 4 (Basic Weapons — Guns Only):** Straight-line bullets along flight heading with finite ammo and timed refills.
- **Milestone 5 (Two-Tab Multiplayer & Click-to-Command Fleet):** Live two-tab sync, single-click jet selection, and double-click coordinate order with 5 km orbit circle.
