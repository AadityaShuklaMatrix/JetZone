# GlobeJet — Project Context

## What This Project Does
GlobeJet is a browser-based multiplayer aerial combat and territory game over a real map of Earth. Players own natural map-snapped home territories (~24–26 km², capped at 30–32 km²) whose borders follow real roads, rivers, and coastlines, fly jets over a fast vector map, dogfight to capture enemy territories, and grow an autopilot fleet.

## Key Files
- `docs/superpowers/plans/2026-12-20-globejet.md` — Human-readable 12-milestone functionality-first plan (Git commits compulsory).
- `docs/superpowers/specs/2026-12-20-globejet-design.md` — Full gameplay and rules specification.
- `GEMINI.md` — Workspace MapLibre 60 FPS camera and rendering guardrails.
- `src/territoryRegion.ts` — Fast radial ray-snap algorithm that carves a natural ~24–26 km² (max 30.5 km²) territory polygon from rendered map roads, rivers, coastlines, and borders.
- `src/flightModel.ts` — Pure jet flight physics (parked base state, `takeOffJet`, 1,000 km/h cruise, 3x Space boost to 3,000 km/h for 15s + 5s cooldown, click-to-lock autopilot waypoint with 5 km arrival orbit, contrail trail).
- `src/weapons.ts` — Straight-line tangent bullet simulation (`40` ammo, `0.12s` fire interval, `4 km` max range, `+10` auto-refill every `10s`).
- `src/flightInput.ts` — Named-action steering (`A`/`D`, `←`/`→`, on-screen buttons) and gun trigger (`F` / Fire button).
- `src/flightCanvas.ts` — 60 FPS HiDPI canvas overlay drawing the parked/flying fighter jet, ground shadow, and contrail.
- `src/mapController.ts` — Fast MapLibre vector map (clutter stripped, `fadeDuration: 0`), native GeoJSON home territory fill/border + geo-marker layers, and drag-safe flight camera.
- `src/main.ts`, `index.html`, `src/style.css` — GPS + 6-region base setup modal, Take Off flow, Nose-Up / North-Up toggle (`V`), parabolic recenter arc (`C`), and flight HUD.

## Current Project State
- **Milestone 1 (Basic Map Control):** Complete, verified, committed.
- **Milestone 2 (Flight Over Map Controls):** Complete, verified, committed.
- **Milestone 3 (Home Territory, Geo-Markers, Boost & Click-to-Navigate):** Complete, verified in browser, committed.
- **Milestone 4 (Basic Weapons — Guns Only):** Complete, verified in browser, committed.
  - Hold `F` (or on-screen **🔫 FIRE**) while airborne to fire straight-line tangent bullet bursts (`4 km` range, `0.12s` interval) with glowing golden tracers and muzzle flash, finite `40`-round ammo, and automatic `+10` refills every `10s`.
- **Dev server:** `npm run dev` at `http://127.0.0.1:5173/`; `npm run build` passes cleanly.

## Git Status
- **Branch:** `master` (clean working tree after Milestone 4 commit).

## Next Steps
- Have the user test Milestone 4 in the browser (`http://127.0.0.1:5173/`) and confirm guns feel great.
- **Milestone 5 (Two-Tab Multiplayer & Click-to-Command Fleet):** Live two-tab WebSocket sync of aircraft flight and gunfire, plus fleet click controls.
- **Milestone 6 (Health Bars & Dogfight Damage):** Visible health bars and proportional bullet damage across both tabs.
