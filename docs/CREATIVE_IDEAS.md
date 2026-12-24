# JetZone — Creative Ideas & Optimizations Backlog

This document tracks creative gameplay, visual, and performance suggestions proposed during development. Ideas are **not implemented** until explicitly approved.

---

## Pending Suggestions

- [ ] **Speed-Reactive Auto-Zoom (Dynamic Mach Camera):** When a pilot pushes past `4,000 km/h` or fires afterburners up to `12,000 km/h`, gently ease the camera out by `~0.6–1.2` zoom levels (e.g., from `3 km` scale toward `5–6 km` scale) and smoothly return to `3 km` when slowing down — paused whenever the player manually zooms. Gives players much better reaction time at supersonic speeds and makes `12,000 km/h` feel genuinely fast.
- [ ] **Mach Cone & Subtle Speed Lines Above 8,000 km/h:** Draw a crisp phosphor-green/cyan vapor shock cone around the jet nose and subtle HUD peripheral velocity ticks on the 60 FPS canvas when crossing `8,000+ km/h` (zero extra DOM nodes, pure canvas).
- [ ] **Hex Grid Tactical Coordinate Labels (e.g. `HEX-42E-18N`):** Show each hex base's deterministic grid code in the active aircraft card and drop broadcasts so squads can call out sectors cleanly in radio chat.
- [ ] **Adaptive Flight-Speed Map LOD (Supersonic Performance Mode):** Automatically hide minor road/highway label layers while flying above `5,000 km/h` (when pilots only need cities, coastlines, and bases) and fade them back in when slowing down or parked — cuts MapLibre symbol collision CPU cost during high-speed chases and dogfights.
- [ ] **Predictive Forward Vector-Tile Prefetcher & Multi-Scale Warm Cache:** Predict the jet's path 3–8 seconds ahead (from heading + speed + current zoom) and silently prefetch upcoming OpenFreeMap vector tiles into the browser CacheStorage/HTTP cache alongside a larger MapLibre `maxTileCacheSize` (`512+`) and zoomed-out overview tiles (`z-2`, `z-4`) so fast supersonic flight and zoom-outs never hit blank tiles.
- [ ] **Hangar — Aircraft Airframes, Skins & Designs:** Add a data-driven aircraft/skin registry (`src/aircraftCatalog.ts`), top-down SVG/PNG sprite + afterburner-anchor rendering in `src/flightCanvas.ts`, lightweight `aircraftId`/`skinId` sync on `NetJetState`, and persistent D1 loadout columns (`active_aircraft_id`, `active_skin_id`, `unlocked_cosmetics_json`) so players can customize their jets and see other pilots' skins live.

---

## Implemented / Removed

*(None yet — completed ideas will be marked `[x]` with their commit hash.)*
