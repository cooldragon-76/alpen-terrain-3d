// Procedural Swiss Alpine terrain model with hydraulic erosion,
// interactive sculpting brushes, heightfield raycasting, and peak detection.

import { clamp, lerp } from './math3d.js';

const WORLD_SIZE = 10.0;
const HEIGHT_SCALE = 3.2;
const MIN_ELEV_M = 800;
const MAX_ELEV_M = 4200;
const RAD_TO_DEG = 180.0 / Math.PI;
const COS_30_DEG = Math.cos((30.0 * Math.PI) / 180.0);

export const TERRAIN_PRESETS = [
  {
    id: 'gotthard',
    name: 'Gotthard',
    subtitle: 'Zentralalpen-Pass mit Doppelkamm',
    seed: 2091,
    waterLevel: 0.20,
    snowLine: 0.60,
    ridgeWeight: 0.78,
    octaves: 7,
    erosionDrops: 25000,
    scale: 2.35,
  },
  {
    id: 'engadin',
    name: 'Engadin',
    subtitle: 'Sonniges Hochtal mit Seenkette',
    seed: 3184,
    waterLevel: 0.25,
    snowLine: 0.64,
    ridgeWeight: 0.82,
    octaves: 7,
    erosionDrops: 24000,
    scale: 2.50,
  },
  {
    id: 'berner-firn',
    name: 'Berner Firn',
    subtitle: 'Vergletscherter Hochkamm und Nordwand',
    seed: 4158,
    waterLevel: 0.16,
    snowLine: 0.50,
    ridgeWeight: 0.88,
    octaves: 8,
    erosionDrops: 26000,
    scale: 2.25,
  },
  {
    id: 'wallis',
    name: 'Wallis',
    subtitle: 'Pyramidenhorn mit steilen Graten',
    seed: 4478,
    waterLevel: 0.17,
    snowLine: 0.56,
    ridgeWeight: 0.90,
    octaves: 8,
    erosionDrops: 25000,
    scale: 2.40,
  },
];

const PEAK_NAME_POOLS = {
  gotthard: [
    'Piz Lucendro',
    'Fibbia',
    'Winterhorn',
    'Gemsstock',
    'Sattelstock',
    'Kammspitze',
    'Firngrat',
    'Weissstock',
    'Passhorn',
    'Gletscherkopf',
  ],
  engadin: [
    'Piz Berna',
    'Piz Corvatsch',
    'Piz Julier',
    'Piz Nair',
    'Piz Rosatsch',
    'Munt Arlas',
    'Grat Ost',
    'Weissgrat',
    'Sattelhorn',
    'Firnstock',
  ],
  'berner-firn': [
    'Firnstock',
    'Eisgrat',
    'Nordwandhorn',
    'Gletscherkopf',
    'Silberhorn',
    'Schreckspitze',
    'Kammspitze',
    'Weissfluh',
    'Sattelhorn',
    'Grat Nord',
  ],
  wallis: [
    'Horn Nord',
    'Mattergrat',
    'Weisshorn',
    'Zmuttgrat',
    'Sattelhorn',
    'Firnstock',
    'Kammspitze',
    'Gletscherkopf',
    'Weissgrat',
    'Schneehorn',
  ],
};

// Deterministic 32-bit PRNG (Mulberry32)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 2D seeded gradient noise with quintic interpolation
function createNoise2D(seed) {
  const rng = mulberry32(seed);
  const perm = new Uint8Array(512);
  const gradX = new Float32Array(256);
  const gradY = new Float32Array(256);

  const base = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    base[i] = i;
    const angle = rng() * Math.PI * 2.0;
    gradX[i] = Math.cos(angle);
    gradY[i] = Math.sin(angle);
  }
  for (let i = 255; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const tmp = base[i];
    base[i] = base[j];
    base[j] = tmp;
  }
  for (let i = 0; i < 512; i++) {
    perm[i] = base[i & 255];
  }

  function grad2D(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;

    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

    const X = xi & 255;
    const Y = yi & 255;

    const aa = perm[perm[X] + Y];
    const ab = perm[perm[X] + Y + 1];
    const ba = perm[perm[X + 1] + Y];
    const bb = perm[perm[X + 1] + Y + 1];

    const d00 = gradX[aa] * xf + gradY[aa] * yf;
    const d10 = gradX[ba] * (xf - 1) + gradY[ba] * yf;
    const d01 = gradX[ab] * xf + gradY[ab] * (yf - 1);
    const d11 = gradX[bb] * (xf - 1) + gradY[bb] * (yf - 1);

    const x0 = d00 + (d10 - d00) * u;
    const x1 = d01 + (d11 - d01) * u;
    return x0 + (x1 - x0) * v;
  }

  function fbm(x, y, octaves, lacunarity = 2.04, gain = 0.5) {
    let sum = 0.0;
    let freq = 1.0;
    let amp = 0.5;
    let norm = 0.0;
    for (let o = 0; o < octaves; o++) {
      sum += grad2D(x * freq, y * freq) * amp;
      norm += amp;
      freq *= lacunarity;
      amp *= gain;
    }
    return norm > 0 ? sum / norm : 0;
  }

  function ridged(x, y, octaves, lacunarity = 2.08, gain = 0.5) {
    let sum = 0.0;
    let freq = 1.0;
    let amp = 0.55;
    let weight = 1.0;
    let norm = 0.0;
    for (let o = 0; o < octaves; o++) {
      let s = 1.0 - Math.abs(grad2D(x * freq, y * freq));
      s = s * s * weight;
      weight = clamp(s * 1.95, 0.1, 1.0);
      sum += s * amp;
      norm += amp;
      freq *= lacunarity;
      amp *= gain;
    }
    return norm > 0 ? sum / norm : 0;
  }

  return { grad2D, fbm, ridged };
}

// Precompute normalized circular brush weights for hydraulic erosion (radius 2 -> 13 cells)
function buildErosionBrush(radius) {
  const dx = [];
  const dz = [];
  const w = [];
  let sum = 0;
  for (let oz = -radius; oz <= radius; oz++) {
    for (let ox = -radius; ox <= radius; ox++) {
      const dist = Math.hypot(ox, oz);
      if (dist <= radius) {
        const weight = Math.max(0, 1.0 - dist / (radius + 0.25));
        dx.push(ox);
        dz.push(oz);
        w.push(weight);
        sum += weight;
      }
    }
  }
  const invSum = sum > 0 ? 1.0 / sum : 1.0;
  for (let i = 0; i < w.length; i++) {
    w[i] *= invSum;
  }
  return {
    dx: new Int8Array(dx),
    dz: new Int8Array(dz),
    w: new Float32Array(w),
    count: w.length,
    radius,
  };
}

const EROSION_BRUSH = buildErosionBrush(2);

function gaussian2D(x, z, cx, cz, rx, rz) {
  const dx = (x - cx) / rx;
  const dz = (z - cz) / rz;
  return Math.exp(-(dx * dx + dz * dz));
}

export class TerrainModel {
  constructor(size = 192) {
    this.size = size;
    this.heights = new Float32Array(size * size);
    this.normals = new Float32Array(size * size * 3);
    this.worldSize = WORLD_SIZE;
    this.heightScale = HEIGHT_SCALE;
    this.minElevM = MIN_ELEV_M;
    this.maxElevM = MAX_ELEV_M;

    const def = TERRAIN_PRESETS[0];
    this.presetId = def.id;
    this.seed = def.seed;
    this.waterLevel = def.waterLevel;
    this.snowLine = def.snowLine;
    this.peaks = [];
    this.totalErosionDrops = 0;
    this._erosionEpoch = 0;

    // Initialize valid upward normals before first generate()
    for (let i = 0; i < size * size; i++) {
      this.normals[i * 3 + 1] = 1.0;
    }
  }

  generate(presetIdOrOpts) {
    let basePreset =
      TERRAIN_PRESETS.find((p) => p.id === this.presetId) || TERRAIN_PRESETS[0];
    let overrides = {};

    if (typeof presetIdOrOpts === 'string') {
      basePreset =
        TERRAIN_PRESETS.find((p) => p.id === presetIdOrOpts) ||
        TERRAIN_PRESETS[0];
    } else if (presetIdOrOpts && typeof presetIdOrOpts === 'object') {
      const requestedId = presetIdOrOpts.presetId || presetIdOrOpts.id;
      if (requestedId) {
        basePreset =
          TERRAIN_PRESETS.find((p) => p.id === requestedId) || basePreset;
      }
      overrides = presetIdOrOpts;
    }

    const opts = {
      id: basePreset.id,
      seed:
        overrides.seed !== undefined && Number.isFinite(Number(overrides.seed))
          ? Number(overrides.seed) | 0
          : basePreset.seed,
      waterLevel:
        overrides.waterLevel !== undefined
          ? clamp(Number(overrides.waterLevel), 0.05, 0.45)
          : basePreset.waterLevel,
      snowLine:
        overrides.snowLine !== undefined
          ? clamp(Number(overrides.snowLine), 0.25, 0.95)
          : basePreset.snowLine,
      ridgeWeight:
        overrides.ridgeWeight !== undefined
          ? clamp(Number(overrides.ridgeWeight), 0.1, 1.0)
          : basePreset.ridgeWeight,
      octaves:
        overrides.octaves !== undefined
          ? clamp(Math.round(Number(overrides.octaves)), 3, 10)
          : basePreset.octaves,
      erosionDrops:
        overrides.erosionDrops !== undefined
          ? Math.max(0, Math.round(Number(overrides.erosionDrops)))
          : basePreset.erosionDrops,
      scale:
        overrides.scale !== undefined
          ? clamp(Number(overrides.scale), 0.8, 5.0)
          : basePreset.scale,
    };

    this.presetId = opts.id;
    this.seed = opts.seed;
    this.waterLevel = opts.waterLevel;
    this.snowLine = opts.snowLine;
    this.totalErosionDrops = 0;
    this._erosionEpoch = 0;

    const N = this.size;
    const invN = 1.0 / (N - 1);
    const heights = this.heights;
    const noise = createNoise2D(opts.seed);
    const warpNoise = createNoise2D(opts.seed ^ 0x51f15e3);
    const scale = opts.scale;
    const octaves = opts.octaves;
    const ridgeWeight = opts.ridgeWeight;

    let minRaw = Infinity;
    let maxRaw = -Infinity;

    for (let gz = 0; gz < N; gz++) {
      const nz = gz * invN * 2.0 - 1.0;
      const row = gz * N;
      for (let gx = 0; gx < N; gx++) {
        const nx = gx * invN * 2.0 - 1.0;

        // Geological domain warping for curved arêtes and folded strata
        const wx = warpNoise.fbm(nx * 1.45 + 3.1, nz * 1.45 - 1.7, 3, 2.05, 0.5) * 0.24;
        const wz = warpNoise.fbm(nx * 1.45 - 4.7, nz * 1.45 + 2.9, 3, 2.05, 0.5) * 0.24;

        const u = (nx + wx) * scale;
        const v = (nz + wz) * scale;

        const ridgedVal = noise.ridged(u, v, octaves, 2.08, 0.5);
        const fbmVal = 0.5 + 0.5 * noise.fbm(u * 0.85, v * 0.85, Math.max(4, octaves - 2), 2.03, 0.5);
        const detail = lerp(fbmVal, ridgedVal, ridgeWeight);
        const secondaryRidge = noise.ridged(u * 1.85 + 7.3, v * 1.85 - 5.1, 5, 2.1, 0.48);

        let h = 0.0;

        if (opts.id === 'wallis') {
          // Iconic Matterhorn-inspired pyramidal horn with 4 curved arêtes & glacial valley
          const hx = nx + 0.04;
          const hz = nz + 0.05;
          const r = Math.hypot(hx, hz);
          const theta = Math.atan2(hz, hx);
          const areteAngle = 4.0 * (theta + 0.42 + 0.20 * r + 0.20 * wx);
          const areteShape = Math.pow(0.5 + 0.5 * Math.cos(areteAngle), 1.5);

          const hornBase = Math.exp(-r * 2.05) * (0.64 + 0.36 * areteShape);
          const hornSpire = Math.exp(-r * 4.5) * (0.48 + 0.52 * areteShape);

          // Flanking Pennine buttresses & secondary horns around perimeter
          const flankNW = 0.48 * gaussian2D(nx, nz, -0.75, -0.68, 0.42, 0.42);
          const flankNE = 0.45 * gaussian2D(nx, nz, 0.78, -0.64, 0.42, 0.44);
          const flankSW = 0.42 * gaussian2D(nx, nz, -0.72, 0.72, 0.44, 0.38);

          // Sweeping glacial valley & SE alpine tarn (Riffelsee)
          const valleyArc = gaussian2D(nx, nz, 0.45, 0.48, 0.40, 0.36);
          const tarnBasin = gaussian2D(nx, nz, 0.50, 0.52, 0.26, 0.22);

          const macro =
            0.19 +
            0.72 * hornBase +
            0.40 * hornSpire +
            flankNW +
            flankNE +
            flankSW -
            0.26 * valleyArc -
            0.30 * tarnBasin;

          const reliefAmp = clamp(0.16 + 0.32 * (1.0 - valleyArc * 0.78), 0.09, 0.40);
          h = macro + (detail - 0.36) * reliefAmp + (secondaryRidge - 0.35) * 0.09;
        } else if (opts.id === 'engadin') {
          // Broad sunlit SW-NE glacial upper valley with chain of lakes + sharp Bernina ridges
          const uRot = 0.78 * nx + 0.62 * nz;
          const vRot = -0.62 * nx + 0.78 * nz;
          const vMeander = vRot - 0.08 * Math.sin(uRot * 2.5 + 0.2) - 0.04 * wx;
          const absV = Math.abs(vMeander);

          // Wide U-shaped trough floor with sunlit shore meadows and 3 distinct elongated lake basins
          const troughMask = Math.exp(-Math.pow(absV / 0.26, 2.2));
          const lakeCore = Math.exp(-Math.pow(absV / 0.135, 2.6));
          const lakeBasins = Math.pow(0.5 + 0.5 * Math.cos(uRot * 5.2 + 0.35), 1.35);

          // Steep flanking mountain walls (SE Bernina side taller than NW Albula side)
          const seWall = clamp((vMeander - 0.17) / 0.76, 0.0, 1.35);
          const nwWall = clamp((-vMeander - 0.17) / 0.78, 0.0, 1.25);
          const wallLift =
            0.52 * Math.pow(seWall, 1.22) +
            0.45 * Math.pow(nwWall, 1.25) +
            0.22 * gaussian2D(nx, nz, -0.46, 0.58, 0.38, 0.34) +
            0.20 * gaussian2D(nx, nz, 0.52, -0.52, 0.40, 0.35);

          const valleyFloor = 0.35 - 0.21 * lakeCore * lakeBasins;
          const macro = lerp(0.32 + wallLift, valleyFloor, troughMask);
          const reliefAmp = lerp(0.36, 0.038, troughMask);
          h = macro + (detail - 0.34) * reliefAmp + (secondaryRidge - 0.32) * (0.085 * (1.0 - troughMask));
        } else if (opts.id === 'berner-firn') {
          // Towering WSW-ENE glaciated crest with steep North Face and high southern firn bowls
          const zSpine = 0.05 + 0.10 * Math.sin(nx * 2.4 - 0.25) + 0.05 * wz;
          const dSpine = nz - zSpine;

          // Asymmetric mountain spine: sheer north drop, broader high firn bench south
          const northDrop = dSpine < 0 ? Math.exp(-Math.pow(dSpine / 0.32, 2.0)) : 0.0;
          const southSlope = dSpine >= 0 ? Math.exp(-Math.pow(dSpine / 0.56, 1.85)) : 0.0;
          const spineProfile = dSpine < 0 ? northDrop : southSlope;

          // Three dramatic 4'000m summit culminations along the crest
          const summitW = 0.24 * gaussian2D(nx, nz, -0.50, zSpine - 0.02, 0.26, 0.26);
          const summitC = 0.30 * gaussian2D(nx, nz, 0.02, zSpine + 0.01, 0.27, 0.25);
          const summitE = 0.25 * gaussian2D(nx, nz, 0.52, zSpine - 0.01, 0.28, 0.26);

          // Deep northern glacial trough with tarn + carved southern cirque bowls
          const northValley = gaussian2D(nx, nz, -0.08, -0.68, 0.72, 0.26);
          const northTarn = gaussian2D(nx, nz, 0.22, -0.72, 0.22, 0.15);
          const cirqueW = 0.14 * gaussian2D(nx, nz, -0.28, 0.44, 0.24, 0.22);
          const cirqueE = 0.13 * gaussian2D(nx, nz, 0.34, 0.48, 0.26, 0.22);

          const macro =
            0.18 +
            0.54 * spineProfile +
            summitW +
            summitC +
            summitE -
            0.22 * northValley -
            0.16 * northTarn -
            cirqueW -
            cirqueE;

          const reliefAmp = lerp(0.40, 0.14, northValley * 0.8);
          h = macro + (detail - 0.35) * reliefAmp + (secondaryRidge - 0.35) * 0.11;
        } else {
          // 'gotthard': Twin N-S alpine valleys meeting at central pass + flanking granite massifs
          const vAxis = 0.13 * Math.sin(nz * 2.25 + 0.3) + 0.05 * wx;
          const dxV = Math.abs(nx - vAxis);
          const valleyMask = Math.exp(-(dxV * dxV) / 0.078);

          // Pass saddle high in center (nz ~ 0), dipping to glacial basins North & South
          const passProfile = 0.32 - 0.19 * (1.0 - Math.exp(-(nz * nz) * 3.2));

          // Secondary East-West pass notch joining near the center
          const zCross = -0.06 + 0.14 * nx + 0.04 * wz;
          const crossValley = 0.13 * Math.exp(-Math.pow((nz - zCross) / 0.20, 2.0)) * (1.0 - valleyMask * 0.5);

          // Four granite massifs framing the Gotthard pass
          const massNW = 0.54 * gaussian2D(nx, nz, -0.58, -0.34, 0.44, 0.45);
          const massNE = 0.56 * gaussian2D(nx, nz, 0.56, -0.44, 0.45, 0.44);
          const massSW = 0.50 * gaussian2D(nx, nz, -0.54, 0.48, 0.44, 0.44);
          const massSE = 0.58 * gaussian2D(nx, nz, 0.58, 0.36, 0.44, 0.45);

          // Two high mountain lake basins near north and south valley floors
          const lakeN = 0.14 * gaussian2D(nx, nz, vAxis - 0.02, -0.68, 0.21, 0.18);
          const lakeS = 0.15 * gaussian2D(nx, nz, vAxis + 0.04, 0.68, 0.22, 0.19);

          const ridgeMass = 0.21 + massNW + massNE + massSW + massSE - crossValley;
          const macro = lerp(ridgeMass, passProfile, valleyMask * 0.88) - lakeN - lakeS;
          const reliefAmp = lerp(0.35, 0.075, valleyMask);
          h = macro + (detail - 0.34) * reliefAmp + (secondaryRidge - 0.35) * (0.095 * (1.0 - valleyMask * 0.65));
        }

        heights[row + gx] = h;
        if (h < minRaw) minRaw = h;
        if (h > maxRaw) maxRaw = h;
      }
    }

    // Calibrate cleanly into authentic alpine normalized elevation range [targetMin..targetMax]
    const targetMin = opts.id === 'engadin' ? 0.08 : 0.05;
    const targetMax =
      opts.id === 'wallis'
        ? 0.985
        : opts.id === 'berner-firn'
          ? 0.97
          : opts.id === 'engadin'
            ? 0.92
            : 0.93;
    const spanRaw = Math.max(1e-5, maxRaw - minRaw);
    const invSpan = (targetMax - targetMin) / spanRaw;

    for (let i = 0; i < heights.length; i++) {
      heights[i] = clamp(targetMin + (heights[i] - minRaw) * invSpan, 0.02, 0.985);
    }

    if (opts.erosionDrops > 0) {
      this.runHydraulicErosion(opts.erosionDrops);
    } else {
      this.recomputeNormals();
    }

    this.peaks = this.detectPeaks(8);
    return this;
  }

  runHydraulicErosion(droplets = 25000) {
    const N = this.size;
    const heights = this.heights;
    const drops = Math.max(0, Math.round(droplets));
    if (drops === 0) {
      this.recomputeNormals();
      return;
    }

    this._erosionEpoch += 1;
    const rng = mulberry32((this.seed ^ Math.imul(this._erosionEpoch, 0x9e3779b9)) >>> 0);

    const inertia = 0.08;
    const sedimentCapacityFactor = 3.6;
    const minSedimentCapacity = 0.00045;
    const erodeSpeed = 0.25;
    const depositSpeed = 0.28;
    const evaporateSpeed = 0.016;
    const gravity = 24.0;
    const maxLifetime = 40;

    const brushDx = EROSION_BRUSH.dx;
    const brushDz = EROSION_BRUSH.dz;
    const brushW = EROSION_BRUSH.w;
    const brushCount = EROSION_BRUSH.count;
    const margin = EROSION_BRUSH.radius;
    const maxCoord = N - 1 - margin;
    const waterLevel = this.waterLevel;

    for (let d = 0; d < drops; d++) {
      let posX = margin + rng() * (maxCoord - margin - 0.001);
      let posZ = margin + rng() * (maxCoord - margin - 0.001);
      let dirX = 0.0;
      let dirZ = 0.0;
      let speed = 1.0;
      let water = 1.0;
      let sediment = 0.0;

      for (let step = 0; step < maxLifetime; step++) {
        const cellX = posX | 0;
        const cellZ = posZ | 0;
        if (cellX < margin || cellX >= maxCoord || cellZ < margin || cellZ >= maxCoord) {
          break;
        }

        const u = posX - cellX;
        const v = posZ - cellZ;
        const idx = cellZ * N + cellX;

        const h00 = heights[idx];
        const h10 = heights[idx + 1];
        const h01 = heights[idx + N];
        const h11 = heights[idx + N + 1];

        const gradX = (h10 - h00) * (1.0 - v) + (h11 - h01) * v;
        const gradZ = (h01 - h00) * (1.0 - u) + (h11 - h10) * u;
        const height =
          h00 * (1.0 - u) * (1.0 - v) +
          h10 * u * (1.0 - v) +
          h01 * (1.0 - u) * v +
          h11 * u * v;

        dirX = dirX * inertia - gradX * (1.0 - inertia);
        dirZ = dirZ * inertia - gradZ * (1.0 - inertia);
        const len = Math.hypot(dirX, dirZ);
        if (len > 1e-7) {
          dirX /= len;
          dirZ /= len;
        } else {
          const angle = rng() * Math.PI * 2.0;
          dirX = Math.cos(angle);
          dirZ = Math.sin(angle);
        }

        const newX = posX + dirX;
        const newZ = posZ + dirZ;
        if (newX < margin || newX >= maxCoord || newZ < margin || newZ >= maxCoord) {
          break;
        }

        const nCellX = newX | 0;
        const nCellZ = newZ | 0;
        const nu = newX - nCellX;
        const nv = newZ - nCellZ;
        const nIdx = nCellZ * N + nCellX;
        const newHeight =
          heights[nIdx] * (1.0 - nu) * (1.0 - nv) +
          heights[nIdx + 1] * nu * (1.0 - nv) +
          heights[nIdx + N] * (1.0 - nu) * nv +
          heights[nIdx + N + 1] * nu * nv;

        const deltaHeight = newHeight - height;

        // Entering an alpine lake deposits alluvial fan sediment and stops droplet
        if (newHeight <= waterLevel && sediment > 0.0) {
          const dep = sediment * 0.65;
          heights[idx] = Math.min(0.99, heights[idx] + dep * (1.0 - u) * (1.0 - v));
          heights[idx + 1] = Math.min(0.99, heights[idx + 1] + dep * u * (1.0 - v));
          heights[idx + N] = Math.min(0.99, heights[idx + N] + dep * (1.0 - u) * v);
          heights[idx + N + 1] = Math.min(0.99, heights[idx + N + 1] + dep * u * v);
          break;
        }

        const capacity = Math.max(
          -deltaHeight * speed * water * sedimentCapacityFactor,
          minSedimentCapacity
        );

        if (sediment > capacity || deltaHeight > 0.0) {
          const amountToDeposit =
            deltaHeight > 0.0
              ? Math.min(deltaHeight, sediment)
              : (sediment - capacity) * depositSpeed;
          sediment -= amountToDeposit;

          heights[idx] = Math.min(0.99, heights[idx] + amountToDeposit * (1.0 - u) * (1.0 - v));
          heights[idx + 1] = Math.min(0.99, heights[idx + 1] + amountToDeposit * u * (1.0 - v));
          heights[idx + N] = Math.min(0.99, heights[idx + N] + amountToDeposit * (1.0 - u) * v);
          heights[idx + N + 1] = Math.min(0.99, heights[idx + N + 1] + amountToDeposit * u * v);
        } else {
          const amountToErode = Math.min(
            (capacity - sediment) * erodeSpeed,
            -deltaHeight * 0.92
          );
          if (amountToErode > 0.0) {
            let actuallyEroded = 0.0;
            for (let b = 0; b < brushCount; b++) {
              const bx = cellX + brushDx[b];
              const bz = cellZ + brushDz[b];
              const bIdx = bz * N + bx;
              const delta = amountToErode * brushW[b];
              const prevH = heights[bIdx];
              const nextH = prevH - delta;
              if (nextH >= 0.015) {
                heights[bIdx] = nextH;
                actuallyEroded += delta;
              } else {
                const avail = Math.max(0.0, prevH - 0.015);
                heights[bIdx] = 0.015;
                actuallyEroded += avail;
              }
            }
            sediment += actuallyEroded;
          }
        }

        posX = newX;
        posZ = newZ;
        const speedSq = speed * speed + Math.max(-deltaHeight, 0.0) * gravity;
        speed = Math.min(4.0, Math.sqrt(Math.max(0.02, speedSq)));
        water *= 1.0 - evaporateSpeed;
        if (water < 0.01) break;
      }
    }

    this.totalErosionDrops += drops;
    this.recomputeNormals();
  }

  applyBrush(worldX, worldZ, opts = {}) {
    const mode = opts.mode || 'raise';
    const radius = clamp(Number(opts.radius ?? 0.9), 0.15, 3.5);
    const strength = clamp(Number(opts.strength ?? 0.35), 0.02, 1.5);

    const N = this.size;
    const half = this.worldSize * 0.5;
    const cellWorld = this.worldSize / (N - 1);

    const centerGx = ((worldX + half) / this.worldSize) * (N - 1);
    const centerGz = ((worldZ + half) / this.worldSize) * (N - 1);
    const radiusCells = radius / cellWorld;

    const minGx = Math.max(0, Math.floor(centerGx - radiusCells));
    const maxGx = Math.min(N - 1, Math.ceil(centerGx + radiusCells));
    const minGz = Math.max(0, Math.floor(centerGz - radiusCells));
    const maxGz = Math.min(N - 1, Math.ceil(centerGz + radiusCells));

    if (minGx > maxGx || minGz > maxGz) {
      return false;
    }

    const heights = this.heights;
    let modified = false;

    if (mode === 'smooth') {
      const boxW = maxGx - minGx + 1;
      const boxH = maxGz - minGz + 1;
      const snapshot = new Float32Array(boxW * boxH);

      for (let gz = minGz; gz <= maxGz; gz++) {
        for (let gx = minGx; gx <= maxGx; gx++) {
          const wx = (gx / (N - 1)) * this.worldSize - half;
          const wz = (gz / (N - 1)) * this.worldSize - half;
          const dist = Math.hypot(wx - worldX, wz - worldZ);
          const sIdx = (gz - minGz) * boxW + (gx - minGx);
          if (dist >= radius) {
            snapshot[sIdx] = heights[gz * N + gx];
            continue;
          }

          let acc = 0.0;
          let wSum = 0.0;
          for (let oz = -1; oz <= 1; oz++) {
            const nz = clamp(gz + oz, 0, N - 1);
            for (let ox = -1; ox <= 1; ox++) {
              const nx = clamp(gx + ox, 0, N - 1);
              const k = ox === 0 && oz === 0 ? 4.0 : ox === 0 || oz === 0 ? 2.0 : 1.0;
              acc += heights[nz * N + nx] * k;
              wSum += k;
            }
          }
          const avg = acc / wSum;
          const t = dist / radius;
          const falloff = 0.5 * (1.0 + Math.cos(Math.PI * t));
          const blend = clamp(falloff * strength * 0.55, 0.0, 0.85);
          snapshot[sIdx] = lerp(heights[gz * N + gx], avg, blend);
          modified = true;
        }
      }

      if (modified) {
        for (let gz = minGz; gz <= maxGz; gz++) {
          for (let gx = minGx; gx <= maxGx; gx++) {
            heights[gz * N + gx] = snapshot[(gz - minGz) * boxW + (gx - minGx)];
          }
        }
      }
    } else {
      const deltaScale = 0.02 * strength;
      for (let gz = minGz; gz <= maxGz; gz++) {
        const wz = (gz / (N - 1)) * this.worldSize - half;
        const dz = wz - worldZ;
        const row = gz * N;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const wx = (gx / (N - 1)) * this.worldSize - half;
          const dist = Math.hypot(wx - worldX, dz);
          if (dist >= radius) continue;

          const t = dist / radius;
          const idx = row + gx;
          const prev = heights[idx];

          if (mode === 'raise') {
            const falloff = 0.5 * (1.0 + Math.cos(Math.PI * t));
            heights[idx] = clamp(prev + falloff * deltaScale, 0.015, 0.99);
          } else if (mode === 'carve') {
            const falloff = 0.5 * (1.0 + Math.cos(Math.PI * t));
            heights[idx] = clamp(prev - falloff * deltaScale, 0.015, 0.99);
          } else if (mode === 'glaciate') {
            // Carves a U-shaped glacial cirque bowl with subtle outer moraine rim
            let delta = 0.0;
            if (t < 0.78) {
              const u = t / 0.78;
              const uBowl = 1.0 - u * u * u * u;
              delta = -uBowl * deltaScale * 1.05;
            } else {
              const rimT = (t - 0.78) / 0.22;
              const moraine = Math.sin(rimT * Math.PI);
              delta = moraine * deltaScale * 0.22;
            }
            heights[idx] = clamp(prev + delta, 0.015, 0.99);
          } else {
            const falloff = 0.5 * (1.0 + Math.cos(Math.PI * t));
            heights[idx] = clamp(prev + falloff * deltaScale, 0.015, 0.99);
          }
          modified = true;
        }
      }
    }

    if (modified) {
      this._recomputeNormalsRegion(
        Math.max(0, minGx - 2),
        Math.min(N - 1, maxGx + 2),
        Math.max(0, minGz - 2),
        Math.min(N - 1, maxGz + 2)
      );
    }

    return modified;
  }

  recomputeNormals() {
    this._recomputeNormalsRegion(0, this.size - 1, 0, this.size - 1);
  }

  _recomputeNormalsRegion(minGx, maxGx, minGz, maxGz) {
    const N = this.size;
    const heights = this.heights;
    const normals = this.normals;
    const cellWorld = this.worldSize / (N - 1);
    const scaleY = this.heightScale;

    for (let gz = minGz; gz <= maxGz; gz++) {
      const z0 = gz > 0 ? gz - 1 : 0;
      const z1 = gz < N - 1 ? gz + 1 : N - 1;
      const invDz = scaleY / ((z1 - z0) * cellWorld);
      const row = gz * N;
      const row0 = z0 * N;
      const row1 = z1 * N;

      for (let gx = minGx; gx <= maxGx; gx++) {
        const x0 = gx > 0 ? gx - 1 : 0;
        const x1 = gx < N - 1 ? gx + 1 : N - 1;
        const invDx = scaleY / ((x1 - x0) * cellWorld);

        const dhx = (heights[row + x1] - heights[row + x0]) * invDx;
        const dhz = (heights[row1 + gx] - heights[row0 + gx]) * invDz;

        const invLen = 1.0 / Math.hypot(dhx, 1.0, dhz);
        const o = (row + gx) * 3;
        normals[o] = -dhx * invLen;
        normals[o + 1] = invLen;
        normals[o + 2] = -dhz * invLen;
      }
    }
  }

  _sampleHeightAtGrid(gx, gz) {
    const N = this.size;
    const cx = clamp(gx, 0, N - 1);
    const cz = clamp(gz, 0, N - 1);
    const x0 = Math.min(N - 2, cx | 0);
    const z0 = Math.min(N - 2, cz | 0);
    const fx = cx - x0;
    const fz = cz - z0;
    const idx = z0 * N + x0;
    const h = this.heights;

    const h0 = h[idx] + (h[idx + 1] - h[idx]) * fx;
    const h1 = h[idx + N] + (h[idx + N + 1] - h[idx + N]) * fx;
    return h0 + (h1 - h0) * fz;
  }

  sampleHeightAtWorld(wx, wz) {
    const half = this.worldSize * 0.5;
    const gx = ((wx + half) / this.worldSize) * (this.size - 1);
    const gz = ((wz + half) / this.worldSize) * (this.size - 1);
    return this._sampleHeightAtGrid(gx, gz);
  }

  sampleElevationM(wx, wz) {
    const h = this.sampleHeightAtWorld(wx, wz);
    return this.minElevM + h * (this.maxElevM - this.minElevM);
  }

  sampleSlopeDeg(wx, wz) {
    const N = this.size;
    const half = this.worldSize * 0.5;
    const gx = clamp(((wx + half) / this.worldSize) * (N - 1), 0, N - 1);
    const gz = clamp(((wz + half) / this.worldSize) * (N - 1), 0, N - 1);

    const x0 = Math.min(N - 2, gx | 0);
    const z0 = Math.min(N - 2, gz | 0);
    const fx = gx - x0;
    const fz = gz - z0;

    const i00 = (z0 * N + x0) * 3;
    const i10 = (z0 * N + x0 + 1) * 3;
    const i01 = ((z0 + 1) * N + x0) * 3;
    const i11 = ((z0 + 1) * N + x0 + 1) * 3;

    const n = this.normals;
    const nx = lerp(lerp(n[i00], n[i10], fx), lerp(n[i01], n[i11], fx), fz);
    const ny = lerp(lerp(n[i00 + 1], n[i10 + 1], fx), lerp(n[i01 + 1], n[i11 + 1], fx), fz);
    const nz = lerp(lerp(n[i00 + 2], n[i10 + 2], fx), lerp(n[i01 + 2], n[i11 + 2], fx), fz);
    const len = Math.hypot(nx, ny, nz);
    const cosAngle = len > 1e-6 ? clamp(ny / len, 0.0, 1.0) : 1.0;
    return Math.acos(cosAngle) * RAD_TO_DEG;
  }

  gridToWorld(gx, gz) {
    const half = this.worldSize * 0.5;
    const invN = 1.0 / (this.size - 1);
    const wx = gx * invN * this.worldSize - half;
    const wz = gz * invN * this.worldSize - half;
    const wy = this._sampleHeightAtGrid(gx, gz) * this.heightScale;
    return [wx, wy, wz];
  }

  worldToGrid(wx, wz) {
    const half = this.worldSize * 0.5;
    const gx = clamp(((wx + half) / this.worldSize) * (this.size - 1), 0, this.size - 1);
    const gz = clamp(((wz + half) / this.worldSize) * (this.size - 1), 0, this.size - 1);
    return { gx, gz };
  }

  raycast(rayOrigin, rayDir) {
    const half = this.worldSize * 0.5;
    const minY = -0.05;
    const maxY = this.heightScale + 0.05;

    // Slab ray-AABB intersection against terrain volume
    let tMin = -Infinity;
    let tMax = Infinity;

    const boundsMin = [-half, minY, -half];
    const boundsMax = [half, maxY, half];

    for (let axis = 0; axis < 3; axis++) {
      const o = rayOrigin[axis];
      const d = rayDir[axis];
      if (Math.abs(d) < 1e-9) {
        if (o < boundsMin[axis] || o > boundsMax[axis]) {
          return null;
        }
      } else {
        const invD = 1.0 / d;
        let t1 = (boundsMin[axis] - o) * invD;
        let t2 = (boundsMax[axis] - o) * invD;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return null;
      }
    }

    if (tMax < 0.0) return null;

    const tStart = Math.max(0.0, tMin);
    const tEnd = tMax;
    const stepSize = 0.032;

    let prevT = tStart;
    let prevX = rayOrigin[0] + rayDir[0] * prevT;
    let prevY = rayOrigin[1] + rayDir[1] * prevT;
    let prevZ = rayOrigin[2] + rayDir[2] * prevT;
    let prevTerrY = this.sampleHeightAtWorld(prevX, prevZ) * this.heightScale;

    if (prevY <= prevTerrY) {
      const hx = clamp(prevX, -half, half);
      const hz = clamp(prevZ, -half, half);
      const hy = this.sampleHeightAtWorld(hx, hz) * this.heightScale;
      const { gx, gz } = this.worldToGrid(hx, hz);
      return {
        x: hx,
        y: hy,
        z: hz,
        gx,
        gz,
        elevM: this.sampleElevationM(hx, hz),
        slopeDeg: this.sampleSlopeDeg(hx, hz),
      };
    }

    let hitLo = -1.0;
    let hitHi = -1.0;

    for (let t = tStart + stepSize; t <= tEnd + stepSize * 0.5; t += stepSize) {
      const ct = Math.min(t, tEnd);
      const cx = rayOrigin[0] + rayDir[0] * ct;
      const cy = rayOrigin[1] + rayDir[1] * ct;
      const cz = rayOrigin[2] + rayDir[2] * ct;
      const terrY = this.sampleHeightAtWorld(cx, cz) * this.heightScale;

      if (cy <= terrY) {
        hitLo = prevT;
        hitHi = ct;
        break;
      }
      prevT = ct;
      if (ct >= tEnd) break;
    }

    if (hitLo < 0.0) return null;

    // 10 iterations of binary refinement -> ~3 cm world precision
    for (let iter = 0; iter < 10; iter++) {
      const mid = 0.5 * (hitLo + hitHi);
      const mx = rayOrigin[0] + rayDir[0] * mid;
      const my = rayOrigin[1] + rayDir[1] * mid;
      const mz = rayOrigin[2] + rayDir[2] * mid;
      const terrY = this.sampleHeightAtWorld(mx, mz) * this.heightScale;
      if (my <= terrY) {
        hitHi = mid;
      } else {
        hitLo = mid;
      }
    }

    const tHit = 0.5 * (hitLo + hitHi);
    const hx = clamp(rayOrigin[0] + rayDir[0] * tHit, -half, half);
    const hz = clamp(rayOrigin[2] + rayDir[2] * tHit, -half, half);
    const hy = this.sampleHeightAtWorld(hx, hz) * this.heightScale;
    const { gx, gz } = this.worldToGrid(hx, hz);

    return {
      x: hx,
      y: hy,
      z: hz,
      gx,
      gz,
      elevM: this.sampleElevationM(hx, hz),
      slopeDeg: this.sampleSlopeDeg(hx, hz),
    };
  }

  detectPeaks(maxPeaks = 8) {
    const N = this.size;
    const heights = this.heights;
    const elevSpan = this.maxElevM - this.minElevM;
    const margin = 9;
    const minPeakH = Math.max(this.waterLevel + 0.14, 0.36);

    const candidates = [];

    for (let gz = margin; gz < N - margin; gz++) {
      const row = gz * N;
      for (let gx = margin; gx < N - margin; gx++) {
        const h = heights[row + gx];
        if (h < minPeakH) continue;

        // Check strict local maximum within 5x5 neighborhood
        let isMax = true;
        for (let oz = -2; oz <= 2 && isMax; oz++) {
          const rIdx = (gz + oz) * N;
          for (let ox = -2; ox <= 2; ox++) {
            if (ox === 0 && oz === 0) continue;
            if (heights[rIdx + gx + ox] >= h) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) {
          candidates.push({ gx, gz, h });
        }
      }
    }

    candidates.sort((a, b) => b.h - a.h);

    // Greedily select well-spaced peaks (relax spacing slightly if sparse)
    const selectWithSpacing = (minDist) => {
      const picked = [];
      const minDistSq = minDist * minDist;
      for (let i = 0; i < candidates.length && picked.length < maxPeaks; i++) {
        const c = candidates[i];
        let farEnough = true;
        for (let j = 0; j < picked.length; j++) {
          const dx = c.gx - picked[j].gx;
          const dz = c.gz - picked[j].gz;
          if (dx * dx + dz * dz < minDistSq) {
            farEnough = false;
            break;
          }
        }
        if (farEnough) picked.push(c);
      }
      return picked;
    };

    let selected = selectWithSpacing(24);
    if (selected.length < Math.min(4, maxPeaks)) {
      selected = selectWithSpacing(16);
    }

    // Compute approximate topographic prominence for each peak
    let globalMinH = 1.0;
    for (let i = 0; i < heights.length; i++) {
      if (heights[i] < globalMinH) globalMinH = heights[i];
    }

    const pool = PEAK_NAME_POOLS[this.presetId] || PEAK_NAME_POOLS.gotthard;
    const peaks = [];

    for (let i = 0; i < selected.length; i++) {
      const p = selected[i];
      let prominenceM = 0;

      if (i === 0) {
        prominenceM = Math.round((p.h - Math.max(globalMinH, this.waterLevel)) * elevSpan);
      } else {
        // Estimate key col via 16 radial profiles outward from the peak
        let highestCol = globalMinH;
        const maxSteps = 44;
        for (let ray = 0; ray < 16; ray++) {
          const angle = (ray / 16) * Math.PI * 2.0;
          const stepX = Math.cos(angle) * 1.5;
          const stepZ = Math.sin(angle) * 1.5;
          let rayMin = p.h;
          let foundHigher = false;
          for (let s = 2; s <= maxSteps; s++) {
            const rx = Math.round(p.gx + stepX * s);
            const rz = Math.round(p.gz + stepZ * s);
            if (rx < 0 || rx >= N || rz < 0 || rz >= N) break;
            const rh = heights[rz * N + rx];
            if (rh < rayMin) rayMin = rh;
            if (rh > p.h + 0.005) {
              foundHigher = true;
              break;
            }
          }
          if (foundHigher && rayMin > highestCol) {
            highestCol = rayMin;
          }
        }
        const dropH = Math.max(0.015, p.h - highestCol);
        prominenceM = Math.round(dropH * elevSpan);
      }

      const [wx, wy, wz] = this.gridToWorld(p.gx, p.gz);
      const elevM = Math.round(this.minElevM + p.h * elevSpan);
      const name =
        i < pool.length ? pool[i] : `Gipfel ${i + 1}`;

      peaks.push({
        id: `peak-${i}`,
        name,
        gx: p.gx,
        gz: p.gz,
        wx,
        wy,
        wz,
        elevM,
        prominenceM: Math.max(45, prominenceM),
      });
    }

    this.peaks = peaks;
    return peaks;
  }

  getStats() {
    const N = this.size;
    const total = N * N;
    const heights = this.heights;
    const normals = this.normals;
    const waterLevel = this.waterLevel;
    const span = this.maxElevM - this.minElevM;

    let minH = Infinity;
    let maxH = -Infinity;
    let sumH = 0.0;
    let lakeCount = 0;
    let steepCount = 0;

    for (let i = 0; i < total; i++) {
      const h = heights[i];
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      sumH += h;
      if (h <= waterLevel) {
        lakeCount += 1;
      } else if (normals[i * 3 + 1] < COS_30_DEG) {
        steepCount += 1;
      }
    }

    return {
      minM: Math.round(this.minElevM + minH * span),
      maxM: Math.round(this.minElevM + maxH * span),
      meanM: Math.round(this.minElevM + (sumH / total) * span),
      lakeCoveragePct: Number(((lakeCount / total) * 100.0).toFixed(1)),
      steepAreaPct: Number(((steepCount / total) * 100.0).toFixed(1)),
      vertices: total,
      triangles: (N - 1) * (N - 1) * 2,
    };
  }
}
