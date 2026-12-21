# JetZone — Game Safety Update Sprint (COMPLETED — Tagged `v0.8-safe-baseline`)

> **Status:** All 4 steps verified via `npm test` (29 strict Vitest tests), `npm run build`, and live browser playtests with 0 console/network errors. Tagged `v0.8-safe-baseline` on `origin/master`.
>
> **Goal:** Make the JetZone codebase 100× safer so tomorrow's UI and gameplay updates never break the base game, keep physics/loading/rendering fast, and close real multiplayer security and logic holes.
>
> **Rule:** Git commits are compulsory after every verified step. Every step must pass automated checks and live browser verification before moving on.

---

## Authentication Direction
- **Primary:** Native **Google Sign-In (OAuth 2.0)** + **1-click Guest Play** (added in the Retention pass) + hardened **Email/Password** in `server/auth.ts`.
- **Why:** Zero extra latency on Cloudflare Workers, $0 cost, no 3rd-party free-tier project pausing, and clean `HttpOnly` cookie auth for `/ws`.

---

## Step 1 — Lock Down Server Security & Logic
**What this achieves:** Cheaters cannot spoof positions, spawn fake jets, overwrite other players' territories, or spam bullets; auth endpoints are protected against abuse; and offline jets fly home at true speed on Cloudflare.

- **WebSocket & Game State Validation (`server/gameWorld.ts`):**
  - Reject malformed, oversized, or `NaN`/`Infinity` coordinates on all incoming packets.
  - Block `JET_UPDATE` from inventing unauthorized jets or exceeding physical speed limits (`<= 4,100 km/h` max with boost + small tolerance) or teleporting impossibly far in one tick.
  - Lock down `JOIN` so a player cannot overwrite another player's territory or repeatedly claim extra starter territories.
  - Lock down `SHOT_FIRED` so the server checks jet ownership, airborne state, fire-rate limit, and spawns bullets from the jet's real server position (not arbitrary client coordinates).
- **Auth & Transport Security (`server/auth.ts`, `worker/index.ts`, `server/wsPlugin.ts`):**
  - Enforce `Origin` checks on `/ws` upgrades and `POST /api/auth/*` routes to stop Cross-Site WebSocket Hijacking (CSWSH) and cross-site POSTs.
  - Add in-memory rate limiting on `/api/auth/login` and `/api/auth/register`.
  - Protect against unverified email/Google account takeover by tracking `googleSub` and refusing silent merge into an unverified password account.
  - Prune expired sessions from SQLite on startup and periodically so cold starts stay fast.
  - Enforce a WebSocket message size cap (`<= 64 KB`).
- **Offline Autopilot Physics Fix (`server/gameWorld.ts`, `worker/index.ts`):**
  - Separate bullet simulation `dtSec` from offline autopilot `dtSec` so Cloudflare's `1000ms` offline alarm moves returning jets at true 1× cruise speed (instead of 4× too slow).

**Verification:** `npm run build` passes cleanly; live browser login, takeoff, flight, firing, wingman spawn/delete, and reload persistence all work with 0 console/network errors. Commit to Git.

---

## Step 2 — Add Fast Automated Safety Tests (`npm test`)
**What this achieves:** Any accidental break to flight physics, weapons, territory capture, or server security is caught automatically in under 2 seconds before a build or deploy can succeed.

- Add `"test": "vitest run"` to `package.json` and gate `npm run build` on tests passing.
- Write focused Vitest suites covering:
  - **Flight Physics (`src/flightModel.ts`):** Takeoff, throttle (`1,000–3,000 km/h`), Hold-to-Boost (`+1,000 km/h`, cooldown only on full drain), waypoint + 5 km orbit, center-of-base landing.
  - **Weapons (`src/weapons.ts`):** Ammo consumption, refill, fire-rate limit, 4 km max range.
  - **Server Security & Combat (`server/gameWorld.ts`):** Rejecting spoofed jets, teleport/speed hacks, bullet spam, territory overwrites, `NaN` payloads, and verifying authoritative hits, territory capture, wipeout, and true-speed offline return-to-base.
  - **Auth (`server/auth.ts`):** Password hashing/verification, session cookies, rate limiting, and Origin checks.

**Verification:** `npm test` and `npm run build` pass cleanly. Commit to Git.

---

## Step 3 — Split `src/main.ts` (78 KB) into Clean, Isolated Modules
**What this achieves:** Tomorrow's HUD and feature updates only touch UI modules and cannot accidentally break the 60 FPS flight loop, map controls, or WebSocket state.

- Extract focused modules with clean boundaries:
  - **Auth UI (`src/authModal.ts`)** — Sign-in / Register / Google OAuth modal & session boot.
  - **HUD Panels (`src/hudPanels.ts`)** — Top Command Bar, Active Aircraft Card, Other Planes Fleet List, Leaderboard, Live Event Card, and Settings popover.
  - **Core Runtime (`src/main.ts`)** — Thin orchestrator wiring the map, 60 FPS flight loop, canvas, input, and multiplayer client.
- Keep MapLibre 60 FPS guardrails (`GEMINI.md`) untouched.

**Verification:** `npm test`, `npm run build`, and full live browser playtest pass with 0 regressions. Commit to Git.

---

## Step 4 — Final Live Verification & Safe Baseline Git Tag
**What this achieves:** A known-good, verified checkpoint you can roll back to in 1 second before starting HUD Category 3 and Milestones 9–13.

- Run full `npm test` + `npm run build` + live browser verification (`1280×800`).
- Update `CONTEXT.md` with the new modular layout and test command.
- Commit, push to `origin/master`, and tag `v0.8-safe-baseline`.
