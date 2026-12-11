# ALPEN // 3D Topografische Kartografie-Engine — Architecture & Contract (`SPEC.md`)

Zero-dependency modern ES Modules (HTML5 + CSS3 + WebGL2 + GLSL + Canvas2D). 100 % offline-fähig, keine externen CDNs, keine externen 3D-Bibliotheken.

## 1. Sprach- und Designregeln (strikt für alle Dateien)
- **Schweizer Hochdeutsch**: Immer `ss` statt Eszett (`gross`, `heisst`, `schliessen`, `ausserhalb`, `regelmässig`, `Masse`, `weiss`). Zero `ß` in allen Dateien.
- **Keine Ausrufezeichen (`!`) in UI-Texten**, keine Emojis, keine Begrüssungsfloskeln.
- **Anti-AI-Slop (Swisstopo / Eduard Imhof / Braun Vermessungsinstrument)**:
  - Dunkles Schiefer-Atelier (`#131517`) als Standard mit umschaltbarem hellem Karten-Atelier (`#F2F0EA`), 1px Haarlinien, 4px Abstandsraster, einheitliche 1.5px SVG-Icons, genau EIN Signal-Akzent (`#D9381E` Tag / `#E85038` Nacht).
  - Keine lila/cyan Farbverläufe, keine Neon-Glows, keine Verlaufs-Schrift, keine ALL-CAPS-Labels mit weitem Tracking, keine sinnlosen Puls-Animationen.
  - Alle Höhenangaben, Koordinaten, Neigungen und Distanzen in `font-variant-numeric: tabular-nums` mit Schweizer Tausendertrennzeichen (`3'642 m`).
  - Alle `ResizeObserver`-Callbacks immer über `requestAnimationFrame` entkoppeln (null Chromium ResizeObserver-Fehler).

## 2. Engine-Schnittstellen (`src/engine/`)

### `src/engine/math3d.js`
```js
export function vec3(x, y, z);
export function add3(a, b);
export function sub3(a, b);
export function scale3(a, s);
export function dot3(a, b);
export function cross3(a, b);
export function len3(a);
export function norm3(a);
export function clamp(v, min, max);
export function lerp(a, b, t);
export function mat4Identity();
export function mat4Multiply(a, b);
export function mat4Perspective(fovRad, aspect, near, far);
export function mat4LookAt(eye, target, up);
export function mat4Invert(m);
export function projectPoint(worldPos, viewProj, width, height); // -> { x, y, z, visible }
export function unprojectRay(ndcX, ndcY, invViewProj);           // -> { origin, dir }
```

### `src/engine/terrain.js`
Coordinate system:
- Grid size `N = 192` (192x192 vertices = 72'962 triangles, crisp and 60fps even with real-time erosion & sculpting).
- World horizontal span: `WORLD_SIZE = 10.0` (from `-5.0` to `+5.0` in X and Z, representing `10.0 km × 10.0 km` real alpine area, so `1 world unit = 1.0 km`).
- Elevation scale: normalized `heights[i]` in `[0, 1]` mapped linearly to real alpine meters `MIN_ELEV_M = 800` .. `MAX_ELEV_M = 4200`, and world Y = `heights[i] * HEIGHT_SCALE` (`HEIGHT_SCALE = 3.2`).
- Water level: normalized `waterLevel` (preset-dependent, e.g. `0.20` ≈ `1'480 m ü. M.`).

Exports:
```js
export const TERRAIN_PRESETS; // Array<{ id, name, subtitle, seed, waterLevel, snowLine, ridgeWeight, octaves, erosionDrops, scale }>
// Preset IDs: 'gotthard', 'engadin', 'berner-firn', 'wallis'

export class TerrainModel {
  constructor(size = 192);
  // Properties: size, heights (Float32Array), normals (Float32Array size*size*3),
  // waterLevel, snowLine, presetId, seed, minElevM, maxElevM, worldSize, heightScale
  generate(presetIdOrOpts);              // generates fresh heightfield + runs initial erosion + recomputes normals + detects peaks
  runHydraulicErosion(droplets = 25000); // particle-based hydraulic erosion modifying heights in-place, then recomputes normals
  applyBrush(worldX, worldZ, { mode, radius, strength }); // mode: 'raise'|'carve'|'smooth'|'glaciate' -> returns boolean modified
  recomputeNormals();
  sampleHeightAtWorld(wx, wz);           // bilinear interpolated normalized height [0..1]
  sampleElevationM(wx, wz);              // meters above sea level
  sampleSlopeDeg(wx, wz);                // slope angle in degrees [0..90]
  gridToWorld(gx, gz);                   // -> [wx, wy, wz]
  worldToGrid(wx, wz);                   // -> { gx, gz }
  raycast(rayOrigin, rayDir);            // ray-march + binary refine hit on heightfield -> { x, y, z, gx, gz, elevM, slopeDeg } | null
  detectPeaks(maxPeaks = 8);             // returns Array<{ id, name, gx, gz, wx, wy, wz, elevM, prominenceM }>
  getStats();                            // { minM, maxM, meanM, lakeCoveragePct, steepAreaPct, vertices, triangles }
}
```

### `src/engine/routing.js`
```js
export function computeAlpineRoute(terrain, startGrid, endGrid);
// Runs real A* on terrain grid (8-connected) with realistic alpine cost:
// penalizes underwater cells heavily, steep slopes (>35° steep, >45° near-impassable), and elevation gain.
// Returns:
// {
//   found: boolean,
//   points: Array<{ gx, gz, wx, wy, wz, elevM, slopeDeg, distKm }>,
//   distanceKm: number,
//   ascentM: number,
//   descentM: number,
//   maxElevM: number,
//   minElevM: number,
//   maxSlopeDeg: number,
//   sacTimeMin: number,        // authentic Schweizer Wanderwege / SAC formula
//   difficulty: string         // 'T1 Wandern' | 'T2 Bergwandern' | 'T3 Anspruchsvoll' | 'T4 Alpinwandern'
// }
export function formatDuration(minutes); // e.g. "3 Std. 25 Min."
```

### `src/engine/camera.js`
```js
export class AlpineCamera {
  constructor();
  // Modes: 'orbit' | 'ortho' | 'drone' | 'route'
  setMode(mode);
  setPreset(name);              // 'perspective' | 'northface' | 'map' | 'valley'
  orbit(deltaAz, deltaEl);
  pan(deltaX, deltaY);
  zoom(delta);
  reset();
  setRoutePath(points);         // enables smooth aerial fly-along-route camera
  update(dt);                   // smooth spring damping + drone/route advance
  getMatrices(aspect);          // -> { view, proj, viewProj, invViewProj, eye, target }
  getTelemetry();               // -> { azimuthDeg, elevationDeg, distanceKm, altitudeM, mode }
}
```

### `src/engine/webglRenderer.js`
```js
export class AlpineRenderer {
  constructor(canvas);
  isWebGL2();                   // boolean (true for WebGL2, false for Canvas2D fallback)
  uploadTerrain(terrain);       // builds/updates terrain vertex+normal+index buffers + museum plinth walls + water plane
  uploadRoute(routeResult, hoverIndex = -1); // builds 3D floating route ribbon + start/end/hover pins
  setParams(params);
  // params: {
  //   renderMode: 'alpin' | 'swisstopo' | 'slope' | 'hypsometric',
  //   sunAzimuth: number (deg 0..360),
  //   sunElevation: number (deg 5..85),
  //   snowLine: number (0.25..0.95),
  //   waterLevel: number (0.05..0.45),
  //   fogDensity: number (0..1),
  //   theme: 'dark' | 'light',
  //   showPlinth: boolean,
  //   brushPreview: { active, wx, wz, radius } | null
  // }
  resize(width, height, dpr);
  render(cameraState, timeSec);
  captureCanvasDataUrl();       // returns PNG data URL
  destroy();
}
```
Shader requirements in `webglRenderer.js`:
- Terrain shader MUST implement all 4 modes cleanly: `alpin` (elevation+slope biomes: conifer forest, alpine grass, granite rock, snowpack, real-time heightfield ray-marched sun shadow or crisp directional + ambient occlusion lighting, atmospheric distance mist), `swisstopo` (Imhof relief shading + crisp screen-space `fwidth()` 50m minor & 250m major contour lines + lake tone), `slope` (exact Swiss avalanche slope angle bands `<30° / 30–35° / 35–40° / 40–45° / >45°`), `hypsometric` (classic Swiss atlas altitude bands + relief + contours).
- Animated alpine water shader with Fresnel sky reflection, directional sun glint, depth tint, subtle shore line.
- Atmospheric sky gradient background matching sun elevation (dawn alpenglow, alpine midday, golden hour, twilight) — ZERO purple/cyan neon!
- 3D route ribbon + pins rendered cleanly above terrain surface in signal vermilion (`#D9381E` / `#E85038`).

### `src/engine/exporters.js`
```js
export function exportTerrainOBJ(terrain, filename); // real Wavefront .obj with v, vn, f faces (downsampled cleanly or full grid)
export function exportProfileSVG(route, terrainName, filename); // clean Swiss typographic SVG elevation profile chart
export function exportPosterPNG(renderer, terrain, route, cameraTelemetry, filename); // high-res PNG with Swiss cartographic title block, scale bar, north arrow, elevation stats
export function triggerDownload(blobOrDataUrl, filename);
```

## 3. UI-Schnittstellen (`src/ui/`)
- `src/ui/icons.js`: `export function icon(name, size = 16, className = '')` — crisp 1.5px stroke SVG icons (zero emojis).
- `src/ui/profileChart.js`: `export class ElevationProfileChart { constructor(canvas, { onHoverPoint }); setRoute(route); setTheme(theme); resize(); destroy(); }`
- `src/ui/app.js`: Main controller mounting full-viewport 3D canvas, quiet floating top Swiss cartographic bar (brand, preset selector, render mode segmented switch, tool mode: `Kamera` / `Route` / `Formen`, theme toggle), collapsible right Inspector panel (Sonne & Jahreszeit, Gelände & Erosion, Werkzeuge, Export), floating bottom Route & Elevation Profile drawer (appears when route is active or in Route mode), crisp projected 3D peak labels overlay, live cursor elevation/slope/LV95-coordinate HUD, and clean mobile responsive bottom-sheet layout at `390x844`!
