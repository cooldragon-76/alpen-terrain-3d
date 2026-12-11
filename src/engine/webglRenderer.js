/**
 * ALPEN // Custom WebGL2 + GLSL Cartographic Shader Engine
 * Zero external libraries. Pure WebGL2 with automatic Canvas 2D topographic fallback.
 */

const RENDER_MODE_INDEX = {
  alpin: 0,
  swisstopo: 1,
  slope: 2,
  hypsometric: 3
};

const PLINTH_BASE_Y = -0.58;

// ---------------------------------------------------------------------------
// Shared GLSL atmospheric & utility snippets
// ---------------------------------------------------------------------------

const GLSL_SKY_HELPERS = /* glsl */ `
vec3 computeSunColor(float sunElDeg) {
  float lowT = clamp((sunElDeg - 4.0) / 16.0, 0.0, 1.0);
  float highT = clamp((sunElDeg - 18.0) / 28.0, 0.0, 1.0);
  vec3 dawnCol = vec3(0.95, 0.56, 0.36);
  vec3 goldCol = vec3(1.00, 0.79, 0.57);
  vec3 noonCol = vec3(1.00, 0.97, 0.92);
  return mix(mix(dawnCol, goldCol, lowT), noonCol, highT);
}

vec3 computeSkyColors(vec3 dir, vec3 sunDir, float sunElDeg, float themeLight, float renderMode) {
  float dayT = smoothstep(5.0, 32.0, sunElDeg);
  float goldenT = smoothstep(3.0, 13.0, sunElDeg) * (1.0 - smoothstep(15.0, 34.0, sunElDeg));

  // Dark Slate Studio sky (calm alpine slate, alpenglow at low sun, zero purple/cyan neon)
  vec3 darkZenithLow  = vec3(0.075, 0.095, 0.130);
  vec3 darkZenithDay  = vec3(0.095, 0.140, 0.195);
  vec3 darkMidLow     = vec3(0.180, 0.200, 0.240);
  vec3 darkMidDay     = vec3(0.185, 0.265, 0.355);
  vec3 darkHorizLow   = vec3(0.620, 0.415, 0.320);
  vec3 darkHorizGold  = vec3(0.760, 0.545, 0.395);
  vec3 darkHorizDay   = vec3(0.495, 0.565, 0.625);
  vec3 darkStudioBg   = vec3(0.071, 0.078, 0.088); // #121416

  // Light Map Atelier sky (archival parchment + pale alpine air)
  vec3 lightZenithLow = vec3(0.765, 0.790, 0.820);
  vec3 lightZenithDay = vec3(0.745, 0.805, 0.855);
  vec3 lightMidLow    = vec3(0.860, 0.840, 0.810);
  vec3 lightMidDay    = vec3(0.845, 0.875, 0.895);
  vec3 lightHorizLow  = vec3(0.920, 0.855, 0.785);
  vec3 lightHorizGold = vec3(0.945, 0.880, 0.805);
  vec3 lightHorizDay  = vec3(0.915, 0.905, 0.880);
  vec3 lightStudioBg  = vec3(0.925, 0.918, 0.890); // #ECEAE3

  vec3 dZen = mix(darkZenithLow, darkZenithDay, dayT);
  vec3 dMid = mix(darkMidLow, darkMidDay, dayT);
  vec3 dHor = mix(mix(darkHorizLow, darkHorizDay, dayT), darkHorizGold, goldenT * 0.72);

  vec3 lZen = mix(lightZenithLow, lightZenithDay, dayT);
  vec3 lMid = mix(lightMidLow, lightMidDay, dayT);
  vec3 lHor = mix(mix(lightHorizLow, lightHorizDay, dayT), lightHorizGold, goldenT * 0.65);

  vec3 zenithCol  = mix(dZen, lZen, themeLight);
  vec3 midCol     = mix(dMid, lMid, themeLight);
  vec3 horizonCol = mix(dHor, lHor, themeLight);
  vec3 studioBg   = mix(darkStudioBg, lightStudioBg, themeLight);

  // Subtle quieter archival studio tone in Swisstopo / Slope map modes
  float mapQuiet = (abs(renderMode - 1.0) < 0.25 || abs(renderMode - 2.0) < 0.25) ? 0.42 : 0.0;
  zenithCol = mix(zenithCol, mix(vec3(0.10, 0.11, 0.13), vec3(0.88, 0.87, 0.84), themeLight), mapQuiet);
  midCol = mix(midCol, mix(vec3(0.13, 0.145, 0.165), vec3(0.91, 0.90, 0.87), themeLight), mapQuiet);
  horizonCol = mix(horizonCol, mix(vec3(0.18, 0.20, 0.225), vec3(0.935, 0.925, 0.895), themeLight), mapQuiet);

  float y = dir.y;
  vec3 col;
  if (y >= 0.0) {
    float t1 = smoothstep(0.0, 0.22, y);
    float t2 = smoothstep(0.16, 0.78, y);
    col = mix(horizonCol, midCol, t1);
    col = mix(col, zenithCol, t2);
  } else {
    float downT = smoothstep(0.0, -0.32, y);
    vec3 lowerHor = mix(horizonCol, studioBg, 0.52);
    col = mix(lowerHor, studioBg, downT);
  }

  // Warm Mie atmospheric scatter around sun direction
  float sunCos = max(dot(normalize(dir), normalize(sunDir)), 0.0);
  float sunCosSafe = max(sunCos, 1e-4);
  float horizonMask = smoothstep(-0.08, 0.04, y);
  vec3 sunTint = computeSunColor(sunElDeg);
  float mieWide = pow(sunCosSafe, 6.0) * (0.14 + 0.18 * goldenT) * (1.0 - 0.55 * themeLight) * (1.0 - 0.6 * mapQuiet);
  float mieTight = pow(sunCosSafe, 56.0) * (0.28 + 0.25 * goldenT) * (1.0 - 0.45 * themeLight) * (1.0 - 0.6 * mapQuiet);
  float sunDisk = smoothstep(0.99935, 0.99985, sunCos) * (1.0 - 0.4 * themeLight) * (1.0 - 0.7 * mapQuiet);

  col += sunTint * (mieWide + mieTight) * horizonMask;
  col = mix(col, mix(sunTint, vec3(1.0, 0.98, 0.94), 0.65), sunDisk * horizonMask);

  return col;
}

vec3 computeFogColor(vec3 sunDir, float sunElDeg, float themeLight, float renderMode) {
  vec3 horizDir = normalize(vec3(sunDir.x, 0.04, sunDir.z));
  vec3 sideDir = normalize(vec3(-sunDir.z, 0.05, sunDir.x));
  return mix(
    computeSkyColors(sideDir, sunDir, sunElDeg, themeLight, renderMode),
    computeSkyColors(horizDir, sunDir, sunElDeg, themeLight, renderMode),
    0.32
  );
}

vec3 filmicToneMap(vec3 c) {
  // Subtle restrained filmic curve preserving crisp whites & deep alpine shadows
  c = max(c, vec3(0.0));
  vec3 a = c * (2.25 * c + 0.08);
  vec3 b = c * (2.15 * c + 0.58) + 0.055;
  return clamp(a / b, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// 1. Sky Dome Shaders (Fullscreen Triangle)
// ---------------------------------------------------------------------------

const SKY_VERT_SRC = `#version 300 es
precision highp float;

out vec2 vNdc;

void main() {
  vec2 pos = vec2(
    (gl_VertexID == 1) ? 3.0 : -1.0,
    (gl_VertexID == 2) ? 3.0 : -1.0
  );
  vNdc = pos;
  gl_Position = vec4(pos, 0.9999, 1.0);
}
`;

const SKY_FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vNdc;

uniform mat4 uInvViewProj;
uniform vec3 uSunDir;
uniform float uSunElDeg;
uniform float uThemeLight;
uniform float uRenderMode;

out vec4 fragColor;

${GLSL_SKY_HELPERS}

void main() {
  vec4 nearClip = uInvViewProj * vec4(vNdc, -1.0, 1.0);
  vec4 farClip  = uInvViewProj * vec4(vNdc,  1.0, 1.0);
  float nearW = (abs(nearClip.w) < 1e-5) ? 1e-5 : nearClip.w;
  float farW  = (abs(farClip.w)  < 1e-5) ? 1e-5 : farClip.w;
  vec3 nearPos = nearClip.xyz / nearW;
  vec3 farPos  = farClip.xyz / farW;
  vec3 rayDir  = normalize(farPos - nearPos);

  vec3 col = computeSkyColors(rayDir, uSunDir, uSunElDeg, uThemeLight, uRenderMode);

  // Subtle architectural drafting vignette in studio modes
  float r2 = dot(vNdc, vNdc);
  float vig = 1.0 - r2 * mix(0.08, 0.025, uThemeLight);
  col *= vig;

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// 2. Terrain Shaders (4 Cartographic Modes + Ray-Marched Shadows + Brush)
// ---------------------------------------------------------------------------

const TERRAIN_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPosXZ;
layout(location = 1) in float aHeight;
layout(location = 2) in vec3 aNormal;

uniform mat4 uViewProj;
uniform float uHeightScale;

out vec3 vWorldPos;
out vec3 vNormal;
out float vHeight;

void main() {
  vec3 worldPos = vec3(aPosXZ.x, aHeight * uHeightScale, aPosXZ.y);
  vWorldPos = worldPos;
  vNormal = aNormal;
  vHeight = aHeight;
  gl_Position = uViewProj * vec4(worldPos, 1.0);
}
`;

function buildTerrainFragSrc(hasFloatLinear) {
  return `#version 300 es
precision highp float;
precision highp int;

#define HAS_FLOAT_LINEAR ${hasFloatLinear ? 1 : 0}

in vec3 vWorldPos;
in vec3 vNormal;
in float vHeight;

uniform sampler2D uHeightTex;
uniform float uGridSize;
uniform float uWorldSize;
uniform float uHeightScale;
uniform float uMinElevM;
uniform float uMaxElevM;

uniform vec3 uCameraEye;
uniform vec3 uSunDir;
uniform float uSunElDeg;
uniform float uSnowLine;
uniform float uWaterLevel;
uniform float uFogDensity;
uniform float uThemeLight;
uniform float uRenderMode;

uniform float uBrushActive;
uniform vec2 uBrushPos;
uniform float uBrushRadius;

out vec4 fragColor;

${GLSL_SKY_HELPERS}

// Fast deterministic value noise for subtle rock strata & alpine vegetation detail
float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.53);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.04 + vec2(17.3, 9.2);
    amp *= 0.5;
  }
  return v;
}

float sampleHeightWorld(vec2 worldXZ) {
  vec2 norm = worldXZ / uWorldSize + 0.5;
#if HAS_FLOAT_LINEAR
  vec2 uv = (clamp(norm, 0.0, 1.0) * (uGridSize - 1.0) + 0.5) / uGridSize;
  return texture(uHeightTex, uv).r;
#else
  vec2 gc = clamp(norm, 0.0, 1.0) * (uGridSize - 1.0);
  ivec2 p0 = ivec2(floor(gc));
  ivec2 p1 = min(p0 + ivec2(1), ivec2(int(uGridSize) - 1));
  vec2 f = fract(gc);
  float h00 = texelFetch(uHeightTex, p0, 0).r;
  float h10 = texelFetch(uHeightTex, ivec2(p1.x, p0.y), 0).r;
  float h01 = texelFetch(uHeightTex, ivec2(p0.x, p1.y), 0).r;
  float h11 = texelFetch(uHeightTex, p1, 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
#endif
}

// 18-step progressive horizon ray-march self-shadow against heightfield texture
float computeTerrainShadow(vec3 worldPos, vec3 sunDir, float nDotL) {
  if (sunDir.y <= 0.025 || nDotL <= 0.005) {
    return 0.0;
  }
  float startH = worldPos.y / uHeightScale;
  vec2 horizDir = sunDir.xz;
  float hLen = length(horizDir);
  if (hLen < 0.001) {
    return 1.0;
  }

  float halfW = uWorldSize * 0.5;
  float dist = 0.048;
  float bias = 0.0032 + 0.0045 * (1.0 - clamp(nDotL, 0.0, 1.0));
  float shadow = 1.0;

  for (int i = 0; i < 18; i++) {
    vec2 sampleXZ = worldPos.xz + horizDir * dist;
    if (abs(sampleXZ.x) >= halfW || abs(sampleXZ.y) >= halfW) {
      break;
    }
    float sampleH = sampleHeightWorld(sampleXZ);
    float rayH = startH + (sunDir.y * dist) / uHeightScale;
    float diff = sampleH - (rayH + bias);
    if (diff > 0.0) {
      float soft = clamp(1.0 - (diff * 15.0) / (0.22 + dist * 0.55), 0.0, 1.0);
      shadow = min(shadow, soft);
      if (shadow <= 0.02) {
        return 0.0;
      }
    }
    dist += 0.045 + dist * 0.19;
  }
  return shadow;
}

// Fast local concavity ambient occlusion from heightfield texture
float computeLocalAO(vec2 worldXZ, float centerH) {
  float r1 = 0.12;
  float r2 = 0.34;
  float avg1 = 0.25 * (
    sampleHeightWorld(worldXZ + vec2(r1, 0.0)) +
    sampleHeightWorld(worldXZ - vec2(r1, 0.0)) +
    sampleHeightWorld(worldXZ + vec2(0.0, r1)) +
    sampleHeightWorld(worldXZ - vec2(0.0, r1))
  );
  float avg2 = 0.25 * (
    sampleHeightWorld(worldXZ + vec2(r2, r2)) +
    sampleHeightWorld(worldXZ - vec2(r2, r2)) +
    sampleHeightWorld(worldXZ + vec2(r2, -r2)) +
    sampleHeightWorld(worldXZ - vec2(r2, -r2))
  );
  float cavity = max(0.0, avg1 - centerH) * 5.2 + max(0.0, avg2 - centerH) * 2.4;
  return clamp(1.0 - cavity, 0.54, 1.0);
}

// Anti-aliased elevation contour line factor via screen-space derivatives
float contourFactor(float elevM, float intervalM, float widthPx) {
  float scaled = elevM / intervalM;
  float dist = abs(fract(scaled - 0.5) - 0.5) / max(fwidth(scaled), 0.00015);
  return 1.0 - smoothstep(widthPx * 0.55, widthPx * 1.25, dist);
}

// Classic Swiss school atlas hypsometric tint ramp (800m .. 4200m)
vec3 hypsometricRamp(float elevM) {
  vec3 c0 = vec3(0.455, 0.575, 0.430); //  800m muted sage valley
  vec3 c1 = vec3(0.625, 0.695, 0.495); // 1350m subalpine meadow
  vec3 c2 = vec3(0.815, 0.775, 0.585); // 1900m warm ochre foothill
  vec3 c3 = vec3(0.790, 0.640, 0.475); // 2450m alpine terracotta-ochre
  vec3 c4 = vec3(0.705, 0.545, 0.440); // 2950m high rock umber
  vec3 c5 = vec3(0.845, 0.815, 0.775); // 3500m pale limestone
  vec3 c6 = vec3(0.955, 0.962, 0.972); // 4100m glacial ivory

  vec3 col = mix(c0, c1, smoothstep(800.0, 1350.0, elevM));
  col = mix(col, c2, smoothstep(1350.0, 1900.0, elevM));
  col = mix(col, c3, smoothstep(1900.0, 2450.0, elevM));
  col = mix(col, c4, smoothstep(2450.0, 2950.0, elevM));
  col = mix(col, c5, smoothstep(2950.0, 3500.0, elevM));
  col = mix(col, c6, smoothstep(3500.0, 4100.0, elevM));
  return col;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCameraEye - vWorldPos);
  vec3 L = normalize(uSunDir);

  float h = clamp(vHeight, 0.0, 1.0);
  float elevM = mix(uMinElevM, uMaxElevM, h);
  float slopeDeg = degrees(acos(clamp(N.y, 0.0, 1.0)));

  float nCoarse = fbm3(vWorldPos.xz * 2.1);
  float nFine   = fbm3(vWorldPos.xz * 9.5 + vec2(4.1, 7.8));

  // Subtle rock micro-normal perturbation for tactile granite facets
  float rockWeight = smoothstep(24.0, 42.0, slopeDeg);
  vec3 detailN = N;
  if (rockWeight > 0.01 && uRenderMode < 0.5) {
    float eps = 0.025;
    float nx = fbm3((vWorldPos.xz + vec2(eps, 0.0)) * 8.5) - fbm3((vWorldPos.xz - vec2(eps, 0.0)) * 8.5);
    float nz = fbm3((vWorldPos.xz + vec2(0.0, eps)) * 8.5) - fbm3((vWorldPos.xz - vec2(0.0, eps)) * 8.5);
    detailN = normalize(N + vec3(nx, 0.0, nz) * (0.28 * rockWeight));
  }

  float nDotL = max(dot(detailN, L), 0.0);
  float shadow = computeTerrainShadow(vWorldPos, L, nDotL);
  float ao = computeLocalAO(vWorldPos.xz, h);
  vec3 sunColor = computeSunColor(uSunElDeg);
  float dayT = smoothstep(6.0, 32.0, uSunElDeg);

  vec3 finalColor = vec3(0.5);

  // =========================================================================
  // MODE 0: ALPIN (Elevation + Slope PBR, Strata Granite, Snow, Imhof Light)
  // =========================================================================
  if (uRenderMode < 0.5) {
    // 1. Subalpine spruce/larch forest (< ~1950m on gentle slopes)
    vec3 spruceDark  = vec3(0.145, 0.220, 0.165);
    vec3 spruceLight = vec3(0.220, 0.305, 0.215);
    vec3 forestCol   = mix(spruceDark, spruceLight, clamp(nCoarse * 0.75 + nFine * 0.35, 0.0, 1.0));

    // 2. Alpine meadow / Alpweiden (~1850m .. 2420m)
    vec3 meadowLush = vec3(0.375, 0.445, 0.275);
    vec3 meadowDry  = vec3(0.515, 0.495, 0.355);
    vec3 meadowCol  = mix(meadowLush, meadowDry, smoothstep(1920.0, 2480.0, elevM) * 0.7 + nCoarse * 0.3);

    float forestToMeadow = smoothstep(1820.0 + (nCoarse - 0.5) * 210.0, 2060.0 + (nCoarse - 0.5) * 190.0, elevM);
    vec3 vegCol = mix(forestCol, meadowCol, forestToMeadow);

    // 3. Stratified Swiss granite & scree
    float strataWave = sin(vWorldPos.y * 26.0 + nCoarse * 5.2 + vWorldPos.x * 1.4);
    vec3 graniteCool = vec3(0.395, 0.415, 0.435);
    vec3 graniteWarm = vec3(0.495, 0.475, 0.435);
    vec3 creviceDark = vec3(0.255, 0.270, 0.290);
    vec3 screeCol    = vec3(0.555, 0.540, 0.505);

    vec3 rockCol = mix(graniteCool, graniteWarm, smoothstep(-0.6, 0.7, strataWave) * 0.65 + nFine * 0.35);
    rockCol = mix(rockCol, creviceDark, smoothstep(0.68, 0.92, nFine) * 0.45);
    float screeMask = smoothstep(22.0, 31.0, slopeDeg) * (1.0 - smoothstep(34.0, 46.0, slopeDeg));
    rockCol = mix(rockCol, screeCol, screeMask * 0.48);

    // Blend vegetation -> scree/rock by elevation and slope
    float highRockMask = smoothstep(2320.0 + (nCoarse - 0.5) * 220.0, 2680.0 + (nCoarse - 0.5) * 180.0, elevM);
    float steepRockMask = smoothstep(25.0, 36.0, slopeDeg);
    float rockBlend = clamp(max(highRockMask, steepRockMask), 0.0, 1.0);
    vec3 albedo = mix(vegCol, rockCol, rockBlend);

    // Shoreline wet gravel & lake bed silt
    float shoreHeight = h - uWaterLevel;
    float shoreMask = 1.0 - smoothstep(-0.015, 0.022, shoreHeight);
    vec3 shoreCol = mix(vec3(0.28, 0.33, 0.35), vec3(0.54, 0.52, 0.47), smoothstep(-0.03, 0.012, shoreHeight));
    albedo = mix(albedo, shoreCol, shoreMask * (1.0 - smoothstep(28.0, 42.0, slopeDeg)));

    // 4. Snowpack & glacier firn (north-facing holds lower snow, steep cliffs shed snow)
    float northBias = max(0.0, -N.z) * 0.032;
    float effectiveSnowLine = uSnowLine + (nCoarse - 0.5) * 0.055 - northBias;
    float elevSnow = smoothstep(effectiveSnowLine - 0.045, effectiveSnowLine + 0.055, h);
    float slopeHold = 1.0 - smoothstep(34.0 + (h - uSnowLine) * 18.0, 52.0, slopeDeg);
    float snowMask = clamp(elevSnow * slopeHold, 0.0, 1.0);
    // Keep snow strictly above water level
    snowMask *= smoothstep(uWaterLevel + 0.008, uWaterLevel + 0.028, h);

    vec3 snowBase = mix(vec3(0.84, 0.88, 0.92), vec3(0.955, 0.965, 0.978), 0.65 + 0.35 * nFine);
    albedo = mix(albedo, snowBase, snowMask);

    // 5. Eduard Imhof Aerial Lighting: warm direct sun + cool zenith sky shadow bounce
    vec3 skyFillDark = mix(vec3(0.22, 0.29, 0.40), vec3(0.32, 0.43, 0.56), dayT);
    vec3 skyFillSnow = mix(vec3(0.34, 0.44, 0.58), vec3(0.45, 0.56, 0.70), dayT);
    vec3 skyAmbient = mix(skyFillDark, skyFillSnow, snowMask) * (0.42 + 0.58 * clamp(detailN.y * 0.5 + 0.5, 0.0, 1.0));
    vec3 groundBounce = vec3(0.26, 0.24, 0.21) * (0.35 * (1.0 - clamp(detailN.y, 0.0, 1.0)));

    float directStrength = mix(1.55, 1.85, dayT);
    vec3 directLight = sunColor * (nDotL * shadow * directStrength);

    // Subtle crisp snow firn sheen & wet shore specular
    vec3 hv = L + V;
    vec3 H = (dot(hv, hv) > 1e-6) ? normalize(hv) : detailN;
    float specPow = mix(24.0, 48.0, snowMask);
    float specIntensity = (0.04 * (1.0 - rockBlend) + 0.16 * snowMask + 0.12 * shoreMask) * shadow;
    vec3 specLight = sunColor * pow(max(dot(detailN, H), 1e-4), specPow) * specIntensity;

    // Gentle Imhof warm peak ridge lift at low sun (Alpengluehen)
    float alpenGlow = (1.0 - dayT) * snowMask * shadow * smoothstep(0.48, 0.85, h) * 0.24;
    vec3 glowTint = vec3(0.98, 0.62, 0.45) * alpenGlow;

    finalColor = albedo * (directLight + (skyAmbient + groundBounce) * ao) + specLight + glowTint;
    finalColor = filmicToneMap(finalColor);
  }

  // =========================================================================
  // MODE 1: SWISSTOPO (1:25'000 Dufour / Landeskarte Imhof Relief + Contours)
  // =========================================================================
  else if (uRenderMode < 1.5) {
    // Classic Imhof NW oblique relief blended gently with current sun azimuth
    vec3 imhofDir = normalize(mix(normalize(vec3(-0.62, 0.58, -0.53)), L, 0.45));
    float hill = clamp(dot(N, imhofDir), 0.0, 1.0);
    float slopeShade = clamp(dot(N, L), 0.0, 1.0);
    float relief = clamp(hill * 0.68 + slopeShade * shadow * 0.32, 0.0, 1.0);

    // Warm archival parchment on sunlit slopes, cool blue-slate in relief shade
    vec3 sunlitPaper = vec3(0.945, 0.930, 0.892);
    vec3 shadedPaper = vec3(0.705, 0.755, 0.798);
    vec3 baseCol = mix(shadedPaper, sunlitPaper, smoothstep(0.08, 0.86, relief));
    baseCol *= (0.86 + 0.14 * ao);

    // Subtle cartographic landcover washes (Swisstopo forest green, rocky hachure grey, glacier ice)
    float forestMask = (1.0 - smoothstep(1820.0, 2020.0, elevM)) * (1.0 - smoothstep(26.0, 35.0, slopeDeg));
    forestMask *= smoothstep(uWaterLevel + 0.004, uWaterLevel + 0.015, h);
    baseCol = mix(baseCol, baseCol * vec3(0.88, 0.95, 0.86), forestMask * 0.72);

    float cliffMask = smoothstep(34.0, 48.0, slopeDeg);
    vec3 rockHachure = mix(vec3(0.50, 0.52, 0.54), vec3(0.76, 0.77, 0.76), relief);
    baseCol = mix(baseCol, rockHachure, cliffMask * 0.65);

    float glacierMask = smoothstep(uSnowLine - 0.015, uSnowLine + 0.045, h) * (1.0 - smoothstep(38.0, 52.0, slopeDeg));
    vec3 glacierTone = mix(vec3(0.82, 0.89, 0.94), vec3(0.97, 0.985, 0.995), relief);
    baseCol = mix(baseCol, glacierTone, glacierMask * 0.85);

    // Underwater lake bed tint in Swisstopo cartographic blue
    if (h < uWaterLevel) {
      float depthT = clamp((uWaterLevel - h) * 8.0, 0.0, 1.0);
      baseCol = mix(vec3(0.76, 0.87, 0.93), vec3(0.54, 0.73, 0.84), depthT);
    }

    // Crisp anti-aliased 50m minor & 250m index contour lines (above water)
    if (h >= uWaterLevel - 0.002) {
      float cMinor = contourFactor(elevM, 50.0, 1.05);
      float cMajor = contourFactor(elevM, 250.0, 1.75);

      // Authentic Swisstopo contour ink: sepia-brown on land, charcoal on rock, blue on glacier
      vec3 contourInk = vec3(0.555, 0.415, 0.295);
      contourInk = mix(contourInk, vec3(0.285, 0.305, 0.325), cliffMask);
      contourInk = mix(contourInk, vec3(0.255, 0.500, 0.685), glacierMask);

      baseCol = mix(baseCol, contourInk, cMinor * 0.46);
      baseCol = mix(baseCol, contourInk * 0.82, cMajor * 0.84);
    }

    // Subtle 1 km Swiss LV95 coordinate grid hairlines (1 world unit = 1 km)
    vec2 gridDist = abs(fract(vWorldPos.xz - 0.5) - 0.5) / max(fwidth(vWorldPos.xz), vec2(0.0002));
    float gridLine = 1.0 - smoothstep(0.55, 1.35, min(gridDist.x, gridDist.y));
    baseCol = mix(baseCol, vec3(0.26, 0.30, 0.34), gridLine * 0.16);

    finalColor = baseCol;
  }

  // =========================================================================
  // MODE 2: SLOPE (Official Swiss SLF Avalanche Slope-Angle Classification)
  // =========================================================================
  else if (uRenderMode < 2.5) {
    // Base neutral shaded stone (<30 deg)
    vec3 stoneNeutral = mix(vec3(0.39, 0.41, 0.44), vec3(0.76, 0.75, 0.72), uThemeLight);
    vec3 band30 = vec3(0.851, 0.706, 0.290); // #D9B44A ochre (30-35 deg)
    vec3 band35 = vec3(0.875, 0.478, 0.180); // #DF7A2E warm amber (35-40 deg)
    vec3 band40 = vec3(0.851, 0.220, 0.118); // #D9381E Swiss vermilion (40-45 deg)
    vec3 band45 = vec3(0.549, 0.114, 0.141); // #8C1D24 deep crimson (>45 deg)

    float aa = 0.35;
    vec3 slopeCol = stoneNeutral;
    slopeCol = mix(slopeCol, band30, smoothstep(30.0 - aa, 30.0 + aa, slopeDeg));
    slopeCol = mix(slopeCol, band35, smoothstep(35.0 - aa, 35.0 + aa, slopeDeg));
    slopeCol = mix(slopeCol, band40, smoothstep(40.0 - aa, 40.0 + aa, slopeDeg));
    slopeCol = mix(slopeCol, band45, smoothstep(45.0 - aa, 45.0 + aa, slopeDeg));

    // Keep topography crisp via restrained Imhof hillshading + soft cast shadows
    float hill = clamp(dot(N, L) * 0.7 + dot(N, normalize(vec3(-0.6, 0.65, -0.45))) * 0.3, 0.0, 1.0);
    float shade = 0.62 + 0.42 * hill * (0.65 + 0.35 * shadow);
    vec3 shaded = slopeCol * shade * (0.86 + 0.14 * ao);

    // Crisp 100m & 500m contour lines for altitude reference
    float c100 = contourFactor(elevM, 100.0, 1.0);
    float c500 = contourFactor(elevM, 500.0, 1.65);
    vec3 cInk = mix(vec3(0.08, 0.09, 0.11), vec3(0.16, 0.17, 0.19), uThemeLight);
    shaded = mix(shaded, cInk, c100 * 0.28);
    shaded = mix(shaded, cInk, c500 * 0.58);

    finalColor = clamp(shaded, 0.0, 1.0);
  }

  // =========================================================================
  // MODE 3: HYPSOMETRIC (Classic Swiss School Atlas Elevation Ramp + Relief)
  // =========================================================================
  else {
    vec3 atlasCol = hypsometricRamp(elevM);

    // Oblique relief shading + subtle ray-marched shadow
    vec3 reliefDir = normalize(mix(L, normalize(vec3(-0.60, 0.56, -0.57)), 0.35));
    float hill = clamp(dot(N, reliefDir), 0.0, 1.0);
    float shade = 0.56 + 0.54 * hill * (0.58 + 0.42 * shadow);
    vec3 shaded = atlasCol * shade * (0.84 + 0.16 * ao);

    // Cool subtle shadow tint in shaded valleys
    shaded = mix(shaded * vec3(0.90, 0.94, 1.02), shaded, smoothstep(0.15, 0.7, hill * shadow));

    // Crisp 100m minor & 500m index contours
    if (h >= uWaterLevel - 0.002) {
      float c100 = contourFactor(elevM, 100.0, 1.0);
      float c500 = contourFactor(elevM, 500.0, 1.65);
      vec3 ink = vec3(0.31, 0.27, 0.23);
      shaded = mix(shaded, ink, c100 * 0.28);
      shaded = mix(shaded, ink * 0.78, c500 * 0.62);
    }

    finalColor = clamp(shaded, 0.0, 1.0);
  }

  // =========================================================================
  // Atmospheric distance mist (harmonized with sky horizon)
  // =========================================================================
  float camDist = length(uCameraEye - vWorldPos);
  float modeFogScale = (abs(uRenderMode - 1.0) < 0.25 || abs(uRenderMode - 2.0) < 0.25) ? 0.32 : 1.0;
  float valleyMist = mix(1.22, 0.72, clamp(h, 0.0, 1.0));
  float fogBase = max(camDist - 5.5, 0.0) * 0.038 * uFogDensity * modeFogScale * valleyMist;
  float fogAmount = (fogBase > 1e-5) ? clamp(1.0 - exp(-pow(fogBase, 1.45)), 0.0, 0.78) : 0.0;
  vec3 fogCol = computeFogColor(L, uSunElDeg, uThemeLight, uRenderMode);
  finalColor = mix(finalColor, fogCol, fogAmount);

  // =========================================================================
  // Interactive Sculpting Brush Ring Reticle (projected cleanly onto terrain)
  // =========================================================================
  if (uBrushActive > 0.5 && uBrushRadius > 0.01) {
    float dBrush = length(vWorldPos.xz - uBrushPos);
    float ringDist = abs(dBrush - uBrushRadius) / max(fwidth(dBrush), 0.002);
    float outerRing = 1.0 - smoothstep(1.0, 2.2, ringDist);
    float innerFill = (1.0 - smoothstep(uBrushRadius * 0.92, uBrushRadius, dBrush)) * 0.13;
    float centerDot = 1.0 - smoothstep(0.035, 0.075, dBrush);
    vec3 signalCol = mix(vec3(0.910, 0.314, 0.220), vec3(0.851, 0.220, 0.118), uThemeLight);

    finalColor = mix(finalColor, signalCol, innerFill);
    finalColor = mix(finalColor, vec3(0.09, 0.10, 0.11), (1.0 - smoothstep(1.9, 3.4, ringDist)) * 0.55);
    finalColor = mix(finalColor, signalCol, max(outerRing * 0.95, centerDot * 0.9));
  }

  fragColor = vec4(clamp(finalColor, 0.0, 1.0), 1.0);
}
`;
}

// ---------------------------------------------------------------------------
// 3. Museum Architectural Plinth Walls Shaders
// ---------------------------------------------------------------------------

const PLINTH_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;

uniform mat4 uViewProj;

out vec3 vWorldPos;
out vec3 vNormal;

void main() {
  vWorldPos = aPos;
  vNormal = aNormal;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const PLINTH_FRAG_SRC = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;

uniform vec3 uCameraEye;
uniform vec3 uSunDir;
uniform float uSunElDeg;
uniform float uHeightScale;
uniform float uMinElevM;
uniform float uMaxElevM;
uniform float uFogDensity;
uniform float uThemeLight;
uniform float uRenderMode;

out vec4 fragColor;

${GLSL_SKY_HELPERS}

void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uSunDir);

  // Architectural carved basalt (dark studio) or museum limestone (light atelier)
  vec3 darkBasalt = vec3(0.125, 0.136, 0.152);
  vec3 lightStone = vec3(0.805, 0.790, 0.755);
  vec3 baseCol = mix(darkBasalt, lightStone, uThemeLight);

  // Subtle horizontal geological cross-section strata bands
  float elevNorm = vWorldPos.y / uHeightScale;
  float strata = sin(vWorldPos.y * 16.0 + vWorldPos.x * 0.45 + vWorldPos.z * 0.35) * 0.5 + 0.5;
  baseCol *= mix(0.92, 1.06, strata);

  // Subtle elevation reference hairlines every 500m on vertical faces
  if (abs(N.y) < 0.5 && vWorldPos.y > 0.0) {
    float elevM = mix(uMinElevM, uMaxElevM, elevNorm);
    float s = elevM / 500.0;
    float d = abs(fract(s - 0.5) - 0.5) / max(fwidth(s), 0.0004);
    float tickLine = 1.0 - smoothstep(0.6, 1.4, d);
    vec3 tickCol = mix(vec3(0.28, 0.30, 0.33), vec3(0.60, 0.59, 0.56), uThemeLight);
    baseCol = mix(baseCol, tickCol, tickLine * 0.35);
  }

  // Subtle vertical darkening near plinth bottom base
  float baseFade = smoothstep(${PLINTH_BASE_Y.toFixed(2)}, 0.15, vWorldPos.y);
  baseCol *= mix(0.76, 1.0, baseFade);

  // Directional face shading so each architectural side is clearly separated
  float nDotL = max(dot(N, L), 0.0);
  float sideShade = 0.58 + 0.42 * nDotL + 0.12 * max(N.x * 0.5 - N.z * 0.5, 0.0);
  if (N.y < -0.5) {
    sideShade = 0.42;
  }
  vec3 col = baseCol * sideShade;

  // Harmonized distance mist
  float camDist = length(uCameraEye - vWorldPos);
  float modeFogScale = (abs(uRenderMode - 1.0) < 0.25 || abs(uRenderMode - 2.0) < 0.25) ? 0.32 : 1.0;
  float fogBase = max(camDist - 5.5, 0.0) * 0.036 * uFogDensity * modeFogScale;
  float fogAmount = (fogBase > 1e-5) ? clamp(1.0 - exp(-pow(fogBase, 1.45)), 0.0, 0.72) : 0.0;
  vec3 fogCol = computeFogColor(L, uSunElDeg, uThemeLight, uRenderMode);
  col = mix(col, fogCol, fogAmount);

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// 4. Animated Alpine Lake Water Shaders
// ---------------------------------------------------------------------------

const WATER_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPosXZ;

uniform mat4 uViewProj;
uniform float uWaterY;

out vec3 vWorldPos;

void main() {
  vec3 worldPos = vec3(aPosXZ.x, uWaterY, aPosXZ.y);
  vWorldPos = worldPos;
  gl_Position = uViewProj * vec4(worldPos, 1.0);
}
`;

function buildWaterFragSrc(hasFloatLinear) {
  return `#version 300 es
precision highp float;
precision highp int;

#define HAS_FLOAT_LINEAR ${hasFloatLinear ? 1 : 0}

in vec3 vWorldPos;

uniform sampler2D uHeightTex;
uniform float uGridSize;
uniform float uWorldSize;
uniform float uHeightScale;
uniform float uMinElevM;
uniform float uMaxElevM;
uniform float uWaterLevel;

uniform vec3 uCameraEye;
uniform vec3 uSunDir;
uniform float uSunElDeg;
uniform float uFogDensity;
uniform float uThemeLight;
uniform float uRenderMode;
uniform float uTime;

out vec4 fragColor;

${GLSL_SKY_HELPERS}

float sampleHeightWorld(vec2 worldXZ) {
  vec2 norm = worldXZ / uWorldSize + 0.5;
#if HAS_FLOAT_LINEAR
  vec2 uv = (clamp(norm, 0.0, 1.0) * (uGridSize - 1.0) + 0.5) / uGridSize;
  return texture(uHeightTex, uv).r;
#else
  vec2 gc = clamp(norm, 0.0, 1.0) * (uGridSize - 1.0);
  ivec2 p0 = ivec2(floor(gc));
  ivec2 p1 = min(p0 + ivec2(1), ivec2(int(uGridSize) - 1));
  vec2 f = fract(gc);
  float h00 = texelFetch(uHeightTex, p0, 0).r;
  float h10 = texelFetch(uHeightTex, ivec2(p1.x, p0.y), 0).r;
  float h01 = texelFetch(uHeightTex, ivec2(p0.x, p1.y), 0).r;
  float h11 = texelFetch(uHeightTex, p1, 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
#endif
}

float computeWaterShadow(vec3 worldPos, vec3 sunDir) {
  if (sunDir.y <= 0.025) return 0.0;
  float startH = uWaterLevel;
  vec2 horizDir = sunDir.xz;
  float halfW = uWorldSize * 0.5;
  float dist = 0.06;
  float shadow = 1.0;

  for (int i = 0; i < 14; i++) {
    vec2 sampleXZ = worldPos.xz + horizDir * dist;
    if (abs(sampleXZ.x) >= halfW || abs(sampleXZ.y) >= halfW) break;
    float sampleH = sampleHeightWorld(sampleXZ);
    float rayH = startH + (sunDir.y * dist) / uHeightScale;
    float diff = sampleH - (rayH + 0.003);
    if (diff > 0.0) {
      shadow = min(shadow, clamp(1.0 - (diff * 14.0) / (0.25 + dist * 0.55), 0.0, 1.0));
      if (shadow <= 0.02) return 0.0;
    }
    dist += 0.06 + dist * 0.22;
  }
  return shadow;
}

void main() {
  float terrainH = sampleHeightWorld(vWorldPos.xz);
  float depthNorm = uWaterLevel - terrainH;
  if (depthNorm <= -0.002) {
    discard;
  }
  float depthM = max(depthNorm, 0.0) * (uMaxElevM - uMinElevM);

  // Subtle calm alpine lake ripple normal perturbation
  vec2 p = vWorldPos.xz;
  float t = uTime * 0.72;
  float w1 = sin(p.x * 11.5 + p.y * 7.2 + t * 1.4) * cos(p.y * 9.8 - p.x * 5.4 - t * 1.1);
  float w2 = sin(p.x * 23.0 - p.y * 19.5 + t * 2.1);
  float w3 = cos(p.x * 34.0 + p.y * 28.0 - t * 2.6);

  float dx = (w1 * 0.55 + w2 * 0.30 + w3 * 0.15) * 0.032;
  float dz = (cos(p.x * 13.0 - p.y * 10.5 + t * 1.5) * 0.55 - w2 * 0.28 + w3 * 0.17) * 0.032;
  float rippleScale = (abs(uRenderMode - 1.0) < 0.25) ? 0.28 : 1.0;
  vec3 N = normalize(vec3(dx * rippleScale, 1.0, dz * rippleScale));

  vec3 V = normalize(uCameraEye - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.02);

  float shadow = computeWaterShadow(vWorldPos, L);
  float depthT = smoothstep(0.0, 180.0, depthM);

  // Authentic Swiss glacier-lake color palette per render mode
  vec3 shallowCol = vec3(0.265, 0.495, 0.520); // glacial turquoise-slate
  vec3 deepCol    = vec3(0.090, 0.205, 0.275); // deep alpine lake slate-teal

  if (abs(uRenderMode - 1.0) < 0.25) {
    // Swisstopo cartographic lake tint
    shallowCol = vec3(0.675, 0.820, 0.895);
    deepCol    = vec3(0.455, 0.665, 0.785);
  } else if (abs(uRenderMode - 2.0) < 0.25) {
    // Slope map muted slate water
    shallowCol = vec3(0.285, 0.375, 0.440);
    deepCol    = vec3(0.165, 0.235, 0.295);
  }

  vec3 waterBody = mix(shallowCol, deepCol, depthT);

  // Diffuse light & mountain cast shadow on lake body
  float sunDiffuse = (0.45 + 0.55 * max(L.y, 0.0) * (0.45 + 0.55 * shadow));
  if (abs(uRenderMode - 1.0) > 0.25) {
    waterBody *= sunDiffuse;
  }

  // Fresnel sky reflection
  float nDotV = max(dot(N, V), 0.0);
  float fresnel = 0.05 + 0.72 * pow(max(1.0 - nDotV, 1e-4), 4.5);
  vec3 skyRefl = computeSkyColors(R, L, uSunElDeg, uThemeLight, uRenderMode);
  float reflStrength = (abs(uRenderMode - 1.0) < 0.25) ? 0.18 : 0.72;
  vec3 col = mix(waterBody, skyRefl, fresnel * reflStrength);

  // Crisp directional sun shimmer (masked by mountain shadow)
  vec3 hv = L + V;
  vec3 H = (dot(hv, hv) > 1e-6) ? normalize(hv) : N;
  float nDotH = max(dot(N, H), 1e-4);
  float specTight = pow(nDotH, 140.0) * 1.15;
  float specBroad = pow(nDotH, 26.0) * 0.14;
  float specMask = (abs(uRenderMode - 1.0) < 0.25) ? 0.18 : 1.0;
  col += computeSunColor(uSunElDeg) * (specTight + specBroad) * shadow * specMask;

  // Delicate alpine shoreline meniscus / cartographic shoreline rim
  float shoreLine = (1.0 - smoothstep(0.0, 14.0, depthM)) * smoothstep(0.0, 1.5, depthM);
  vec3 shoreTint = (abs(uRenderMode - 1.0) < 0.25)
    ? vec3(0.255, 0.465, 0.605)
    : mix(vec3(0.70, 0.76, 0.77), vec3(0.84, 0.87, 0.86), uThemeLight);
  col = mix(col, shoreTint, shoreLine * ((abs(uRenderMode - 1.0) < 0.25) ? 0.65 : 0.28));

  // Harmonized distance mist
  float camDist = length(uCameraEye - vWorldPos);
  float modeFogScale = (abs(uRenderMode - 1.0) < 0.25 || abs(uRenderMode - 2.0) < 0.25) ? 0.32 : 1.0;
  float fogBase = max(camDist - 5.5, 0.0) * 0.038 * uFogDensity * modeFogScale;
  float fogAmount = (fogBase > 1e-5) ? clamp(1.0 - exp(-pow(fogBase, 1.45)), 0.0, 0.78) : 0.0;
  vec3 fogCol = computeFogColor(L, uSunElDeg, uThemeLight, uRenderMode);
  col = mix(col, fogCol, fogAmount);

  float alpha = mix(0.22, 0.94, smoothstep(0.0, 34.0, depthM));
  if (abs(uRenderMode - 1.0) < 0.25) {
    alpha = mix(0.55, 0.96, smoothstep(0.0, 16.0, depthM));
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), alpha);
}
`;
}

// ---------------------------------------------------------------------------
// 5. 3D A* Route Ribbon & Survey Pin Shaders
// ---------------------------------------------------------------------------

const ROUTE_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aMeta; // x = across-ribbon U [-1..1] or shading factor, y = partType (0=ribbon, 1=pole, 2=startHead, 3=endHead, 4=hoverHead, 5=ring)

uniform mat4 uViewProj;

out vec3 vNormal;
out vec2 vMeta;
out vec3 vWorldPos;

void main() {
  vWorldPos = aPos;
  vNormal = aNormal;
  vMeta = aMeta;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const ROUTE_FRAG_SRC = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec2 vMeta;
in vec3 vWorldPos;

uniform vec3 uSunDir;
uniform float uThemeLight;

out vec4 fragColor;

void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uSunDir);
  float light = 0.62 + 0.38 * max(dot(N, L), 0.0);

  vec3 signalRed = mix(vec3(0.910, 0.314, 0.220), vec3(0.851, 0.220, 0.118), uThemeLight); // #E85038 / #D9381E
  vec3 darkCase  = vec3(0.095, 0.105, 0.120);
  vec3 ivoryHead = vec3(0.960, 0.955, 0.935);

  float partType = vMeta.y;
  vec3 col = signalRed;

  if (partType < 0.5) {
    // Route ribbon: dark architectural casing on edges, crisp signal vermilion core
    float edge = abs(vMeta.x);
    float borderMask = smoothstep(0.66, 0.80, edge);
    // Subtle distance cadence marks along ribbon
    float centerHighlight = (1.0 - smoothstep(0.0, 0.35, edge)) * 0.08;
    col = mix(signalRed + centerHighlight, darkCase, borderMask);
  } else if (partType < 1.5) {
    // Survey mast pole
    col = mix(vec3(0.16, 0.18, 0.21), vec3(0.12, 0.13, 0.15), uThemeLight) * light;
  } else if (partType < 2.5) {
    // Start survey pin head (crisp ivory beacon)
    col = ivoryHead * (0.72 + 0.28 * light);
  } else if (partType < 3.5) {
    // Goal survey pin head (Swiss signal vermilion beacon)
    col = signalRed * (0.76 + 0.24 * light);
  } else if (partType < 4.5) {
    // Live profile-hover survey beacon (bright ivory-vermilion highlight)
    col = mix(signalRed, ivoryHead, 0.38) * (0.82 + 0.18 * light);
  } else {
    // Ground target ring
    col = mix(signalRed, ivoryHead, clamp(vMeta.x, 0.0, 1.0));
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Internal Matrix & Math Utilities (zero external dependencies)
// ---------------------------------------------------------------------------

function clampVal(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sunDirectionFromAngles(azimuthDeg, elevationDeg) {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return [
    cosEl * Math.sin(az),
    Math.sin(el),
    -cosEl * Math.cos(az)
  ];
}

function invertMat4Fallback(m) {
  const out = new Float32Array(16);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-10) {
    out[0] = out[5] = out[10] = out[15] = 1;
    return out;
  }
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

// ---------------------------------------------------------------------------
// Geometry Builders for Plinth, Route Ribbon, and 3D Survey Pins
// ---------------------------------------------------------------------------

function fillPlinthVertices(terrain, outBuffer) {
  const size = terrain.size;
  const heights = terrain.heights;
  const worldSize = terrain.worldSize ?? 10.0;
  const heightScale = terrain.heightScale ?? 3.2;
  const half = worldSize * 0.5;
  const step = worldSize / (size - 1);
  let o = 0;

  const pushVert = (x, y, z, nx, ny, nz) => {
    outBuffer[o++] = x;
    outBuffer[o++] = y;
    outBuffer[o++] = z;
    outBuffer[o++] = nx;
    outBuffer[o++] = ny;
    outBuffer[o++] = nz;
  };

  // 1. North wall (gz = 0, wz = -half, outward normal = (0, 0, -1))
  for (let gx = 0; gx < size; gx++) {
    const wx = -half + gx * step;
    const wy = heights[gx] * heightScale;
    pushVert(wx, wy, -half, 0, 0, -1);
    pushVert(wx, PLINTH_BASE_Y, -half, 0, 0, -1);
  }

  // 2. South wall (gz = size - 1, wz = +half, outward normal = (0, 0, +1))
  const southRow = (size - 1) * size;
  for (let gx = 0; gx < size; gx++) {
    const wx = -half + gx * step;
    const wy = heights[southRow + gx] * heightScale;
    pushVert(wx, wy, half, 0, 0, 1);
    pushVert(wx, PLINTH_BASE_Y, half, 0, 0, 1);
  }

  // 3. West wall (gx = 0, wx = -half, outward normal = (-1, 0, 0))
  for (let gz = 0; gz < size; gz++) {
    const wz = -half + gz * step;
    const wy = heights[gz * size] * heightScale;
    pushVert(-half, wy, wz, -1, 0, 0);
    pushVert(-half, PLINTH_BASE_Y, wz, -1, 0, 0);
  }

  // 4. East wall (gx = size - 1, wx = +half, outward normal = (+1, 0, 0))
  for (let gz = 0; gz < size; gz++) {
    const wz = -half + gz * step;
    const wy = heights[gz * size + (size - 1)] * heightScale;
    pushVert(half, wy, wz, 1, 0, 0);
    pushVert(half, PLINTH_BASE_Y, wz, 1, 0, 0);
  }

  // 5. Bottom cap (y = PLINTH_BASE_Y, outward normal = (0, -1, 0))
  pushVert(-half, PLINTH_BASE_Y, -half, 0, -1, 0); // NW
  pushVert(half, PLINTH_BASE_Y, -half, 0, -1, 0);  // NE
  pushVert(-half, PLINTH_BASE_Y, half, 0, -1, 0);  // SW
  pushVert(half, PLINTH_BASE_Y, half, 0, -1, 0);   // SE
}

function buildPlinthIndices(size) {
  const segs = size - 1;
  // 4 walls * segs * 6 indices + 6 bottom indices
  const indices = new Uint32Array(4 * segs * 6 + 6);
  let k = 0;

  // North wall (base = 0): CCW outward (-Z) -> (t0, t1, b0), (t1, b1, b0)
  let base = 0;
  for (let i = 0; i < segs; i++) {
    const t0 = base + i * 2;
    const b0 = t0 + 1;
    const t1 = t0 + 2;
    const b1 = t0 + 3;
    indices[k++] = t0; indices[k++] = t1; indices[k++] = b0;
    indices[k++] = t1; indices[k++] = b1; indices[k++] = b0;
  }

  // South wall (base = 2 * size): CCW outward (+Z) -> (t0, b0, t1), (t1, b0, b1)
  base = 2 * size;
  for (let i = 0; i < segs; i++) {
    const t0 = base + i * 2;
    const b0 = t0 + 1;
    const t1 = t0 + 2;
    const b1 = t0 + 3;
    indices[k++] = t0; indices[k++] = b0; indices[k++] = t1;
    indices[k++] = t1; indices[k++] = b0; indices[k++] = b1;
  }

  // West wall (base = 4 * size): CCW outward (-X) -> (t0, b0, t1), (t1, b0, b1)
  base = 4 * size;
  for (let i = 0; i < segs; i++) {
    const t0 = base + i * 2;
    const b0 = t0 + 1;
    const t1 = t0 + 2;
    const b1 = t0 + 3;
    indices[k++] = t0; indices[k++] = b0; indices[k++] = t1;
    indices[k++] = t1; indices[k++] = b0; indices[k++] = b1;
  }

  // East wall (base = 6 * size): CCW outward (+X) -> (t0, t1, b0), (t1, b1, b0)
  base = 6 * size;
  for (let i = 0; i < segs; i++) {
    const t0 = base + i * 2;
    const b0 = t0 + 1;
    const t1 = t0 + 2;
    const b1 = t0 + 3;
    indices[k++] = t0; indices[k++] = t1; indices[k++] = b0;
    indices[k++] = t1; indices[k++] = b1; indices[k++] = b0;
  }

  // Bottom cap (base = 8 * size): NW, NE, SW, SE -> CCW outward (-Y) -> (NW, NE, SW), (NE, SE, SW)
  base = 8 * size;
  indices[k++] = base + 0; indices[k++] = base + 1; indices[k++] = base + 2;
  indices[k++] = base + 1; indices[k++] = base + 3; indices[k++] = base + 2;

  return indices;
}

function sampleTerrainSurfaceY(terrain, wx, wz, fallbackY) {
  if (!terrain) return fallbackY;
  const hScale = terrain.heightScale ?? 3.2;
  if (typeof terrain.sampleHeightAtWorld === 'function') {
    const h = terrain.sampleHeightAtWorld(wx, wz);
    if (Number.isFinite(h)) return h * hScale;
  }
  return fallbackY;
}

function buildRouteRibbonGeometry(points, terrain) {
  if (!points || points.length < 2) {
    return { data: new Float32Array(0), vertexCount: 0 };
  }

  const halfWidth = 0.046;
  const liftY = 0.042;
  const n = points.length;
  // Each segment produces 2 triangles = 6 vertices, 8 floats per vertex (pos3, norm3, meta2)
  const data = new Float32Array((n - 1) * 6 * 8);
  const leftPts = new Array(n);
  const rightPts = new Array(n);

  for (let i = 0; i < n; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];
    const cur = points[i];

    let tx = next.wx - prev.wx;
    let tz = next.wz - prev.wz;
    const tLen = Math.hypot(tx, tz);
    if (tLen > 1e-6) {
      tx /= tLen;
      tz /= tLen;
    } else {
      tx = 1;
      tz = 0;
    }

    // Horizontal perpendicular side vector
    const sx = -tz;
    const sz = tx;

    const lx = cur.wx + sx * halfWidth;
    const lz = cur.wz + sz * halfWidth;
    const rx = cur.wx - sx * halfWidth;
    const rz = cur.wz - sz * halfWidth;

    const baseY = cur.wy;
    const ly = Math.max(baseY, sampleTerrainSurfaceY(terrain, lx, lz, baseY)) + liftY;
    const ry = Math.max(baseY, sampleTerrainSurfaceY(terrain, rx, rz, baseY)) + liftY;

    leftPts[i] = [lx, ly, lz];
    rightPts[i] = [rx, ry, rz];
  }

  let o = 0;
  const pushV = (p, uVal) => {
    data[o++] = p[0];
    data[o++] = p[1];
    data[o++] = p[2];
    data[o++] = 0;
    data[o++] = 1;
    data[o++] = 0;
    data[o++] = uVal;
    data[o++] = 0.0; // partType = ribbon
  };

  for (let i = 0; i < n - 1; i++) {
    const l0 = leftPts[i];
    const r0 = rightPts[i];
    const l1 = leftPts[i + 1];
    const r1 = rightPts[i + 1];

    pushV(l0, -1.0);
    pushV(l1, -1.0);
    pushV(r0, 1.0);

    pushV(r0, 1.0);
    pushV(l1, -1.0);
    pushV(r1, 1.0);
  }

  return { data, vertexCount: (n - 1) * 6 };
}

function appendSurveyPin(outList, x, baseY, z, headPartType, scale = 1.0) {
  const pushTri = (a, b, c, metaU, partType) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;

    const verts = [a, b, c];
    for (let i = 0; i < 3; i++) {
      const p = verts[i];
      outList.push(p[0], p[1], p[2], nx, ny, nz, metaU, partType);
    }
  };

  const mastH = 0.36 * scale;
  const mastR = 0.015 * scale;
  const headCenterY = baseY + mastH + 0.075 * scale;
  const headR = 0.078 * scale;
  const headH = 0.115 * scale;
  const y0 = baseY + 0.025;
  const y1 = baseY + mastH;

  // 1. Slender hexagonal survey mast
  const sides = 6;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const x0 = x + Math.cos(a0) * mastR;
    const z0 = z + Math.sin(a0) * mastR;
    const x1 = x + Math.cos(a1) * mastR;
    const z1 = z + Math.sin(a1) * mastR;

    const p00 = [x0, y0, z0];
    const p10 = [x1, y0, z1];
    const p01 = [x0, y1, z0];
    const p11 = [x1, y1, z1];

    pushTri(p00, p01, p10, 0.0, 1.0);
    pushTri(p10, p01, p11, 0.0, 1.0);
  }

  // 2. Faceted octahedron surveying beacon head
  const top = [x, headCenterY + headH, z];
  const bot = [x, headCenterY - headH * 0.85, z];
  const eq = [
    [x + headR, headCenterY, z],
    [x, headCenterY, z + headR],
    [x - headR, headCenterY, z],
    [x, headCenterY, z - headR]
  ];
  for (let i = 0; i < 4; i++) {
    const c0 = eq[i];
    const c1 = eq[(i + 1) % 4];
    pushTri(top, c1, c0, 0.0, headPartType);
    pushTri(bot, c0, c1, 0.0, headPartType);
  }

  // 3. Crisp ground target ring
  const ringSegs = 18;
  const rIn = 0.072 * scale;
  const rOut = 0.118 * scale;
  const ringY = baseY + 0.055;
  const ringTint = headPartType === 2.0 ? 0.85 : headPartType === 4.0 ? 0.45 : 0.0;
  for (let i = 0; i < ringSegs; i++) {
    const a0 = (i / ringSegs) * Math.PI * 2;
    const a1 = ((i + 1) / ringSegs) * Math.PI * 2;
    const i0 = [x + Math.cos(a0) * rIn, ringY, z + Math.sin(a0) * rIn];
    const o0 = [x + Math.cos(a0) * rOut, ringY, z + Math.sin(a0) * rOut];
    const i1 = [x + Math.cos(a1) * rIn, ringY, z + Math.sin(a1) * rIn];
    const o1 = [x + Math.cos(a1) * rOut, ringY, z + Math.sin(a1) * rOut];

    pushTri(i0, o0, i1, ringTint, 5.0);
    pushTri(i1, o0, o1, ringTint, 5.0);
  }
}

function buildPinsGeometry(routeResult, hoverIndex) {
  if (!routeResult || !Array.isArray(routeResult.points) || routeResult.points.length === 0) {
    return { data: new Float32Array(0), vertexCount: 0 };
  }

  const pts = routeResult.points;
  const floats = [];

  // Start pin
  const startPt = pts[0];
  appendSurveyPin(floats, startPt.wx, startPt.wy, startPt.wz, 2.0, 1.0);

  // End pin (if route has >= 2 points)
  if (pts.length >= 2 && routeResult.found !== false) {
    const endPt = pts[pts.length - 1];
    appendSurveyPin(floats, endPt.wx, endPt.wy, endPt.wz, 3.0, 1.05);
  }

  // Live hover pin synced to 2D elevation profile chart
  if (Number.isInteger(hoverIndex) && hoverIndex >= 0 && hoverIndex < pts.length) {
    const hoverPt = pts[hoverIndex];
    appendSurveyPin(floats, hoverPt.wx, hoverPt.wy, hoverPt.wz, 4.0, 1.18);
  }

  return {
    data: new Float32Array(floats),
    vertexCount: Math.floor(floats.length / 8)
  };
}

// ---------------------------------------------------------------------------
// AlpineRenderer Main Class
// ---------------------------------------------------------------------------

export class AlpineRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this._width = canvas ? canvas.clientWidth || canvas.width || 800 : 800;
    this._height = canvas ? canvas.clientHeight || canvas.height || 600 : 600;
    this._dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? Math.min(window.devicePixelRatio, 2) : 1;

    this.params = {
      renderMode: 'alpin',
      sunAzimuth: 315,
      sunElevation: 32,
      snowLine: 0.62,
      waterLevel: 0.20,
      fogDensity: 0.35,
      theme: 'dark',
      showPlinth: true,
      brushPreview: null
    };

    this._terrain = null;
    this._route = null;
    this._hoverIndex = -1;
    this._isDestroyed = false;

    // Attempt WebGL2 context creation with crisp preserveDrawingBuffer for PNG export
    let gl = null;
    if (canvas && typeof canvas.getContext === 'function') {
      try {
        gl = canvas.getContext('webgl2', {
          antialias: true,
          alpha: false,
          depth: true,
          stencil: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance'
        });
      } catch (_err) {
        gl = null;
      }
    }

    this._gl = gl;
    this._ctx2d = null;
    this._isWebGL2 = Boolean(gl);

    // GPU resource handles
    this._programs = {};
    this._uniforms = {};
    this._vaos = {};
    this._vbos = {};
    this._heightTex = null;
    this._hasFloatLinear = false;

    this._gridSize = 0;
    this._worldSize = 10.0;
    this._terrainIndexCount = 0;
    this._plinthIndexCount = 0;
    this._plinthCpuBuf = null;
    this._routeVertexCount = 0;
    this._pinVertexCount = 0;

    if (this._isWebGL2) {
      this._initWebGL2();
    } else if (canvas && typeof canvas.getContext === 'function') {
      this._ctx2d = canvas.getContext('2d');
    }
  }

  isWebGL2() {
    return this._isWebGL2;
  }

  _compileShader(type, source) {
    const gl = this._gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
      gl.deleteShader(shader);
      throw new Error(`GLSL compile failure: ${log}`);
    }
    return shader;
  }

  _createProgram(name, vertSrc, fragSrc, uniformNames) {
    const gl = this._gl;
    const vs = this._compileShader(gl.VERTEX_SHADER, vertSrc);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fragSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Unknown program link error';
      gl.deleteProgram(prog);
      throw new Error(`GLSL link failure (${name}): ${log}`);
    }

    this._programs[name] = prog;
    const locs = {};
    for (let i = 0; i < uniformNames.length; i++) {
      locs[uniformNames[i]] = gl.getUniformLocation(prog, uniformNames[i]);
    }
    this._uniforms[name] = locs;
  }

  _initWebGL2() {
    const gl = this._gl;
    this._hasFloatLinear = Boolean(gl.getExtension('OES_texture_float_linear'));

    // 1. Sky program
    this._createProgram('sky', SKY_VERT_SRC, SKY_FRAG_SRC, [
      'uInvViewProj', 'uSunDir', 'uSunElDeg', 'uThemeLight', 'uRenderMode'
    ]);

    // 2. Terrain program
    this._createProgram('terrain', TERRAIN_VERT_SRC, buildTerrainFragSrc(this._hasFloatLinear), [
      'uViewProj', 'uHeightScale', 'uHeightTex', 'uGridSize', 'uWorldSize',
      'uMinElevM', 'uMaxElevM', 'uCameraEye', 'uSunDir', 'uSunElDeg',
      'uSnowLine', 'uWaterLevel', 'uFogDensity', 'uThemeLight', 'uRenderMode',
      'uBrushActive', 'uBrushPos', 'uBrushRadius'
    ]);

    // 3. Plinth program
    this._createProgram('plinth', PLINTH_VERT_SRC, PLINTH_FRAG_SRC, [
      'uViewProj', 'uCameraEye', 'uSunDir', 'uSunElDeg', 'uHeightScale',
      'uMinElevM', 'uMaxElevM', 'uFogDensity', 'uThemeLight', 'uRenderMode'
    ]);

    // 4. Water program
    this._createProgram('water', WATER_VERT_SRC, buildWaterFragSrc(this._hasFloatLinear), [
      'uViewProj', 'uWaterY', 'uHeightTex', 'uGridSize', 'uWorldSize',
      'uHeightScale', 'uMinElevM', 'uMaxElevM', 'uWaterLevel',
      'uCameraEye', 'uSunDir', 'uSunElDeg', 'uFogDensity', 'uThemeLight',
      'uRenderMode', 'uTime'
    ]);

    // 5. Route & Pins program
    this._createProgram('route', ROUTE_VERT_SRC, ROUTE_FRAG_SRC, [
      'uViewProj', 'uSunDir', 'uThemeLight'
    ]);

    // Empty VAO for fullscreen sky triangle
    this._vaos.sky = gl.createVertexArray();

    // Water quad VAO/VBO (updated whenever worldSize changes)
    this._vaos.water = gl.createVertexArray();
    this._vbos.waterPos = gl.createBuffer();
    gl.bindVertexArray(this._vaos.water);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.waterPos);
    this._uploadWaterQuad(10.0);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Route ribbon VAO/VBO
    this._vaos.route = gl.createVertexArray();
    this._vbos.route = gl.createBuffer();
    gl.bindVertexArray(this._vaos.route);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.route);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);

    // Pins VAO/VBO
    this._vaos.pins = gl.createVertexArray();
    this._vbos.pins = gl.createBuffer();
    gl.bindVertexArray(this._vaos.pins);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.pins);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);

    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  _uploadWaterQuad(worldSize) {
    const gl = this._gl;
    const h = worldSize * 0.5 - 0.002;
    // CCW when viewed from +Y above: (-h,-h), (-h,+h), (+h,-h) and (+h,-h), (-h,+h), (+h,+h)
    const verts = new Float32Array([
      -h, -h,
      -h,  h,
       h, -h,
       h, -h,
      -h,  h,
       h,  h
    ]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.waterPos);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
  }

  _allocateTerrainResources(size, worldSize) {
    const gl = this._gl;

    // Clean previous terrain GPU resources if grid size changed
    if (this._vaos.terrain) gl.deleteVertexArray(this._vaos.terrain);
    if (this._vbos.terrainXZ) gl.deleteBuffer(this._vbos.terrainXZ);
    if (this._vbos.terrainH) gl.deleteBuffer(this._vbos.terrainH);
    if (this._vbos.terrainN) gl.deleteBuffer(this._vbos.terrainN);
    if (this._vbos.terrainIdx) gl.deleteBuffer(this._vbos.terrainIdx);
    if (this._vaos.plinth) gl.deleteVertexArray(this._vaos.plinth);
    if (this._vbos.plinthVerts) gl.deleteBuffer(this._vbos.plinthVerts);
    if (this._vbos.plinthIdx) gl.deleteBuffer(this._vbos.plinthIdx);
    if (this._heightTex) gl.deleteTexture(this._heightTex);

    this._gridSize = size;
    this._worldSize = worldSize;
    this._uploadWaterQuad(worldSize);

    // Build static XZ grid coordinates
    const vertCount = size * size;
    const posXZ = new Float32Array(vertCount * 2);
    const half = worldSize * 0.5;
    const step = worldSize / (size - 1);
    let p = 0;
    for (let gz = 0; gz < size; gz++) {
      const wz = -half + gz * step;
      for (let gx = 0; gx < size; gx++) {
        posXZ[p++] = -half + gx * step;
        posXZ[p++] = wz;
      }
    }

    // Build static triangle indices (CCW facing +Y)
    const cells = size - 1;
    const indices = new Uint32Array(cells * cells * 6);
    let k = 0;
    for (let gz = 0; gz < cells; gz++) {
      const row = gz * size;
      const nextRow = row + size;
      for (let gx = 0; gx < cells; gx++) {
        const tl = row + gx;
        const tr = tl + 1;
        const bl = nextRow + gx;
        const br = bl + 1;
        indices[k++] = tl;
        indices[k++] = bl;
        indices[k++] = tr;
        indices[k++] = tr;
        indices[k++] = bl;
        indices[k++] = br;
      }
    }
    this._terrainIndexCount = indices.length;

    // Create terrain VAO & VBOs
    this._vaos.terrain = gl.createVertexArray();
    this._vbos.terrainXZ = gl.createBuffer();
    this._vbos.terrainH = gl.createBuffer();
    this._vbos.terrainN = gl.createBuffer();
    this._vbos.terrainIdx = gl.createBuffer();

    gl.bindVertexArray(this._vaos.terrain);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.terrainXZ);
    gl.bufferData(gl.ARRAY_BUFFER, posXZ, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.terrainH);
    gl.bufferData(gl.ARRAY_BUFFER, vertCount * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.terrainN);
    gl.bufferData(gl.ARRAY_BUFFER, vertCount * 12, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._vbos.terrainIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    // Create museum plinth VAO & VBOs
    const plinthVertCount = size * 8 + 4;
    this._plinthCpuBuf = new Float32Array(plinthVertCount * 6);
    const plinthIdx = buildPlinthIndices(size);
    this._plinthIndexCount = plinthIdx.length;

    this._vaos.plinth = gl.createVertexArray();
    this._vbos.plinthVerts = gl.createBuffer();
    this._vbos.plinthIdx = gl.createBuffer();

    gl.bindVertexArray(this._vaos.plinth);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.plinthVerts);
    gl.bufferData(gl.ARRAY_BUFFER, this._plinthCpuBuf.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._vbos.plinthIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, plinthIdx, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    // Create R32F heightfield texture for GPU ray-marched shadows & water depth
    this._heightTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._heightTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const filter = this._hasFloatLinear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, size, size, 0, gl.RED, gl.FLOAT, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  uploadTerrain(terrain) {
    if (!terrain || this._isDestroyed) return;
    this._terrain = terrain;

    if (!this._isWebGL2) {
      return;
    }

    const gl = this._gl;
    const size = terrain.size;
    const worldSize = terrain.worldSize ?? 10.0;

    if (size !== this._gridSize || worldSize !== this._worldSize) {
      this._allocateTerrainResources(size, worldSize);
    }

    // Direct zero-copy sub-buffer uploads for 60fps real-time sculpting & erosion
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.terrainH);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, terrain.heights);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.terrainN);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, terrain.normals);

    // Update museum plinth edge heights
    fillPlinthVertices(terrain, this._plinthCpuBuf);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.plinthVerts);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._plinthCpuBuf);

    // Update R32F heightfield texture
    gl.bindTexture(gl.TEXTURE_2D, this._heightTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RED, gl.FLOAT, terrain.heights);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  uploadRoute(routeResult, hoverIndex = -1) {
    if (this._isDestroyed) return;
    const sameRoute = routeResult === this._route;
    this._route = routeResult || null;
    this._hoverIndex = Number.isInteger(hoverIndex) ? hoverIndex : -1;

    if (!this._isWebGL2) {
      return;
    }

    const gl = this._gl;

    // Rebuild 3D ribbon only when the route itself changed
    if (!sameRoute) {
      if (this._route && this._route.found !== false && Array.isArray(this._route.points) && this._route.points.length >= 2) {
        const ribbon = buildRouteRibbonGeometry(this._route.points, this._terrain);
        this._routeVertexCount = ribbon.vertexCount;
        gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.route);
        gl.bufferData(gl.ARRAY_BUFFER, ribbon.data, gl.DYNAMIC_DRAW);
      } else {
        this._routeVertexCount = 0;
      }
    }

    // Always update pins (lightweight, supports live hover pin scrubbing)
    const pins = buildPinsGeometry(this._route, this._hoverIndex);
    this._pinVertexCount = pins.vertexCount;
    if (pins.vertexCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbos.pins);
      gl.bufferData(gl.ARRAY_BUFFER, pins.data, gl.DYNAMIC_DRAW);
    }
  }

  setParams(params) {
    if (!params) return;
    Object.assign(this.params, params);
    if (Object.prototype.hasOwnProperty.call(params, 'brushPreview')) {
      this.params.brushPreview = params.brushPreview ? { ...params.brushPreview } : null;
    }
  }

  resize(width, height, dpr = 1) {
    if (this._isDestroyed || !this.canvas) return;
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));
    const safeDpr = clampVal(Number(dpr) || 1, 1, 2.5);

    this._width = safeW;
    this._height = safeH;
    this._dpr = safeDpr;

    const pixelW = Math.max(1, Math.round(safeW * safeDpr));
    const pixelH = Math.max(1, Math.round(safeH * safeDpr));

    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }

    if (this._isWebGL2 && this._gl) {
      this._gl.viewport(0, 0, pixelW, pixelH);
    }
  }

  render(cameraState, timeSec = 0) {
    if (this._isDestroyed || !this.canvas) return;
    if (this.canvas.width <= 0 || this.canvas.height <= 0) return;

    if (!this._isWebGL2) {
      this._renderCanvas2DFallback(cameraState, timeSec);
      return;
    }

    const gl = this._gl;
    const p = this.params;
    const modeIdx = RENDER_MODE_INDEX[p.renderMode] ?? 0;
    const themeLight = p.theme === 'light' ? 1.0 : 0.0;
    const sunElDeg = clampVal(Number(p.sunElevation) || 32, 4, 88);
    const sunAzDeg = Number(p.sunAzimuth) || 315;
    const sunDir = sunDirectionFromAngles(sunAzDeg, sunElDeg);
    const tSec = Number.isFinite(timeSec) ? timeSec : 0;

    const viewProj = cameraState && cameraState.viewProj ? cameraState.viewProj : null;
    const invViewProj = cameraState && cameraState.invViewProj
      ? cameraState.invViewProj
      : (viewProj ? invertMat4Fallback(viewProj) : null);
    const eye = (cameraState && cameraState.eye) ? cameraState.eye : [0, 8, 12];

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.depthMask(true);
    gl.clearDepth(1.0);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    // -----------------------------------------------------------------------
    // Pass 1: Atmospheric Sky Dome (fullscreen triangle)
    // -----------------------------------------------------------------------
    if (invViewProj) {
      const u = this._uniforms.sky;
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);

      gl.useProgram(this._programs.sky);
      gl.uniformMatrix4fv(u.uInvViewProj, false, invViewProj);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform1f(u.uSunElDeg, sunElDeg);
      gl.uniform1f(u.uThemeLight, themeLight);
      gl.uniform1f(u.uRenderMode, modeIdx);

      gl.bindVertexArray(this._vaos.sky);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    if (!this._terrain || !viewProj || this._terrainIndexCount === 0) {
      gl.bindVertexArray(null);
      return;
    }

    const worldSize = this._terrain.worldSize ?? 10.0;
    const heightScale = this._terrain.heightScale ?? 3.2;
    const minElevM = this._terrain.minElevM ?? 800;
    const maxElevM = this._terrain.maxElevM ?? 4200;
    const waterLevel = clampVal(p.waterLevel ?? this._terrain.waterLevel ?? 0.2, 0.0, 0.8);
    const snowLine = clampVal(p.snowLine ?? this._terrain.snowLine ?? 0.62, 0.15, 1.0);
    const fogDensity = clampVal(p.fogDensity ?? 0.35, 0.0, 1.0);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    // Bind shared heightfield texture to unit 0
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._heightTex);

    // -----------------------------------------------------------------------
    // Pass 2: High-Precision Alpine Terrain Mesh (4 Cartographic Modes)
    // -----------------------------------------------------------------------
    {
      const u = this._uniforms.terrain;
      const brush = p.brushPreview;
      const brushActive = brush && brush.active ? 1.0 : 0.0;

      gl.useProgram(this._programs.terrain);
      gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
      gl.uniform1f(u.uHeightScale, heightScale);
      gl.uniform1i(u.uHeightTex, 0);
      gl.uniform1f(u.uGridSize, this._gridSize);
      gl.uniform1f(u.uWorldSize, worldSize);
      gl.uniform1f(u.uMinElevM, minElevM);
      gl.uniform1f(u.uMaxElevM, maxElevM);
      gl.uniform3fv(u.uCameraEye, eye);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform1f(u.uSunElDeg, sunElDeg);
      gl.uniform1f(u.uSnowLine, snowLine);
      gl.uniform1f(u.uWaterLevel, waterLevel);
      gl.uniform1f(u.uFogDensity, fogDensity);
      gl.uniform1f(u.uThemeLight, themeLight);
      gl.uniform1f(u.uRenderMode, modeIdx);
      gl.uniform1f(u.uBrushActive, brushActive);
      gl.uniform2f(u.uBrushPos, brush ? (brush.wx || 0) : 0, brush ? (brush.wz || 0) : 0);
      gl.uniform1f(u.uBrushRadius, brush ? (brush.radius || 0) : 0);

      gl.bindVertexArray(this._vaos.terrain);
      gl.drawElements(gl.TRIANGLES, this._terrainIndexCount, gl.UNSIGNED_INT, 0);
    }

    // -----------------------------------------------------------------------
    // Pass 3: Museum Architectural Plinth Walls (toggleable)
    // -----------------------------------------------------------------------
    if (p.showPlinth !== false && this._plinthIndexCount > 0) {
      const u = this._uniforms.plinth;
      gl.useProgram(this._programs.plinth);
      gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
      gl.uniform3fv(u.uCameraEye, eye);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform1f(u.uSunElDeg, sunElDeg);
      gl.uniform1f(u.uHeightScale, heightScale);
      gl.uniform1f(u.uMinElevM, minElevM);
      gl.uniform1f(u.uMaxElevM, maxElevM);
      gl.uniform1f(u.uFogDensity, fogDensity);
      gl.uniform1f(u.uThemeLight, themeLight);
      gl.uniform1f(u.uRenderMode, modeIdx);

      gl.bindVertexArray(this._vaos.plinth);
      gl.drawElements(gl.TRIANGLES, this._plinthIndexCount, gl.UNSIGNED_INT, 0);
    }

    // -----------------------------------------------------------------------
    // Pass 4: Animated Alpine Lake Water Plane
    // -----------------------------------------------------------------------
    if (waterLevel > 0.005) {
      const u = this._uniforms.water;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);

      gl.useProgram(this._programs.water);
      gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
      gl.uniform1f(u.uWaterY, waterLevel * heightScale);
      gl.uniform1i(u.uHeightTex, 0);
      gl.uniform1f(u.uGridSize, this._gridSize);
      gl.uniform1f(u.uWorldSize, worldSize);
      gl.uniform1f(u.uHeightScale, heightScale);
      gl.uniform1f(u.uMinElevM, minElevM);
      gl.uniform1f(u.uMaxElevM, maxElevM);
      gl.uniform1f(u.uWaterLevel, waterLevel);
      gl.uniform3fv(u.uCameraEye, eye);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform1f(u.uSunElDeg, sunElDeg);
      gl.uniform1f(u.uFogDensity, fogDensity);
      gl.uniform1f(u.uThemeLight, themeLight);
      gl.uniform1f(u.uRenderMode, modeIdx);
      gl.uniform1f(u.uTime, tSec);

      gl.bindVertexArray(this._vaos.water);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }

    // -----------------------------------------------------------------------
    // Pass 5: 3D A* Route Ribbon & Survey Pins
    // -----------------------------------------------------------------------
    if (this._routeVertexCount > 0 || this._pinVertexCount > 0) {
      const u = this._uniforms.route;
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);

      gl.useProgram(this._programs.route);
      gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform1f(u.uThemeLight, themeLight);

      if (this._routeVertexCount > 0) {
        gl.bindVertexArray(this._vaos.route);
        gl.drawArrays(gl.TRIANGLES, 0, this._routeVertexCount);
      }

      if (this._pinVertexCount > 0) {
        gl.bindVertexArray(this._vaos.pins);
        gl.drawArrays(gl.TRIANGLES, 0, this._pinVertexCount);
      }

      gl.enable(gl.CULL_FACE);
    }

    gl.bindVertexArray(null);
  }

  // -------------------------------------------------------------------------
  // Automatic Canvas 2D Shaded Topographic Fallback (when WebGL2 unavailable)
  // -------------------------------------------------------------------------
  _renderCanvas2DFallback(cameraState) {
    const ctx = this._ctx2d;
    if (!ctx) return;

    const w = this.canvas.width;
    const h = this.canvas.height;
    const p = this.params;
    const isLight = p.theme === 'light';

    ctx.fillStyle = isLight ? '#ECEAE3' : '#121416';
    ctx.fillRect(0, 0, w, h);

    if (!this._terrain) return;

    const terrain = this._terrain;
    const size = terrain.size;
    const heights = terrain.heights;
    const normals = terrain.normals;
    const minElev = terrain.minElevM ?? 800;
    const maxElev = terrain.maxElevM ?? 4200;
    const waterLevel = p.waterLevel ?? terrain.waterLevel ?? 0.2;
    const snowLine = p.snowLine ?? terrain.snowLine ?? 0.62;
    const sunDir = sunDirectionFromAngles(p.sunAzimuth ?? 315, p.sunElevation ?? 32);
    const mode = p.renderMode || 'alpin';

    const mapSide = Math.floor(Math.min(w, h) * 0.84);
    const ox = Math.floor((w - mapSide) * 0.5);
    const oy = Math.floor((h - mapSide) * 0.5);

    const imgData = ctx.createImageData(size, size);
    const dst = imgData.data;

    for (let gz = 0; gz < size; gz++) {
      for (let gx = 0; gx < size; gx++) {
        const idx = gz * size + gx;
        const hv = heights[idx];
        const nx = normals[idx * 3];
        const ny = normals[idx * 3 + 1];
        const nz = normals[idx * 3 + 2];

        const elevM = minElev + hv * (maxElev - minElev);
        const slopeDeg = Math.acos(clampVal(ny, 0, 1)) * (180 / Math.PI);
        const nDotL = clampVal(nx * sunDir[0] + ny * sunDir[1] + nz * sunDir[2], 0, 1);

        let r = 120, g = 125, b = 128;

        if (hv < waterLevel) {
          if (mode === 'swisstopo') {
            r = 148; g = 192; b = 218;
          } else {
            r = 38; g = 86; b = 104;
          }
        } else if (mode === 'slope') {
          if (slopeDeg > 45) { r = 140; g = 29; b = 36; }
          else if (slopeDeg > 40) { r = 217; g = 56; b = 30; }
          else if (slopeDeg > 35) { r = 223; g = 122; b = 46; }
          else if (slopeDeg > 30) { r = 217; g = 180; b = 74; }
          else { r = 145; g = 148; b = 152; }
          const sh = 0.65 + 0.35 * nDotL;
          r *= sh; g *= sh; b *= sh;
        } else if (mode === 'swisstopo') {
          const sh = 0.72 + 0.28 * nDotL;
          r = 236 * sh; g = 232 * sh; b = 222 * sh;
          if ((elevM % 250) < 14) { r *= 0.68; g *= 0.62; b *= 0.56; }
          else if ((elevM % 50) < 6) { r *= 0.85; g *= 0.80; b *= 0.75; }
        } else if (mode === 'hypsometric') {
          const sh = 0.62 + 0.38 * nDotL;
          if (elevM < 1500) { r = 136; g = 164; b = 118; }
          else if (elevM < 2200) { r = 204; g = 192; b = 144; }
          else if (elevM < 3000) { r = 186; g = 148; b = 116; }
          else if (elevM < 3600) { r = 214; g = 206; b = 196; }
          else { r = 244; g = 246; b = 248; }
          r *= sh; g *= sh; b *= sh;
        } else {
          // alpin fallback
          const sh = 0.38 + 0.72 * nDotL;
          if (hv > snowLine && slopeDeg < 44) {
            r = 238 * sh; g = 242 * sh; b = 247 * sh;
          } else if (slopeDeg > 32 || elevM > 2500) {
            r = 126 * sh; g = 128 * sh; b = 130 * sh;
          } else if (elevM > 1950) {
            r = 116 * sh; g = 128 * sh; b = 88 * sh;
          } else {
            r = 56 * sh; g = 82 * sh; b = 60 * sh;
          }
        }

        const di = idx * 4;
        dst[di] = clampVal(Math.round(r), 0, 255);
        dst[di + 1] = clampVal(Math.round(g), 0, 255);
        dst[di + 2] = clampVal(Math.round(b), 0, 255);
        dst[di + 3] = 255;
      }
    }

    const off = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    if (off) {
      off.width = size;
      off.height = size;
      off.getContext('2d').putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, ox, oy, mapSide, mapSide);
    }

    // Draw subtle architectural border
    ctx.strokeStyle = isLight ? 'rgba(24,24,27,0.22)' : 'rgba(244,244,240,0.18)';
    ctx.lineWidth = Math.max(1, this._dpr);
    ctx.strokeRect(ox + 0.5, oy + 0.5, mapSide, mapSide);

    // Draw route overlay if active
    if (this._route && Array.isArray(this._route.points) && this._route.points.length >= 1) {
      const worldSize = terrain.worldSize ?? 10.0;
      const toPx = (wx, wz) => [
        ox + ((wx / worldSize) + 0.5) * mapSide,
        oy + ((wz / worldSize) + 0.5) * mapSide
      ];
      const pts = this._route.points;
      if (pts.length >= 2 && this._route.found !== false) {
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const [px, py] = toPx(pts[i].wx, pts[i].wz);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = '#141618';
        ctx.lineWidth = 4.5 * this._dpr;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();

        ctx.strokeStyle = isLight ? '#D9381E' : '#E85038';
        ctx.lineWidth = 2.6 * this._dpr;
        ctx.stroke();
      }

      const drawMarker = (pt, fill) => {
        const [px, py] = toPx(pt.wx, pt.wz);
        ctx.beginPath();
        ctx.arc(px, py, 5 * this._dpr, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 1.5 * this._dpr;
        ctx.strokeStyle = '#141618';
        ctx.stroke();
      };

      drawMarker(pts[0], '#F6F4EE');
      if (pts.length >= 2) drawMarker(pts[pts.length - 1], '#D9381E');
      if (this._hoverIndex >= 0 && this._hoverIndex < pts.length) {
        drawMarker(pts[this._hoverIndex], '#E85038');
      }
    }

    // Subtle fallback notice in corner
    ctx.fillStyle = isLight ? 'rgba(24,24,27,0.55)' : 'rgba(242,241,236,0.55)';
    ctx.font = `${Math.round(11 * this._dpr)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.fillText('2D Relief-Ansicht (WebGL2 nicht aktiv)', ox, oy - 8 * this._dpr);
    void cameraState;
  }

  captureCanvasDataUrl() {
    if (!this.canvas || typeof this.canvas.toDataURL !== 'function') {
      return '';
    }
    return this.canvas.toDataURL('image/png');
  }

  destroy() {
    if (this._isDestroyed) return;
    this._isDestroyed = true;

    if (this._isWebGL2 && this._gl) {
      const gl = this._gl;

      for (const key of Object.keys(this._vaos)) {
        if (this._vaos[key]) gl.deleteVertexArray(this._vaos[key]);
      }
      for (const key of Object.keys(this._vbos)) {
        if (this._vbos[key]) gl.deleteBuffer(this._vbos[key]);
      }
      for (const key of Object.keys(this._programs)) {
        if (this._programs[key]) gl.deleteProgram(this._programs[key]);
      }
      if (this._heightTex) {
        gl.deleteTexture(this._heightTex);
      }
    }

    this._vaos = {};
    this._vbos = {};
    this._programs = {};
    this._uniforms = {};
    this._heightTex = null;
    this._plinthCpuBuf = null;
    this._terrain = null;
    this._route = null;
    this._gl = null;
    this._ctx2d = null;
  }
}
