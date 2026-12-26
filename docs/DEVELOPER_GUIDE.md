# JetZone — Developer's Guide to the Codebase

This guide explains **where** every core feature and tuning value lives, **how** the databases and networking work, and **what else can break** when you change a value.

---

## 1. Master Configuration & Zero-Disconnect Live Hot-Reload (`src/gameConfig.ts` + `server/serverGameConfig.ts` + D1 `game_config_versions` — `master@33ffb1a`)

**Every tunable gameplay value across the entire codebase lives in two strictly separated files:**
- **`src/gameConfig.ts` (Client-safe):** Only the flight, basic weapon feel, fleet cap, and map zoom values the browser needs for 60 FPS flight and HUD rendering.
- **`server/serverGameConfig.ts` (Private Server-only):** Bot AI/timers, bullet damage, oriented 75% hitboxes, anti-cheat ceilings, WS rate limits, and disconnect/guest cleanup windows. **Never** imported by `src/`, **never** bundled into browser JS, and **never** sent in `WELCOME` or `CONFIG_UPDATE` (stripped via `toClientGameConfig()`).

### Live Editing Without Redeploying (Zero Player Disconnect)
1. **One-time Cloudflare setup:**
   - Apply D1 migration: `npx wrangler d1 migrations apply jetzone-accounts --remote` (creates `game_config_versions` from `migrations/0003_game_config.sql`).
   - Add one Cloudflare **Secret** named **`ADMIN_TOKEN`** (long random passphrase) in **Workers & Pages → `jetzone` → Settings → Variables and Secrets → Add → Secret**. *(If `ADMIN_TOKEN` is unset, `/api/admin/*` fails closed with `503`.)*
2. **Edit live anytime:** Open **`https://jetzone.fun/admin/config`** (or `http://127.0.0.1:5173/admin/config` in local dev, default dev token `dev-admin`), unlock with your `ADMIN_TOKEN`, adjust any number, and click **APPLY LIVE (0ms DISCONNECT)**.
3. **Version history & 1-click rollback:** Every save appends an immutable row to `game_config_versions` in D1 (`worker/d1ConfigStore.ts` / `data/local-config.json` in dev). You can roll back to any previous version or reset to defaults in 1 click.
4. **How it stays private & fast at 100,000 players:** `GameWorld` reads D1 **once** on cold start inside `blockConcurrencyWhile` (0 DB reads during the 33ms tick loop). Clicking **Apply Live** writes to D1, calls `POST /internal/config-reload` on `GameWorld`, updates `this.config` & auto-derived `this.limits` in-place (zero DO restart, zero WebSocket drops), and broadcasts `CONFIG_UPDATE` (client-safe fields only) to all connected pilots.

---

## 2. Quick Tuning Map (Where to Change Important Values)

| Feature / Tuning Knob | Primary File | Exact Config Path / Function | What Else It Affects & Be Careful About |
| :--- | :--- | :--- | :--- |
| **Jet Cruise Speed & Boost** | `src/gameConfig.ts` (`flight.*`) | `flight.minCruiseSpeedKmh` (`1000`), `flight.maxCruiseSpeedKmh` (`8000`), `flight.boostBonusKmh` (`4000`), `flight.boostDurationSec` (`15`), `flight.cooldownSpeedKmh` (`600`) | **Auto-synced everywhere!** Server anti-cheat caps (`maxJetSpeedKmh`, `bulletMaxSpeedKmh`), client flight physics (`src/flightModel.ts`), `#throttle-slider` min/max, and Boost HUD labels (`src/hudPanels.ts`) all update automatically from `WELCOME.config`. |
| **Default Spawn / Takeoff Zoom Scale & Jet Switching** | `src/gameConfig.ts` (`map.*`), `src/mapController.ts`, `src/main.ts` | `map.defaultFlightScaleKm` (`3`), `computeZoomForScaleKm(lat, scaleKm)`, `recenterOnJet(preferredZoom, preserveZoom)` | Used by `TerrainMapController`, `establishHomeBase()`, `handleTakeOff()`, `recenterOnJet()`, and the `50 km` minimap click in `src/main.ts`. Selecting/switching jets (`selectMainJet`, `onSelectJet`, `cycleMainJet`) passes `preserveZoom = true` so clicking an aircraft keeps the current map scale without zooming in or dipping. |
| **Hexagon Territory Opacity & Glow** | `src/gameConfig.ts` (`map.*`), `src/mapController.ts` | `map.homeTerritoryFillOpacity` (`0.11`), `map.remoteTerritoryFillOpacity` (`0.10`), `ensureTerritoryLayers()` | Affects map readability over terrain and cities. Keep `fill-opacity` low (`0.08–0.14`) so roads/land stay clear while the `#39ff88` / `#ff4d5a` borders stand out. Verified in `tests/satelliteTiles.test.ts`. |
| **World Hex Grid Base Size** | `src/gameConfig.ts` (`map.*`), `src/hexGrid.ts` | `map.hexRadiusMercM` (`3500`), `map.territoryMinSeparationKm` (`6.0`) | **World-reset only!** Shared by client and server; do not change mid-season while existing territory rings are stored in SQLite. |
| **Satellite Map Feature Flag** | `src/gameConfig.ts` (`map.*`), `src/mapController.ts` | `map.enableSatelliteMapFeature` (`false`) or env `VITE_ENABLE_SATELLITE_MAP=true` | When `false`, zero Esri requests fire, `public/tile-cache-sw.js` is not registered, and `#pop-toggle-map-theme` stays hidden. Optional `VITE_ARCGIS_API_KEY` appends `?token=`. |
| **Weapons, Ammo & Hit Detection** | `src/gameConfig.ts` + `server/serverGameConfig.ts` (`weapons.*`), `src/hitbox.ts`, `server/gameWorld.ts` | Client: `bulletMaxRangeKm` (`16`), `bulletMinSpeedKmh` (`14000`), `bulletMuzzleVelocityBonusKmh` (`8000`), `bulletMaxAmmo` (`40`), `bulletFireIntervalSec` (`0.12`). Private server-only: `bulletDamage` (`5`), `bulletMinFireIntervalMs` (`80`), `jetHitboxLengthKm` (`1.26`), `jetHitboxWidthKm` (`1.2`) | Server is **authoritative** for ammo, fire rate, range, damage, and kills; uses an $O(1)$ `0.15°` spatial `jetGrid`, 16-slot lag-compensation ring buffer (`<= 250ms` rewind from shooter `rttMs`), zero-delay shot catchup inside `SHOT_FIRED`, and oriented middle-75% hitbox (`src/hitbox.ts`). Client renders world-scale sprites (`256×256` baked, `1.68 km` visual) + 0ms predicted impact sparks. Keep `bulletFireIntervalSec * 1000 >= bulletMinFireIntervalMs`. |
| **Bots & Lone-Pilot Missions** | `server/serverGameConfig.ts` (`bots.*`), `server/gameWorld.ts` | Private server-only: `bots.maxActiveBots` (`64`), `bots.firstSpawnDelayMs` (`7000`), `bots.respawnMinDelayMs` (`45000`), `bots.respawnMaxDelayMs` (`120000`), `bots.baseOrbitRadiusKm` (`5.5`), `bots.banditHp` (`60`), `bots.banditSpeedKmh` (`2400`), `bots.fireRangeKm` (`10`), `bots.fireIntervalMs` (`450`) | Uses $O(1)$ `onlinePlayerBucket` / `onlineBucketPlayers` (`0.5°` ~55 km cells) to detect lone pilots. Bots orbit parked bases and immediately intercept on takeoff; never persisted to D1/SQLite, excluded from `SECTOR RANK`, and never steal human hex bases. |
| **Aircraft Catalog, Hangar & Loadout Sync** | `src/aircraftCatalog.ts`, `src/hangarModal.ts`, `src/flightCanvas.ts`, `public/assets/aircraft/*.svg`, `migrations/0002_aircraft_loadout.sql` | `DEFAULT_AIRCRAFT_ID` (`apex-strike`), `DEFAULT_SKIN_ID` (`tactical-blue`), `resolveAircraftSkin()`, `isValidAircraftSkin()`, `AircraftSpriteCache` (`160×160` baked canvases), `POST /api/auth/loadout`, WS `SET_LOADOUT` / `LOADOUT_UPDATED` | Add new airframes or skins in `src/aircraftCatalog.ts` ($O(1)$ `Map` lookup) and drop static SVGs in `public/assets/aircraft/` (nose facing straight UP `0°`, centered at `(50%, 50%)`). Server enforces `isValidAircraftSkin()` on every `SET_LOADOUT`, `JOIN`, `JET_UPDATE`, and `/api/auth/loadout` call. Remember to run `migrations/0002_aircraft_loadout.sql` on remote D1 before production deploys. |
| **Predictive Tile Prefetch & Multi-Scale Cache** | `src/tilePrefetcher.ts`, `src/mapController.ts` | `MAP_TILE_CACHE_SIZE` (`640`), `MAP_TILE_CACHE_ZOOM_LEVELS` (`8`), `PREFETCH_INTERVAL_MS` (`1200`), `MAX_CONCURRENT_PREFETCHES` (`4`), `computePredictiveTileCoords()` | Auto-discovers the active vector source's `{z}/{x}/{y}` template once on `style.load` and prefetches forward heading tiles (`2.5s`, `5.5s`, `9.0s` + flanks) plus `z-2`/`z-4` overview tiles with low priority and a bounded `420`-key LRU set. Never remove the throttle or concurrency cap, or fast jets will spam the tile CDN. |
| **60 FPS Rendering, Frame Sync & HUD Dirty-Checks** | `src/flightCanvas.ts`, `src/main.ts`, `src/hudPanels.ts`, `src/mapController.ts` | `FlightCanvasOverlay` (frustum culling + baked SVG sprites + text width cache; contrails removed), `mapController.onRender()` phase-lock, `HudPanelsController` dirty-check cache + live `#footer-fps` | Keep `#flight-canvas` phase-locked to MapLibre's `'render'` event so jets never micro-jitter against the moving map; never add `backdrop-filter: blur(...)` to always-visible HUD buttons over the WebGL map; keep `frame()` on monotonic `nowMs` (`rAF` timestamp) rather than `Date.now()`. |
| **Disconnect Grace & Guest Cleanup** | `src/gameConfig.ts` + `server/serverGameConfig.ts` (`fleet.*`), `server/gameWorld.ts` | `fleet.maxOwnedJets` (`6`); private server-only: `fleet.disconnectGraceMs` (`60000`), `fleet.guestIdleTtlMs` (`1800000`) | Registered accounts keep their login row in D1; only live world bases/jets despawn after `disconnectGraceMs` offline. Guest accounts are pruned completely after `guestIdleTtlMs` offline. |
| **WebSocket Flood & Payload Caps** | `server/serverGameConfig.ts` (`server.*`), `server/gameWorld.ts` | Private server-only: `server.wsRateBurst` (`60`), `server.wsRateRefillPerSec` (`40`), `server.wsRateMaxViolations` (`30`), `server.maxWsMessageBytes` (`65536`) | Checked **before** `JSON.parse()`. Lowering burst/refill too far will falsely kick active dogfighters sending `20 Hz` `JET_UPDATE` + `SHOT_FIRED` + `PING` packets (guarded by `tests/gameWorld.security.test.ts`). |
| **Land-Only Placement Mask** | `src/landMask.ts` & `src/landMaskData.ts` | `isLandCoordinate(lat, lng)` (0.25° Natural Earth RLE, 27.9 KB) | Used on both client (fast pre-check) and server (authoritative `JOIN_REJECTED` `reason: 'water'`). Client also runs a fine MapLibre vector water check in `src/territoryRegion.ts`. |

---

## 2. Database Architecture & Why This Schema Was Chosen

JetZone intentionally splits **permanent account data** from **live 30 Hz world simulation state**:

### A. Unified Global Account Database — Cloudflare D1 (`jetzone-accounts`, binding `ACCOUNTS_DB`)
Schema lives in `migrations/0001_init_accounts.sql` + `migrations/0002_aircraft_loadout.sql` and is accessed via `worker/d1AccountStore.ts`:
- **`users`**: `id` (PK), `email` (UNIQUE), `callsign`, `password_hash` (`PBKDF2-SHA256`), `google_sub` (partial UNIQUE index `idx_users_google_sub`), `auth_provider` (`email | google | guest`), `next_jet_seq`, `status` (`active | muted | suspended | banned`), `status_reason`, `status_until_ms`, `active_aircraft_id`, `active_skin_id`, `created_at_ms`, `last_seen_ms`.
- **`sessions`**: `token_hash` (PK), `user_id` (FK → `users.id` `ON DELETE CASCADE`), `expires_at_ms`. Indexed by `user_id` and `expires_at_ms` so sign-out, ban revocation, and expired-session cleanup stay $O(\log N)$.
- **`admin_audit_log`**: immutable moderation trail (`id`, `admin_id`, `target_user_id`, `action`, `reason`, `ip`, `created_at_ms`) indexed by `(created_at_ms DESC)` and `(target_user_id, created_at_ms DESC)`.

**Why this schema was chosen:**
1. **Zero-user Durable Object cold starts:** The real-time `GameWorld` DO never loads 100,000 user accounts into RAM on boot.
2. **Edge authentication before WebSocket routing:** `worker/index.ts` verifies session cookies and ban status against D1 at the Cloudflare edge before ever waking or routing into a Durable Object.
3. **One global identity across future Earth sectors:** When we split the world into regional DOs (`sector-apac`, `sector-eur`, `sector-americas`), every sector shares the same D1 login, callsign, and moderation status.
4. **Account-takeover prevention:** `idx_users_google_sub` guarantees a Google account binds to one unique `google_sub` rather than trusting unverified email strings.

### B. Live World State — Durable Object SQLite (`GameWorld` in `worker/index.ts`) & Local Dev JSON (`server/wsPlugin.ts`)
- Holds only **active** `territories` and `jets` (loaded on DO wake, persisted incrementally via `WorldPersistence`).
- In production, `worker/index.ts` uses Durable Object SQLite (`ctx.storage.sql`) with `locationHint: 'apac'` (singleton `world-apac-se-v1` until Stage B.5 P4 sector routing).
- In local Vite dev (`npm run dev`), `server/wsPlugin.ts` runs the exact same `GameWorldCore` class backed by `data/local-world.json` so dev and production share 100% of game rules.

---

## 3. Player ↔ Server and Player ↔ Player Communication

All player-to-player interaction is **strictly server-authoritative** (never peer-to-peer). Every shared message type is defined in `src/netProtocol.ts`.

1. **HTTP Auth & Bootstrap (`worker/index.ts` / `server/wsPlugin.ts`):**
   - `POST /api/auth/guest`, `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/loadout`, `GET /api/auth/me`, and Google OAuth (`/api/auth/google`, `/api/auth/google/callback`).
   - Issues `HttpOnly`, `SameSite=Lax` (`Secure` in prod) session cookies with `Origin` checks and `429` IP rate limiting.
   - `GET /api/net-info` exposes live `edgeColo`, `doColo`, and `accountStore` for real latency diagnostics.
2. **WebSocket Real-Time Loop (`/ws` → `GameWorldCore`):**
   - **Connect:** Worker validates session cookie + `Origin` at the edge, injects `X-JetZone-*` headers (including Cloudflare `request.cf` coarse lat/lng for guest auto-spawn), and upgrades the WebSocket into `GameWorld`.
   - **Initial Sync:** Server sends `WELCOME` with the player's own territories/jets, remote territories/jets, `suggestedSpawn`, and `serverInfo` (`edgeColo`, `doColo`).
   - **Player → Server (`src/multiplayerClient.ts`):**
     - `JOIN`: claims a land-only World Hex Grid base (checked atomically via $O(1)$ spatial grid `territoryGrid` and offline land mask; rejects overlaps/water with `JOIN_REJECTED`).
     - `JET_UPDATE`: sent at ~20 Hz (or immediately on takeoff/land/boost/turn change). Server validates ownership, speed cap, turn rate, and teleport distance, then broadcasts `JET_STATE` to other players.
     - `SHOT_FIRED`: server checks airborne status, `80ms` fire cooldown, and authoritative 40-round ammo, anchors bullet origin to server-estimated jet position, simulates hit detection on its `33ms` tick, and broadcasts `SHOT_FIRED` / `JET_HIT` / `JET_DESTROYED` / `TERRITORY_CAPTURED`.
     - `SET_LOADOUT`: validated in $O(1)$ via `isValidAircraftSkin()`, stamps all owned jets, persists, and broadcasts `LOADOUT_UPDATED` to all connected clients.
     - `DELETE_JET`, `CHAT` (sanitized, 120 chars, 1/sec rate limit), `PING` → `PONG` (RTT measurement).
   - **Client Real-Time Smoothing (`src/netSync.ts`):**
     - Uses half-RTT dead-reckoning (`projectRemoteJet`) so remote jets render where they are *now*, not where they were half a round-trip ago.
     - Uses wall-clock delta catch-up (`computeWallClockSimSteps`) when returning from a background browser tab so jets never freeze in the past.

---

## 4. Critical Guardrails to Respect Before Editing

- **100k-Player Hot-Path Rule (`AGENTS.md`):** Never add $O(N)$ loops inside the `33ms` server tick, `60 FPS` client frame loop, `handleMessage`, or auth lookups. Use indexed `Map`/`Set` lookups and spatial grids (`TERRITORY_GRID_CELL_DEG = 0.1`, `ACTIVITY_BUCKET_DEG = 0.5`).
- **MapLibre 60 FPS Guardrails (`GEMINI.md`):** Never call `map.jumpTo()` while the user is dragging or zooming; never add live `raster-dem` hillshading or street-level clutter layers; keep `fadeDuration: 0`.
- **CI Lockfile Rule (`AGENTS.md`):** Whenever `package.json` changes, commit `package-lock.json` too and verify `npm test` (`tests/lockfile.test.ts`).
- **Restart Dev Server on `server/*.ts` Edits:** Vite HMR reloads `src/*` automatically, but changes to `server/*.ts` require restarting `npm run dev`.
- **SEO, Social Cards, Static Guides & Anti-Clone Defense (`master@1979389`, `master@fd4e298`):**
  - Core metadata, Open Graph/Twitter cards, `VideoGame` + `Organization` + `FAQPage` JSON-LD, and the semantic **Game Intel** modal (`#intel-modal`, opened via `#btn-welcome-intel` or `#pop-open-intel`, closed via `Esc` or `#btn-intel-close` in `src/main.ts`) live in `index.html`. When you add official social links later, add a `"sameAs": [...]` array inside the `Organization` object in `index.html`.
  - Crawler and AI assistant context files live in `public/robots.txt`, `public/sitemap.xml`, `public/llms.txt`, `public/llms-full.txt`, and `public/og-image.jpg` (`1200×630`, <300 KB). Zero-WebGL static SEO subpages live in `public/how-to-play/index.html`, `public/aircraft/index.html`, and `public/faq/index.html` (styled by `public/seo-pages.css` and served cleanly in local Vite dev via `staticSubpageIndexPlugin()` in `vite.config.ts`). Keep them synced whenever major gameplay mechanics or aircraft change; `tests/seo.test.ts` gates `npm run build`.
  - **Anti-Iframe & Clone Site-Lock:** `public/_headers` (Cloudflare Static Assets, zero Worker CPU) and `worker/securityHeaders.ts` (`withSecurityHeaders` in `worker/index.ts`) enforce `Content-Security-Policy: frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy`. On the client, `src/siteLock.ts` (`enforceSiteLock()` at the top of `src/main.ts`) allows `jetzone.fun`, `www.jetzone.fun`, `localhost`, `127.0.0.1`, `[::1]`, and `*.workers.dev`, and blocks ripped mirrors or foreign iframes with a redirect overlay to `https://jetzone.fun/`. If you ever add a new custom domain, add it to `ALLOWED_EXACT_HOSTS` in `src/siteLock.ts` and `server/auth.ts`.
  - **Lone-Pilot Enemy Bot Intercepts (Phase 1 — `master@8cedb3a`):** Configured by `BOT_*` constants at the top of `server/gameWorld.ts` (`BOT_MAX_ACTIVE = 64`, `BOT_FIRST_SPAWN_DELAY_MS = 10_000`, `BOT_RESPAWN_MIN/MAX_DELAY_MS = 45s–120s`, `BOT_BANDIT_HP = 60`, `BOT_BANDIT_SPEED_KMH = 2400`, `BOT_FIRE_RANGE_KM = 10`, `BOT_FIRE_INTERVAL_MS = 450`). Uses $O(1)$ `onlinePlayerBucket` / `onlineBucketPlayers` (`0.5°` ~55 km cells) to detect lone airborne pilots without scanning all players, runs 3-rule AI (intercept, fire in cone, break-off & loop) inside `GameWorldCore.step()`, emits `BOT_MISSION_START` / `BOT_MISSION_COMPLETE` to the target socket, and renders the left-side `#mission-alert-card` in `src/hudPanels.ts` (bots use `bot:` owner prefix, are never persisted to D1/SQLite, never appear in `SECTOR RANK`, and never steal human hex bases).
