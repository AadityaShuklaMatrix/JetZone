# GlobeJet — Gameplay & System Design Specification

**Date:** 2026-12-20  
**Status:** Draft (Pending User Approval)

---

## 1. Intent & Why

GlobeJet is a browser-based multiplayer aerial combat and territory game set on a real-world Earth map, inspired by **DEFCON** for tactical fleet command and radar tension.

Every player owns real `5 km × 5 km` squares on Earth—starting near their actual physical GPS location—with one jet tied to each owned square. Players take off over a fast-scrolling **Google-Terrain-style physical relief map**, scout through strict radar fog-of-war to find rivals, dogfight with straight-line bullets and narrow-cone missiles (or negotiate over vulnerable cockpit radio comms), and capture enemy squares by shooting down their flying jets.

To keep bandwidth minimal and gameplay responsive at 60 FPS, the client and server share one mathematical motion model (**dead reckoning**). Data is sent only when an event occurs (turning, boosting, shooting, radar contact, comms, landing, or leaving), filtered strictly to what lies inside each player's radar circles.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals (v1)
- **Real-Location Earth Grid:** Divide Earth into `5 km × 5 km` squares; assign new players the nearest unclaimed square to their browser GPS (with a region-picker fallback if GPS is blocked).
- **Dual Map Experience:**
  1. **Flight View:** Full-color **Google-Terrain-style map** (shaded hill/mountain relief, elevation contours, rivers, roads, and place labels) scrolling smoothly at flight speed beneath the active jet, with a **Nose-Up / North-Up** camera toggle.
  2. **DEFCON Fleet Map:** Instant toggle to a deep-black glowing neon vector radar map showing owned squares, `25 km` jet radar rings, `10 km` base radar rings, fleet orders, and pitch-black fog of war outside radar coverage.
- **Skillful Flight & Dogfighting:** Steady Mach 0.9 (`1,000 km/h`) cruise, smooth keyboard/touch banking or click-to-coordinate flight, a `5s` hold-to-boost meter (wider turns while boosting; `5s` overheat slowdown only if completely drained), tangent bullets, and `±15°` forward-cone missiles with timed ammo refills.
- **Fair Territory Capture, Pit-Stops & Anti-Combat-Logging:**
  - Unclaimed squares remain unclaimed; players only capture squares owned by other real players by destroying that square's jet while it is flying.
  - Jets cannot land during the `30s` active combat timer. Out of combat, **Land** steers on autopilot to the player's closest unoccupied square (`10s` repair; indefinite parking at its true home square, or a max `10-minute` emergency pit-stop on another owned square).
  - Leaving or disconnecting during active combat forfeits the main jet's home square to the latest still-living combat opponent from the last `30s`; leaving in cruise sends all airborne jets home on autopilot.
- **Fleet Control, Comms & Diplomacy:** Switch manual control to any owned jet anytime; remaining flying jets run **Recruit** autopilot (`Follow Main`, `Go To Coordinate`, `Return to Base`). Mark rivals **Friendly** (auto-clears if they shoot you) and open live text **Radio Comms** (locks both main jets' weapons while talking, with a `3s` warning on hangup).
- **Dev Solo-Test Mode:** Include a dev-only toggle to spawn 1–2 nearby test bots so dogfighting and captures can be tested solo, while keeping live gameplay strictly human-vs-human PvP.

### Non-Goals (v1)
- No AI-owned neutral squares in live production mode.
- No higher autopilot ranks (`Veteran`, `Ace`) in v1—data structures will include `pilotLevel = 'Recruit'` so promotions can be added cleanly later.
- No voice/microphone WebRTC chat in v1 (cockpit text radio only).
- No external email/OAuth setup required (instant Callsign + optional PIN/password).

### Anti-Goals (Failure Modes to Avoid)
- **No constant tick-spam networking:** Never stream `[lat, lng, heading]` 20 times per second for planes flying on a predictable trajectory.
- **No mid-fight safe-zone hopping:** Entering a square must never grant instant invincibility during active combat.
- **No permanent jet hiding:** A jet parked on a secondary square must never stay grounded past `10 minutes` to permanently shield its true parent square from capture.
- **No fog-of-war leaks:** The server must never send enemy positions or squares outside the player's active radar coverage.
- **No big-bang integration bloat:** Prove single-jet flight and 2-jet event sync before layering fleet AI, comms, and pit-stop timers.

---

## 3. Constraints

- **Platform:** Web browser (desktop keyboard/mouse + responsive mobile touch controls).
- **Zero-Cloud Local Setup:** Runs locally with a single command (`npm run dev`) using TypeScript, Vite, MapLibre GL JS + HTML5 Canvas, a Node.js `ws` WebSocket server, and SQLite.
- **Shared Deterministic Math:** Client and server import the exact same `shared/` TypeScript kinematic and grid formulas so predicted trajectories match.

---

## 4. Approaches Considered

| Approach | Summary | Trade-off & Decision |
| :--- | :--- | :--- |
| **1. Shared Event-Math Engine + Canvas Overlay on MapLibre (Selected)** | MapLibre renders real rotating terrain tiles (Flight View) and dark vector coastlines (DEFCON View). An HTML5 Canvas overlay renders jets, projectiles, `5 km` grid lines, and glowing radar fog-of-war at 60 FPS. Client and server compute `evaluateJetAt(state, timestamp)` from sparse WebSocket events. | **Chosen.** Honors minimal event-only networking, keeps client/server math identical, and delivers smooth Google-Terrain visuals without reinventing map tile caching. Uses fast local flat-tangent plane math within the `25 km` radar bubble (<0.01% curvature difference). |
| **2. Constant Server-Tick Snapshot Loop** | Server steps physics 20 times/sec and streams continuous position snapshots to clients. | **Rejected.** Wastes bandwidth when planes fly straight or bank steadily, directly contradicting the event-driven design. |
| **3. Custom Raw Canvas Tile Engine (No MapLibre)** | Manually download and rotate slippy-map tiles and GeoJSON coastlines inside one raw 2D Canvas. | **Rejected.** Spends substantial engineering effort rebuilding rotated tile caching, zoom transitions, and terrain hillshading instead of core gameplay. |

---

## 5. Detailed System & Gameplay Design

### 5.1 Earth Territories (Map-Snapped Regions, ~24–26 km², Max 30–32 km²)
- Instead of rigid synthetic squares, each player's territory boundary is **derived directly from real map elements** (major roads, highways, rivers, shorelines, and administrative borders) around their chosen geo-marker so the border sits naturally embedded in the geography of the area.
- **Target & Cap:** Target area is **24–26 km²** (equivalent to ~5 km × 5 km), with a strict upper cap of **30–32 km²** so no player starts with an unfairly large region.
- **Fast Radial-Snap Generation:** Cast radial rays around the player's geo-marker, snap each boundary point onto the nearest map road/waterway/border feature within the target band (falling back smoothly to the target radius over open water/unmapped terrain), compute exact geodesic polygon area, and normalize gently if the area exceeds `30–32 km²`.

### 5.2 Accounts, Persistence & Spawn
- **Login:** Players enter a unique **Callsign** (`3–16` chars) and an optional **PIN/Password** (stored hashed in SQLite; session token persisted in `localStorage`). Returning with the same token or Callsign + PIN restores all owned squares and current jet states.
- **First Spawn:** On first join, the client requests browser geolocation (`navigator.geolocation`) and sends `(lat, lng)` to the server. If denied/unavailable, the player chooses from a **Fallback Region Picker** (e.g., North America, Europe, South Asia, East Asia, South America, Oceania hub coordinates).
- **Nearest Free Square Search:** The server performs an expanding ring search (`radius = 0, 1, 2, ...` squares) from the target coordinate and assigns the closest unclaimed `5 km × 5 km` land/coastal square (or nearest free square to the chosen coordinate), creating 1 grounded `100 HP` starter jet (`parentSquareId = square.id`) set as the player's `mainJetId`.

### 5.3 Flight Kinematics, Controls & Speed Boost (`s = 5s`)
All tuning constants live in `shared/config.ts`:

| Parameter | Default Value | Notes |
| :--- | :--- | :--- |
| **Cruise Speed** | `1,000 km/h` (`~277.78 m/s`) | ~Mach 0.9; crosses one `5 km` square in `18s` (`50 km` in `3 min`). |
| **Boost Speed & Duration (`s`)** | `1,800 km/h` (`1.8×`), up to `s = 5.0s` | Hold-to-boost fuel meter (`100% -> 0%` over `5.0s`; recharges `16%/s` when not boosting/overheated — *Builder call*). |
| **Overheat Penalty** | `500 km/h` (`0.5×`) for `5.0s` | Triggered **only** if the boost meter hits `0%`. Boost is locked until the `5.0s` penalty finishes. |
| **Turn Rates** | Cruise: `75°/s` • Boost: `42°/s` • Overheat: `95°/s` | *(Builder call)* Wider turn radius at high speed; tighter turn radius at low speed. |

- **Steering Events:**
  - Manual banking (`A`/`D`, `ArrowLeft`/`ArrowRight`, or touch HUD `[◀ BANK]` / `[BANK ▶]`) sends `TURN_START(dir: -1 | 1)` on press and `TURN_STOP` on release.
  - Clicking a point on either the Flight View map or DEFCON map sends `SET_WAYPOINT(lat, lng)` for the target jet (works for both the main jet and autopilot fleet jets). The jet smoothly banks at its active turn rate toward the bearing of `(lat, lng)` and then flies straight; once an autopilot jet reaches a clicked coordinate without further orders, it orbits that coordinate in a gentle loiter circle (`~1.5 km` radius — *Builder call*).
  - Taking off from a grounded square accelerates immediately into cruise flight at `1,000 km/h` (defaulting to `NORTH` heading if manual, or `FOLLOW_MAIN` bearing if an autopilot fleet jet).

### 5.4 Weapons, Ammo Refill (`t`) & Deterministic Combat

| Weapon | Capacity | Refill (`t`) | Damage | Range | Speed | Trajectory |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Bullets** | `40` | `+10` every `t = 10s` | `5 HP` | `4 km` | `3,000 km/h` | Strictly straight along the jet's heading tangent at firing instant (`0.12s` min fire interval — *Builder call*). |
| **Missiles** | `4` | `+1` every `t = 20s` | `35 HP` | `15 km` | `2,200 km/h` | Launches along the heading tangent and tracks the nearest non-friendly flying enemy inside a `±15°` forward cone (max missile turn rate `48°/s`, `1.0s` fire cooldown — *Builder call*). |

- **Jet Health & Hitbox:** `100 HP` max; `60m` collision radius *(Builder call — tunable in `shared/config.ts` so dogfights feel responsive at `1,000 km/h`)*.
- **Event Sync for Shooting:** Client sends `{ type: 'FIRE', weapon, count, timestamp }` (for rapid gun bursts or single taps). Server validates ammo, deducts count, broadcasts `SHOT_FIRED` to players whose radar covers the shooter, and schedules/simulates projectile-vs-jet intersections in the authoritative world loop, emitting `JET_HIT` (updated HP) and `JET_DESTROYED` events when impacts occur.

### 5.5 Active Combat State (`30s` Log)
- The server maintains a rolling `30-second` combat interaction log of directed entries `{ attackerJetId, attackerPlayerId, targetJetId, targetPlayerId, timestamp }`.
- **When an entry is recorded** *(Builder call to prevent empty-sky false positives)*:
  1. Whenever a bullet or missile from `Jet A` **hits** `Jet B`, OR
  2. Whenever `Jet A` fires while an enemy flying `Jet B` lies within `Jet A`'s forward engagement corridor (within weapon range + `±25°` of `Jet A`'s nose—recording `Jet A -> nearest such Jet B`).
- Recording an entry refreshes **both** `Jet A` and `Jet B`'s `combatUntil = now + 30_000 ms`. Once `now >= combatUntil`, the jet automatically returns to **Cruise Mode**.

### 5.6 Square Capture, Jet Switching & Total Wipeout
- **Capture Rule:** Squares can **only** be captured by destroying their native jet (`jet.parentSquareId`) **while that jet is flying**.
- When `VictimJet` is destroyed by `AttackerJet`:
  1. `Square = VictimJet.parentSquareId` changes `ownerId` to `AttackerJet.ownerId`.
  2. If another jet was temporarily pit-stopped on `Square`, that pit-stopped jet immediately auto-launches into flight toward its own home base *(Builder call — prevents two jets occupying one captured runway)*.
  3. A brand-new grounded `100 HP` jet (`pilotLevel: 'Recruit'`, `parentSquareId: Square`) spawns on `Square` belonging to `AttackerJet.ownerId`.
- **Victim Recovery / Respawn:**
  - If `VictimJet` was the victim player's `mainJetId` and they still own at least one other jet (flying or grounded), their active control automatically switches to their geographically **nearest surviving jet**.
  - If the victim player now owns **0 squares and 0 jets** (total wipeout), they enter a `20-second` respawn countdown *(Builder call within the `15–30s` window)*, after which the server assigns them the nearest unclaimed `5 km × 5 km` square to their saved GPS/region origin with 1 fresh grounded starter jet.

### 5.7 Landing, Base Repair & `10-Minute` Pit-Stop Rule
- **Combat Lock:** The `LAND` command is disabled while a jet is in Active Combat (`now < jet.combatUntil`).
- **Landing Autopilot:** Invoking `LAND` in Cruise Mode switches the jet to `LANDING_AUTOPILOT` and sets its destination to the center of the **closest unoccupied square owned by the player** (a square with no currently `LANDED` jet).
- **Vulnerability En Route:** While flying toward that square, the jet can still be attacked. If an enemy fires on or hits it before touchdown, it enters Active Combat and aborts `LANDING_AUTOPILOT` back to manual/autopilot flight.
- **Touchdown & Repair:** Upon entering the target owned square's boundary while in Cruise Mode:
  - The jet enters `LANDED` state (`flying = false`, cannot be attacked).
  - Health repairs at `+10 HP/sec` (`0 -> 100 HP` in `10s`); ammunition continues refilling on its normal `t` timers.
- **Parent Base vs. Temporary Pit-Stop:**
  - If `landedSquareId === jet.parentSquareId` (its true home base), it stays safely parked indefinitely until ordered to take off.
  - If `landedSquareId !== jet.parentSquareId` (a forward emergency pit-stop while that square's native jet is out flying), a **`10:00` (`600s`) Pit-Stop Timer** starts. If still parked when the `10:00` timer expires, the jet automatically takes off and enters `RETURN_TO_HOME` autopilot back toward `jet.parentSquareId`.

### 5.8 Fleet Orchestration & `Recruit` Autopilot
- **Manual Control Switching:** A player manually controls one `mainJetId` at a time. Clicking any other owned jet on the DEFCON map and pressing **Take Control** swaps `mainJetId` to that jet immediately; if the previous main jet was airborne, it transitions seamlessly into `Recruit` autopilot (`LOITER` at current heading/area or keeping its waypoint).
- **Autopilot Orders (v1 `Recruit` Pilot):**
  1. **Take Off / Follow Main Jet (Default on Takeoff):** Cruises toward a trailing wingman offset (`~1.5 km` behind/beside the player's main jet).
  2. **Go To Coordinate:** Flies at cruise speed to the clicked `(lat, lng)` coordinate and loiters there.
  3. **Return to Base (`LAND`):** Flies to the closest unoccupied owned square (or `parentSquareId`) to land and repair.
- **`Recruit` Combat Behavior:** When a flying `Recruit` jet detects a non-friendly enemy flying jet within `15 km` (unless executing an offline/disconnect `RETURN_TO_HOME`), it banks toward the nearest enemy and fires missiles/bullets whenever the enemy aligns within its forward firing cone, resuming its movement order once no enemies remain in range.

### 5.9 Radar Fog-of-War, Radio Comms & Friendly Diplomacy
- **Strict Radar Visibility:**
  - Every flying jet projects a **`25 km` radar circle** (`5` squares radius).
  - Every owned square projects a **`10 km` base radar circle** (`2` squares radius) even when its jet is grounded or away.
  - A player **only** sees enemy squares, enemy flying jets, and combat effects inside the union of their own radar circles. The server filters outgoing events per client against this radar union (emitting `RADAR_ENTER` with current kinematic state when an entity crosses in, and `RADAR_EXIT` when it leaves).
- **Radio Comms (`3s` Ceasefire Hangup):**
  - When an enemy player's main jet is inside radar range, a player can click **Open Comms** to send a radio hail.
  - If the other player clicks **Accept**, a live text chat drawer opens between the two players, and **both players' main jets have weapons locked** (`commsPartnerId != null`). Third-party jets (and other hostile players) can still attack them!
  - If either player clicks **Hang Up** (or either main jet is destroyed, disconnects, or flies beyond `30 km` radio range — *Builder call: slight `5 km` buffer beyond `25 km` radar so brief turn jitter at radar edge doesn't drop chat*), Comms closes and a **`3.0-second` "Weapons Arming" countdown** runs on both screens before either main jet can fire again.
- **Friendly Tag:**
  - Clicking an enemy jet lets you **Mark Friendly**, adding `targetPlayerId` to your `friendlyPlayerIds` set so none of your `Recruit` autopilot jets attack any of that player's jets.
  - **Auto-Clear on Betrayal:** If any jet owned by `targetPlayerId` fires on or hits any of your jets, `targetPlayerId` is automatically removed from your `friendlyPlayerIds` set and your HUD flashes a betrayal alert so your fleet immediately defends itself.

### 5.10 Leave & Disconnect Protocol
Clicking **Leave** and losing the WebSocket connection *(after a `3-second` reconnect grace window for brief network blips — Builder call; manual **Leave** executes immediately)* run the identical server leave routine:

1. **Main Jet Check:**
   - **If Main Jet is in Active Combat (`now < mainJet.combatUntil`):** Search the `30s` combat log entries involving `mainJet` from newest to oldest for the first opponent jet (`attacker` or `target`) that is **not destroyed**.
     - If found: `mainJet` is destroyed and ownership of `mainJet.parentSquareId` transfers to that opponent's player (spawning a new grounded jet on that square for them).
     - If all opponents from the `30s` log are already destroyed: treat `mainJet` as **Cruise Mode**.
   - **If Main Jet is in Cruise Mode:** `mainJet` switches to `RETURN_TO_HOME` autopilot toward its `parentSquareId` (following user-drawn waypoints if chosen in the manual Leave dialog, or straight shortest path on connection loss). It remains vulnerable in the live world until it reaches `parentSquareId` and transitions to `LANDED`.
2. **Other Airborne Fleet Jets:** All other flying jets owned by that player also switch to `RETURN_TO_HOME` autopilot toward their own `parentSquareId`s, firing back only if attacked on the way, and land upon arrival.
3. **Reconnect / Offline Continuity:** Returning jets continue moving in the authoritative server state (persisted to SQLite on state transitions and periodic checkpoints) so logging back in renders their exact proportional en-route position or landed/captured outcome.

---

## 6. Architecture, Networking & Visual Reconciliation

```
globejet/
├── shared/               # Deterministic TypeScript module imported by BOTH client & server
│   ├── config.ts         # Speed, turn rates, s=5s, t=10s/20s, radar radii, damage
│   ├── grid.ts           # 5km x 5km Earth band:col math & lat/lng bounds
│   ├── kinematics.ts     # evaluateJetAt(segment, timestamp) & missile cone step
│   └── protocol.ts       # Compact typed WebSocket event payloads
├── server/               # Node.js + ws + better-sqlite3 authoritative world server
│   ├── db.ts             # SQLite tables: players, squares, jets
│   ├── world.ts          # Event handlers + 10 Hz authoritative hit/radar/AI/timer check
│   └── bots.ts           # Optional dev-mode test rivals
└── client/               # Vite + TypeScript + MapLibre GL JS + HTML5 2D Canvas HUD
    ├── mapView.ts        # Google-Terrain-style MapLibre layer + DEFCON dark mode toggle
    ├── canvasOverlay.ts  # 60 FPS jets, altitude shadows, projectiles, grid & fog-of-war
    ├── reconciler.ts     # Smooth 200ms cubic visual blend when new remote events arrive
    └── ui.ts             # Login, Flight HUD, Fleet Roster, Radio Comms, Leave modal
```

### Smooth Client Dead-Reckoning Reconciliation
- Each visible jet on the client stores its latest authoritative `KinematicSegment` (`t0`, `lat0`, `lng0`, `heading0`, `speedMode`, `turnDir` or `waypoint`) plus a decaying visual screen offset `(offsetLat, offsetLng, offsetHeading)`.
- On every `requestAnimationFrame` (`60 FPS`), the client evaluates `evaluateJetAt(segment, serverNow)` to get the exact mathematical position.
- When a new event arrives from the server (`TURN_START`, `BOOST_START`, `SET_WAYPOINT`) timestamped `70 ms` ago, the client computes the difference between where the jet *was* drawn on screen this frame and where the new segment places it at `serverNow`, stores that delta into `(offsetLat, offsetLng, offsetHeading)`, and decays the offset smoothly to `0` over `200 ms`. Result: remote jets bank and accelerate smoothly with **zero snapping** and **zero per-frame network packets**.
- Clock sync: On connect (and every `15s`), a lightweight `PING/PONG` estimates `serverClockOffset = serverTime - clientPerfNow` so all timestamps align cleanly.

---

## 7. Phased Build Strategy (Simplicity First)

Following our simplicity-first rule, we prove each core piece working cleanly before stacking the next subsystem:

1. **Milestone 1 — Core Flight & Real Google-Terrain Map:** Shared `5 km` grid + kinematic math, GPS/region spawn, and 1 jet flying smoothly at Mach 0.9 with banking, click-to-heading, Nose-Up/North-Up camera, and Hold-to-Boost over real-world shaded terrain tiles.
2. **Milestone 2 — Multiplayer Event Sync, Radar & Combat:** Node WebSocket + SQLite Callsign/PIN persistence, strict radar-culled dead-reckoning sync with smooth client turn blending, tangent bullets, `±15°` cone missiles, `t` ammo refills, and the dev-mode test bot toggle.
3. **Milestone 3 — Territory Capture, Pit-Stops & Combat Disconnect Rules:** Square ownership transfer on air kill, `20s` wipeout respawn, `30s` rolling combat log, Cruise landing to closest free square + `10-min` pit-stop cap, and Leave/Disconnect forfeit vs. autopilot return.
4. **Milestone 4 — DEFCON Tactical View, Fleet AI & Radio Comms:** Dark DEFCON neon vector radar toggle with fog-of-war mask, Fleet Roster (`Take Control`, `Recruit` orders), `Mark Friendly` (with auto-clear on fire), and Cockpit Radio Comms (`3s` arming timer on hangup).

---

## 8. Builder Calls Left to Implementation

The following minor engineering choices are marked as builder calls and can be adjusted anytime without changing core architecture:
- Exact terrain tile source URLs (using free, key-free open cartographic sources: OpenFreeMap / OpenStreetMap road+label vector tiles paired with AWS Terrain Tiles / Mapterhorn hillshade relief in MapLibre so `npm run dev` works immediately without paid API keys).
- Jet collision radius (`60m`), turn rates (`75°/s` cruise, `42°/s` boost, `95°/s` overheat), gun fire interval (`0.12s`), missile cooldown (`1.0s`), and loiter orbit radius (`1.5 km`).
- `3-second` WebSocket reconnect grace window on abrupt socket drop before firing `handlePlayerLeave` (manual **Leave** button has `0s` delay).
- `30 km` Comms auto-disconnect range (`5 km` cushion outside the `25 km` radar edge) and `20s` wipeout respawn timer.
