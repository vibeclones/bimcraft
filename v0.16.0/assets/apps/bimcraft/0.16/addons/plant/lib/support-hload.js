/* SPDX-License-Identifier: Apache-2.0 */
/**
 * support-hload.js — the horizontal loads on pipe supports (FX.1359): thermal movement and the anchor force, friction of sliding shoes, and an
 * equivalent static seismic force. DOM-free, no imports (tested in Node against hand-worked figures). The result is a SIMPLE hand method, not a
 * pipe stress analysis; the panel says so and the report says which values the person typed.
 *
 *   expansion(L, alpha, dT) → mm                          free thermal growth of a length L (mm): alpha (1/K) times dT (K) times L
 *   restrainedForce({ od, wall, alpha, dT, E }) → N        a straight pipe held at both ends: E A alpha dT (A = steel area of the wall)
 *   friction(N, mu) → N                                    Coulomb friction of a sliding shoe: mu N
 *   seismicForce(W, p) → { F, rule, lo?, hi? } | null      the force on a piece of weight W (N); p is typed by the person (nothing is built in):
 *        { coef }                                          F = coef W (a horizontal acceleration factor from the person's own code or study)
 *        { SDS, ap, Rp, Ip, zh }                           ASCE 7-16 equations 13.3-1 to 13.3-3: Fp = 0.4 ap SDS Wp (1 + 2 z/h) / (Rp/Ip), kept between
 *                                                          0.3 SDS Ip Wp and 1.6 SDS Ip Wp. zh = z/h in 0 to 1. The values are the person's.
 *   horizontalLoads({ run: { points, od, wall }, supports: [{ guid, s, type, mu?, weight }], settings }) → { by: Map(guid → entry), notes: [code], anchors }
 *        weight = the vertical load of the pipe on that support (N, positive; from the pipe stress reactions or the person)
 *        settings = { alpha, dT, E, mu, restrained (bool), seismic: { ...p of seismicForce, vert? (fraction of weight, vertical) } }  ('' / null = not given)
 *        entry = { guid, type, axis: [x, y, z] (unit, along the run), lat: [x, y, z] (unit, horizontal across it), move (mm, signed along axis; null),
 *                  friction (N on the structure along axis), anchor (N on the structure along axis, a fixed support only), seismic: { axial, lateral, vertical } (N),
 *                  hold: { axial, lateral } which directions this support holds }
 * What each type holds (the same restraints the pipe stress check uses): fixed = every direction; guide = across the run; sliding = friction only (along the
 * run, mu N, at the movement's sign); spring and hanger = none (a hanger swings: no horizontal restraint, so the seismic force goes to the next restraint).
 * Directions are those of the storey's plan axes (the caller turns them to world).
 */
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const given = (v) => (v === '' || v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** Starting values and where they come from. alpha for carbon steel: EN 1993-1-1 3.2.6(1): 12e-6 per K. E: EN 1993-1-1 3.2.6(1): 210000 MPa. */
export const SOURCES = { alpha: 'EN 1993-1-1, 3.2.6(1): alpha = 12e-6 /K (carbon steel)', E: 'EN 1993-1-1, 3.2.6(1): E = 210000 MPa', seismic: 'ASCE 7-16, 13.3.1 (equations 13.3-1 to 13.3-3), values typed by the person' };
export const STEEL = { alpha: 12e-6, E: 210000 };
export const SETTINGS = { alpha: '', dT: '', E: STEEL.E, mu: '', restrained: false, seismic: {} };

export function cleanSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, s = r.seismic && typeof r.seismic === 'object' ? r.seismic : {};
  const pos = (v) => { const n = given(v); return n !== null && n >= 0 ? n : ''; };
  const seismic = {};
  for (const k of ['coef', 'SDS', 'ap', 'Rp', 'Ip', 'zh', 'vert']) { const n = pos(s[k]); if (n !== '') seismic[k] = n; }
  if (seismic.zh !== undefined) seismic.zh = Math.min(1, seismic.zh);
  if (seismic.Rp !== undefined && !(seismic.Rp > 0)) delete seismic.Rp;
  return { alpha: pos(r.alpha), dT: given(r.dT) ?? '', E: pos(r.E) || STEEL.E, mu: pos(r.mu), restrained: r.restrained === true, seismic };
}

export const expansion = (L, alpha, dT) => (fin(L) && fin(alpha) && fin(dT) ? L * alpha * dT : 0);
export function restrainedForce({ od, wall, alpha, dT, E = STEEL.E }) {
  if (![od, wall, alpha, dT, E].every(fin) || !(od > 2 * wall) || !(wall > 0)) return 0;
  const A = Math.PI / 4 * (od * od - (od - 2 * wall) ** 2);
  return E * A * alpha * dT;
}
export const friction = (N, mu) => (fin(N) && fin(mu) ? Math.abs(N) * mu : 0);

export function seismicForce(W, p) {
  if (!fin(W) || W <= 0 || !p) return null;
  if (given(p.SDS) !== null && given(p.ap) !== null && given(p.Rp) > 0 && given(p.Ip) !== null) {
    const SDS = +p.SDS, ap = +p.ap, Rp = +p.Rp, Ip = +p.Ip, zh = Math.min(1, Math.max(0, given(p.zh) ?? 0));
    const raw = 0.4 * ap * SDS * W * (1 + 2 * zh) / (Rp / Ip), lo = 0.3 * SDS * Ip * W, hi = 1.6 * SDS * Ip * W;
    return { F: Math.min(hi, Math.max(lo, raw)), rule: 'asce', lo, hi };
  }
  if (given(p.coef) !== null && +p.coef > 0) return { F: +p.coef * W, rule: 'coef' };
  return null;
}

/** The unit vector along the run at s, and the horizontal one across it. */
export function axesAt(points, s) {
  let run = 0, d = [1, 0, 0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (!(l > 0)) continue;
    d = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    if (s <= run + l + 1e-9) break;
    run += l;
  }
  const h = Math.hypot(d[0], d[1]);
  const lat = h > 0.3 ? [-d[1] / h, d[0] / h, 0] : [1, 0, 0];   // a riser: either horizontal direction; x
  return { axis: d, lat };
}

export function horizontalLoads({ run, supports, settings } = {}) {
  const S = cleanSettings(settings), by = new Map(), notes = new Set();
  const list = (supports || []).filter((x) => x && fin(x.s)).slice().sort((a, b) => a.s - b.s);
  const wall = fin(run?.wall) ? run.wall : (fin(run?.od) ? run.od * 0.06 : 0);
  const alpha = S.alpha === '' ? null : S.alpha, dT = S.dT === '' ? null : S.dT;
  const fixed = list.filter((x) => x.type === 'fixed');
  for (const x of list) {
    const { axis, lat } = axesAt(run.points, x.s);
    const hold = { axial: x.type === 'fixed', lateral: x.type === 'fixed' || x.type === 'guide' };
    // the pipe moves away from the nearest fixed support by alpha dT times the distance
    let move = null;
    if (alpha !== null && dT !== null) {
      if (fixed.length) {
        let near = fixed[0];
        for (const f of fixed) if (Math.abs(f.s - x.s) < Math.abs(near.s - x.s)) near = f;
        move = expansion(x.s - near.s, alpha, dT);
      } else notes.add('noanchor');
    } else notes.add('nothermal');
    const e = { guid: x.guid, type: x.type, s: x.s, weight: given(x.weight) ?? 0, axis, lat, move, friction: 0, anchor: 0, seismic: { axial: 0, lateral: 0, vertical: 0 }, hold, _near: null };
    if (x.type === 'sliding') {
      const mu = given(x.mu) ?? (S.mu === '' ? null : S.mu);
      if (mu === null) notes.add('nomu');
      else if (move !== null && Math.abs(move) > 1e-9) e.friction = Math.sign(move) * friction(x.weight, mu);   // on the structure: the way the pipe moves
    }
    by.set(x.guid, e);
  }
  // each sliding or guided support's friction is held by the nearest fixed support; a fixed support also holds the restrained thermal force if asked
  for (const f of fixed) by.get(f.guid)._friction = 0;
  for (const x of list) {
    if (x.type !== 'sliding') continue;
    const e = by.get(x.guid);
    if (!fixed.length || !e.friction) continue;
    let near = fixed[0];
    for (const f of fixed) if (Math.abs(f.s - x.s) < Math.abs(near.s - x.s)) near = f;
    e._near = near.guid;
    const a = by.get(near.guid);
    a.anchor += -e.friction;   // the anchor holds the pipe back: the opposite of what the shoe puts on the structure
  }
  if (S.restrained && fixed.length >= 2 && alpha !== null && dT !== null) {
    const F = restrainedForce({ od: run.od, wall, alpha, dT, E: S.E });
    for (const f of fixed) { const a = by.get(f.guid); a.anchor += (f.s === fixed[0].s ? -1 : 1) * F; a.restrained = F; }
    notes.add('restrained');
  } else if (S.restrained) notes.add('norestrained');
  // seismic: each support's own weight times the force factor; across the run a support that holds it takes it, otherwise the nearest one that does
  const sp = S.seismic, any = !!(sp && (sp.coef > 0 || (sp.SDS !== undefined && sp.ap !== undefined && sp.Rp > 0 && sp.Ip !== undefined)));
  if (!any) notes.add('noseismic');
  else {
    const lateralHolders = list.filter((x) => by.get(x.guid).hold.lateral), axialHolders = fixed;
    const nearest = (set, s) => set.reduce((n, f) => (!n || Math.abs(f.s - s) < Math.abs(n.s - s) ? f : n), null);
    for (const x of list) {
      const W = given(x.weight);
      const r = seismicForce(W, sp);
      if (!r) { notes.add('noweight'); continue; }
      const lh = nearest(lateralHolders, x.s), ah = nearest(axialHolders, x.s);
      if (lh) by.get(lh.guid).seismic.lateral += r.F; else notes.add('unbraced');
      if (ah) by.get(ah.guid).seismic.axial += r.F; else notes.add('unbraced-axial');
      const v = given(sp.vert);
      if (v) by.get(x.guid).seismic.vertical += v * W;
    }
  }
  const out = new Map();
  for (const [g, e] of by) { delete e._near; delete e._friction; out.set(g, e); }
  return { by: out, notes: [...notes], settings: S, anchors: fixed.length };
}

/** The forces an entry puts on the structure as 6-vectors (N; the moment parts are 0): { friction, seismicA, seismicL }; null for a zero one. */
export function structureLoads(e) {
  const v = (d, n) => (Math.abs(n) < 1e-6 ? null : [d[0] * n, d[1] * n, d[2] * n, 0, 0, 0]);
  return { friction: v(e.axis, e.friction + e.anchor), seismicA: v(e.axis, e.seismic.axial), seismicL: v(e.lat, e.seismic.lateral) };
}

/** The weight each support carries when no pipe stress reactions are there (N): the pipe, its contents and insulation, half a span either side of the support.
 *  list = supports on one run [{ guid, s }]; L = run length (mm); w = N per mm of run (pipeWeight). A support at the end of the run carries to the end. */
export function tributaryWeights(list, L, w) {
  const a = (list || []).filter((x) => x && fin(x.s)).slice().sort((p, q) => p.s - q.s), out = new Map();
  a.forEach((x, i) => {
    const lo = i ? (a[i - 1].s + x.s) / 2 : 0, hi = i < a.length - 1 ? (x.s + a[i + 1].s) / 2 : L;
    out.set(x.guid, Math.max(0, hi - lo) * w);
  });
  return out;
}
/** N per mm of a steel pipe run: wall steel 7850 kg/m3 (EN 1991-1-1 table A.4), contents (kg/m3 of the bore) and insulation (kg per m), g = 9.80665. */
export function pipeWeight({ od, wall, contentsRho = 0, insulationKgPerM = 0 }) {
  if (![od, wall].every(fin) || !(wall > 0) || !(od > 2 * wall)) return 0;
  const id = od - 2 * wall, steel = Math.PI / 4 * (od * od - id * id) * 1e-9 * 7850, fluid = Math.PI / 4 * id * id * 1e-9 * (contentsRho || 0);
  return (steel + fluid + (insulationKgPerM || 0) / 1000) * 9.80665;   // kg per mm of run times g = N per mm
}
