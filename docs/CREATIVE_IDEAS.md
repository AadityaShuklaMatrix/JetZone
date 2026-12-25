# JetZone — Creative Ideas & Optimizations Backlog

This document tracks creative gameplay, visual, and performance suggestions proposed during development. Ideas are **not implemented** until explicitly approved.

---

## Pending Suggestions

- [ ] **Speed-Reactive Auto-Zoom (Dynamic Mach Camera):** When a pilot pushes past `4,000 km/h` or fires afterburners up to `12,000 km/h`, gently ease the camera out by `~0.6–1.2` zoom levels (e.g., from `3 km` scale toward `5–6 km` scale) and smoothly return to `3 km` when slowing down — paused whenever the player manually zooms. Gives players much better reaction time at supersonic speeds and makes `12,000 km/h` feel genuinely fast.
- [ ] **Mach Cone & Subtle Speed Lines Above 8,000 km/h:** Draw a crisp phosphor-green/cyan vapor shock cone around the jet nose and subtle HUD peripheral velocity ticks on the 60 FPS canvas when crossing `8,000+ km/h` (zero extra DOM nodes, pure canvas).
- [ ] **Hex Grid Tactical Coordinate Labels (e.g. `HEX-42E-18N`):** Show each hex base's deterministic grid code in the active aircraft card and drop broadcasts so squads can call out sectors cleanly in radio chat.
- [ ] **Adaptive Flight-Speed Map LOD (Supersonic Performance Mode):** Automatically hide minor road/highway label layers while flying above `5,000 km/h` (when pilots only need cities, coastlines, and bases) and fade them back in when slowing down or parked — cuts MapLibre symbol collision CPU cost during high-speed chases and dogfights.
- [ ] **Per-Jet Squadron Liveries & Combat-Unlocked Ace Skins:** Let players assign a distinct livery to each jet in their 6-jet fleet (e.g. Black Ops for lead jet, Tactical Blue for wingmen) and unlock rare Ace liveries via live combat kills or territory captures (tracked in D1).
- [ ] **Live Public Sector Feed (`GET /api/public-stats`):** Edge-cached (30s) public JSON endpoint returning live active pilot count, total claimed territories, and busiest cities (zero private user data) so game directories, Discord bots, and AI assistants can display real-time activity for `jetzone.fun`.
- [ ] **Escalating Bot Threat Tiers (Bandit → Ace → Squadron):** Start Mission 1 with a single standard Bandit (`60 HP`), upgrade later missions to a faster Ace (`100 HP`, Black Ops livery), and occasionally trigger a 2-jet Bandit pair (`THREAT LEVEL: EXTREME`) with a mission win-streak counter.
- [ ] **Bot Wreckage Salvage Pickup:** When a pilot destroys an enemy bot, drop a temporary glowing salvage pickup at the crash coordinates that refills ammo and restores +30 HP on fly-through, rewarding aggressive dogfights.
- [ ] **Admin Panel Live Config Tuner (Zero-Disconnect Hot Reload):** Store live config overrides in Cloudflare D1 behind the Stage F Admin Panel with clean sliders/inputs and push a `CONFIG_UPDATE` WebSocket broadcast to connected players so mid-game tuning updates instantaneously with zero reconnect blip and 100% private server values.

---

## Implemented / Removed

- [x] **Auto-Derived Anti-Cheat Speed Ceilings + Private Live Cloudflare `GAME_CONFIG_OVERRIDES`** — DONE (`master@6beefbd`, hardened `master@911dba9`): Split config into client-safe `src/gameConfig.ts` and private server-only `server/serverGameConfig.ts`, removed public `/api/config`, stripped all server/bot/anti-cheat fields from `WELCOME.config` and the browser bundle, added `"keep_vars": true` to `wrangler.jsonc`, and auto-derived server anti-cheat speed/bullet ceilings (`getDerivedServerLimits`).
- [x] **Hangar — Aircraft Airframes, Skins & Designs** — DONE (`master@5009086`): Imported all 5 military liveries (`Tactical Blue`, `Arctic Superiority`, `Military Olive`, `Desert Operations`, `Black Ops`) into `F-22 Apex Strike` alongside `F-99 Interceptor`, built the Avionics HUD Hangar modal (`src/hangarModal.ts`, `H` key + top bar button), and wired authoritative WS `SET_LOADOUT` + `POST /api/auth/loadout` + D1 `migrations/0002_aircraft_loadout.sql` persistence.
- [x] **Predictive Forward Vector-Tile Prefetcher & Multi-Scale Warm Cache** — DONE (`master@dea938e`): Added `src/tilePrefetcher.ts`, raised MapLibre `maxTileCacheSize` to `640` and `maxTileCacheZoomLevels` to `8`, and wired throttled heading+speed forward vector-tile prefetching + `z-2`/`z-4` overview tile warm-up into `src/mapController.ts` and `src/main.ts`.
