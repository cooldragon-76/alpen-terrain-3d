// Smooth spring-damped 3D alpine camera with Orbit, Ortho, Drone, and Route modes.
// Coordinate system: +X East, +Y Up, -Z North (1 world unit = 1.0 km).

import {
  clamp,
  lerp,
  vec3,
  sub3,
  cross3,
  len3,
  norm3,
  mat4LookAt,
  mat4Perspective,
  mat4Ortho,
  mat4Multiply,
  mat4Invert,
} from './math3d.js';

const MIN_ELEVATION = 0.11; // ~6.3 deg above horizon
const MAX_ELEVATION = 1.545; // ~88.5 deg (strictly avoids gimbal singularity)
const MIN_DISTANCE = 2.6;
const MAX_DISTANCE = 26.0;
const DEG_TO_RAD = Math.PI / 180.0;
const RAD_TO_DEG = 180.0 / Math.PI;
const WORLD_HEIGHT_SCALE = 3.2;
const MIN_ELEV_M = 800;
const ELEV_SPAN_M = 3400;

const CAMERA_PRESETS = {
  perspective: {
    mode: 'orbit',
    azimuth: 0.58,
    elevation: 0.50,
    distance: 11.4,
    target: [0.0, 1.05, 0.0],
  },
  northface: {
    mode: 'orbit',
    azimuth: 2.86,
    elevation: 0.33,
    distance: 9.6,
    target: [0.0, 1.20, 0.0],
  },
  map: {
    mode: 'ortho',
    azimuth: 0.0,
    elevation: 1.545,
    distance: 13.0,
    target: [0.0, 0.90, 0.0],
  },
  valley: {
    mode: 'orbit',
    azimuth: -0.44,
    elevation: 0.22,
    distance: 7.4,
    target: [0.0, 1.32, -0.25],
  },
};

function shortestAngleTarget(current, desired) {
  const delta = Math.atan2(Math.sin(desired - current), Math.cos(desired - current));
  return current + delta;
}

export class AlpineCamera {
  constructor() {
    this.mode = 'orbit';
    this.fovRad = 42.0 * DEG_TO_RAD;
    this.damping = 9.5;

    const p = CAMERA_PRESETS.perspective;
    this.azimuth = p.azimuth;
    this.elevation = p.elevation;
    this.distance = p.distance;
    this.target = vec3(p.target[0], p.target[1], p.target[2]);

    this.targetAzimuth = p.azimuth;
    this.targetElevation = p.elevation;
    this.targetDistance = p.distance;
    this.targetGoal = vec3(p.target[0], p.target[1], p.target[2]);

    this._dronePhase = p.azimuth;
    this._routePoints = [];
    this._routeCumDist = null;
    this._routeTotalDist = 0;
    this._routeProgress = 0;
    this._routeEye = this._computeSphericalEye();
    this._routeTarget = vec3(this.target[0], this.target[1], this.target[2]);
    this._routeInitialized = false;
  }

  _computeSphericalEye() {
    const cosEl = Math.cos(this.elevation);
    const sinEl = Math.sin(this.elevation);
    return [
      this.target[0] + this.distance * cosEl * Math.sin(this.azimuth),
      this.target[1] + this.distance * sinEl,
      this.target[2] + this.distance * cosEl * Math.cos(this.azimuth),
    ];
  }

  _syncSphericalFromEyeTarget(eye, target) {
    const offset = sub3(eye, target);
    const dist = Math.max(0.5, len3(offset));
    const az = Math.atan2(offset[0], offset[2]);
    const el = clamp(Math.asin(clamp(offset[1] / dist, -0.999, 0.999)), MIN_ELEVATION, MAX_ELEVATION);

    this.azimuth = az;
    this.targetAzimuth = az;
    this.elevation = el;
    this.targetElevation = el;
    this.distance = clamp(dist, MIN_DISTANCE, MAX_DISTANCE);
    this.targetDistance = this.distance;
    this.target = vec3(target[0], target[1], target[2]);
    this.targetGoal = vec3(target[0], target[1], target[2]);
  }

  setMode(mode) {
    const valid = mode === 'orbit' || mode === 'ortho' || mode === 'drone' || mode === 'route';
    if (!valid) return;

    const prevMode = this.mode;
    this.mode = mode;

    if (mode === 'drone') {
      this._dronePhase = this.azimuth;
    } else if (mode === 'route') {
      this._routeEye = this._computeSphericalEye();
      this._routeTarget = vec3(this.target[0], this.target[1], this.target[2]);
      this._routeInitialized = true;
      if (prevMode !== 'route') {
        this._routeProgress = 0;
      }
    } else if (mode === 'ortho') {
      if (this.targetElevation < 1.25) {
        this.targetElevation = 1.545;
        this.targetAzimuth = shortestAngleTarget(this.azimuth, 0.0);
        this.targetDistance = clamp(this.targetDistance, 9.0, 15.0);
      }
    } else if (mode === 'orbit' && prevMode === 'ortho' && this.targetElevation > 1.35) {
      this.targetElevation = CAMERA_PRESETS.perspective.elevation;
    }
  }

  setPreset(name) {
    if (name === 'drone') {
      this.setMode('drone');
      return;
    }
    if (name === 'route') {
      this.setMode('route');
      return;
    }
    const preset = CAMERA_PRESETS[name] || CAMERA_PRESETS.perspective;
    this.mode = preset.mode;
    this.targetAzimuth = shortestAngleTarget(this.azimuth, preset.azimuth);
    this.targetElevation = preset.elevation;
    this.targetDistance = preset.distance;
    this.targetGoal = vec3(preset.target[0], preset.target[1], preset.target[2]);
    this._routeInitialized = false;
  }

  orbit(deltaAz, deltaEl) {
    if (this.mode === 'drone' || this.mode === 'route') {
      this.mode = 'orbit';
      this._routeInitialized = false;
    }
    this.targetAzimuth += Number.isFinite(deltaAz) ? deltaAz : 0;
    this.targetElevation = clamp(
      this.targetElevation + (Number.isFinite(deltaEl) ? deltaEl : 0),
      MIN_ELEVATION,
      MAX_ELEVATION
    );
  }

  pan(deltaX, deltaY) {
    if (this.mode === 'drone' || this.mode === 'route') {
      this.mode = 'orbit';
      this._routeInitialized = false;
    }
    const dx = Number.isFinite(deltaX) ? deltaX : 0;
    const dy = Number.isFinite(deltaY) ? deltaY : 0;
    const az = this.azimuth;
    const rightX = Math.cos(az);
    const rightZ = -Math.sin(az);
    const fwdX = -Math.sin(az);
    const fwdZ = -Math.cos(az);
    const scale = Math.max(0.45, this.targetDistance * 0.14);

    this.targetGoal[0] = clamp(
      this.targetGoal[0] + (rightX * dx + fwdX * dy) * scale,
      -5.5,
      5.5
    );
    this.targetGoal[2] = clamp(
      this.targetGoal[2] + (rightZ * dx + fwdZ * dy) * scale,
      -5.5,
      5.5
    );
  }

  zoom(delta) {
    const d = clamp(Number.isFinite(delta) ? delta : 0, -0.8, 0.8);
    if (this.mode === 'route') {
      this.mode = 'orbit';
      this._routeInitialized = false;
    }
    this.targetDistance = clamp(
      this.targetDistance * Math.exp(d),
      MIN_DISTANCE,
      MAX_DISTANCE
    );
  }

  reset() {
    this.setPreset('perspective');
  }

  setRoutePath(points) {
    const list = Array.isArray(points)
      ? points
      : points && Array.isArray(points.points)
        ? points.points
        : [];

    this._routePoints = list;
    this._routeProgress = 0;

    if (list.length >= 2) {
      const cum = new Float64Array(list.length);
      cum[0] = 0;
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1];
        const b = list[i];
        cum[i] = cum[i - 1] + Math.hypot(b.wx - a.wx, b.wy - a.wy, b.wz - a.wz);
      }
      this._routeCumDist = cum;
      this._routeTotalDist = Math.max(1e-4, cum[list.length - 1]);
    } else {
      this._routeCumDist = null;
      this._routeTotalDist = 0;
    }
  }

  _sampleRoutePoint(tNorm) {
    const pts = this._routePoints;
    const cum = this._routeCumDist;
    const count = pts.length;
    if (count === 0) return [0, 1.0, 0];
    if (count === 1 || !cum) return [pts[0].wx, pts[0].wy, pts[0].wz];

    const targetDist = clamp(tNorm, 0.0, 1.0) * this._routeTotalDist;
    let lo = 0;
    let hi = count - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= targetDist) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const segLen = cum[hi] - cum[lo];
    const f = segLen > 1e-6 ? clamp((targetDist - cum[lo]) / segLen, 0.0, 1.0) : 0.0;
    const a = pts[lo];
    const b = pts[hi];
    return [
      lerp(a.wx, b.wx, f),
      lerp(a.wy, b.wy, f),
      lerp(a.wz, b.wz, f),
    ];
  }

  update(dt) {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0.016, 0.0, 0.1);

    if (this.mode === 'route' && this._routePoints.length >= 2) {
      const durationSec = clamp(this._routeTotalDist * 2.8, 15.0, 30.0);
      this._routeProgress = (this._routeProgress + safeDt / durationSec) % 1.0;

      // Gentle smooth traversal from 0 to 0.92 with scenic pull-back at finish
      const u = this._routeProgress;
      const pCurr = this._sampleRoutePoint(u * 0.90);
      const pAhead = this._sampleRoutePoint(Math.min(1.0, u * 0.90 + 0.14));

      let fwd = sub3(pAhead, pCurr);
      fwd[1] = 0;
      if (len3(fwd) < 1e-4) {
        fwd = [Math.sin(this.azimuth), 0, Math.cos(this.azimuth)];
      } else {
        fwd = norm3(fwd);
      }

      const side = norm3(cross3(fwd, [0, 1, 0]));
      const sway = Math.sin(u * Math.PI * 2.0) * 0.72;

      const desiredEye = [
        pCurr[0] - fwd[0] * 2.35 + side[0] * sway,
        Math.max(pCurr[1] + 1.15, pAhead[1] + 0.65),
        pCurr[2] - fwd[2] * 2.35 + side[2] * sway,
      ];
      const desiredTarget = [
        pAhead[0],
        pAhead[1] + 0.12,
        pAhead[2],
      ];

      if (!this._routeInitialized) {
        this._routeEye = desiredEye;
        this._routeTarget = desiredTarget;
        this._routeInitialized = true;
      } else {
        const k = 1.0 - Math.exp(-3.4 * safeDt);
        this._routeEye = [
          lerp(this._routeEye[0], desiredEye[0], k),
          lerp(this._routeEye[1], desiredEye[1], k),
          lerp(this._routeEye[2], desiredEye[2], k),
        ];
        this._routeTarget = [
          lerp(this._routeTarget[0], desiredTarget[0], k),
          lerp(this._routeTarget[1], desiredTarget[1], k),
          lerp(this._routeTarget[2], desiredTarget[2], k),
        ];
      }

      this._syncSphericalFromEyeTarget(this._routeEye, this._routeTarget);
      return;
    }

    if (this.mode === 'drone' || (this.mode === 'route' && this._routePoints.length < 2)) {
      this._dronePhase += safeDt * 0.16;
      const ph = this._dronePhase;
      this.targetAzimuth = ph;
      this.targetElevation = 0.46 + 0.14 * Math.sin(ph * 1.45);
      this.targetDistance = 10.2 + 1.35 * Math.cos(ph * 0.75);
      this.targetGoal[0] = 0.75 * Math.sin(ph * 0.85);
      this.targetGoal[1] = 1.12;
      this.targetGoal[2] = 0.62 * Math.sin(ph * 1.7);
    }

    const alpha = 1.0 - Math.exp(-this.damping * safeDt);
    this.azimuth = lerp(this.azimuth, this.targetAzimuth, alpha);
    this.elevation = lerp(this.elevation, this.targetElevation, alpha);
    this.distance = lerp(this.distance, this.targetDistance, alpha);
    this.target[0] = lerp(this.target[0], this.targetGoal[0], alpha);
    this.target[1] = lerp(this.target[1], this.targetGoal[1], alpha);
    this.target[2] = lerp(this.target[2], this.targetGoal[2], alpha);
  }

  getMatrices(aspect) {
    const safeAspect = Number.isFinite(aspect) && aspect > 1e-4 ? aspect : 16.0 / 9.0;
    const eye =
      this.mode === 'route' && this._routePoints.length >= 2 && this._routeInitialized
        ? [this._routeEye[0], this._routeEye[1], this._routeEye[2]]
        : this._computeSphericalEye();
    const target =
      this.mode === 'route' && this._routePoints.length >= 2 && this._routeInitialized
        ? [this._routeTarget[0], this._routeTarget[1], this._routeTarget[2]]
        : [this.target[0], this.target[1], this.target[2]];

    const view = mat4LookAt(eye, target, [0, 1, 0]);
    let proj;
    if (this.mode === 'ortho') {
      const halfH = this.distance * 0.45;
      const halfW = halfH * safeAspect;
      proj = mat4Ortho(-halfW, halfW, -halfH, halfH, 0.1, 85.0);
    } else {
      proj = mat4Perspective(this.fovRad, safeAspect, 0.08, 120.0);
    }

    const viewProj = mat4Multiply(proj, view);
    const invViewProj = mat4Invert(viewProj);

    return { view, proj, viewProj, invViewProj, eye, target };
  }

  getTelemetry() {
    const eye =
      this.mode === 'route' && this._routePoints.length >= 2 && this._routeInitialized
        ? this._routeEye
        : this._computeSphericalEye();

    const rawDeg = (this.azimuth * RAD_TO_DEG) % 360.0;
    const azimuthDeg = Math.round((rawDeg + 360.0) % 360.0) % 360;
    const elevationDeg = Math.round(this.elevation * RAD_TO_DEG);
    const distanceKm = Number(this.distance.toFixed(2));
    const altitudeM = Math.round(
      MIN_ELEV_M + (eye[1] / WORLD_HEIGHT_SCALE) * ELEV_SPAN_M
    );

    return {
      azimuthDeg,
      elevationDeg,
      distanceKm,
      altitudeM,
      mode: this.mode,
    };
  }
}
