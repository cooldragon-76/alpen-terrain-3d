// 8-connected binary-heap A* alpine route planner with realistic
// slope/cliff/water costs and authentic Schweizer Wanderwege / SAC metrics.

import { clamp } from './math3d.js';

const RAD_TO_DEG = 180.0 / Math.PI;

// 8-connected neighbor offsets and step multipliers
const DIR_DX = new Int8Array([-1, 0, 1, -1, 1, -1, 0, 1]);
const DIR_DZ = new Int8Array([-1, -1, -1, 0, 0, 1, 1, 1]);
const DIR_DIST = new Float32Array([
  Math.SQRT2,
  1.0,
  Math.SQRT2,
  1.0,
  1.0,
  Math.SQRT2,
  1.0,
  Math.SQRT2,
]);

// Reusable A* working buffers to avoid GC churn on repeated route queries
let cachedSize = 0;
let bufG = null;
let bufParent = null;
let bufClosed = null;
let bufHeapNodes = null;
let bufHeapF = null;
let bufHeapPos = null;

function ensureBuffers(total) {
  if (cachedSize === total) return;
  cachedSize = total;
  bufG = new Float32Array(total);
  bufParent = new Int32Array(total);
  bufClosed = new Uint8Array(total);
  bufHeapNodes = new Int32Array(total);
  bufHeapF = new Float32Array(total);
  bufHeapPos = new Int32Array(total);
}

function parseGridCoord(pt, maxIdx) {
  let gx = 0;
  let gz = 0;
  if (Array.isArray(pt)) {
    gx = Number(pt[0]);
    gz = Number(pt[1]);
  } else if (pt && typeof pt === 'object') {
    gx = Number(pt.gx ?? pt.x ?? 0);
    gz = Number(pt.gz ?? pt.z ?? 0);
  }
  return {
    gx: clamp(Math.round(Number.isFinite(gx) ? gx : 0), 0, maxIdx),
    gz: clamp(Math.round(Number.isFinite(gz) ? gz : 0), 0, maxIdx),
  };
}

function emptyRoute() {
  return {
    found: false,
    points: [],
    distanceKm: 0,
    ascentM: 0,
    descentM: 0,
    maxElevM: 0,
    minElevM: 0,
    maxSlopeDeg: 0,
    sacTimeMin: 0,
    difficulty: 'T1 Wandern',
  };
}

// Smooths the discrete grid path into natural alpine switchbacks without cutting into lakes
function smoothGridPath(rawPath, terrain) {
  if (rawPath.length <= 2) return rawPath;

  let pts = rawPath.map((p) => ({ gx: p.gx, gz: p.gz }));
  const waterLevel = terrain.waterLevel;
  const maxIdx = terrain.size - 1;

  for (let pass = 0; pass < 2; pass++) {
    const next = new Array(pts.length);
    next[0] = pts[0];
    next[pts.length - 1] = pts[pts.length - 1];

    for (let i = 1; i < pts.length - 1; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const succ = pts[i + 1];

      const sgx = clamp(0.25 * prev.gx + 0.5 * curr.gx + 0.25 * succ.gx, 0, maxIdx);
      const sgz = clamp(0.25 * prev.gz + 0.5 * curr.gz + 0.25 * succ.gz, 0, maxIdx);

      const [cwx, , cwz] = terrain.gridToWorld(curr.gx, curr.gz);
      const [swx, , swz] = terrain.gridToWorld(sgx, sgz);
      const currH = terrain.sampleHeightAtWorld(cwx, cwz);
      const smoothH = terrain.sampleHeightAtWorld(swx, swz);

      // Avoid smoothing a dry trail point into a lake
      if (currH > waterLevel && smoothH <= waterLevel) {
        next[i] = curr;
      } else {
        next[i] = { gx: sgx, gz: sgz };
      }
    }
    pts = next;
  }

  return pts;
}

// Resamples the smoothed polyline to clean uniform arc-length intervals
function resampleGridPath(pts, maxSamples = 160) {
  if (pts.length <= 2) return pts;

  const cum = new Float64Array(pts.length);
  cum[0] = 0;
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i].gx - pts[i - 1].gx, pts[i].gz - pts[i - 1].gz);
  }
  const totalLen = cum[pts.length - 1];
  if (totalLen < 1e-6) return [pts[0], pts[pts.length - 1]];

  const desiredCount = clamp(Math.round(totalLen * 1.15) + 1, 16, maxSamples);
  const out = new Array(desiredCount);
  let seg = 0;

  for (let k = 0; k < desiredCount; k++) {
    const target = (k / (desiredCount - 1)) * totalLen;
    while (seg < pts.length - 2 && cum[seg + 1] < target) {
      seg++;
    }
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? clamp((target - cum[seg]) / segLen, 0.0, 1.0) : 0.0;
    out[k] = {
      gx: pts[seg].gx + (pts[seg + 1].gx - pts[seg].gx) * t,
      gz: pts[seg].gz + (pts[seg + 1].gz - pts[seg].gz) * t,
    };
  }

  return out;
}

// Classifies alpine hiking difficulty according to SAC scale (T1..T4)
function classifySacDifficulty(maxSlopeDeg, p90SlopeDeg, maxElevM, ascentM, snowLineM) {
  if (
    maxSlopeDeg >= 41.0 ||
    p90SlopeDeg >= 33.0 ||
    (maxElevM >= Math.max(3250, snowLineM + 380) && maxSlopeDeg >= 34.0)
  ) {
    return 'T4 Alpinwandern';
  }
  if (
    maxSlopeDeg >= 32.0 ||
    p90SlopeDeg >= 25.0 ||
    (ascentM >= 950 && maxElevM >= 2500)
  ) {
    return 'T3 Anspruchsvoll';
  }
  if (maxSlopeDeg >= 21.0 || ascentM >= 400 || maxElevM >= 2050) {
    return 'T2 Bergwandern';
  }
  return 'T1 Wandern';
}

export function computeAlpineRoute(terrain, startGrid, endGrid) {
  if (!terrain || !terrain.heights || terrain.size < 4) {
    return emptyRoute();
  }

  const N = terrain.size;
  const maxIdx = N - 1;
  const start = parseGridCoord(startGrid, maxIdx);
  const end = parseGridCoord(endGrid, maxIdx);

  const startIdx = start.gz * N + start.gx;
  const endIdx = end.gz * N + end.gx;

  if (startIdx === endIdx) {
    const [wx, wy, wz] = terrain.gridToWorld(start.gx, start.gz);
    const elevM = Math.round(terrain.sampleElevationM(wx, wz));
    const slopeDeg = Number(terrain.sampleSlopeDeg(wx, wz).toFixed(1));
    return {
      found: true,
      points: [
        {
          gx: start.gx,
          gz: start.gz,
          wx,
          wy,
          wz,
          elevM,
          slopeDeg,
          distKm: 0,
        },
      ],
      distanceKm: 0,
      ascentM: 0,
      descentM: 0,
      maxElevM: elevM,
      minElevM: elevM,
      maxSlopeDeg: slopeDeg,
      sacTimeMin: 0,
      difficulty: 'T1 Wandern',
    };
  }

  const total = N * N;
  ensureBuffers(total);

  const gScore = bufG;
  const parent = bufParent;
  const closed = bufClosed;
  const heapNodes = bufHeapNodes;
  const heapF = bufHeapF;
  const heapPos = bufHeapPos;

  gScore.fill(Infinity);
  parent.fill(-1);
  closed.fill(0);
  heapPos.fill(-1);

  const heights = terrain.heights;
  const normals = terrain.normals;
  const waterLevel = terrain.waterLevel;
  const elevSpanM = terrain.maxElevM - terrain.minElevM;
  const cellKm = terrain.worldSize / maxIdx;
  const cellM = cellKm * 1000.0;

  let heapSize = 0;

  function siftUp(idx) {
    const node = heapNodes[idx];
    const fVal = heapF[idx];
    while (idx > 0) {
      const pIdx = (idx - 1) >> 1;
      if (heapF[pIdx] <= fVal) break;
      const pNode = heapNodes[pIdx];
      heapNodes[idx] = pNode;
      heapF[idx] = heapF[pIdx];
      heapPos[pNode] = idx;
      idx = pIdx;
    }
    heapNodes[idx] = node;
    heapF[idx] = fVal;
    heapPos[node] = idx;
  }

  function siftDown(idx) {
    const node = heapNodes[idx];
    const fVal = heapF[idx];
    const half = heapSize >> 1;
    while (idx < half) {
      let child = (idx << 1) + 1;
      const right = child + 1;
      if (right < heapSize && heapF[right] < heapF[child]) {
        child = right;
      }
      if (fVal <= heapF[child]) break;
      const cNode = heapNodes[child];
      heapNodes[idx] = cNode;
      heapF[idx] = heapF[child];
      heapPos[cNode] = idx;
      idx = child;
    }
    heapNodes[idx] = node;
    heapF[idx] = fVal;
    heapPos[node] = idx;
  }

  function pushOrDecrease(node, fVal) {
    const pos = heapPos[node];
    if (pos === -1) {
      const idx = heapSize++;
      heapNodes[idx] = node;
      heapF[idx] = fVal;
      heapPos[node] = idx;
      siftUp(idx);
    } else if (fVal < heapF[pos]) {
      heapF[pos] = fVal;
      siftUp(pos);
    }
  }

  function popMin() {
    const minNode = heapNodes[0];
    heapPos[minNode] = -1;
    heapSize -= 1;
    if (heapSize > 0) {
      const lastNode = heapNodes[heapSize];
      heapNodes[0] = lastNode;
      heapF[0] = heapF[heapSize];
      heapPos[lastNode] = 0;
      siftDown(0);
    }
    return minNode;
  }

  const endGx = end.gx;
  const endGz = end.gz;

  gScore[startIdx] = 0.0;
  pushOrDecrease(startIdx, Math.hypot(start.gx - endGx, start.gz - endGz) * cellKm);

  let found = false;

  while (heapSize > 0) {
    const current = popMin();
    if (current === endIdx) {
      found = true;
      break;
    }
    closed[current] = 1;

    const cgx = current % N;
    const cgz = (current / N) | 0;
    const curG = gScore[current];
    const curH = heights[current];

    for (let d = 0; d < 8; d++) {
      const ngx = cgx + DIR_DX[d];
      const ngz = cgz + DIR_DZ[d];
      if (ngx < 0 || ngx >= N || ngz < 0 || ngz >= N) continue;

      const nextIdx = ngz * N + ngx;
      if (closed[nextIdx]) continue;

      const stepMult = DIR_DIST[d];
      const stepKm = stepMult * cellKm;
      const stepM = stepMult * cellM;

      const nextH = heights[nextIdx];
      const dElevM = (nextH - curH) * elevSpanM;

      // Segment slope along travel direction combined with local terrain cross-slope
      const segSlopeDeg = Math.atan2(Math.abs(dElevM), stepM) * RAD_TO_DEG;
      const ny = clamp(normals[nextIdx * 3 + 1], 0.0, 1.0);
      const cellSlopeDeg = Math.acos(ny) * RAD_TO_DEG;
      const effSlope = segSlopeDeg > cellSlopeDeg * 0.92 ? segSlopeDeg : cellSlopeDeg * 0.92;

      // Base horizontal distance cost (admissible lower bound for Euclidean heuristic)
      let stepCost = stepKm;

      // Elevation climb and descent effort
      if (dElevM > 0.0) {
        stepCost += (dElevM / 1000.0) * 6.4;
      } else {
        stepCost += (-dElevM / 1000.0) * 1.7;
      }

      // Steep alpine slope & near-impassable cliff penalties
      if (effSlope > 22.0) {
        if (effSlope <= 35.0) {
          const r = (effSlope - 22.0) / 13.0;
          stepCost += stepKm * 0.85 * r * r;
        } else if (effSlope <= 45.0) {
          const r = (effSlope - 35.0) / 10.0;
          stepCost += stepKm * (0.85 + 7.2 * r * r);
        } else if (effSlope <= 52.0) {
          const r = (effSlope - 45.0) / 7.0;
          stepCost += stepKm * (8.05 + 32.0 * r * r);
        } else {
          stepCost += stepKm * 72.0;
        }
      }

      // Heavy underwater penalty so routes skirt alpine lakes cleanly
      if (nextH <= waterLevel) {
        stepCost += stepKm * (45.0 + (waterLevel - nextH) * 180.0);
      }

      const tentativeG = curG + stepCost;
      if (tentativeG < gScore[nextIdx]) {
        gScore[nextIdx] = tentativeG;
        parent[nextIdx] = current;
        const hCost = Math.hypot(ngx - endGx, ngz - endGz) * cellKm * 1.002;
        pushOrDecrease(nextIdx, tentativeG + hCost);
      }
    }
  }

  if (!found) {
    return emptyRoute();
  }

  // Reconstruct discrete grid path from goal to start
  const rawReversed = [];
  let cursor = endIdx;
  while (cursor !== -1) {
    rawReversed.push({ gx: cursor % N, gz: (cursor / N) | 0 });
    if (cursor === startIdx) break;
    cursor = parent[cursor];
  }
  rawReversed.reverse();

  const smoothed = smoothGridPath(rawReversed, terrain);
  const sampled = resampleGridPath(smoothed, 160);

  // Project route cleanly onto terrain surface and accumulate authentic metrics
  const points = new Array(sampled.length);
  const slopesForPercentile = new Array(sampled.length);

  let distKm = 0.0;
  let ascentM = 0.0;
  let descentM = 0.0;
  let maxElevM = -Infinity;
  let minElevM = Infinity;
  let maxSlopeDeg = 0.0;

  let prevWx = 0;
  let prevWz = 0;
  let prevElevM = 0;

  for (let i = 0; i < sampled.length; i++) {
    const { gx, gz } = sampled[i];
    const [wx, wy, wz] = terrain.gridToWorld(gx, gz);
    const elevM = terrain.sampleElevationM(wx, wz);
    const slopeDeg = terrain.sampleSlopeDeg(wx, wz);

    if (i > 0) {
      const segDistKm = Math.hypot(wx - prevWx, wz - prevWz);
      distKm += segDistKm;
      const dElev = elevM - prevElevM;
      if (dElev > 0) {
        ascentM += dElev;
      } else {
        descentM -= dElev;
      }
    }

    if (elevM > maxElevM) maxElevM = elevM;
    if (elevM < minElevM) minElevM = elevM;
    if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;

    slopesForPercentile[i] = slopeDeg;
    points[i] = {
      gx,
      gz,
      wx,
      wy,
      wz,
      elevM: Math.round(elevM),
      slopeDeg: Number(slopeDeg.toFixed(1)),
      distKm: Number(distKm.toFixed(3)),
    };

    prevWx = wx;
    prevWz = wz;
    prevElevM = elevM;
  }

  slopesForPercentile.sort((a, b) => a - b);
  const p90Idx = Math.min(
    slopesForPercentile.length - 1,
    Math.floor(slopesForPercentile.length * 0.9)
  );
  const p90SlopeDeg = slopesForPercentile[p90Idx] || 0;

  // Authentic Schweizer Wanderwege / SAC hiking duration formula:
  // horizontal km / 4.2 km/h, ascent / 400 hm/h, descent / 800 hm/h,
  // combined with official half-smaller-component rule.
  const tHorizMin = (distKm / 4.2) * 60.0;
  const tVertMin = (ascentM / 400.0) * 60.0 + (descentM / 800.0) * 60.0;
  const sacTimeMin = Math.round(
    Math.max(tHorizMin, tVertMin) + 0.5 * Math.min(tHorizMin, tVertMin)
  );

  const snowLineM = terrain.minElevM + terrain.snowLine * elevSpanM;
  const difficulty = classifySacDifficulty(
    maxSlopeDeg,
    p90SlopeDeg,
    maxElevM,
    ascentM,
    snowLineM
  );

  return {
    found: true,
    points,
    distanceKm: Number(distKm.toFixed(2)),
    ascentM: Math.round(ascentM),
    descentM: Math.round(descentM),
    maxElevM: Math.round(maxElevM),
    minElevM: Math.round(minElevM),
    maxSlopeDeg: Number(maxSlopeDeg.toFixed(1)),
    sacTimeMin,
    difficulty,
  };
}

// Helper to select a scenic dry valley-to-ridge default route pair on any terrain
export function pickDefaultRouteEndpoints(terrain) {
  const N = terrain.size;
  const heights = terrain.heights;
  const waterLevel = terrain.waterLevel;
  const margin = Math.round(N * 0.14);

  // Start: scenic dry valley or pass point just above water level
  let bestStart = { gx: Math.round(N * 0.25), gz: Math.round(N * 0.75) };
  let bestStartScore = Infinity;

  for (let gz = margin; gz < N - margin; gz += 4) {
    for (let gx = margin; gx < N - margin; gx += 4) {
      const h = heights[gz * N + gx];
      if (h <= waterLevel + 0.03) continue;
      // Prefer moderate-low elevation near southern/western approach
      const bias = Math.abs(h - (waterLevel + 0.12)) * 2.2;
      if (bias < bestStartScore) {
        bestStartScore = bias;
        bestStart = { gx, gz };
      }
    }
  }

  // End: prominent peak or high shoulder sufficiently far from start
  let bestEnd = { gx: Math.round(N * 0.65), gz: Math.round(N * 0.35) };
  const peaks = terrain.peaks && terrain.peaks.length > 0 ? terrain.peaks : terrain.detectPeaks(6);
  let bestEndScore = -Infinity;

  for (let i = 0; i < peaks.length; i++) {
    const p = peaks[i];
    const dist = Math.hypot(p.gx - bestStart.gx, p.gz - bestStart.gz);
    if (dist < N * 0.25) continue;
    const score = p.elevM + dist * 6.0;
    if (score > bestEndScore) {
      bestEndScore = score;
      bestEnd = { gx: p.gx, gz: p.gz };
    }
  }

  return { start: bestStart, end: bestEnd };
}

// Formats hiking duration in Schweizer Hochdeutsch (e.g. "3 Std. 25 Min.")
export function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return '0 Min.';
  }
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) {
    return `${mins} Min.`;
  }
  if (mins === 0) {
    return `${hours} Std.`;
  }
  const minStr = mins < 10 ? `0${mins}` : `${mins}`;
  return `${hours} Std. ${minStr} Min.`;
}
