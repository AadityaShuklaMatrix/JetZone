---
description: GlobeJet MapLibre 60 FPS camera and rendering guardrails
---

# GlobeJet — Map & Camera Rules

- **Never interrupt user drags or wheel zooms:** In a 60 FPS flight loop, pause `map.jumpTo()` while the pointer is down on the map canvas or immediately after a `wheel` event, and unlock follow mode after a small drag threshold (~4px).
- **Guard programmatic camera animations:** When animating back to North-Up, ignore intermediate `rotate` events until the animation finishes so orientation state does not flip back mid-transition.
- **Keep the moving vector map fast:** Do not add live `raster-dem` hillshading or street-level clutter layers (buildings, POIs, footpaths, house numbers) on the flight map; keep `fadeDuration: 0`, cache nearby tiles, and keep recenter zoom-out dips modest (1.2–2.8 levels) to avoid multi-zoom tile storms.
