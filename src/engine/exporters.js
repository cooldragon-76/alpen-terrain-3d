/**
 * ALPEN // 3D Mesh (OBJ), Swiss Typographic Elevation Profile (SVG) & Cartographic Poster (PNG) Exporters
 * Zero external libraries. Schweizer Hochdeutsch (ss statt Eszett, zero exclamation marks).
 */

const PLINTH_BASE_Y = -0.58;

const PRESET_LABELS = {
  gotthard: 'Gotthard-Massiv',
  engadin: 'Oberengadin',
  'berner-firn': 'Berner Firn',
  wallis: 'Walliser Hochalpen'
};

const RENDER_MODE_LABELS = {
  alpin: 'Alpin (PBR Relief)',
  swisstopo: "Swisstopo 1:25'000",
  slope: 'Hangneigung (SLF)',
  hypsometric: 'Hypsometrie (Atlas)'
};

// ---------------------------------------------------------------------------
// Formatting & Escaping Helpers
// ---------------------------------------------------------------------------

function formatSwissInt(value) {
  const rounded = Math.round(Number(value) || 0);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

function formatFixed(value, decimals = 1) {
  const num = Number(value);
  return Number.isFinite(num) ? num.toFixed(decimals) : (0).toFixed(decimals);
}

function formatSacDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hrs = Math.floor(total / 60);
  const mins = total % 60;
  if (hrs <= 0) {
    return `${mins} Min.`;
  }
  return `${hrs} Std. ${String(mins).padStart(2, '0')} Min.`;
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function clampNum(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sampleHeightBilinear(terrain, gxFloat, gzFloat) {
  const size = terrain.size;
  const heights = terrain.heights;
  const x = clampNum(gxFloat, 0, size - 1);
  const z = clampNum(gzFloat, 0, size - 1);
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const x1 = Math.min(x0 + 1, size - 1);
  const z1 = Math.min(z0 + 1, size - 1);
  const fx = x - x0;
  const fz = z - z0;

  const h00 = heights[z0 * size + x0];
  const h10 = heights[z0 * size + x1];
  const h01 = heights[z1 * size + x0];
  const h11 = heights[z1 * size + x1];

  const top = h00 + (h10 - h00) * fx;
  const bot = h01 + (h11 - h01) * fx;
  return top + (bot - top) * fz;
}

// ---------------------------------------------------------------------------
// 1. Download Trigger
// ---------------------------------------------------------------------------

export function triggerDownload(blobOrDataUrl, filename) {
  if (typeof document === 'undefined' || !blobOrDataUrl) {
    return false;
  }

  const safeName = filename || 'alpen-export';
  const isBlob = typeof Blob !== 'undefined' && blobOrDataUrl instanceof Blob;
  const url = isBlob ? URL.createObjectURL(blobOrDataUrl) : String(blobOrDataUrl);

  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  if (isBlob) {
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 4000);
  }
  return true;
}

// ---------------------------------------------------------------------------
// 2. Wavefront .OBJ 3D Terrain Mesh Exporter (Watertight Relief + Plinth)
// ---------------------------------------------------------------------------

export function exportTerrainOBJ(terrain, filename = 'alpen-relief.obj') {
  if (!terrain || !terrain.heights || !terrain.size) {
    return '';
  }

  const srcSize = terrain.size;
  const outSize = srcSize > 96 ? 96 : srcSize;
  const worldSize = terrain.worldSize ?? 10.0;
  const heightScale = terrain.heightScale ?? 3.2;
  const half = worldSize * 0.5;
  const step = worldSize / (outSize - 1);

  // Sample heights onto target grid
  const gridH = new Float32Array(outSize * outSize);
  const scaleRatio = (srcSize - 1) / (outSize - 1);
  for (let gz = 0; gz < outSize; gz++) {
    const srcZ = gz * scaleRatio;
    for (let gx = 0; gx < outSize; gx++) {
      const srcX = gx * scaleRatio;
      gridH[gz * outSize + gx] = sampleHeightBilinear(terrain, srcX, srcZ);
    }
  }

  // Recompute smooth vertex normals for exported resolution
  const gridN = new Float32Array(outSize * outSize * 3);
  for (let gz = 0; gz < outSize; gz++) {
    const zm = Math.max(0, gz - 1);
    const zp = Math.min(outSize - 1, gz + 1);
    const dzSpan = (zp - zm) * step;
    for (let gx = 0; gx < outSize; gx++) {
      const xm = Math.max(0, gx - 1);
      const xp = Math.min(outSize - 1, gx + 1);
      const dxSpan = (xp - xm) * step;

      const hL = gridH[gz * outSize + xm] * heightScale;
      const hR = gridH[gz * outSize + xp] * heightScale;
      const hU = gridH[zm * outSize + gx] * heightScale;
      const hD = gridH[zp * outSize + gx] * heightScale;

      const dhdx = (hR - hL) / dxSpan;
      const dhdz = (hD - hU) / dzSpan;
      let nx = -dhdx;
      let ny = 1.0;
      let nz = -dhdz;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      const o = (gz * outSize + gx) * 3;
      gridN[o] = nx * invLen;
      gridN[o + 1] = ny * invLen;
      gridN[o + 2] = nz * invLen;
    }
  }

  const lines = [];
  const regionLabel = PRESET_LABELS[terrain.presetId] || terrain.presetId || 'Alpenmassiv';
  lines.push('# ALPEN // 3D Topografisches Relief (Wavefront OBJ)');
  lines.push(`# Region: ${regionLabel}`);
  lines.push(`# Raster: ${outSize}x${outSize}, Grundflaeche: ${worldSize.toFixed(1)} x ${worldSize.toFixed(1)} km (1 Einheit = 1 km, Y nach oben)`);
  lines.push('o AlpenRelief');

  // 1. Surface vertices (indices 1 .. outSize*outSize)
  for (let gz = 0; gz < outSize; gz++) {
    const wz = -half + gz * step;
    for (let gx = 0; gx < outSize; gx++) {
      const wx = -half + gx * step;
      const wy = gridH[gz * outSize + gx] * heightScale;
      lines.push(`v ${wx.toFixed(4)} ${wy.toFixed(4)} ${wz.toFixed(4)}`);
    }
  }

  // 2. Plinth perimeter bottom vertices (manifold shared corners)
  const surfCount = outSize * outSize;
  let nextVertIdx = surfCount + 1;

  const botNorthIdx = new Int32Array(outSize);
  for (let gx = 0; gx < outSize; gx++) {
    const wx = -half + gx * step;
    lines.push(`v ${wx.toFixed(4)} ${PLINTH_BASE_Y.toFixed(4)} ${(-half).toFixed(4)}`);
    botNorthIdx[gx] = nextVertIdx++;
  }

  const botSouthIdx = new Int32Array(outSize);
  for (let gx = 0; gx < outSize; gx++) {
    const wx = -half + gx * step;
    lines.push(`v ${wx.toFixed(4)} ${PLINTH_BASE_Y.toFixed(4)} ${half.toFixed(4)}`);
    botSouthIdx[gx] = nextVertIdx++;
  }

  const botWestIdx = new Int32Array(outSize);
  botWestIdx[0] = botNorthIdx[0];
  botWestIdx[outSize - 1] = botSouthIdx[0];
  for (let gz = 1; gz < outSize - 1; gz++) {
    const wz = -half + gz * step;
    lines.push(`v ${(-half).toFixed(4)} ${PLINTH_BASE_Y.toFixed(4)} ${wz.toFixed(4)}`);
    botWestIdx[gz] = nextVertIdx++;
  }

  const botEastIdx = new Int32Array(outSize);
  botEastIdx[0] = botNorthIdx[outSize - 1];
  botEastIdx[outSize - 1] = botSouthIdx[outSize - 1];
  for (let gz = 1; gz < outSize - 1; gz++) {
    const wz = -half + gz * step;
    lines.push(`v ${half.toFixed(4)} ${PLINTH_BASE_Y.toFixed(4)} ${wz.toFixed(4)}`);
    botEastIdx[gz] = nextVertIdx++;
  }

  // 3. Surface normals (1 .. surfCount) + 5 plinth flat normals
  for (let i = 0; i < surfCount; i++) {
    const o = i * 3;
    lines.push(`vn ${gridN[o].toFixed(4)} ${gridN[o + 1].toFixed(4)} ${gridN[o + 2].toFixed(4)}`);
  }
  const nNorth = surfCount + 1;
  const nSouth = surfCount + 2;
  const nWest = surfCount + 3;
  const nEast = surfCount + 4;
  const nBot = surfCount + 5;
  lines.push('vn 0.0000 0.0000 -1.0000');
  lines.push('vn 0.0000 0.0000 1.0000');
  lines.push('vn -1.0000 0.0000 0.0000');
  lines.push('vn 1.0000 0.0000 0.0000');
  lines.push('vn 0.0000 -1.0000 0.0000');

  // 4. Surface faces (CCW facing +Y)
  lines.push('g Gelaende');
  for (let gz = 0; gz < outSize - 1; gz++) {
    const row = gz * outSize + 1;
    const nextRow = row + outSize;
    for (let gx = 0; gx < outSize - 1; gx++) {
      const tl = row + gx;
      const tr = tl + 1;
      const bl = nextRow + gx;
      const br = bl + 1;
      lines.push(`f ${tl}//${tl} ${bl}//${bl} ${tr}//${tr}`);
      lines.push(`f ${tr}//${tr} ${bl}//${bl} ${br}//${br}`);
    }
  }

  // 5. Solid museum plinth skirt faces + bottom cap
  lines.push('g Sockel');
  // North wall (outward -Z)
  for (let gx = 0; gx < outSize - 1; gx++) {
    const t0 = gx + 1;
    const t1 = gx + 2;
    const b0 = botNorthIdx[gx];
    const b1 = botNorthIdx[gx + 1];
    lines.push(`f ${t0}//${nNorth} ${t1}//${nNorth} ${b0}//${nNorth}`);
    lines.push(`f ${t1}//${nNorth} ${b1}//${nNorth} ${b0}//${nNorth}`);
  }
  // South wall (outward +Z)
  const southTopStart = (outSize - 1) * outSize + 1;
  for (let gx = 0; gx < outSize - 1; gx++) {
    const t0 = southTopStart + gx;
    const t1 = t0 + 1;
    const b0 = botSouthIdx[gx];
    const b1 = botSouthIdx[gx + 1];
    lines.push(`f ${t0}//${nSouth} ${b0}//${nSouth} ${t1}//${nSouth}`);
    lines.push(`f ${t1}//${nSouth} ${b0}//${nSouth} ${b1}//${nSouth}`);
  }
  // West wall (outward -X)
  for (let gz = 0; gz < outSize - 1; gz++) {
    const t0 = gz * outSize + 1;
    const t1 = (gz + 1) * outSize + 1;
    const b0 = botWestIdx[gz];
    const b1 = botWestIdx[gz + 1];
    lines.push(`f ${t0}//${nWest} ${b0}//${nWest} ${t1}//${nWest}`);
    lines.push(`f ${t1}//${nWest} ${b0}//${nWest} ${b1}//${nWest}`);
  }
  // East wall (outward +X)
  for (let gz = 0; gz < outSize - 1; gz++) {
    const t0 = gz * outSize + outSize;
    const t1 = (gz + 1) * outSize + outSize;
    const b0 = botEastIdx[gz];
    const b1 = botEastIdx[gz + 1];
    lines.push(`f ${t0}//${nEast} ${t1}//${nEast} ${b0}//${nEast}`);
    lines.push(`f ${t1}//${nEast} ${b1}//${nEast} ${b0}//${nEast}`);
  }
  // Bottom cap (outward -Y)
  const nw = botNorthIdx[0];
  const ne = botNorthIdx[outSize - 1];
  const sw = botSouthIdx[0];
  const se = botSouthIdx[outSize - 1];
  lines.push(`f ${nw}//${nBot} ${ne}//${nBot} ${sw}//${nBot}`);
  lines.push(`f ${ne}//${nBot} ${se}//${nBot} ${sw}//${nBot}`);

  const objContent = lines.join('\n') + '\n';
  if (typeof Blob !== 'undefined') {
    triggerDownload(new Blob([objContent], { type: 'text/plain;charset=utf-8' }), filename);
  }
  return objContent;
}

// ---------------------------------------------------------------------------
// 3. Swiss Typographic Elevation Profile (.SVG) Exporter
// ---------------------------------------------------------------------------

export function exportProfileSVG(route, terrainName = 'Alpenmassiv', filename = 'alpen-hoehenprofil.svg') {
  const width = 1200;
  const height = 520;
  const regionLabel = escapeXml(PRESET_LABELS[terrainName] || terrainName || 'Alpenmassiv');

  const hasValidRoute = Boolean(
    route && route.found !== false && Array.isArray(route.points) && route.points.length >= 2
  );

  if (!hasValidRoute) {
    const emptySvg = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      '  <rect width="1200" height="520" fill="#F6F4EE"/>',
      '  <rect x="20" y="20" width="1160" height="480" fill="none" stroke="#1C1E22" stroke-width="1"/>',
      `  <text x="48" y="64" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="18" font-weight="600" fill="#18181A">ALPEN // Höhenprofil — ${regionLabel}</text>`,
      '  <text x="600" y="268" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="15" fill="#5C5E66">Keine aktive Route vorhanden</text>',
      '</svg>'
    ].join('\n');
    if (typeof Blob !== 'undefined') {
      triggerDownload(new Blob([emptySvg], { type: 'image/svg+xml;charset=utf-8' }), filename);
    }
    return emptySvg;
  }

  const pts = route.points;
  const totalDist = Math.max(0.05, Number(route.distanceKm) || pts[pts.length - 1].distKm || 1);
  const rawMin = Number.isFinite(route.minElevM) ? route.minElevM : Math.min(...pts.map((p) => p.elevM));
  const rawMax = Number.isFinite(route.maxElevM) ? route.maxElevM : Math.max(...pts.map((p) => p.elevM));

  const elevSpan = Math.max(200, rawMax - rawMin);
  const gridStepM = elevSpan > 1600 ? 500 : elevSpan > 700 ? 250 : 100;
  const yMinM = Math.max(0, Math.floor((rawMin - gridStepM * 0.4) / gridStepM) * gridStepM);
  const yMaxM = Math.ceil((rawMax + gridStepM * 0.5) / gridStepM) * gridStepM;
  const yRangeM = Math.max(100, yMaxM - yMinM);

  const plotX = 96;
  const plotY = 98;
  const plotW = 1048;
  const plotH = 266;
  const plotBottom = plotY + plotH;

  const mapX = (distKm) => plotX + (clampNum(distKm, 0, totalDist) / totalDist) * plotW;
  const mapY = (elevM) => plotBottom - ((clampNum(elevM, yMinM, yMaxM) - yMinM) / yRangeM) * plotH;

  // Locate peak point along route
  let peakPt = pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].elevM > peakPt.elevM) peakPt = pts[i];
  }

  const startPt = pts[0];
  const endPt = pts[pts.length - 1];

  // Build SVG polyline & area fill path
  const lineCoords = pts.map((pt) => `${mapX(pt.distKm).toFixed(1)},${mapY(pt.elevM).toFixed(1)}`);
  const linePath = `M ${lineCoords.join(' L ')}`;
  const areaPath = `${linePath} L ${mapX(endPt.distKm).toFixed(1)},${plotBottom.toFixed(1)} L ${mapX(startPt.distKm).toFixed(1)},${plotBottom.toFixed(1)} Z`;

  // Elevation horizontal gridlines
  const yGridMarkup = [];
  for (let m = yMinM; m <= yMaxM + 0.1; m += gridStepM) {
    const py = mapY(m);
    yGridMarkup.push(
      `  <line x1="${plotX}" y1="${py.toFixed(1)}" x2="${plotX + plotW}" y2="${py.toFixed(1)}" stroke="#D6D2C8" stroke-width="1"/>`,
      `  <text x="${plotX - 12}" y="${(py + 4).toFixed(1)}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" fill="#52545C">${escapeXml(formatSwissInt(m))} m</text>`
    );
  }

  // Distance vertical ticks
  const distStep = totalDist > 12 ? 2.0 : totalDist > 5 ? 1.0 : totalDist > 2 ? 0.5 : 0.25;
  const xGridMarkup = [];
  for (let d = 0; d <= totalDist + 0.001; d += distStep) {
    const px = mapX(d);
    xGridMarkup.push(
      `  <line x1="${px.toFixed(1)}" y1="${plotY}" x2="${px.toFixed(1)}" y2="${plotBottom}" stroke="#E5E1D7" stroke-width="1"/>`,
      `  <line x1="${px.toFixed(1)}" y1="${plotBottom}" x2="${px.toFixed(1)}" y2="${plotBottom + 6}" stroke="#52545C" stroke-width="1"/>`,
      `  <text x="${px.toFixed(1)}" y="${plotBottom + 22}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" fill="#52545C">${formatFixed(d, d % 1 === 0 ? 1 : 2)} km</text>`
    );
  }

  // Peak callout geometry
  const pkX = mapX(peakPt.distKm);
  const pkY = mapY(peakPt.elevM);
  const pkLabelAnchor = pkX > plotX + plotW - 150 ? 'end' : pkX < plotX + 150 ? 'start' : 'middle';
  const pkTextX = pkLabelAnchor === 'end' ? pkX - 8 : pkLabelAnchor === 'start' ? pkX + 8 : pkX;

  // Footer telemetry cells
  const metrics = [
    { label: 'Distanz', value: `${formatFixed(totalDist, 2)} km` },
    { label: 'Aufstieg', value: `+${formatSwissInt(route.ascentM)} m` },
    { label: 'Abstieg', value: `-${formatSwissInt(route.descentM)} m` },
    { label: 'Kulmination', value: `${formatSwissInt(rawMax)} m ü. M.` },
    { label: 'Max. Neigung', value: `${Math.round(Number(route.maxSlopeDeg) || 0)}°` },
    { label: 'SAC-Gehzeit', value: formatSacDuration(route.sacTimeMin) }
  ];

  const colW = 1120 / metrics.length;
  const footerMarkup = metrics.map((m, idx) => {
    const cx = 40 + idx * colW;
    const divider = idx > 0
      ? `<line x1="${cx.toFixed(1)}" y1="422" x2="${cx.toFixed(1)}" y2="482" stroke="#D4D0C5" stroke-width="1"/>`
      : '';
    return [
      divider,
      `  <text x="${(cx + 14).toFixed(1)}" y="442" font-family="system-ui, -apple-system, sans-serif" font-size="11" fill="#64666E">${escapeXml(m.label)}</text>`,
      `  <text x="${(cx + 14).toFixed(1)}" y="468" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="16" font-weight="600" fill="#18181A">${escapeXml(m.value)}</text>`
    ].join('\n');
  }).join('\n');

  const difficultyText = escapeXml(route.difficulty || 'T2 Bergwandern');

  const svgContent = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    '  <defs>',
    '    <linearGradient id="alpenFill" x1="0" y1="0" x2="0" y2="1">',
    '      <stop offset="0%" stop-color="#D9381E" stop-opacity="0.22"/>',
    '      <stop offset="100%" stop-color="#7B7E85" stop-opacity="0.06"/>',
    '    </linearGradient>',
    '  </defs>',
    '  <rect width="1200" height="520" fill="#F6F4EE"/>',
    '  <rect x="20" y="20" width="1160" height="480" fill="none" stroke="#1E2024" stroke-width="1"/>',
    '  <rect x="40" y="42" width="4" height="28" fill="#D9381E"/>',
    `  <text x="54" y="61" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="18" font-weight="600" fill="#18181A">ALPEN // Höhenprofil</text>`,
    `  <text x="262" y="61" font-family="system-ui, -apple-system, sans-serif" font-size="14" fill="#585A62">${regionLabel}</text>`,
    '  <rect x="960" y="42" width="184" height="26" rx="2" fill="#EAE6DC" stroke="#CFCBC0" stroke-width="1"/>',
    `  <text x="1052" y="59" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12" font-weight="600" fill="#18181A">${difficultyText}</text>`,
    '  <line x1="40" y1="82" x2="1160" y2="82" stroke="#D4D0C5" stroke-width="1"/>',
    `  <rect x="${plotX}" y="${plotY}" width="${plotW}" height="${plotH}" fill="#FBF9F5" stroke="#CFCBC0" stroke-width="1"/>`,
    ...xGridMarkup,
    ...yGridMarkup,
    `  <path d="${areaPath}" fill="url(#alpenFill)"/>`,
    `  <path d="${linePath}" fill="none" stroke="#D9381E" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`,
    `  <line x1="${pkX.toFixed(1)}" y1="${pkY.toFixed(1)}" x2="${pkX.toFixed(1)}" y2="${Math.max(plotY + 14, pkY - 22).toFixed(1)}" stroke="#18181A" stroke-width="1" stroke-dasharray="2,2"/>`,
    `  <circle cx="${pkX.toFixed(1)}" cy="${pkY.toFixed(1)}" r="4" fill="#D9381E" stroke="#FBF9F5" stroke-width="1.5"/>`,
    `  <text x="${pkTextX.toFixed(1)}" y="${Math.max(plotY + 12, pkY - 26).toFixed(1)}" text-anchor="${pkLabelAnchor}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" font-weight="600" fill="#18181A">${escapeXml(formatSwissInt(peakPt.elevM))} m ü. M.</text>`,
    `  <circle cx="${mapX(startPt.distKm).toFixed(1)}" cy="${mapY(startPt.elevM).toFixed(1)}" r="4.5" fill="#FBF9F5" stroke="#18181A" stroke-width="2"/>`,
    `  <circle cx="${mapX(endPt.distKm).toFixed(1)}" cy="${mapY(endPt.elevM).toFixed(1)}" r="4.5" fill="#D9381E" stroke="#18181A" stroke-width="1.5"/>`,
    '  <line x1="40" y1="410" x2="1160" y2="410" stroke="#1E2024" stroke-width="1"/>',
    footerMarkup,
    '</svg>'
  ].join('\n');

  if (typeof Blob !== 'undefined') {
    triggerDownload(new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' }), filename);
  }
  return svgContent;
}

// ---------------------------------------------------------------------------
// 4. High-Res Swiss Cartographic Poster (.PNG) Exporter
// ---------------------------------------------------------------------------

export function exportPosterPNG(
  renderer,
  terrain,
  route,
  cameraTelemetry,
  filename = 'alpen-relief-poster.png'
) {
  if (typeof document === 'undefined') {
    return '';
  }

  const W = 1920;
  const H = 1280;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const params = (renderer && renderer.params) ? renderer.params : {};
  const isLight = params.theme === 'light';

  const bgPlate = isLight ? '#F3F0E8' : '#131518';
  const bgFooter = isLight ? '#ECE8DE' : '#181B20';
  const inkPrimary = isLight ? '#18181A' : '#F2F1EC';
  const inkSecondary = isLight ? '#52545C' : '#A6AAB2';
  const inkMuted = isLight ? '#74767E' : '#7B7F88';
  const lineCol = isLight ? 'rgba(24, 24, 26, 0.18)' : 'rgba(242, 241, 236, 0.15)';
  const frameCol = isLight ? '#1C1E22' : 'rgba(242, 241, 236, 0.32)';
  const accent = isLight ? '#D9381E' : '#E85038';

  const fontSans = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

  // 1. Archival plate background
  ctx.fillStyle = bgPlate;
  ctx.fillRect(0, 0, W, H);

  // Outer cartographic frame
  ctx.strokeStyle = frameCol;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(28.5, 28.5, W - 57, H - 57);

  // 2. Framed 3D Map Viewport
  const mapX = 56;
  const mapY = 56;
  const mapW = W - 112;
  const mapH = 976;

  ctx.fillStyle = isLight ? '#E6E2D8' : '#0E1013';
  ctx.fillRect(mapX, mapY, mapW, mapH);

  // Draw captured 3D WebGL2 render (cover-fitted preserving exact aspect ratio)
  const srcCanvas = renderer && renderer.canvas ? renderer.canvas : null;
  if (srcCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
    const srcAspect = srcCanvas.width / srcCanvas.height;
    const dstAspect = mapW / mapH;
    let sx = 0, sy = 0, sw = srcCanvas.width, sh = srcCanvas.height;
    if (srcAspect > dstAspect) {
      sw = srcCanvas.height * dstAspect;
      sx = (srcCanvas.width - sw) * 0.5;
    } else {
      sh = srcCanvas.width / dstAspect;
      sy = (srcCanvas.height - sh) * 0.5;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(mapX, mapY, mapW, mapH);
    ctx.clip();
    ctx.drawImage(srcCanvas, sx, sy, sw, sh, mapX, mapY, mapW, mapH);
    ctx.restore();
  }

  // Crisp inner frame + surveying border ticks (10 km grid intervals)
  ctx.strokeStyle = frameCol;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(mapX + 0.5, mapY + 0.5, mapW - 1, mapH - 1);

  ctx.strokeStyle = lineCol;
  ctx.lineWidth = 1;
  for (let i = 1; i < 10; i++) {
    const tx = mapX + (mapW * i) / 10;
    ctx.beginPath();
    ctx.moveTo(tx, mapY);
    ctx.lineTo(tx, mapY - 8);
    ctx.moveTo(tx, mapY + mapH);
    ctx.lineTo(tx, mapY + mapH + 8);
    ctx.stroke();
  }
  for (let j = 1; j < 6; j++) {
    const ty = mapY + (mapH * j) / 6;
    ctx.beginPath();
    ctx.moveTo(mapX, ty);
    ctx.lineTo(mapX - 8, ty);
    ctx.moveTo(mapX + mapW, ty);
    ctx.lineTo(mapX + mapW + 8, ty);
    ctx.stroke();
  }

  // 3. Map Overlay: Top-left LV95 Area Tag
  const badgeBg = isLight ? 'rgba(246, 244, 238, 0.88)' : 'rgba(18, 20, 24, 0.82)';
  ctx.fillStyle = badgeBg;
  ctx.fillRect(mapX + 24, mapY + 24, 248, 34);
  ctx.strokeStyle = lineCol;
  ctx.lineWidth = 1;
  ctx.strokeRect(mapX + 24.5, mapY + 24.5, 247, 33);
  ctx.fillStyle = inkPrimary;
  ctx.font = `600 13px ${fontMono}`;
  ctx.fillText('LV95 // 10.0 × 10.0 km', mapX + 38, mapY + 46);

  // 4. Map Overlay: Top-right Swiss North Indicator
  const northCx = mapX + mapW - 58;
  const northCy = mapY + 58;
  const azDeg = Number(cameraTelemetry?.azimuthDeg) || 0;
  ctx.save();
  ctx.fillStyle = badgeBg;
  ctx.beginPath();
  ctx.arc(northCx, northCy, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = lineCol;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.translate(northCx, northCy);
  ctx.rotate((azDeg * Math.PI) / 180);

  // North needle (vermilion top half, muted south half)
  ctx.beginPath();
  ctx.moveTo(0, -20);
  ctx.lineTo(5.5, 2);
  ctx.lineTo(0, -2);
  ctx.lineTo(-5.5, 2);
  ctx.closePath();
  ctx.fillStyle = accent;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(4.5, 2);
  ctx.lineTo(0, 5);
  ctx.lineTo(-4.5, 2);
  ctx.closePath();
  ctx.fillStyle = inkMuted;
  ctx.fill();

  ctx.fillStyle = inkPrimary;
  ctx.font = `700 11px ${fontMono}`;
  ctx.textAlign = 'center';
  ctx.fillText('N', 0, -22);
  ctx.restore();

  // 5. Map Overlay: Bottom-left Cartographic Scale Bar (0 - 1 - 2 km)
  const sbX = mapX + 24;
  const sbY = mapY + mapH - 64;
  const sbW = 240;
  const sbH = 40;
  ctx.fillStyle = badgeBg;
  ctx.fillRect(sbX, sbY, sbW, sbH);
  ctx.strokeStyle = lineCol;
  ctx.strokeRect(sbX + 0.5, sbY + 0.5, sbW - 1, sbH - 1);

  const barX = sbX + 16;
  const barY = sbY + 22;
  const segW = 48;
  for (let s = 0; s < 4; s++) {
    ctx.fillStyle = s % 2 === 0 ? inkPrimary : (isLight ? '#FFFFFF' : '#262A31');
    ctx.fillRect(barX + s * segW, barY, segW, 7);
    ctx.strokeStyle = inkPrimary;
    ctx.lineWidth = 0.8;
    ctx.strokeRect(barX + s * segW, barY, segW, 7);
  }
  ctx.fillStyle = inkSecondary;
  ctx.font = `500 11px ${fontMono}`;
  ctx.textAlign = 'left';
  ctx.fillText('0', barX, barY - 5);
  ctx.textAlign = 'center';
  ctx.fillText('1 km', barX + segW * 2, barY - 5);
  ctx.textAlign = 'right';
  ctx.fillText('2 km', barX + segW * 4, barY - 5);
  ctx.textAlign = 'left';

  // 6. Bottom Swiss Cartographic Title & Telemetry Block
  const footX = 56;
  const footY = 1056;
  const footW = W - 112;
  const footH = 168;

  ctx.fillStyle = bgFooter;
  ctx.fillRect(footX, footY, footW, footH);
  ctx.strokeStyle = frameCol;
  ctx.lineWidth = 1;
  ctx.strokeRect(footX + 0.5, footY + 0.5, footW - 1, footH - 1);

  const stats = terrain && typeof terrain.getStats === 'function' ? terrain.getStats() : null;
  const minElevM = stats ? stats.minM : (terrain?.minElevM ?? 800);
  const maxElevM = stats ? stats.maxM : (terrain?.maxElevM ?? 4200);
  const meanElevM = stats ? stats.meanM : Math.round((minElevM + maxElevM) * 0.5);
  const steepPct = stats ? stats.steepAreaPct : 0;
  const lakePct = stats ? stats.lakeCoveragePct : 0;

  const regionName = PRESET_LABELS[terrain?.presetId] || terrain?.presetId || 'Gotthard-Massiv';
  const modeLabel = RENDER_MODE_LABELS[params.renderMode] || 'Alpin (PBR Relief)';
  const elevSpanM = (terrain?.maxElevM ?? 4200) - (terrain?.minElevM ?? 800);
  const baseMinM = terrain?.minElevM ?? 800;
  const snowM = baseMinM + (params.snowLine ?? terrain?.snowLine ?? 0.62) * elevSpanM;
  const waterM = baseMinM + (params.waterLevel ?? terrain?.waterLevel ?? 0.20) * elevSpanM;

  // Column widths: 560 | 400 | 400 | 448
  const c1 = footX;
  const c2 = footX + 560;
  const c3 = c2 + 400;
  const c4 = c3 + 400;

  // Column hairlines
  ctx.strokeStyle = lineCol;
  ctx.beginPath();
  ctx.moveTo(c2, footY + 18); ctx.lineTo(c2, footY + footH - 18);
  ctx.moveTo(c3, footY + 18); ctx.lineTo(c3, footY + footH - 18);
  ctx.moveTo(c4, footY + 18); ctx.lineTo(c4, footY + footH - 18);
  ctx.stroke();

  // Col 1: Title block
  ctx.fillStyle = accent;
  ctx.fillRect(c1 + 28, footY + 30, 5, 52);

  ctx.fillStyle = inkPrimary;
  ctx.font = `700 26px ${fontSans}`;
  ctx.fillText('ALPEN // Topografisches Relief', c1 + 48, footY + 56);

  ctx.fillStyle = inkSecondary;
  ctx.font = `500 16px ${fontSans}`;
  ctx.fillText(`${regionName}  ·  ${modeLabel}`, c1 + 48, footY + 84);

  ctx.fillStyle = inkMuted;
  ctx.font = `500 13px ${fontMono}`;
  ctx.fillText(
    `Massstab 1:25'000  ·  Raster ${terrain?.size ?? 192} × ${terrain?.size ?? 192}  ·  Seed ${terrain?.seed ?? 0}`,
    c1 + 48,
    footY + 132
  );

  // Helper for metadata rows
  const drawKvColumn = (xStart, heading, rows) => {
    ctx.fillStyle = inkMuted;
    ctx.font = `600 12px ${fontSans}`;
    ctx.fillText(heading, xStart + 26, footY + 36);

    rows.forEach((row, idx) => {
      const ry = footY + 66 + idx * 28;
      ctx.fillStyle = inkSecondary;
      ctx.font = `500 13px ${fontSans}`;
      ctx.fillText(row[0], xStart + 26, ry);

      ctx.fillStyle = inkPrimary;
      ctx.font = `600 13px ${fontMono}`;
      ctx.fillText(row[1], xStart + 168, ry);
    });
  };

  // Col 2: Topografie
  drawKvColumn(c2, 'Topografie', [
    ['Höhenbereich', `${formatSwissInt(minElevM)} – ${formatSwissInt(maxElevM)} m`],
    ['Mittlere Höhe', `${formatSwissInt(meanElevM)} m ü. M.`],
    ['Steilflächen >30°', `${formatFixed(steepPct, 1)} %`],
    ['Seeanteil', `${formatFixed(lakePct, 1)} %`]
  ]);

  // Col 3: Beleuchtung & Kamera
  const sunAz = Math.round(Number(params.sunAzimuth) || 315);
  const sunEl = Math.round(Number(params.sunElevation) || 32);
  const camAz = Math.round(Number(cameraTelemetry?.azimuthDeg) || 0);
  const camEl = Math.round(Number(cameraTelemetry?.elevationDeg) || 35);
  drawKvColumn(c3, 'Beleuchtung & Kamera', [
    ['Sonnenstand', `Az ${sunAz}°  /  Höhe ${sunEl}°`],
    ['Schneegrenze', `${formatSwissInt(snowM)} m ü. M.`],
    ['Seespiegel', `${formatSwissInt(waterM)} m ü. M.`],
    ['Blickwinkel', `Az ${camAz}°  /  Neig ${camEl}°`]
  ]);

  // Col 4: Route summary OR relief telemetry
  if (route && route.found !== false && Array.isArray(route.points) && route.points.length >= 2) {
    drawKvColumn(c4, 'Alpine Route (A*)', [
      ['Distanz', `${formatFixed(route.distanceKm, 2)} km`],
      ['Höhenmeter', `+${formatSwissInt(route.ascentM)} / -${formatSwissInt(route.descentM)} m`],
      ['SAC-Gehzeit', formatSacDuration(route.sacTimeMin)],
      ['Schwierigkeit', String(route.difficulty || 'T2 Bergwandern')]
    ]);
  } else {
    const verts = stats ? stats.vertices : (terrain?.size ?? 192) ** 2;
    const tris = stats ? stats.triangles : ((terrain?.size ?? 192) - 1) ** 2 * 2;
    drawKvColumn(c4, 'Geometrie & Projektion', [
      ['Dreiecke', formatSwissInt(tris)],
      ['Stützpunkte', formatSwissInt(verts)],
      ['Kamera-Distanz', `${formatFixed(cameraTelemetry?.distanceKm ?? 12.0, 1)} km`],
      ['Kamera-Modus', String(cameraTelemetry?.mode || 'orbit')]
    ]);
  }

  const dataUrl = canvas.toDataURL('image/png');
  triggerDownload(dataUrl, filename);
  return dataUrl;
}
