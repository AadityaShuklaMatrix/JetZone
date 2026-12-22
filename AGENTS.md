# JetZone — Engineering & Scale Rules

## 1. 100,000-Concurrent-Player Performance Rule
- **Always reason about the performance implication of any coding decision; make sure the code performance doesn't reduce or fail when 100,000 concurrent players are playing the game.**
- Avoid $O(N)$ scans inside hot loops (`33ms` server ticks, `60 FPS` client frames, per-message handlers, or auth lookups). Use $O(1)$ indexed Maps/Sets, spatial partitioning/interest management, and bounded payload sizes.
- Never load unbounded historical rows into memory on cold start without pruning or pagination.
- On the client, keep `60 FPS` rendering allocation-light, update interactive HUD rows in-place, and obey all MapLibre guardrails in `GEMINI.md`.

## 2. Strict, Exhaustive Testing Rule
- **Tests must never pass bugs by asserting a trivial or dumb condition as true.** Every test must strictly assert exact invariants, state mutations, persistence, and network outputs — and actively try to break security boundaries, physics edge cases, and concurrency/lifecycle paths.
- Critical and High-severity security and logic bugs must have exhaustive regression tests covering both attack/failure cases and legitimate gameplay flows.
- `npm test` gates `npm run build` so broken code cannot be built or deployed.

## 3. Plan & Security Fix Tracking Rule (Mark Done With Branch & Commit Hash)
- Whenever a security flaw, bug fix, or milestone item in a plan document (such as `docs/superpowers/plans/GameSafetyUpdateSprint.md` or `docs/superpowers/plans/2026-12-20-globejet.md`) is completed and verified, **immediately mark each individual item as done (`[x]`) along with the exact branch and git commit hash** (for example: `[x] ... — DONE (master@dddbe01)`).
- Commit the code fix first so the recorded commit hash is real and verifiable in `git log`, then update the plan document and `CONTEXT.md` with that exact hash.

## 4. Lockfile & Cloudflare CI Compatibility Rule (`npm ci`)
- Whenever you add, upgrade, or remove any dependency in `package.json`, **always update and commit `package-lock.json` in the same commit** — never edit `package.json` alone.
- Keep installed root packages compatible with transitive `peerDependencies` (including optional peers like `wrangler`'s `vitest` peer range), because Cloudflare Workers Builds runs `npm@10.9.2 clean-install`, which fails with `EUSAGE` if a root package conflicts with an unlocked peer range even when local `npm@11` succeeds.
- `tests/lockfile.test.ts` runs inside `npm test` / `npm run build` to fail fast on any lockfile drift or peer conflict; after any dependency change, also verify `npx --yes npm@10.9.2 ci --dry-run` exits `0` before pushing.

## 5. Grounded Facts, Authoritative Concurrency & Evidence-Before-Completion Rule
- **Retrieve before assuming:** Before modifying Cloudflare Durable Objects, WebSockets, alarms, `locationHint`, or D1, read the local official docs in `docs/references/cloudflare/` and the `.agents/skills/jetzone-cloudflare-multiplayer/SKILL.md` skill.
- **No client-only multiplayer invariants:** Every contested multiplayer action (territory `JOIN`, capture, drop pickup, bombing) must be enforced atomically on the server using $O(1)$ spatial indexing with explicit rejection messages and back-to-back race-condition tests.
- **Verify in the actual target environment:** Never mark a production latency, placement, or multi-tab claim `[x] DONE` based on `localhost` alone — measure real `edgeColo`, `doColo`, and live RTT first.

