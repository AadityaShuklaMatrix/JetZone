---
description: GlobeJet MapLibre 60 FPS camera and rendering guardrails
---

# GlobeJet — Map & Camera Rules

- **Never interrupt user drags or wheel zooms:** In a 60 FPS flight loop, pause `map.jumpTo()` while the pointer is down on the map canvas or immediately after a `wheel` event, and unlock follow mode after a small drag threshold (~4px).
- **Guard programmatic camera animations:** When animating back to North-Up, ignore intermediate `rotate` events until the animation finishes so orientation state does not flip back mid-transition.
- **Keep the moving vector map fast:** Do not add live `raster-dem` hillshading or street-level clutter layers (buildings, POIs, footpaths, house numbers) on the flight map; keep `fadeDuration: 0`, cache nearby tiles, and keep recenter zoom-out dips modest (1.2–2.8 levels) to avoid multi-zoom tile storms.

# GlobeJet — Scale & Strict Testing Rules

- **100,000-Concurrent-Player Performance Rule:** Always reason about the performance implication of any coding decision; make sure the code performance doesn't reduce or fail when 100,000 concurrent players are playing the game. Avoid $O(N)$ scans in hot paths (`33ms` server ticks, `60 FPS` frames, per-packet handlers, auth lookups) and bound memory/payloads.
- **Strict, Exhaustive Tests Only:** Tests must never pass bugs by asserting a trivial condition as true. Write strict, exhaustive tests that verify exact invariants, persistence, broadcasts, and adversarial edge cases—especially for all critical and high-severity security and logic rules.
