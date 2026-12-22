/* SPDX-License-Identifier: Apache-2.0 */
/**
 * support-host.js — what a support can be fixed to (FX.1359): the steel beam, the slab or the wall nearest the support point, read from the model's
 * structure (analysis.read(): beams a→b with a size, slabs with an outline and a thickness, walls with a centre line, a thickness and a height).
 * DOM-free, no imports (tested in Node). Nothing is written; the answer is worked out each time.
 *
 *   findHosts(point, { beams, slabs, walls }, { side: 'above' | 'below' | 'any', reach }) → [{ kind: 'beam' | 'slab' | 'wall', gid, ref, at: [x, y, z], dist, face }]  nearest first
 *   findHost(...) → the first of those or null
 * `side`: a hanger hangs from what is above it, a shoe sits on what is below; 'any' takes both, and walls from the side. `reach` (mm, default 1500) is
 * how far away a host may be (a typed setting). A beam counts when the point is within its section size of the axis in plan.
 */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const TOL = 5;

export function inPolygon(p, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

function nearOnSegment(p, a, b) {
  const ab = sub(b, a), L2 = dot(ab, ab) || 1, t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / L2));
  return [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
}

export function findHosts(point, { beams = [], slabs = [], walls = [] } = {}, { side = 'any', reach = 1500 } = {}) {
  const out = [], p = point;
  const wantUp = side === 'above' || side === 'any', wantDown = side === 'below' || side === 'any';
  for (const b of beams) {
    if (!b || !b.a || !b.b) continue;
    const q = nearOnSegment(p, b.a, b.b), dh = Math.hypot(q[0] - p[0], q[1] - p[1]), dz = q[2] - p[2], half = Math.max(b.size || 0, 100) / 2;
    if (dh > Math.max(half, (b.size || 0), 300)) continue;
    const face = dz >= -TOL ? 'underside' : 'top';
    if ((face === 'underside' && !wantUp) || (face === 'top' && !wantDown)) continue;
    const gap = Math.max(0, Math.abs(dz) - half);
    if (gap > reach) continue;
    out.push({ kind: 'beam', gid: b.gid, ref: b.name || b.gid, at: q, dist: Math.hypot(dh, gap), face });
  }
  for (const s of slabs) {
    if (!s || !Array.isArray(s.outline) || s.outline.length < 3) continue;
    if (!inPolygon(p, s.outline) || (s.holes || []).some((h) => inPolygon(p, h))) continue;
    const under = s.z - s.t / 2, top = s.z + s.t / 2;
    if (wantUp && under >= p[2] - TOL && under - p[2] <= reach) out.push({ kind: 'slab', gid: s.id, ref: s.ref || s.id, at: [p[0], p[1], under], dist: under - p[2], face: 'underside' });
    else if (wantDown && top <= p[2] + TOL && p[2] - top <= reach) out.push({ kind: 'slab', gid: s.id, ref: s.ref || s.id, at: [p[0], p[1], top], dist: p[2] - top, face: 'top' });
  }
  for (const w of walls) {
    if (!w || !w.from || !w.to) continue;
    if (p[2] < w.z0 - TOL || p[2] > w.z1 + TOL) continue;
    const a = [w.from[0], w.from[1], 0], b = [w.to[0], w.to[1], 0], q = nearOnSegment([p[0], p[1], 0], a, b);
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]) - (w.t || 0) / 2;
    if (d > reach) continue;
    out.push({ kind: 'wall', gid: w.id, ref: w.ref || w.id, at: [q[0], q[1], p[2]], dist: Math.max(0, d), face: 'side' });
  }
  const rank = { beam: 0, slab: 1, wall: 2 };
  return out.sort((x, y) => x.dist - y.dist || rank[x.kind] - rank[y.kind]);
}
export const findHost = (point, structure, o) => findHosts(point, structure, o)[0] || null;

/** The side a support type wants: a hanger or spring hangs from above; a shoe, guide or anchor sits on what is below, else the wall beside it. */
export const sideFor = (type) => (type === 'hanger' || type === 'spring' ? 'above' : 'below');
