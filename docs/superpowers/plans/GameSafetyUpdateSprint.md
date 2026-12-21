# JetZone — Game Safety Update Sprint (COMPLETED — Tagged `v0.8-safe-baseline`)

> **Status:** All 4 steps + WebSocket flood protection verified via `npm test` (**32 strict Vitest tests**), `npm run build`, and live browser playtests with 0 console/network errors. Tagged `v0.8-safe-baseline` on `origin/master`.
>
> **Goal:** Make the JetZone codebase 100× safer so tomorrow's UI and gameplay updates never break the base game, keep physics/loading/rendering fast, and close real multiplayer security and logic holes.
>
> **Rule:** Git commits are compulsory after every verified step. Every fixed security flaw and completed step is marked `[x]` with its exact branch and commit hash (`master@<hash>`).

---

## Authentication Direction
- **Primary:** Native **Google Sign-In (OAuth 2.0)** + **1-click Guest Play** (added in the Retention pass) + hardened **Email/Password** in `server/auth.ts`.
- **Why:** Zero extra latency on Cloudflare Workers, \$0 cost, no 3rd-party free-tier project pausing, and clean `HttpOnly` cookie auth for `/ws`.

---

## Step 1 — Lock Down Server Security & Logic — DONE (`master@bfd21eb`, `master@dddbe01`)
**What this achieves:** Cheaters cannot spoof positions, spawn fake jets, overwrite other players' territories, spam bullets, or flood the WebSocket server; auth endpoints are protected against abuse; and offline jets fly home at true speed on Cloudflare.

- **WebSocket & Game State Validation (`server/gameWorld.ts`):**
  - [x] Reject malformed, oversized, or `NaN`/`Infinity` coordinates on all incoming packets — **DONE (`master@bfd21eb`)**
  - [x] Block `JET_UPDATE` from inventing unauthorized airborne jets, violating the 6-jet cap, exceeding physical speed/turn limits (`<= 4,200 km/h`, `<= 150°/s`), tampering with HP, or teleporting impossibly far in one tick — **DONE (`master@bfd21eb`)**
  - [x] Lock down `JOIN` so a player cannot overwrite another player's territory, claim extra starter territories, or submit invalid territory geometry — **DONE (`master@bfd21eb`)**
  - [x] Lock down `SHOT_FIRED` so the server checks jet ownership, airborne state, `80ms` fire-rate limit, server-side 40-round ammo + 10s refill, and anchors bullets to the jet's real server position — **DONE (`master@bfd21eb`)**
  - [x] Lock down `DELETE_JET` so players cannot delete another player's jet, an airborne jet, or their last remaining jet — **DONE (`master@bfd21eb`)**
  - [x] Add $O(1)$ per-socket WebSocket token-bucket flood protection (`60` burst, `40/s` refill, `30` violations → kick `4008`) running **before** `JSON.parse()` so packet floods and malformed/oversized garbage storms cannot burn CPU or flood broadcasts — **DONE (`master@dddbe01`)**
- **Auth & Transport Security (`server/auth.ts`, `worker/index.ts`, `server/wsPlugin.ts`):**
  - [x] Enforce `Origin` checks on `/ws` upgrades and `POST /api/auth/*` routes to stop Cross-Site WebSocket Hijacking (CSWSH) and cross-site POSTs — **DONE (`master@bfd21eb`)**
  - [x] Add in-memory rate limiting (`429`) on `/api/auth/login` and `/api/auth/register` — **DONE (`master@bfd21eb`)**
  - [x] Protect against unverified email/Google account takeover by indexing `googleSub` ($O(1)$ `accountsByGoogleSub`) and refusing silent merge into an unverified password account — **DONE (`master@bfd21eb`)**
  - [x] Prune expired sessions from SQLite on startup and periodically so cold starts stay fast — **DONE (`master@bfd21eb`)**
  - [x] Enforce a WebSocket message size cap (`<= 64 KB`) — **DONE (`master@bfd21eb`)**
- **Offline Autopilot Physics Fix (`server/gameWorld.ts`, `worker/index.ts`):**
  - [x] Separate bullet simulation `dtSec` from offline autopilot `dtSec` so Cloudflare's `1000ms` offline alarm moves returning jets at true 1× cruise speed (instead of 4× too slow) — **DONE (`master@bfd21eb`)**

---

## Step 2 — Add Fast Automated Safety Tests (`npm test`) — DONE (`master@075d304`, `master@dddbe01`)
**What this achieves:** Any accidental break to flight physics, weapons, territory capture, or server security is caught automatically in ~1.2 seconds before a build or deploy can succeed.

- [x] Add `"test": "vitest run"` to `package.json` and gate `npm run build` on tests passing — **DONE (`master@075d304`)**
- [x] **Flight Physics (`tests/flightModel.test.ts`, 7 tests):** Takeoff, throttle (`1,000–3,000 km/h`), Hold-to-Boost (`+1,000 km/h`, cooldown only on full drain), waypoint + 5 km orbit, center-of-base landing — **DONE (`master@075d304`)**
- [x] **Weapons (`tests/weapons.test.ts`, 3 tests):** Ammo consumption, refill, fire-rate limit, 4 km max range — **DONE (`master@075d304`)**
- [x] **Server Security, Combat & Flood Stress Tests (`tests/gameWorld.security.test.ts`, 17 tests):** Spoofed jets, teleport/speed/HP hacks, bullet spam/remote origin, territory overwrites, `DELETE_JET` guards, authoritative hits/capture/wipeout, true-speed offline return-to-base, multi-tab handoff, and 5,000-packet flood + malformed/oversized garbage-storm stress tests — **DONE (`master@075d304`, `master@dddbe01`)**
- [x] **Auth Security (`tests/auth.security.test.ts`, 5 tests):** PBKDF2 hashing/verification, `HttpOnly` session cookies, brute-force `429` rate limiting, `Origin` checks, and `googleSub` anti-takeover — **DONE (`master@075d304`)**

---

## Step 3 — Split `src/main.ts` (78 KB) into Clean, Isolated Modules — DONE (`master@d94cd0d`)
**What this achieves:** Tomorrow's HUD and feature updates only touch UI modules and cannot accidentally break the 60 FPS flight loop, map controls, or WebSocket state.

- [x] **Auth UI (`src/authModal.ts`)** — Self-contained `AuthModalController` owning Sign-In / Register / Google OAuth modal & session boot — **DONE (`master@d94cd0d`)**
- [x] **HUD Panels (`src/hudPanels.ts`)** — Self-contained `HudPanelsController` owning Top Command Bar, Active Aircraft Card, Other Planes Fleet List (in-place DOM reuse), Leaderboard (signature-checked), Live Event Card, Combat Toast, and Settings popover — **DONE (`master@d94cd0d`)**
- [x] **Core Runtime (`src/main.ts`)** — Slimmed to thin orchestrator (~950 lines) wiring map, 60 FPS flight loop, canvas, input, and multiplayer client while preserving all `GEMINI.md` MapLibre guardrails — **DONE (`master@d94cd0d`)**

---

## Step 4 — Final Live Verification & Safe Baseline Git Tag — DONE (`master@bb9d626`, updated after `master@dddbe01`)
**What this achieves:** A known-good, verified checkpoint you can roll back to in 1 second before starting HUD Category 3 and Milestones 9–13.

- [x] Run full `npm test` (32/32 Vitest tests) + `npm run build` + live browser verification (`1280×800`) with 0 console/page/network errors — **DONE (`master@bb9d626`, re-verified after `master@dddbe01`)**
- [x] Update `CONTEXT.md` and `AGENTS.md` with full sprint details, scale rules, testing rules, and commit-hash tracking rule — **DONE (`master@bb9d626`, updated after `master@dddbe01`)**
- [x] Commit, push to `origin/master`, and tag `v0.8-safe-baseline` — **DONE (`master@bb9d626`, tag refreshed to include `master@dddbe01`)**
