# Wat Arun · Temple of Dawn — real-time three.js

A procedural, walkable three.js scene of Wat Arun (Bangkok) at golden hour, seen from the Tha Tien pier across the Chao Phraya.

**Live:** https://piyaster11.github.io/wat-arun-threejs/

- Everything is generated in code: redented ("ย่อมุม") prang geometry swept from profiles, instanced stairs/finials/balusters, canvas-generated porcelain mosaic albedo/roughness/normal maps, weathering streaks, procedural water normals.
- Lighting: Preetham sky + PMREM environment, low December sun (~25° south of west would be real; here 18° for composition), soft shadows, sky/bounce fill lights, height fog with sun in-scattering.
- Post: bloom, ACES tone mapping, auto exposure, barrel distortion, chromatic aberration, vignette, film grain.
- Controls: click + WASD/arrows + mouse (Shift run, F fly, E/Q up/down, T auto tour, H help). Phone: left thumb move, right thumb look, or Auto tour.

Source: `src/main.js` (bundled with esbuild into `app.js`).

## v3 (Dec 2026) - closer to a photo
- Re-proportioned central prang (~72 m incl. Phra Phai trident): 3 steep terraces, slender 12-tier corn-cob tower, Erawan niches, yaksha/monkey caryatid friezes, satellites + mondops.
- Porcelain / seashell flower mosaic (albedo + glaze clearcoat mask + per-shard normal tilt for sparkle) over lime stucco with rain streaks.
- CC0 Poly Haven HDRI sky + image-based lighting, sun aligned to the HDRI, golden-hour grade, evening floodlights.
- Leaf-card rain trees / mango / frangipani + curved coconut palms, choppy brown-green river with planar reflections, drifting water hyacinth, long-tails, Chao Phraya Express boats, cross-river ferry.
- Deterministic capture API: ?capture=1&q=ultra&w=1920&h=1080&path=landscape|reel, then window.__scene.renderAt(t).
- Asset credits: see CREDITS.md (all CC0 / MIT).
