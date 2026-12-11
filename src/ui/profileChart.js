/* ALPEN – High-DPI Canvas 2D Elevation Profile Chart (Swiss Cartographic Style) */

function formatSwissInt(value) {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

function chooseStep(span) {
  if (span <= 250) return 50;
  if (span <= 600) return 100;
  if (span <= 1400) return 250;
  return 500;
}

const PALETTE = {
  dark: {
    grid: 'rgba(244, 244, 240, 0.09)',
    axis: 'rgba(244, 244, 240, 0.22)',
    text: '#8D919A',
    textStrong: '#F2F1EC',
    accent: '#E85038',
    fillTop: 'rgba(232, 80, 56, 0.24)',
    fillBottom: 'rgba(232, 80, 56, 0.02)',
    crosshair: 'rgba(242, 241, 236, 0.45)',
    calloutBg: 'rgba(20, 22, 26, 0.94)',
    calloutBorder: 'rgba(244, 244, 240, 0.22)',
    dotStroke: '#121416'
  },
  light: {
    grid: 'rgba(24, 24, 27, 0.08)',
    axis: 'rgba(24, 24, 27, 0.22)',
    text: '#686A72',
    textStrong: '#18181A',
    accent: '#D9381E',
    fillTop: 'rgba(217, 56, 30, 0.18)',
    fillBottom: 'rgba(217, 56, 30, 0.02)',
    crosshair: 'rgba(24, 24, 27, 0.42)',
    calloutBg: 'rgba(248, 246, 241, 0.96)',
    calloutBorder: 'rgba(24, 24, 27, 0.18)',
    dotStroke: '#F8F6F1'
  }
};

export class ElevationProfileChart {
  constructor(canvas, { onHoverPoint } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onHoverPoint = typeof onHoverPoint === 'function' ? onHoverPoint : null;
    this.route = null;
    this.theme = 'dark';
    this.hoverIndex = -1;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this._isDisposed = false;
    this._rafId = 0;
    this._plot = { left: 48, right: 12, top: 10, bottom: 20, width: 1, height: 1 };

    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerLeave = this._handlePointerLeave.bind(this);

    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerdown', this._onPointerMove);
    this.canvas.addEventListener('pointerleave', this._onPointerLeave);

    if (typeof ResizeObserver !== 'undefined') {
      const target = this.canvas.parentElement || this.canvas;
      this._resizeObserver = new ResizeObserver(() => {
        if (this._isDisposed) return;
        if (this._rafId) cancelAnimationFrame(this._rafId);
        this._rafId = requestAnimationFrame(() => {
          this._rafId = 0;
          if (this._isDisposed) return;
          this.resize();
        });
      });
      this._resizeObserver.observe(target);
    }

    this.resize();
  }

  setRoute(route) {
    this.route = route && route.found && Array.isArray(route.points) && route.points.length >= 2
      ? route
      : null;
    this.hoverIndex = -1;
    this._draw();
  }

  setTheme(theme) {
    this.theme = theme === 'light' ? 'light' : 'dark';
    this._draw();
  }

  resize() {
    if (this._isDisposed) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(0, Math.floor(rect.width));
    const h = Math.max(0, Math.floor(rect.height));
    if (w === 0 || h === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.width === w && this.height === h && this.dpr === dpr) {
      this._draw();
      return;
    }

    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this._draw();
  }

  _handlePointerMove(ev) {
    if (!this.route || !this.width) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const { left, width } = this._plot;
    if (width <= 0) return;

    const t = Math.max(0, Math.min(1, (x - left) / width));
    const points = this.route.points;
    const totalDist = Math.max(0.0001, this.route.distanceKm || points[points.length - 1].distKm || 1);
    const targetDist = t * totalDist;

    let bestIdx = 0;
    let bestErr = Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const err = Math.abs((points[i].distKm ?? (i / (points.length - 1)) * totalDist) - targetDist);
      if (err < bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }

    if (bestIdx !== this.hoverIndex) {
      this.hoverIndex = bestIdx;
      this._draw();
      if (this.onHoverPoint) this.onHoverPoint(bestIdx);
    }
  }

  _handlePointerLeave() {
    if (this.hoverIndex !== -1) {
      this.hoverIndex = -1;
      this._draw();
      if (this.onHoverPoint) this.onHoverPoint(-1);
    }
  }

  _draw() {
    if (this._isDisposed || !this.ctx || !this.width || !this.height) return;
    const ctx = this.ctx;
    const p = PALETTE[this.theme] || PALETTE.dark;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, this.width, this.height);

    if (!this.route) {
      ctx.fillStyle = p.text;
      ctx.font = '11px "Inter", "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Zwei Punkte im Gelände wählen, um das Höhenprofil zu berechnen', this.width / 2, this.height / 2);
      ctx.restore();
      return;
    }

    const points = this.route.points;
    const totalDist = Math.max(0.05, this.route.distanceKm || points[points.length - 1].distKm || 1);
    let minE = Infinity;
    let maxE = -Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const e = points[i].elevM;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }

    const rawSpan = Math.max(120, maxE - minE);
    const step = chooseStep(rawSpan);
    const axisMin = Math.floor((minE - rawSpan * 0.12) / step) * step;
    const axisMax = Math.ceil((maxE + rawSpan * 0.12) / step) * step;
    const axisSpan = Math.max(step, axisMax - axisMin);

    const padLeft = 48;
    const padRight = 10;
    const padTop = 8;
    const padBottom = 18;
    const plotW = Math.max(10, this.width - padLeft - padRight);
    const plotH = Math.max(10, this.height - padTop - padBottom);
    this._plot = { left: padLeft, right: padRight, top: padTop, bottom: padBottom, width: plotW, height: plotH };

    const xOf = (pt, idx) => {
      const d = typeof pt.distKm === 'number' ? pt.distKm : (idx / (points.length - 1)) * totalDist;
      return padLeft + (d / totalDist) * plotW;
    };
    const yOf = (elevM) => padTop + (1 - (elevM - axisMin) / axisSpan) * plotH;

    // Horizontal elevation gridlines
    ctx.font = '10px "JetBrains Mono", "Consolas", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let elev = axisMin; elev <= axisMax + 0.01; elev += step) {
      const y = Math.round(yOf(elev)) + 0.5;
      if (y < padTop - 1 || y > padTop + plotH + 1) continue;
      ctx.strokeStyle = elev === axisMin ? p.axis : p.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      ctx.fillStyle = p.text;
      ctx.fillText(`${formatSwissInt(elev)} m`, padLeft - 6, y);
    }

    // Distance ticks along bottom axis
    const tickCount = plotW < 240 ? 3 : plotW < 420 ? 4 : 5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = p.text;
    for (let i = 0; i <= tickCount; i += 1) {
      const frac = i / tickCount;
      const x = padLeft + frac * plotW;
      const distVal = (frac * totalDist).toFixed(1);
      if (i === 0) ctx.textAlign = 'left';
      else if (i === tickCount) ctx.textAlign = 'right';
      else ctx.textAlign = 'center';
      ctx.fillText(`${distVal} km`, x, padTop + plotH + 4);
    }

    // Filled silhouette under elevation curve
    const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
    grad.addColorStop(0, p.fillTop);
    grad.addColorStop(1, p.fillBottom);

    ctx.beginPath();
    ctx.moveTo(xOf(points[0], 0), padTop + plotH);
    for (let i = 0; i < points.length; i += 1) {
      ctx.lineTo(xOf(points[i], i), yOf(points[i].elevM));
    }
    ctx.lineTo(xOf(points[points.length - 1], points.length - 1), padTop + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Primary alpine ridge stroke
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 1) {
      const px = xOf(points[i], i);
      const py = yOf(points[i].elevM);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 1.75;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // Start & End markers
    const first = points[0];
    const last = points[points.length - 1];
    for (const [pt, idx] of [[first, 0], [last, points.length - 1]]) {
      ctx.beginPath();
      ctx.arc(xOf(pt, idx), yOf(pt.elevM), 3, 0, Math.PI * 2);
      ctx.fillStyle = p.accent;
      ctx.fill();
      ctx.strokeStyle = p.dotStroke;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // Interactive Hover Crosshair & Swiss Survey Callout
    if (this.hoverIndex >= 0 && this.hoverIndex < points.length) {
      const hp = points[this.hoverIndex];
      const hx = xOf(hp, this.hoverIndex);
      const hy = yOf(hp.elevM);

      ctx.strokeStyle = p.crosshair;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(hx) + 0.5, padTop);
      ctx.lineTo(Math.round(hx) + 0.5, padTop + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fillStyle = p.accent;
      ctx.fill();
      ctx.strokeStyle = p.dotStroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const distLabel = `${(hp.distKm ?? 0).toFixed(2)} km`;
      const elevLabel = `${formatSwissInt(hp.elevM)} m`;
      const slopeLabel = `${Math.round(hp.slopeDeg ?? 0)}°`;
      const text = `${elevLabel}  |  ${distLabel}  |  ${slopeLabel}`;

      ctx.font = '10px "JetBrains Mono", "Consolas", monospace';
      const tw = ctx.measureText(text).width;
      const boxW = tw + 14;
      const boxH = 20;
      let bx = hx + 8;
      if (bx + boxW > this.width - 4) bx = hx - boxW - 8;
      if (bx < padLeft + 2) bx = padLeft + 2;
      const by = Math.max(padTop + 2, Math.min(padTop + plotH - boxH - 2, hy - boxH / 2));

      ctx.fillStyle = p.calloutBg;
      ctx.strokeStyle = p.calloutBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = p.textStrong;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + 7, by + boxH / 2 + 0.5);
    }

    ctx.restore();
  }

  destroy() {
    this._isDisposed = true;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerdown', this._onPointerMove);
    this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
  }
}
