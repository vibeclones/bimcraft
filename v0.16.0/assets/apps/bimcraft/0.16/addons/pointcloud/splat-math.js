/* SPDX-License-Identifier: Apache-2.0 */
/**
 * splat-math.js — the numbers behind drawing a Gaussian splat capture (DOM-free, used by the add-on's draw pass, its sort worker and the Node tests).
 * Each splat is an ellipsoid of one color and one opacity: scale (three lengths) and rotation (unit quaternion w x y z) give its three half-axes in
 * the capture's own space; the draw pass projects the ellipsoid to an ellipse on the screen and blends the splats back to front, so the order of
 * drawing follows the eye (depth keys, then a counting sort over 16-bit keys).
 */

/** The three half-axes of every splat: 9 floats a splat (axis 0 xyz, axis 1 xyz, axis 2 xyz) = the columns of the rotation matrix, each times its scale. */
export function halfAxes(scale, rot, n = scale.length / 3) {
  const out = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    let w = rot[i * 4], x = rot[i * 4 + 1], y = rot[i * 4 + 2], z = rot[i * 4 + 3];
    const l = Math.hypot(w, x, y, z) || 1; w /= l; x /= l; y /= l; z /= l;
    // rotation matrix columns
    const c0 = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
    const c1 = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
    const c2 = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
    for (let a = 0; a < 3; a++) { out[i * 9 + a] = c0[a] * scale[i * 3]; out[i * 9 + 3 + a] = c1[a] * scale[i * 3 + 1]; out[i * 9 + 6 + a] = c2[a] * scale[i * 3 + 2]; }
  }
  return out;
}

/** The 3D covariance of every splat from its half-axes: 6 floats a splat (xx xy xz yy yz zz). */
export function covariance(axes, n = axes.length / 9) {
  const out = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
    for (let k = 0; k < 3; k++) { const a = axes[i * 9 + k * 3], b = axes[i * 9 + k * 3 + 1], c = axes[i * 9 + k * 3 + 2]; xx += a * a; xy += a * b; xz += a * c; yy += b * b; yz += b * c; zz += c * c; }
    out.set([xx, xy, xz, yy, yz, zz], i * 6);
  }
  return out;
}

/** Distance of each splat center along the view direction `fwd` from `eye`, quantized to 16 bits (65535 = farthest). → { keys: Uint16Array, min, max } */
export function depthKeys(P, n, eye, fwd) {
  const d = new Float32Array(n); let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = (P[i * 3] - eye[0]) * fwd[0] + (P[i * 3 + 1] - eye[1]) * fwd[1] + (P[i * 3 + 2] - eye[2]) * fwd[2];
    d[i] = v; if (v < lo) lo = v; if (v > hi) hi = v;
  }
  const keys = new Uint16Array(n), span = hi - lo || 1;
  for (let i = 0; i < n; i++) keys[i] = Math.min(65535, Math.max(0, Math.round(((d[i] - lo) / span) * 65535)));
  return { keys, min: lo, max: hi };
}

/** The draw order, farthest first, by a counting sort over the 16-bit keys (stable; equal keys keep their file order). */
export function sortOrder(keys, n = keys.length, out = new Uint32Array(n)) {
  const count = new Uint32Array(65537);
  for (let i = 0; i < n; i++) count[65535 - keys[i] + 1]++;
  for (let k = 1; k <= 65536; k++) count[k] += count[k - 1];
  for (let i = 0; i < n; i++) out[count[65535 - keys[i]]++] = i;
  return out;
}

/** Draw order for a view in one call. */
export function orderFor(P, n, eye, fwd, out) { return sortOrder(depthKeys(P, n, eye, fwd).keys, n, out); }

/** Has the eye turned or moved enough that the order should be made again? (angle in degrees, move in units of the capture's radius) */
export function needsResort(prev, eye, fwd, radius, degrees = 3, move = 0.02) {
  if (!prev) return true;
  const dot = prev.fwd[0] * fwd[0] + prev.fwd[1] * fwd[1] + prev.fwd[2] * fwd[2];
  if (Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI > degrees) return true;
  return Math.hypot(eye[0] - prev.eye[0], eye[1] - prev.eye[1], eye[2] - prev.eye[2]) > move * (radius || 1);
}

/** Even thinning to a budget: the indices kept (every k-th splat, whole splats). null when all are kept. */
export function thinIndices(n, budget) {
  if (n <= budget) return null;
  const out = new Uint32Array(budget), step = n / budget;
  for (let i = 0; i < budget; i++) out[i] = Math.floor(i * step);
  return out;
}
