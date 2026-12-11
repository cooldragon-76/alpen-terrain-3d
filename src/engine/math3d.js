// 3D vector and column-major 4x4 matrix mathematics for WebGL2.
// Right-handed coordinate system: +X East, +Y Up, -Z North.

export function vec3(x = 0, y = 0, z = 0) {
  return [x, y, z];
}

export function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function len3(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

export function norm3(a) {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (l > 1e-12) {
    const inv = 1.0 / l;
    return [a[0] * inv, a[1] * inv, a[2] * inv];
  }
  return [0, 0, 0];
}

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function mat4Identity() {
  const out = new Float32Array(16);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

// Column-major matrix multiplication: out = a * b
export function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const bc0 = b[c * 4];
    const bc1 = b[c * 4 + 1];
    const bc2 = b[c * 4 + 2];
    const bc3 = b[c * 4 + 3];
    out[c * 4] = a[0] * bc0 + a[4] * bc1 + a[8] * bc2 + a[12] * bc3;
    out[c * 4 + 1] = a[1] * bc0 + a[5] * bc1 + a[9] * bc2 + a[13] * bc3;
    out[c * 4 + 2] = a[2] * bc0 + a[6] * bc1 + a[10] * bc2 + a[14] * bc3;
    out[c * 4 + 3] = a[3] * bc0 + a[7] * bc1 + a[11] * bc2 + a[15] * bc3;
  }
  return out;
}

// Right-handed OpenGL/WebGL perspective projection (NDC z in [-1, 1])
export function mat4Perspective(fovRad, aspect, near, far) {
  const out = new Float32Array(16);
  const safeAspect = Number.isFinite(aspect) && aspect > 1e-6 ? aspect : 1.0;
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);

  out[0] = f / safeAspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

// Right-handed OpenGL/WebGL orthographic projection (NDC z in [-1, 1])
export function mat4Ortho(left, right, bottom, top, near, far) {
  const out = new Float32Array(16);
  const lr = 1.0 / (left - right);
  const bt = 1.0 / (bottom - top);
  const nf = 1.0 / (near - far);

  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = 2 * nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

// Right-handed camera view matrix looking from eye toward target
export function mat4LookAt(eye, target, up) {
  const diff = sub3(eye, target);
  const zAxis = len3(diff) > 1e-8 ? norm3(diff) : [0, 0, 1];

  let refUp = up;
  let xRaw = cross3(refUp, zAxis);
  if (len3(xRaw) < 1e-6) {
    // Fallback up vector when viewing nearly vertically
    refUp = Math.abs(zAxis[2]) < 0.9 ? [0, 0, -1] : [1, 0, 0];
    xRaw = cross3(refUp, zAxis);
  }
  const xAxis = norm3(xRaw);
  const yAxis = cross3(zAxis, xAxis);

  const out = new Float32Array(16);
  out[0] = xAxis[0];
  out[1] = yAxis[0];
  out[2] = zAxis[0];
  out[3] = 0;

  out[4] = xAxis[1];
  out[5] = yAxis[1];
  out[6] = zAxis[1];
  out[7] = 0;

  out[8] = xAxis[2];
  out[9] = yAxis[2];
  out[10] = zAxis[2];
  out[11] = 0;

  out[12] = -dot3(xAxis, eye);
  out[13] = -dot3(yAxis, eye);
  out[14] = -dot3(zAxis, eye);
  out[15] = 1;
  return out;
}

// Analytic cofactor inversion for column-major 4x4 matrix
export function mat4Invert(m) {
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

  const det =
    b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;

  if (Math.abs(det) < 1e-12 || !Number.isFinite(det)) {
    return mat4Identity();
  }

  const invDet = 1.0 / det;
  const out = new Float32Array(16);

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * invDet;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * invDet;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * invDet;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * invDet;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * invDet;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * invDet;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * invDet;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * invDet;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * invDet;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * invDet;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * invDet;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * invDet;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * invDet;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * invDet;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * invDet;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * invDet;

  return out;
}

// Projects a 3D world point into 2D CSS pixel coordinates (top-left origin)
export function projectPoint(worldPos, viewProj, width, height) {
  const x = worldPos[0];
  const y = worldPos[1];
  const z = worldPos[2];

  const cx = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12];
  const cy = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13];
  const cz = viewProj[2] * x + viewProj[6] * y + viewProj[10] * z + viewProj[14];
  const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];

  if (cw <= 1e-6 || !Number.isFinite(cw)) {
    return { x: -9999, y: -9999, z: 2, visible: false };
  }

  const invW = 1.0 / cw;
  const ndcX = cx * invW;
  const ndcY = cy * invW;
  const ndcZ = cz * invW;

  const sx = (ndcX * 0.5 + 0.5) * width;
  const sy = (0.5 - ndcY * 0.5) * height;
  const visible =
    ndcX >= -1 &&
    ndcX <= 1 &&
    ndcY >= -1 &&
    ndcY <= 1 &&
    ndcZ >= -1 &&
    ndcZ <= 1;

  return { x: sx, y: sy, z: ndcZ, visible };
}

function unprojectNdcPoint(ndcX, ndcY, ndcZ, invViewProj) {
  const wx =
    invViewProj[0] * ndcX +
    invViewProj[4] * ndcY +
    invViewProj[8] * ndcZ +
    invViewProj[12];
  const wy =
    invViewProj[1] * ndcX +
    invViewProj[5] * ndcY +
    invViewProj[9] * ndcZ +
    invViewProj[13];
  const wz =
    invViewProj[2] * ndcX +
    invViewProj[6] * ndcY +
    invViewProj[10] * ndcZ +
    invViewProj[14];
  const ww =
    invViewProj[3] * ndcX +
    invViewProj[7] * ndcY +
    invViewProj[11] * ndcZ +
    invViewProj[15];

  if (Math.abs(ww) > 1e-9) {
    const invW = 1.0 / ww;
    return [wx * invW, wy * invW, wz * invW];
  }
  return [wx, wy, wz];
}

// Unprojects NDC coordinates ([-1..1], Y up) into a world-space ray { origin, dir }
export function unprojectRay(ndcX, ndcY, invViewProj) {
  const nearPt = unprojectNdcPoint(ndcX, ndcY, -1.0, invViewProj);
  const farPt = unprojectNdcPoint(ndcX, ndcY, 1.0, invViewProj);
  const dir = norm3(sub3(farPt, nearPt));
  return { origin: nearPt, dir };
}
