/* ALPEN – Main Interactive 3D Cartography Controller */

import { projectPoint, unprojectRay } from '../engine/math3d.js';
import { TERRAIN_PRESETS, TerrainModel } from '../engine/terrain.js';
import { computeAlpineRoute, formatDuration } from '../engine/routing.js';
import { AlpineCamera } from '../engine/camera.js';
import { AlpineRenderer } from '../engine/webglRenderer.js';
import { exportTerrainOBJ, exportProfileSVG, exportPosterPNG } from '../engine/exporters.js';
import { icon } from './icons.js';
import { ElevationProfileChart } from './profileChart.js';

const STORAGE_THEME_KEY = 'alpen_theme_v1';

const RENDER_MODES = [
  { id: 'alpin', label: 'Alpin' },
  { id: 'swisstopo', label: 'Swisstopo' },
  { id: 'slope', label: 'Hangneigung' },
  { id: 'hypsometric', label: 'Hypsometrie' }
];

const TOOL_MODES = [
  { id: 'camera', label: 'Kamera', icon: 'camera' },
  { id: 'route', label: 'Route', icon: 'route' },
  { id: 'sculpt', label: 'Formen', icon: 'sculpt' }
];

const SUN_PRESETS = [
  { id: 'dawn', label: 'Morgengrauen', azimuth: 78, elevation: 14 },
  { id: 'noon', label: 'Mittag', azimuth: 165, elevation: 54 },
  { id: 'sunset', label: 'Abendrot', azimuth: 278, elevation: 15 }
];

const BRUSH_MODES = [
  { id: 'raise', label: 'Heben' },
  { id: 'carve', label: 'Tal graben' },
  { id: 'smooth', label: 'Glätten' },
  { id: 'glaciate', label: 'Gletscher' }
];

const LV95_ORIGINS = {
  gotthard: { e: 2686000, n: 1156000 },
  engadin: { e: 2784000, n: 1152000 },
  'berner-firn': { e: 2643000, n: 1155000 },
  wallis: { e: 2617000, n: 1092000 }
};

function formatSwissInt(value) {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  return sign + String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

function formatKm(km) {
  if (!Number.isFinite(km)) return '0.0 km';
  return `${km.toFixed(1)} km`;
}

function loadSavedTheme() {
  try {
    const saved = window.localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'dark';
}

function saveTheme(theme) {
  try {
    window.localStorage.setItem(STORAGE_THEME_KEY, theme);
  } catch {
    // Ignore storage access errors
  }
}

function isMobileViewport() {
  return window.innerWidth <= 768;
}

class AlpenApp {
  constructor(root) {
    this.root = root;
    this.isDisposed = false;

    const presets = Array.isArray(TERRAIN_PRESETS) && TERRAIN_PRESETS.length > 0
      ? TERRAIN_PRESETS
      : [
          { id: 'gotthard', name: 'Gotthard', seed: 4201, waterLevel: 0.20, snowLine: 0.62, erosionDrops: 25000 },
          { id: 'engadin', name: 'Engadin', seed: 7104, waterLevel: 0.24, snowLine: 0.65, erosionDrops: 25000 },
          { id: 'berner-firn', name: 'Berner Firn', seed: 3091, waterLevel: 0.16, snowLine: 0.52, erosionDrops: 25000 },
          { id: 'wallis', name: 'Wallis', seed: 9127, waterLevel: 0.15, snowLine: 0.58, erosionDrops: 25000 }
        ];
    this.presets = presets;

    const mobile = isMobileViewport();
    const initialTheme = loadSavedTheme();

    this.state = {
      theme: initialTheme,
      presetId: presets[0].id,
      renderMode: 'alpin',
      toolMode: 'camera',
      inspectorOpen: !mobile,
      routeDrawerCollapsed: mobile,
      sunAzimuth: 135,
      sunElevation: 34,
      snowLine: 0.62,
      waterLevel: 0.20,
      fogDensity: 0.30,
      showPlinth: true,
      showPeaks: true,
      totalErosionDrops: 25000,
      cameraPreset: 'perspective',
      cameraMode: 'orbit',
      brushMode: 'raise',
      brushRadius: 1.1,
      brushStrength: 0.45,
      route: null,
      routeStartGrid: null,
      routeHoverIndex: -1,
      brushPreview: { active: false, wx: 0, wz: 0, radius: 1.1 },
      cursorSample: null,
      fps: 60
    };

    this.terrain = new TerrainModel(192);
    this.camera = new AlpineCamera();
    this.peaks = [];
    this.peakNodes = [];
    this.renderer = null;
    this.profileChart = null;

    this._rafLoopId = 0;
    this._resizeRafId = 0;
    this._resizeObserver = null;
    this._toastTimer = 0;
    this._lastFrameTs = 0;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._lastTelemetryUpdate = 0;
    this._vpWidth = window.innerWidth;
    this._vpHeight = window.innerHeight;
    this._lastCameraState = null;

    // Pointer & multi-touch interaction state
    this._activePointers = new Map();
    this._dragOrigin = null;
    this._lastPointer = null;
    this._pointerMoved = false;
    this._isSculpting = false;
    this._sculptDirty = false;
    this._lastPinchDist = 0;
    this._lastPinchMid = null;

    this._applyThemeToDocument(this.state.theme);
    this._renderShell();
    this._cacheElements();
    this._bindUIEvents();
    this._initEngines();
    this._bindCanvasEvents();
    this._bindResizeAndLifecycle();
    this._startLoop();
  }

  _getPreset(id) {
    return this.presets.find((p) => p.id === id) || this.presets[0];
  }

  _normToElevM(norm) {
    const minM = Number.isFinite(this.terrain.minElevM) ? this.terrain.minElevM : 800;
    const maxM = Number.isFinite(this.terrain.maxElevM) ? this.terrain.maxElevM : 4200;
    return minM + norm * (maxM - minM);
  }

  _worldToLV95(wx, wz) {
    const origin = LV95_ORIGINS[this.state.presetId] || LV95_ORIGINS.gotthard;
    return {
      e: origin.e + wx * 1000,
      n: origin.n - wz * 1000
    };
  }

  _applyThemeToDocument(theme) {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'light' ? '#ECEAE3' : '#121416');
    }
  }

  _renderShell() {
    const regionButtons = this.presets
      .map(
        (p) =>
          `<button type="button" class="seg-btn${p.id === this.state.presetId ? ' is-active' : ''}" data-region="${p.id}">${p.name}</button>`
      )
      .join('');

    const regionOptions = this.presets
      .map(
        (p) =>
          `<option value="${p.id}"${p.id === this.state.presetId ? ' selected' : ''}>${p.name}</option>`
      )
      .join('');

    const modeButtons = RENDER_MODES.map(
      (m) =>
        `<button type="button" class="seg-btn${m.id === this.state.renderMode ? ' is-active' : ''}" data-mode="${m.id}">${m.label}</button>`
    ).join('');

    const modeOptions = RENDER_MODES.map(
      (m) =>
        `<option value="${m.id}"${m.id === this.state.renderMode ? ' selected' : ''}>${m.label}</option>`
    ).join('');

    const toolButtons = TOOL_MODES.map(
      (t) =>
        `<button type="button" class="seg-btn is-accent${t.id === this.state.toolMode ? ' is-active' : ''}" data-tool-btn="${t.id}">${icon(t.icon, 14)}<span>${t.label}</span></button>`
    ).join('');

    const sunChips = SUN_PRESETS.map(
      (sp) =>
        `<button type="button" class="chip-btn" data-sun-preset="${sp.id}">${sp.label}</button>`
    ).join('');

    const brushChips = BRUSH_MODES.map(
      (b) =>
        `<button type="button" class="chip-btn${b.id === this.state.brushMode ? ' is-active' : ''}" data-brush-mode="${b.id}">${b.label}</button>`
    ).join('');

    this.root.className = `alpen-app${this.state.inspectorOpen ? '' : ' is-inspector-closed'}`;
    this.root.dataset.tool = this.state.toolMode;

    this.root.innerHTML = `
      <div class="viewport-stage" data-el="viewportStage">
        <canvas class="viewport-canvas" data-el="canvas" aria-label="Interaktives 3D-Alpenrelief"></canvas>
      </div>

      <div class="peaks-layer" data-el="peaksLayer" aria-hidden="true"></div>

      <header class="topbar" role="toolbar" aria-label="Kartografie-Steuerleiste">
        <div class="brand">
          <span class="brand-mark">${icon('brand', 15)}</span>
          <span class="brand-title">ALPEN</span>
        </div>

        <span class="bar-divider desktop-divider" aria-hidden="true"></span>

        <div class="seg-group desktop-regions" role="group" aria-label="Region">
          ${regionButtons}
        </div>

        <span class="bar-divider desktop-divider" aria-hidden="true"></span>

        <div class="seg-group desktop-modes" role="group" aria-label="Darstellungsmodus">
          ${modeButtons}
        </div>

        <div class="compact-selects">
          <select class="compact-select" data-el="regionSelect" aria-label="Region wählen">
            ${regionOptions}
          </select>
          <select class="compact-select" data-el="modeSelect" aria-label="Darstellungsmodus wählen">
            ${modeOptions}
          </select>
        </div>

        <div class="bar-spacer"></div>

        <div class="seg-group desktop-tools" role="group" aria-label="Werkzeug">
          ${toolButtons}
        </div>

        <div class="topbar-actions">
          <button type="button" class="icon-btn icon-btn--square" data-el="themeBtn" aria-label="Farbschema wechseln" title="Farbschema wechseln">
            ${icon(this.state.theme === 'dark' ? 'sun' : 'moon', 15)}
          </button>
          <button type="button" class="icon-btn${this.state.inspectorOpen ? ' is-active' : ''}" data-el="inspectorBtn" aria-label="Steuerung umschalten" aria-expanded="${this.state.inspectorOpen}">
            ${icon('sliders', 15)}
            <span class="mobile-drawer-label">Steuerung</span>
          </button>
        </div>
      </header>

      <div class="mobile-tool-bar" role="group" aria-label="Werkzeug">
        ${toolButtons}
      </div>

      <div class="sheet-backdrop" data-el="sheetBackdrop"></div>

      <aside class="inspector" data-el="inspector" aria-label="Eigenschaften und Werkzeuge">
        <div class="inspector-mobile-head">
          <span class="inspector-mobile-title">Steuerung</span>
          <button type="button" class="icon-btn icon-btn--square" data-el="closeSheetBtn" aria-label="Steuerung schliessen">
            ${icon('close', 15)}
          </button>
        </div>

        <div class="inspector-scroll">
          <!-- Beleuchtung & Klima -->
          <section class="panel-section">
            <div class="section-head">
              <h2 class="section-title">Beleuchtung &amp; Klima</h2>
            </div>

            <div class="chip-grid">
              ${sunChips}
            </div>

            <div class="control-group">
              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-sun-az">Sonnen-Azimut</label>
                  <span class="control-value" data-el="sunAzVal">135°</span>
                </div>
                <input id="ctrl-sun-az" class="range-input" type="range" min="0" max="360" step="1" value="${this.state.sunAzimuth}" data-el="sunAz">
              </div>

              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-sun-el">Sonnenhöhe</label>
                  <span class="control-value" data-el="sunElVal">34°</span>
                </div>
                <input id="ctrl-sun-el" class="range-input" type="range" min="6" max="84" step="1" value="${this.state.sunElevation}" data-el="sunEl">
              </div>

              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-snow">Schneegrenze</label>
                  <span class="control-value" data-el="snowVal">2'908 m ü. M.</span>
                </div>
                <input id="ctrl-snow" class="range-input" type="range" min="0.25" max="0.95" step="0.01" value="${this.state.snowLine}" data-el="snowLine">
              </div>

              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-water">Seespiegel</label>
                  <span class="control-value" data-el="waterVal">1'480 m ü. M.</span>
                </div>
                <input id="ctrl-water" class="range-input" type="range" min="0.05" max="0.45" step="0.005" value="${this.state.waterLevel}" data-el="waterLevel">
              </div>

              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-fog">Dunst</label>
                  <span class="control-value" data-el="fogVal">30%</span>
                </div>
                <input id="ctrl-fog" class="range-input" type="range" min="0" max="1" step="0.02" value="${this.state.fogDensity}" data-el="fogDensity">
              </div>
            </div>
          </section>

          <!-- Hangneigungs-Legende (SLF) -->
          <section class="panel-section is-hidden" data-el="slopeLegendSection">
            <div class="section-head">
              <h2 class="section-title">Hangneigung</h2>
              <span class="section-meta">SLF-Klassen</span>
            </div>
            <div class="slope-legend-bar" aria-label="Hangneigungsklassen">
              <div class="slope-band">
                <span class="slope-swatch" style="background: var(--slope-safe);"></span>
                <span class="slope-band-label">&lt;30°</span>
              </div>
              <div class="slope-band">
                <span class="slope-swatch" style="background: var(--slope-30);"></span>
                <span class="slope-band-label">30–35°</span>
              </div>
              <div class="slope-band">
                <span class="slope-swatch" style="background: var(--slope-35);"></span>
                <span class="slope-band-label">35–40°</span>
              </div>
              <div class="slope-band">
                <span class="slope-swatch" style="background: var(--slope-40);"></span>
                <span class="slope-band-label">40–45°</span>
              </div>
              <div class="slope-band">
                <span class="slope-swatch" style="background: var(--slope-45);"></span>
                <span class="slope-band-label">&gt;45°</span>
              </div>
            </div>
          </section>

          <!-- Gelände & Erosion -->
          <section class="panel-section">
            <div class="section-head">
              <h2 class="section-title">Gelände &amp; Erosion</h2>
              <span class="section-meta" data-el="erosionCount">25'000 Tropfen</span>
            </div>

            <div class="control-row">
              <div class="control-label-row">
                <label class="control-label" for="ctrl-seed">Gelände-Seed</label>
              </div>
              <div class="seed-row">
                <input id="ctrl-seed" class="seed-input" type="number" min="1" max="999999" step="1" value="4201" data-el="seedInput">
                <button type="button" class="icon-btn" data-el="randomSeedBtn" title="Zufälliger Seed">
                  ${icon('shuffle', 14)}
                  <span>Zufall</span>
                </button>
              </div>
            </div>

            <button type="button" class="action-btn action-btn--full" data-el="erodeBtn">
              ${icon('droplet', 14)}
              <span>Erosion simulieren (+25'000 Tropfen)</span>
            </button>

            <div class="terrain-stats" data-el="terrainStats">
              <div class="stat-cell">
                <span class="stat-cell-label">Höhenspanne</span>
                <span class="stat-cell-val" data-el="statRange">–</span>
              </div>
              <div class="stat-cell">
                <span class="stat-cell-label">Steilhang &gt;30°</span>
                <span class="stat-cell-val" data-el="statSteep">–</span>
              </div>
              <div class="stat-cell">
                <span class="stat-cell-label">Mittelhöhe</span>
                <span class="stat-cell-val" data-el="statMean">–</span>
              </div>
              <div class="stat-cell">
                <span class="stat-cell-label">Seefläche</span>
                <span class="stat-cell-val" data-el="statLake">–</span>
              </div>
            </div>

            <div class="toggle-list">
              <label class="toggle-row">
                <span class="toggle-label">Relief-Sockel</span>
                <span class="toggle-switch">
                  <input type="checkbox" checked data-el="plinthToggle">
                  <span class="toggle-track"></span>
                </span>
              </label>

              <label class="toggle-row">
                <span class="toggle-label">Gipfelbeschriftung</span>
                <span class="toggle-switch">
                  <input type="checkbox" checked data-el="peaksToggle">
                  <span class="toggle-track"></span>
                </span>
              </label>
            </div>
          </section>

          <!-- Werkzeug-Optionen -->
          <section class="panel-section">
            <div class="section-head">
              <h2 class="section-title">Werkzeug-Optionen</h2>
              <span class="section-meta" data-el="toolSectionBadge">Kamera</span>
            </div>

            <!-- Kamera Optionen -->
            <div class="control-group" data-el="toolCameraPanel">
              <div class="chip-grid chip-grid--two">
                <button type="button" class="chip-btn is-active" data-cam-preset="perspective">Perspektive</button>
                <button type="button" class="chip-btn" data-cam-preset="northface">Nordwand</button>
                <button type="button" class="chip-btn" data-cam-preset="map">Karte</button>
                <button type="button" class="chip-btn" data-cam-preset="valley">Talblick</button>
                <button type="button" class="chip-btn" data-cam-mode="drone">Rundflug</button>
                <button type="button" class="chip-btn" data-cam-mode="route" data-el="camRouteBtn">Route fliegen</button>
              </div>
              <button type="button" class="action-btn action-btn--full action-btn--compact" data-el="resetCamBtn">
                ${icon('reset', 13)}
                <span>Ansicht zurücksetzen</span>
              </button>
            </div>

            <!-- Route Optionen -->
            <div class="control-group is-hidden" data-el="toolRoutePanel">
              <p class="tool-hint" data-el="routeHint">Zwei Punkte im Gelände anklicken, um Start und Ziel der A*-Route zu bestimmen.</p>
              <div class="chip-grid chip-grid--two">
                <button type="button" class="action-btn action-btn--primary action-btn--compact" data-el="demoRouteBtn">Demo-Route</button>
                <button type="button" class="action-btn action-btn--compact" data-el="clearRouteBtn">Route löschen</button>
              </div>
            </div>

            <!-- Formen Optionen -->
            <div class="control-group is-hidden" data-el="toolSculptPanel">
              <div class="chip-grid chip-grid--two">
                ${brushChips}
              </div>

              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-brush-radius">Radius</label>
                  <span class="control-value" data-el="brushRadiusVal">1.1 km</span>
                </div>
                <input id="ctrl-brush-radius" class="range-input" type="range" min="0.4" max="2.5" step="0.1" value="${this.state.brushRadius}" data-el="brushRadius">
              </div>

              <div class="control-row">
                <div class="control-label-row">
                  <label class="control-label" for="ctrl-brush-strength">Stärke</label>
                  <span class="control-value" data-el="brushStrengthVal">45%</span>
                </div>
                <input id="ctrl-brush-strength" class="range-input" type="range" min="0.1" max="1.0" step="0.05" value="${this.state.brushStrength}" data-el="brushStrength">
              </div>

              <p class="tool-hint">Direkt über das Relief ziehen, um Höhen und Täler in Echtzeit zu formen.</p>
            </div>
          </section>

          <!-- Export -->
          <section class="panel-section">
            <div class="section-head">
              <h2 class="section-title">Export</h2>
            </div>

            <div class="export-list">
              <button type="button" class="export-btn" data-el="exportObjBtn">
                <span class="export-btn-main">${icon('cube', 14)}<span>3D-Modell</span></span>
                <span class="export-ext">.OBJ</span>
              </button>
              <button type="button" class="export-btn" data-el="exportPngBtn">
                <span class="export-btn-main">${icon('image', 14)}<span>Karten-Poster</span></span>
                <span class="export-ext">.PNG</span>
              </button>
              <button type="button" class="export-btn" data-el="exportSvgBtn">
                <span class="export-btn-main">${icon('chart', 14)}<span>Höhenprofil</span></span>
                <span class="export-ext">.SVG</span>
              </button>
            </div>
          </section>
        </div>
      </aside>

      <!-- Bottom Non-Overlapping HUD -->
      <div class="bottom-hud">
        <div class="telemetry-pill" data-el="telemetryPill" aria-label="Koordinaten und Telemetrie">
          <div class="telemetry-row telemetry-row--primary">
            <span data-el="telCoords">E 2'686'000 / N 1'156'000</span>
            <span class="telemetry-sep" aria-hidden="true"></span>
            <span data-el="telElev">2'420 m ü. M.</span>
            <span class="telemetry-sep" aria-hidden="true"></span>
            <span data-el="telSlope">18°</span>
          </div>
          <div class="telemetry-row telemetry-row--perf">
            <span data-el="telFps">60 FPS</span>
            <span class="telemetry-sep" aria-hidden="true"></span>
            <span data-el="telTris">72'962 Dreiecke</span>
            <span class="telemetry-sep" aria-hidden="true"></span>
            <span class="telemetry-muted" data-el="telBackend">WebGL2</span>
          </div>
        </div>

        <section class="route-drawer is-hidden${this.state.routeDrawerCollapsed ? ' is-collapsed' : ''}" data-el="routeDrawer" aria-label="Routenprofil">
          <div class="route-header">
            <div class="route-summary">
              <span class="route-badge" data-el="routeDiffBadge">
                <span class="route-badge-dot" aria-hidden="true"></span>
                <span data-el="routeDiff">T2 Bergwandern</span>
              </span>
              <div class="route-metrics">
                <span class="route-metric">
                  <span class="route-metric-value" data-el="routeDist">0.0 km</span>
                </span>
                <span class="route-metric">
                  <span class="route-metric-label">Aufstieg</span>
                  <span class="route-metric-value" data-el="routeAscent">+0 m</span>
                </span>
                <span class="route-metric route-metric--desktop-only">
                  <span class="route-metric-label">Abstieg</span>
                  <span class="route-metric-value" data-el="routeDescent">-0 m</span>
                </span>
                <span class="route-metric route-metric--desktop-only">
                  <span class="route-metric-label">Max.</span>
                  <span class="route-metric-value" data-el="routeMaxElev">0 m</span>
                </span>
                <span class="route-metric route-metric--desktop-only">
                  <span class="route-metric-label">Neigung</span>
                  <span class="route-metric-value" data-el="routeMaxSlope">0°</span>
                </span>
                <span class="route-metric">
                  <span class="route-metric-label">SAC</span>
                  <span class="route-metric-value" data-el="routeTime">0 Min.</span>
                </span>
              </div>
            </div>

            <div class="route-actions">
              <button type="button" class="action-btn action-btn--compact" data-el="flyRouteBtn" title="Route abfliegen">
                ${icon('play', 12)}
                <span data-el="flyRouteLabel">Route abfliegen</span>
              </button>
              <button type="button" class="icon-btn icon-btn--square" data-el="routeSvgBtn" title="Höhenprofil als SVG exportieren" aria-label="Höhenprofil als SVG exportieren">
                ${icon('download', 14)}
              </button>
              <button type="button" class="icon-btn icon-btn--square" data-el="toggleRouteDrawerBtn" title="Profil ein- oder ausblenden" aria-label="Profil ein- oder ausblenden">
                ${icon(this.state.routeDrawerCollapsed ? 'chevron-up' : 'chevron-down', 14)}
              </button>
              <button type="button" class="icon-btn icon-btn--square" data-el="closeRouteBtn" title="Route entfernen" aria-label="Route entfernen">
                ${icon('close', 14)}
              </button>
            </div>
          </div>

          <div class="route-chart-area">
            <canvas class="profile-canvas" data-el="profileCanvas" aria-label="Interaktives Höhenprofil"></canvas>
          </div>
        </section>
      </div>

      <div class="toast" data-el="toast" role="status" aria-live="polite"></div>
    `;
  }

  _cacheElements() {
    const q = (name) => this.root.querySelector(`[data-el="${name}"]`);
    this.el = {
      viewportStage: q('viewportStage'),
      canvas: q('canvas'),
      peaksLayer: q('peaksLayer'),
      regionSelect: q('regionSelect'),
      modeSelect: q('modeSelect'),
      themeBtn: q('themeBtn'),
      inspectorBtn: q('inspectorBtn'),
      sheetBackdrop: q('sheetBackdrop'),
      closeSheetBtn: q('closeSheetBtn'),
      inspector: q('inspector'),
      sunAz: q('sunAz'),
      sunAzVal: q('sunAzVal'),
      sunEl: q('sunEl'),
      sunElVal: q('sunElVal'),
      snowLine: q('snowLine'),
      snowVal: q('snowVal'),
      waterLevel: q('waterLevel'),
      waterVal: q('waterVal'),
      fogDensity: q('fogDensity'),
      fogVal: q('fogVal'),
      slopeLegendSection: q('slopeLegendSection'),
      erosionCount: q('erosionCount'),
      seedInput: q('seedInput'),
      randomSeedBtn: q('randomSeedBtn'),
      erodeBtn: q('erodeBtn'),
      statRange: q('statRange'),
      statSteep: q('statSteep'),
      statMean: q('statMean'),
      statLake: q('statLake'),
      plinthToggle: q('plinthToggle'),
      peaksToggle: q('peaksToggle'),
      toolSectionBadge: q('toolSectionBadge'),
      toolCameraPanel: q('toolCameraPanel'),
      toolRoutePanel: q('toolRoutePanel'),
      toolSculptPanel: q('toolSculptPanel'),
      camRouteBtn: q('camRouteBtn'),
      resetCamBtn: q('resetCamBtn'),
      routeHint: q('routeHint'),
      demoRouteBtn: q('demoRouteBtn'),
      clearRouteBtn: q('clearRouteBtn'),
      brushRadius: q('brushRadius'),
      brushRadiusVal: q('brushRadiusVal'),
      brushStrength: q('brushStrength'),
      brushStrengthVal: q('brushStrengthVal'),
      exportObjBtn: q('exportObjBtn'),
      exportPngBtn: q('exportPngBtn'),
      exportSvgBtn: q('exportSvgBtn'),
      telCoords: q('telCoords'),
      telElev: q('telElev'),
      telSlope: q('telSlope'),
      telFps: q('telFps'),
      telTris: q('telTris'),
      telBackend: q('telBackend'),
      routeDrawer: q('routeDrawer'),
      routeDiff: q('routeDiff'),
      routeDist: q('routeDist'),
      routeAscent: q('routeAscent'),
      routeDescent: q('routeDescent'),
      routeMaxElev: q('routeMaxElev'),
      routeMaxSlope: q('routeMaxSlope'),
      routeTime: q('routeTime'),
      flyRouteBtn: q('flyRouteBtn'),
      flyRouteLabel: q('flyRouteLabel'),
      routeSvgBtn: q('routeSvgBtn'),
      toggleRouteDrawerBtn: q('toggleRouteDrawerBtn'),
      closeRouteBtn: q('closeRouteBtn'),
      profileCanvas: q('profileCanvas'),
      toast: q('toast')
    };
  }

  _initEngines() {
    this.renderer = new AlpineRenderer(this.el.canvas);
    this.el.telBackend.textContent = this.renderer.isWebGL2() ? 'WebGL2' : 'Canvas 2D';

    this.profileChart = new ElevationProfileChart(this.el.profileCanvas, {
      onHoverPoint: (index) => {
        if (this.state.routeHoverIndex !== index) {
          this.state.routeHoverIndex = index;
          if (this.state.route) {
            this.renderer.uploadRoute(this.state.route, index);
          }
        }
      }
    });
    this.profileChart.setTheme(this.state.theme);

    this._resizeViewport();
    this._loadPreset(this.state.presetId, { silent: true, computeInitialRoute: true });
    this.camera.setPreset('perspective');
    this._syncInspectorControls();
    this._pushRendererParams();
  }

  _loadPreset(presetId, { customSeed = null, silent = false, computeInitialRoute = true } = {}) {
    const preset = this._getPreset(presetId);
    this.state.presetId = preset.id;

    if (customSeed !== null) {
      this.terrain.generate({
        ...preset,
        id: preset.id,
        presetId: preset.id,
        seed: customSeed
      });
    } else {
      this.terrain.generate(preset.id);
    }

    this.state.waterLevel = Number.isFinite(this.terrain.waterLevel)
      ? this.terrain.waterLevel
      : preset.waterLevel;
    this.state.snowLine = Number.isFinite(this.terrain.snowLine)
      ? this.terrain.snowLine
      : preset.snowLine;
    this.state.totalErosionDrops = Number.isFinite(this.terrain.totalErosionDrops)
      ? this.terrain.totalErosionDrops
      : Number.isFinite(preset.erosionDrops)
        ? preset.erosionDrops
        : 25000;
    this.state.routeStartGrid = null;

    this.renderer.uploadTerrain(this.terrain);
    this._refreshPeaks();
    this._refreshTerrainStats();
    this._syncRegionButtons();
    this._syncInspectorControls();
    this._pushRendererParams();

    if (computeInitialRoute) {
      this._computeDemoRoute({ silent: true });
    } else {
      this._clearRoute({ silent: true });
    }

    // Default telemetry to terrain center or primary summit until cursor hovers
    this._updateDefaultTelemetry();

    if (!silent) {
      this._showToast(`Region geladen: ${preset.name}`);
    }
  }

  _refreshPeaks() {
    const detected = this.terrain.detectPeaks(8);
    this.peaks = Array.isArray(detected) ? detected : [];
    this.el.peaksLayer.innerHTML = '';
    this.peakNodes = this.peaks.map((peak) => {
      const node = document.createElement('div');
      node.className = 'peak-label';
      node.innerHTML = `
        <div class="peak-tag">
          <span class="peak-name">${this._escapeHtml(peak.name)}</span>
          <span class="peak-elev">${formatSwissInt(peak.elevM)} m</span>
        </div>
        <div class="peak-stem"></div>
        <div class="peak-dot"></div>
      `;
      this.el.peaksLayer.appendChild(node);
      return node;
    });
  }

  _escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  _refreshTerrainStats() {
    const stats = this.terrain.getStats();
    if (!stats) return;
    this.el.statRange.textContent = `${formatSwissInt(stats.minM)}–${formatSwissInt(stats.maxM)} m`;
    this.el.statSteep.textContent = `${Math.round(stats.steepAreaPct ?? 0)}%`;
    this.el.statMean.textContent = `${formatSwissInt(stats.meanM)} m`;
    this.el.statLake.textContent = `${(stats.lakeCoveragePct ?? 0).toFixed(1)}%`;
    this.el.telTris.textContent = `${formatSwissInt(stats.triangles ?? 72962)} Dreiecke`;
    this.el.erosionCount.textContent = `${formatSwissInt(this.state.totalErosionDrops)} Tropfen`;
    this.el.seedInput.value = String(this.terrain.seed ?? 4201);
  }

  _updateDefaultTelemetry() {
    const ref = this.peaks[0];
    const wx = ref ? ref.wx : 0;
    const wz = ref ? ref.wz : 0;
    const elevM = ref ? ref.elevM : this.terrain.sampleElevationM(0, 0);
    const slopeDeg = this.terrain.sampleSlopeDeg(wx, wz);
    this._renderCursorTelemetry(wx, wz, elevM, slopeDeg);
  }

  _renderCursorTelemetry(wx, wz, elevM, slopeDeg) {
    const lv95 = this._worldToLV95(wx, wz);
    this.el.telCoords.textContent = `E ${formatSwissInt(lv95.e)} / N ${formatSwissInt(lv95.n)}`;
    this.el.telElev.textContent = `${formatSwissInt(elevM)} m ü. M.`;
    this.el.telSlope.textContent = `${Math.round(slopeDeg)}°`;
  }

  _pushRendererParams() {
    if (!this.renderer) return;
    this.terrain.waterLevel = this.state.waterLevel;
    this.terrain.snowLine = this.state.snowLine;
    this.renderer.setParams({
      renderMode: this.state.renderMode,
      sunAzimuth: this.state.sunAzimuth,
      sunElevation: this.state.sunElevation,
      snowLine: this.state.snowLine,
      waterLevel: this.state.waterLevel,
      fogDensity: this.state.fogDensity,
      theme: this.state.theme,
      showPlinth: this.state.showPlinth,
      brushPreview:
        this.state.toolMode === 'sculpt' && this.state.brushPreview.active
          ? {
              active: true,
              wx: this.state.brushPreview.wx,
              wz: this.state.brushPreview.wz,
              radius: this.state.brushRadius
            }
          : { active: false, wx: 0, wz: 0, radius: this.state.brushRadius }
    });
  }

  _syncInspectorControls() {
    this.el.sunAz.value = String(this.state.sunAzimuth);
    this.el.sunAzVal.textContent = `${Math.round(this.state.sunAzimuth)}°`;

    this.el.sunEl.value = String(this.state.sunElevation);
    this.el.sunElVal.textContent = `${Math.round(this.state.sunElevation)}°`;

    this.el.snowLine.value = String(this.state.snowLine);
    this.el.snowVal.textContent = `${formatSwissInt(this._normToElevM(this.state.snowLine))} m ü. M.`;

    this.el.waterLevel.value = String(this.state.waterLevel);
    this.el.waterVal.textContent = `${formatSwissInt(this._normToElevM(this.state.waterLevel))} m ü. M.`;

    this.el.fogDensity.value = String(this.state.fogDensity);
    this.el.fogVal.textContent = `${Math.round(this.state.fogDensity * 100)}%`;

    this.el.brushRadius.value = String(this.state.brushRadius);
    this.el.brushRadiusVal.textContent = `${this.state.brushRadius.toFixed(1)} km`;

    this.el.brushStrength.value = String(this.state.brushStrength);
    this.el.brushStrengthVal.textContent = `${Math.round(this.state.brushStrength * 100)}%`;

    this.el.plinthToggle.checked = this.state.showPlinth;
    this.el.peaksToggle.checked = this.state.showPeaks;
    this.el.slopeLegendSection.classList.toggle('is-hidden', this.state.renderMode !== 'slope');

    this._syncSunPresetChips();
    this._syncCameraButtons();
    this._syncRouteControlsState();
  }

  _syncRegionButtons() {
    this.root.querySelectorAll('[data-region]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.region === this.state.presetId);
    });
    if (this.el.regionSelect) {
      this.el.regionSelect.value = this.state.presetId;
    }
  }

  _syncRenderModeButtons() {
    this.root.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === this.state.renderMode);
    });
    if (this.el.modeSelect) {
      this.el.modeSelect.value = this.state.renderMode;
    }
    this.el.slopeLegendSection.classList.toggle('is-hidden', this.state.renderMode !== 'slope');
  }

  _syncToolModeUI() {
    this.root.dataset.tool = this.state.toolMode;
    this.root.querySelectorAll('[data-tool-btn]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.toolBtn === this.state.toolMode);
    });
    const labels = { camera: 'Kamera', route: 'Route', sculpt: 'Formen' };
    this.el.toolSectionBadge.textContent = labels[this.state.toolMode] || 'Kamera';
    this.el.toolCameraPanel.classList.toggle('is-hidden', this.state.toolMode !== 'camera');
    this.el.toolRoutePanel.classList.toggle('is-hidden', this.state.toolMode !== 'route');
    this.el.toolSculptPanel.classList.toggle('is-hidden', this.state.toolMode !== 'sculpt');

    if (this.state.toolMode !== 'sculpt' && this.state.brushPreview.active) {
      this.state.brushPreview.active = false;
      this._pushRendererParams();
    }
    if (this.state.toolMode !== 'route' && this.state.routeStartGrid) {
      this.state.routeStartGrid = null;
      this.renderer.uploadRoute(this.state.route, this.state.routeHoverIndex);
      this._updateRouteHint();
    }
  }

  _syncSunPresetChips() {
    this.root.querySelectorAll('[data-sun-preset]').forEach((btn) => {
      const sp = SUN_PRESETS.find((item) => item.id === btn.dataset.sunPreset);
      const match =
        sp &&
        Math.abs(this.state.sunAzimuth - sp.azimuth) <= 2 &&
        Math.abs(this.state.sunElevation - sp.elevation) <= 2;
      btn.classList.toggle('is-active', Boolean(match));
    });
  }

  _syncCameraButtons() {
    this.root.querySelectorAll('[data-cam-preset]').forEach((btn) => {
      const active =
        this.state.cameraMode !== 'drone' &&
        this.state.cameraMode !== 'route' &&
        btn.dataset.camPreset === this.state.cameraPreset;
      btn.classList.toggle('is-active', active);
    });
    this.root.querySelectorAll('[data-cam-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.camMode === this.state.cameraMode);
    });

    const isFlyingRoute = this.state.cameraMode === 'route';
    this.el.flyRouteBtn.classList.toggle('action-btn--primary', isFlyingRoute);
    this.el.flyRouteLabel.textContent = isFlyingRoute ? 'Flug stoppen' : 'Route abfliegen';
    const iconSvg = this.el.flyRouteBtn.querySelector('svg');
    if (iconSvg) {
      iconSvg.outerHTML = icon(isFlyingRoute ? 'pause' : 'play', 12);
    }
  }

  _syncRouteControlsState() {
    const hasRoute = Boolean(this.state.route && this.state.route.found);
    this.el.camRouteBtn.disabled = !hasRoute;
    this.el.clearRouteBtn.disabled = !hasRoute && !this.state.routeStartGrid;
    this.el.exportSvgBtn.disabled = !hasRoute;
    this.el.routeDrawer.classList.toggle('is-hidden', !hasRoute);
    this._updateRouteHint();
  }

  _updateRouteHint() {
    if (!this.el.routeHint) return;
    if (this.state.routeStartGrid) {
      this.el.routeHint.textContent = 'Startpunkt gesetzt. Zielpunkt direkt im Gelände anklicken.';
    } else {
      this.el.routeHint.textContent = 'Zwei Punkte im Gelände anklicken, um Start und Ziel der A*-Route zu bestimmen.';
    }
  }

  _setInspectorOpen(open) {
    this.state.inspectorOpen = Boolean(open);
    this.root.classList.toggle('is-inspector-closed', !this.state.inspectorOpen);
    this.el.inspectorBtn.classList.toggle('is-active', this.state.inspectorOpen);
    this.el.inspectorBtn.setAttribute('aria-expanded', String(this.state.inspectorOpen));
  }

  _setRouteDrawerCollapsed(collapsed) {
    this.state.routeDrawerCollapsed = Boolean(collapsed);
    this.el.routeDrawer.classList.toggle('is-collapsed', this.state.routeDrawerCollapsed);
    this.el.toggleRouteDrawerBtn.innerHTML = icon(
      this.state.routeDrawerCollapsed ? 'chevron-up' : 'chevron-down',
      14
    );
    if (!this.state.routeDrawerCollapsed && this.profileChart) {
      requestAnimationFrame(() => {
        if (!this.isDisposed && this.profileChart) {
          this.profileChart.resize();
        }
      });
    }
  }

  _setTheme(theme) {
    this.state.theme = theme === 'light' ? 'light' : 'dark';
    this._applyThemeToDocument(this.state.theme);
    saveTheme(this.state.theme);
    this.el.themeBtn.innerHTML = icon(this.state.theme === 'dark' ? 'sun' : 'moon', 15);
    this._pushRendererParams();
    if (this.profileChart) {
      this.profileChart.setTheme(this.state.theme);
    }
  }

  _pickDryCellInBox(minGx, maxGx, minGz, maxGz, preferHigh = false) {
    const N = this.terrain.size;
    const minX = Math.max(6, Math.min(N - 7, Math.floor(minGx)));
    const maxX = Math.max(minX + 1, Math.min(N - 7, Math.floor(maxGx)));
    const minZ = Math.max(6, Math.min(N - 7, Math.floor(minGz)));
    const maxZ = Math.max(minZ + 1, Math.min(N - 7, Math.floor(maxGz)));

    let best = null;
    let bestScore = -Infinity;
    const waterThresh = this.state.waterLevel + 0.035;

    for (let gz = minZ; gz <= maxZ; gz += 3) {
      for (let gx = minX; gx <= maxX; gx += 3) {
        const h = this.terrain.heights[gz * N + gx];
        if (h <= waterThresh) continue;
        const [wx, , wz] = this.terrain.gridToWorld(gx, gz);
        const slope = this.terrain.sampleSlopeDeg(wx, wz);
        if (slope > 34) continue;
        const score = preferHigh
          ? h * 2.2 - slope * 0.015
          : (1 - Math.abs(h - (waterThresh + 0.14))) * 1.5 - slope * 0.025;
        if (score > bestScore) {
          bestScore = score;
          best = { gx, gz };
        }
      }
    }
    return best;
  }

  _computeDemoRoute({ silent = false } = {}) {
    const N = this.terrain.size;

    // Pick a scenic lower pass/valley start in the southern/western half
    const startCandidate =
      this._pickDryCellInBox(N * 0.14, N * 0.44, N * 0.56, N * 0.84, false) ||
      this._pickDryCellInBox(N * 0.10, N * 0.48, N * 0.15, N * 0.85, false);

    // Pick a dramatic high ridge/peak goal in the northern/eastern half
    let goalCandidate = null;
    if (this.peaks.length > 0) {
      // Find a prominent peak sufficiently separated from start
      for (const peak of this.peaks) {
        if (!startCandidate) {
          goalCandidate = { gx: peak.gx, gz: peak.gz };
          break;
        }
        const dist = Math.hypot(peak.gx - startCandidate.gx, peak.gz - startCandidate.gz);
        if (dist >= N * 0.30) {
          goalCandidate = { gx: peak.gx, gz: peak.gz };
          break;
        }
      }
    }
    if (!goalCandidate) {
      goalCandidate =
        this._pickDryCellInBox(N * 0.54, N * 0.86, N * 0.14, N * 0.48, true) ||
        this._pickDryCellInBox(N * 0.52, N * 0.88, N * 0.12, N * 0.88, true);
    }

    const start = startCandidate || { gx: Math.floor(N * 0.25), gz: Math.floor(N * 0.72) };
    const end = goalCandidate || { gx: Math.floor(N * 0.72), gz: Math.floor(N * 0.28) };

    const route = computeAlpineRoute(this.terrain, start, end);
    if (route && route.found) {
      this._applyRoute(route, { expandDesktop: true });
      if (!silent) {
        this._showToast(`Route berechnet: ${formatKm(route.distanceKm)}, ${formatDuration(route.sacTimeMin)}`);
      }
    } else if (!silent) {
      this._showToast('Keine begehbare Route zwischen diesen Punkten gefunden');
    }
  }

  _applyRoute(route, { expandDesktop = false } = {}) {
    this.state.route = route;
    this.state.routeStartGrid = null;
    this.state.routeHoverIndex = -1;

    this.renderer.uploadRoute(route, -1);
    this.camera.setRoutePath(route.points);

    this.el.routeDiff.textContent = route.difficulty || 'T2 Bergwandern';
    this.el.routeDist.textContent = formatKm(route.distanceKm);
    this.el.routeAscent.textContent = `+${formatSwissInt(route.ascentM)} m`;
    this.el.routeDescent.textContent = `-${formatSwissInt(route.descentM)} m`;
    this.el.routeMaxElev.textContent = `${formatSwissInt(route.maxElevM)} m`;
    this.el.routeMaxSlope.textContent = `${Math.round(route.maxSlopeDeg)}°`;
    this.el.routeTime.textContent = formatDuration(route.sacTimeMin);

    this._syncRouteControlsState();
    if (expandDesktop && !isMobileViewport()) {
      this._setRouteDrawerCollapsed(false);
    }

    if (this.profileChart) {
      this.profileChart.setRoute(route);
      requestAnimationFrame(() => {
        if (!this.isDisposed && this.profileChart) {
          this.profileChart.resize();
        }
      });
    }
  }

  _clearRoute({ silent = false } = {}) {
    this.state.route = null;
    this.state.routeStartGrid = null;
    this.state.routeHoverIndex = -1;

    if (this.state.cameraMode === 'route') {
      this.state.cameraMode = 'orbit';
      this.camera.setMode('orbit');
      this._syncCameraButtons();
    }

    this.renderer.uploadRoute(null, -1);
    this.camera.setRoutePath([]);
    if (this.profileChart) {
      this.profileChart.setRoute(null);
    }
    this._syncRouteControlsState();

    if (!silent) {
      this._showToast('Route entfernt');
    }
  }

  _recomputeActiveRouteIfPresent() {
    if (!this.state.route || !this.state.route.found || !this.state.route.points?.length) return;
    const pts = this.state.route.points;
    const first = pts[0];
    const last = pts[pts.length - 1];
    const updated = computeAlpineRoute(
      this.terrain,
      { gx: first.gx, gz: first.gz },
      { gx: last.gx, gz: last.gz }
    );
    if (updated && updated.found) {
      this._applyRoute(updated, { expandDesktop: false });
    }
  }

  _toggleRouteFlight() {
    if (!this.state.route || !this.state.route.found) return;
    if (this.state.cameraMode === 'route') {
      this.state.cameraMode = 'orbit';
      this.camera.setMode('orbit');
      this._showToast('Routenflug beendet');
    } else {
      this.camera.setRoutePath(this.state.route.points);
      this.state.cameraMode = 'route';
      this.camera.setMode('route');
      this._showToast('Routenflug gestartet');
    }
    this._syncCameraButtons();
  }

  _showToast(message) {
    if (!this.el.toast) return;
    this.el.toast.textContent = message;
    this.el.toast.classList.add('is-visible');
    if (this._toastTimer) window.clearTimeout(this._toastTimer);
    this._toastTimer = window.setTimeout(() => {
      if (!this.isDisposed && this.el.toast) {
        this.el.toast.classList.remove('is-visible');
      }
    }, 2600);
  }

  _bindUIEvents() {
    // Region preset buttons
    this.root.querySelectorAll('[data-region]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.region;
        if (id && id !== this.state.presetId) {
          this._loadPreset(id, { computeInitialRoute: Boolean(this.state.route) });
        }
      });
    });

    this.el.regionSelect.addEventListener('change', (ev) => {
      this._loadPreset(ev.target.value, { computeInitialRoute: Boolean(this.state.route) });
    });

    // Render mode buttons
    this.root.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.renderMode = btn.dataset.mode;
        this._syncRenderModeButtons();
        this._pushRendererParams();
      });
    });

    this.el.modeSelect.addEventListener('change', (ev) => {
      this.state.renderMode = ev.target.value;
      this._syncRenderModeButtons();
      this._pushRendererParams();
    });

    // Tool mode buttons (desktop + mobile)
    this.root.querySelectorAll('[data-tool-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.toolMode = btn.dataset.toolBtn;
        this._syncToolModeUI();
      });
    });

    // Theme toggle
    this.el.themeBtn.addEventListener('click', () => {
      this._setTheme(this.state.theme === 'dark' ? 'light' : 'dark');
    });

    // Inspector toggle & mobile sheet close
    this.el.inspectorBtn.addEventListener('click', () => {
      this._setInspectorOpen(!this.state.inspectorOpen);
    });
    this.el.closeSheetBtn.addEventListener('click', () => this._setInspectorOpen(false));
    this.el.sheetBackdrop.addEventListener('click', () => this._setInspectorOpen(false));

    // Sun quick presets
    this.root.querySelectorAll('[data-sun-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = SUN_PRESETS.find((item) => item.id === btn.dataset.sunPreset);
        if (!sp) return;
        this.state.sunAzimuth = sp.azimuth;
        this.state.sunElevation = sp.elevation;
        this._syncInspectorControls();
        this._pushRendererParams();
      });
    });

    // Climate & Sun sliders
    this.el.sunAz.addEventListener('input', (ev) => {
      this.state.sunAzimuth = Number(ev.target.value);
      this.el.sunAzVal.textContent = `${Math.round(this.state.sunAzimuth)}°`;
      this._syncSunPresetChips();
      this._pushRendererParams();
    });

    this.el.sunEl.addEventListener('input', (ev) => {
      this.state.sunElevation = Number(ev.target.value);
      this.el.sunElVal.textContent = `${Math.round(this.state.sunElevation)}°`;
      this._syncSunPresetChips();
      this._pushRendererParams();
    });

    this.el.snowLine.addEventListener('input', (ev) => {
      this.state.snowLine = Number(ev.target.value);
      this.el.snowVal.textContent = `${formatSwissInt(this._normToElevM(this.state.snowLine))} m ü. M.`;
      this._pushRendererParams();
    });

    this.el.waterLevel.addEventListener('input', (ev) => {
      this.state.waterLevel = Number(ev.target.value);
      this.el.waterVal.textContent = `${formatSwissInt(this._normToElevM(this.state.waterLevel))} m ü. M.`;
      this._pushRendererParams();
      this._refreshTerrainStats();
    });

    this.el.fogDensity.addEventListener('input', (ev) => {
      this.state.fogDensity = Number(ev.target.value);
      this.el.fogVal.textContent = `${Math.round(this.state.fogDensity * 100)}%`;
      this._pushRendererParams();
    });

    // Seed controls
    const applySeedFromInput = () => {
      const parsed = Math.max(1, Math.min(999999, Math.floor(Number(this.el.seedInput.value) || 1)));
      this.el.seedInput.value = String(parsed);
      this._loadPreset(this.state.presetId, {
        customSeed: parsed,
        silent: true,
        computeInitialRoute: Boolean(this.state.route)
      });
      this._showToast(`Gelände mit Seed ${parsed} erzeugt`);
    };

    this.el.seedInput.addEventListener('change', applySeedFromInput);
    this.el.seedInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        applySeedFromInput();
      }
    });

    this.el.randomSeedBtn.addEventListener('click', () => {
      const nextSeed = 1000 + Math.floor(Math.random() * 89999);
      this.el.seedInput.value = String(nextSeed);
      this._loadPreset(this.state.presetId, {
        customSeed: nextSeed,
        silent: true,
        computeInitialRoute: Boolean(this.state.route)
      });
      this._showToast(`Neuer Seed: ${nextSeed}`);
    });

    // Hydraulic erosion button
    this.el.erodeBtn.addEventListener('click', () => {
      const t0 = performance.now();
      this.terrain.runHydraulicErosion(25000);
      const dtMs = Math.round(performance.now() - t0);
      this.state.totalErosionDrops = Number.isFinite(this.terrain.totalErosionDrops)
        ? this.terrain.totalErosionDrops
        : this.state.totalErosionDrops + 25000;
      this.renderer.uploadTerrain(this.terrain);
      this._refreshPeaks();
      this._refreshTerrainStats();
      this._recomputeActiveRouteIfPresent();
      this._showToast(`Erosion abgeschlossen (+25'000 Tropfen, ${dtMs} ms)`);
    });

    // Display toggles
    this.el.plinthToggle.addEventListener('change', (ev) => {
      this.state.showPlinth = ev.target.checked;
      this._pushRendererParams();
    });

    this.el.peaksToggle.addEventListener('change', (ev) => {
      this.state.showPeaks = ev.target.checked;
      this.el.peaksLayer.style.display = this.state.showPeaks ? '' : 'none';
    });

    // Camera presets & flight modes
    this.root.querySelectorAll('[data-cam-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.camPreset;
        this.state.cameraPreset = preset;
        this.state.cameraMode = preset === 'map' ? 'ortho' : 'orbit';
        this.camera.setPreset(preset);
        this._syncCameraButtons();
      });
    });

    this.root.querySelectorAll('[data-cam-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.camMode;
        if (mode === 'route') {
          this._toggleRouteFlight();
          return;
        }
        if (this.state.cameraMode === mode) {
          this.state.cameraMode = 'orbit';
          this.camera.setMode('orbit');
        } else {
          this.state.cameraMode = mode;
          this.camera.setMode(mode);
        }
        this._syncCameraButtons();
      });
    });

    this.el.resetCamBtn.addEventListener('click', () => {
      this.state.cameraMode = 'orbit';
      this.state.cameraPreset = 'perspective';
      this.camera.reset();
      this._syncCameraButtons();
    });

    // Route tool buttons
    this.el.demoRouteBtn.addEventListener('click', () => {
      this._computeDemoRoute({ silent: false });
    });

    this.el.clearRouteBtn.addEventListener('click', () => {
      this._clearRoute({ silent: false });
    });

    // Route drawer actions
    this.el.flyRouteBtn.addEventListener('click', () => this._toggleRouteFlight());
    this.el.routeSvgBtn.addEventListener('click', () => this._exportSvg());
    this.el.toggleRouteDrawerBtn.addEventListener('click', () => {
      this._setRouteDrawerCollapsed(!this.state.routeDrawerCollapsed);
    });
    this.el.closeRouteBtn.addEventListener('click', () => this._clearRoute({ silent: true }));

    // Sculpt brush options
    this.root.querySelectorAll('[data-brush-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.brushMode = btn.dataset.brushMode;
        this.root.querySelectorAll('[data-brush-mode]').forEach((el) => {
          el.classList.toggle('is-active', el.dataset.brushMode === this.state.brushMode);
        });
      });
    });

    this.el.brushRadius.addEventListener('input', (ev) => {
      this.state.brushRadius = Number(ev.target.value);
      this.el.brushRadiusVal.textContent = `${this.state.brushRadius.toFixed(1)} km`;
      this._pushRendererParams();
    });

    this.el.brushStrength.addEventListener('input', (ev) => {
      this.state.brushStrength = Number(ev.target.value);
      this.el.brushStrengthVal.textContent = `${Math.round(this.state.brushStrength * 100)}%`;
    });

    // Export actions
    this.el.exportObjBtn.addEventListener('click', () => {
      const preset = this._getPreset(this.state.presetId);
      const filename = `alpen-${preset.id}-${this.terrain.seed}.obj`;
      exportTerrainOBJ(this.terrain, filename);
      this._showToast(`3D-Modell exportiert (${filename})`);
    });

    this.el.exportPngBtn.addEventListener('click', () => {
      const preset = this._getPreset(this.state.presetId);
      const filename = `alpen-${preset.id}-poster.png`;
      exportPosterPNG(this.renderer, this.terrain, this.state.route, this.camera.getTelemetry(), filename);
      this._showToast(`Karten-Poster exportiert (${filename})`);
    });

    this.el.exportSvgBtn.addEventListener('click', () => this._exportSvg());

    // Keyboard shortcuts
    this._onKeyDown = (ev) => {
      const tag = ev.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (ev.key === '1') this._setRenderModeByKey('alpin');
      else if (ev.key === '2') this._setRenderModeByKey('swisstopo');
      else if (ev.key === '3') this._setRenderModeByKey('slope');
      else if (ev.key === '4') this._setRenderModeByKey('hypsometric');
      else if (ev.key === 'r' || ev.key === 'R') {
        this.state.cameraMode = 'orbit';
        this.state.cameraPreset = 'perspective';
        this.camera.reset();
        this._syncCameraButtons();
      } else if (ev.key === 'Escape') {
        if (isMobileViewport() && this.state.inspectorOpen) {
          this._setInspectorOpen(false);
        } else if (this.state.routeStartGrid) {
          this.state.routeStartGrid = null;
          this.renderer.uploadRoute(this.state.route, this.state.routeHoverIndex);
          this._updateRouteHint();
          this._showToast('Startpunkt zurückgesetzt');
        } else if (this.state.cameraMode === 'drone' || this.state.cameraMode === 'route') {
          this.state.cameraMode = 'orbit';
          this.camera.setMode('orbit');
          this._syncCameraButtons();
        }
      }
    };
    window.addEventListener('keydown', this._onKeyDown);
  }

  _setRenderModeByKey(mode) {
    this.state.renderMode = mode;
    this._syncRenderModeButtons();
    this._pushRendererParams();
  }

  _exportSvg() {
    if (!this.state.route || !this.state.route.found) return;
    const preset = this._getPreset(this.state.presetId);
    const filename = `alpen-${preset.id}-hoehenprofil.svg`;
    exportProfileSVG(this.state.route, preset.name, filename);
    this._showToast(`Höhenprofil exportiert (${filename})`);
  }

  _raycastClientPoint(clientX, clientY) {
    if (!this._lastCameraState || !this._vpWidth || !this._vpHeight) return null;
    const rect = this.el.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ndcX = (x / rect.width) * 2 - 1;
    const ndcY = 1 - (y / rect.height) * 2;
    const ray = unprojectRay(ndcX, ndcY, this._lastCameraState.invViewProj);
    if (!ray) return null;
    return this.terrain.raycast(ray.origin, ray.dir);
  }

  _applySculptAtHit(hit) {
    if (!hit) return;
    const modified = this.terrain.applyBrush(hit.x, hit.z, {
      mode: this.state.brushMode,
      radius: this.state.brushRadius,
      strength: this.state.brushStrength * 0.55
    });
    if (modified) {
      this._sculptDirty = true;
      this.renderer.uploadTerrain(this.terrain);
    }
  }

  _handleRouteClick(hit) {
    if (!hit) {
      this._showToast('Bitte direkt auf das Gelände klicken');
      return;
    }

    if (!this.state.routeStartGrid) {
      this.state.routeStartGrid = { gx: hit.gx, gz: hit.gz };
      this.renderer.uploadRoute(
        {
          found: false,
          points: [{ gx: hit.gx, gz: hit.gz, wx: hit.x, wy: hit.y, wz: hit.z }]
        },
        -1
      );
      this._syncRouteControlsState();
      this._showToast(`Startpunkt gesetzt (${formatSwissInt(hit.elevM)} m) – Zielpunkt wählen`);
      return;
    }

    const start = this.state.routeStartGrid;
    const end = { gx: hit.gx, gz: hit.gz };
    const distGrid = Math.hypot(end.gx - start.gx, end.gz - start.gz);
    if (distGrid < 4) {
      this._showToast('Zielpunkt bitte weiter vom Startpunkt entfernt wählen');
      return;
    }

    const result = computeAlpineRoute(this.terrain, start, end);
    if (result && result.found) {
      this._applyRoute(result, { expandDesktop: true });
      this._showToast(`Route berechnet: ${formatKm(result.distanceKm)}, ${formatDuration(result.sacTimeMin)}`);
    } else {
      this.state.routeStartGrid = null;
      this._syncRouteControlsState();
      this._showToast('Keine begehbare Route zwischen diesen Punkten gefunden');
    }
  }

  _cancelAutomatedFlightOnUserInput() {
    if (this.state.cameraMode === 'drone' || this.state.cameraMode === 'route') {
      this.state.cameraMode = 'orbit';
      this.camera.setMode('orbit');
      this._syncCameraButtons();
    }
  }

  _bindCanvasEvents() {
    const canvas = this.el.canvas;

    canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

    canvas.addEventListener('pointerdown', (ev) => {
      canvas.setPointerCapture(ev.pointerId);
      this._activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, button: ev.button });

      if (this._activePointers.size === 2) {
        this._isSculpting = false;
        const pts = Array.from(this._activePointers.values());
        this._lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this._lastPinchMid = {
          x: (pts[0].x + pts[1].x) * 0.5,
          y: (pts[0].y + pts[1].y) * 0.5
        };
        return;
      }

      this._dragOrigin = { x: ev.clientX, y: ev.clientY, button: ev.button, shift: ev.shiftKey };
      this._lastPointer = { x: ev.clientX, y: ev.clientY };
      this._pointerMoved = false;

      if (this.state.toolMode === 'sculpt' && ev.button === 0 && !ev.shiftKey) {
        const hit = this._raycastClientPoint(ev.clientX, ev.clientY);
        if (hit) {
          this._isSculpting = true;
          this.state.brushPreview = { active: true, wx: hit.x, wz: hit.z, radius: this.state.brushRadius };
          this._pushRendererParams();
          this._applySculptAtHit(hit);
        }
      }
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (this._activePointers.has(ev.pointerId)) {
        this._activePointers.set(ev.pointerId, {
          ...this._activePointers.get(ev.pointerId),
          x: ev.clientX,
          y: ev.clientY
        });
      }

      // Two-finger touch pinch-zoom & pan
      if (this._activePointers.size === 2) {
        const pts = Array.from(this._activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mid = {
          x: (pts[0].x + pts[1].x) * 0.5,
          y: (pts[0].y + pts[1].y) * 0.5
        };

        if (this._lastPinchDist > 0) {
          this._cancelAutomatedFlightOnUserInput();
          const deltaDist = this._lastPinchDist - dist;
          this.camera.zoom(deltaDist * 0.0055);
          if (this._lastPinchMid) {
            const dx = mid.x - this._lastPinchMid.x;
            const dy = mid.y - this._lastPinchMid.y;
            this.camera.pan(-dx * 0.009, dy * 0.009);
          }
        }
        this._lastPinchDist = dist;
        this._lastPinchMid = mid;
        return;
      }

      // Live raycast for telemetry & sculpt brush reticle (throttled when idle)
      const now = performance.now();
      if (this._isSculpting) {
        const hit = this._raycastClientPoint(ev.clientX, ev.clientY);
        if (hit) {
          this.state.brushPreview = { active: true, wx: hit.x, wz: hit.z, radius: this.state.brushRadius };
          this._pushRendererParams();
          this._applySculptAtHit(hit);
          this._renderCursorTelemetry(hit.x, hit.z, hit.elevM, hit.slopeDeg);
        }
        return;
      }

      if (this._activePointers.size === 1 && this._lastPointer && this._dragOrigin) {
        const dx = ev.clientX - this._lastPointer.x;
        const dy = ev.clientY - this._lastPointer.y;
        const totalMove = Math.hypot(ev.clientX - this._dragOrigin.x, ev.clientY - this._dragOrigin.y);
        if (totalMove > 5) this._pointerMoved = true;

        const isPan = this._dragOrigin.button === 2 || this._dragOrigin.button === 1 || this._dragOrigin.shift || ev.shiftKey;
        if (this.state.toolMode === 'camera' || this._pointerMoved) {
          this._cancelAutomatedFlightOnUserInput();
          if (isPan) {
            this.camera.pan(-dx * 0.014, dy * 0.014);
          } else {
            this.camera.orbit(-dx * 0.0065, dy * 0.0055);
          }
        }
        this._lastPointer = { x: ev.clientX, y: ev.clientY };
        return;
      }

      // Hover over canvas without dragging
      if (now - this._lastTelemetryUpdate > 40) {
        this._lastTelemetryUpdate = now;
        const hit = this._raycastClientPoint(ev.clientX, ev.clientY);
        if (hit) {
          this._renderCursorTelemetry(hit.x, hit.z, hit.elevM, hit.slopeDeg);
          if (this.state.toolMode === 'sculpt') {
            this.state.brushPreview = { active: true, wx: hit.x, wz: hit.z, radius: this.state.brushRadius };
            this._pushRendererParams();
          }
        } else if (this.state.toolMode === 'sculpt' && this.state.brushPreview.active) {
          this.state.brushPreview.active = false;
          this._pushRendererParams();
        }
      }
    });

    const handlePointerEnd = (ev) => {
      if (canvas.hasPointerCapture(ev.pointerId)) {
        try {
          canvas.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore release mismatch
        }
      }

      const wasSingle = this._activePointers.size === 1;
      const wasLeftClick = this._dragOrigin && this._dragOrigin.button === 0 && !this._dragOrigin.shift;
      this._activePointers.delete(ev.pointerId);

      if (this._activePointers.size < 2) {
        this._lastPinchDist = 0;
        this._lastPinchMid = null;
      }

      if (this._isSculpting) {
        this._isSculpting = false;
        if (this._sculptDirty) {
          this._sculptDirty = false;
          this._refreshPeaks();
          this._refreshTerrainStats();
          this._recomputeActiveRouteIfPresent();
        }
        return;
      }

      if (wasSingle && wasLeftClick && !this._pointerMoved && this.state.toolMode === 'route') {
        const hit = this._raycastClientPoint(ev.clientX, ev.clientY);
        this._handleRouteClick(hit);
      }

      if (this._activePointers.size === 0) {
        this._dragOrigin = null;
        this._lastPointer = null;
      }
    };

    canvas.addEventListener('pointerup', handlePointerEnd);
    canvas.addEventListener('pointercancel', handlePointerEnd);
    canvas.addEventListener('pointerleave', () => {
      if (this.state.brushPreview.active && !this._isSculpting) {
        this.state.brushPreview.active = false;
        this._pushRendererParams();
      }
    });

    canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        this._cancelAutomatedFlightOnUserInput();
        const delta = Math.sign(ev.deltaY) * Math.min(Math.abs(ev.deltaY), 120) * 0.0015;
        this.camera.zoom(delta);
      },
      { passive: false }
    );
  }

  _resizeViewport() {
    if (this.isDisposed || !this.el.viewportStage || !this.renderer) return;
    const rect = this.el.viewportStage.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._vpWidth = w;
    this._vpHeight = h;
    const nowMobile = isMobileViewport();
    if (this._wasMobile === false && nowMobile && this.state.inspectorOpen) {
      this._setInspectorOpen(false);
    }
    this._wasMobile = nowMobile;
    this.renderer.resize(w, h, dpr);
  }

  _bindResizeAndLifecycle() {
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        if (this.isDisposed) return;
        if (this._resizeRafId) cancelAnimationFrame(this._resizeRafId);
        this._resizeRafId = requestAnimationFrame(() => {
          this._resizeRafId = 0;
          if (this.isDisposed) return;
          this._resizeViewport();
        });
      });
      this._resizeObserver.observe(this.el.viewportStage);
    }

    this._onBeforeUnload = () => this.destroy();
    window.addEventListener('beforeunload', this._onBeforeUnload);
  }

  _updatePeakLabels(cameraState) {
    if (!this.state.showPeaks || !this.peaks.length || !cameraState) return;
    const w = this._vpWidth;
    const h = this._vpHeight;
    const mobile = isMobileViewport();

    // Safe screen margins to avoid colliding with top bar, right inspector, and bottom HUD
    const marginTop = mobile ? 96 : 70;
    const marginLeft = 56;
    const marginRight = !mobile && this.state.inspectorOpen ? 316 : 56;
    const marginBottom = this.state.route ? (mobile ? 148 : 196) : (mobile ? 116 : 84);

    const placedBoxes = [];
    const labelW = mobile ? 108 : 132;
    const labelH = 38;

    for (let i = 0; i < this.peaks.length; i += 1) {
      const peak = this.peaks[i];
      const node = this.peakNodes[i];
      if (!node) continue;

      const proj = projectPoint([peak.wx, peak.wy, peak.wz], cameraState.viewProj, w, h);
      const inBounds =
        proj.visible &&
        proj.x >= marginLeft &&
        proj.x <= w - marginRight &&
        proj.y >= marginTop &&
        proj.y <= h - marginBottom;

      if (!inBounds) {
        node.classList.remove('is-visible');
        continue;
      }

      const bx0 = proj.x - labelW * 0.5;
      const by0 = proj.y - labelH;
      const bx1 = bx0 + labelW;
      const by1 = proj.y + 4;

      let overlaps = false;
      for (let j = 0; j < placedBoxes.length; j += 1) {
        const b = placedBoxes[j];
        if (bx0 < b.x1 && bx1 > b.x0 && by0 < b.y1 && by1 > b.y0) {
          overlaps = true;
          break;
        }
      }

      if (overlaps) {
        node.classList.remove('is-visible');
        continue;
      }

      placedBoxes.push({ x0: bx0, y0: by0, x1: bx1, y1: by1 });
      node.style.transform = `translate3d(${Math.round(proj.x)}px, ${Math.round(proj.y)}px, 0) translate(-50%, -100%)`;
      node.classList.add('is-visible');
    }
  }

  _startLoop() {
    this._lastFrameTs = performance.now();
    const tick = (now) => {
      if (this.isDisposed) return;
      this._rafLoopId = requestAnimationFrame(tick);

      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastFrameTs) / 1000));
      this._lastFrameTs = now;

      this.camera.update(dt);
      const aspect = this._vpWidth / Math.max(1, this._vpHeight);
      const cameraState = this.camera.getMatrices(aspect);
      this._lastCameraState = cameraState;

      this.renderer.render(cameraState, now * 0.001);
      this._updatePeakLabels(cameraState);

      this._fpsAccum += dt;
      this._fpsFrames += 1;
      if (this._fpsAccum >= 0.5) {
        const fps = Math.round(this._fpsFrames / this._fpsAccum);
        this.state.fps = fps;
        this.el.telFps.textContent = `${fps} FPS`;
        this._fpsAccum = 0;
        this._fpsFrames = 0;
      }
    };
    this._rafLoopId = requestAnimationFrame(tick);
  }

  destroy() {
    if (this.isDisposed) return;
    this.isDisposed = true;
    if (this._rafLoopId) cancelAnimationFrame(this._rafLoopId);
    if (this._resizeRafId) cancelAnimationFrame(this._resizeRafId);
    if (this._toastTimer) window.clearTimeout(this._toastTimer);
    if (this._resizeObserver) this._resizeObserver.disconnect();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('beforeunload', this._onBeforeUnload);
    if (this.profileChart) this.profileChart.destroy();
    if (this.renderer) this.renderer.destroy();
  }
}

function boot() {
  const root = document.getElementById('app');
  if (!root) return;
  window.__ALPEN_APP__ = new AlpenApp(root);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
