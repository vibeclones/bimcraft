/* SPDX-License-Identifier: Apache-2.0 */
/**
 * support-conn.js — connection and base plate checks of a pipe support (FX.1359). DOM-free, imports only the hanger engine's bolt area (tested in Node
 * against hand-worked figures). A hand check of a plate with bolts to a support, EN 1993-1-8 style, with the anchor's capacities TYPED by the person
 * (nothing of a maker's is built in). A drafting aid: the engineer of record owns the result. What is NOT built: prying action (T-stub), bolt group
 * in bending, punching, anchor failure modes of EN 1992-4 (only the typed NRd and VRd are used), weld checks, welded stiffened plates, column bases.
 *
 *   checkConnection({ N, Nc, V, bolts, plate, m, rows, anchor, concrete, settings }) → { rows: [{ code, util, ok, value, limit, unit, clause, note? }], notChecked: [code], ok }
 *     N   tension on the fixing in N (a hanger's weight), Nc compression on the plate in N (a shoe's weight), V shear in N (the horizontal load)
 *     bolts  { n, size: 'M12', cls: '8.8', fub? (MPa), As? (mm2), d0? (hole, mm; default d + 2), e1?, e2? (mm, edge distances in the plate) }
 *     plate  { b, h, t (mm), fy, fu (MPa) }      m = lever arm from the bolt line to the supporting web or edge (mm); rows = bolt lines in tension (default 2)
 *     anchor { NRd, VRd }  (N per anchor, typed)     concrete { fck (MPa), kj? (default 1: no spread assumed), alphaCc? (default 1) }
 *     settings { gammaM0 (1.00), gammaM2 (1.25), gammaC (1.5) }
 *   connLoads(support, hentry) → { N, Nc, V }   the load on the fixing of one support from its reactions (and horizontal loads)
 * SOURCES: bolt tension and shear EN 1993-1-8 table 3.4 (k2 = 0.9; alpha_v 0.6 for 4.6, 5.6, 8.8, 0.5 for 4.8, 5.8, 6.8, 10.9; gamma M2 1.25 recommended);
 * interaction table 3.4 (Fv/Fv,Rd + Ft/(1.4 Ft,Rd) <= 1); bearing table 3.4 (k1, alpha_b); plate bending EN 1993-1-1 6.2.5 (Wpl fy / gamma M0);
 * concrete bearing EN 1993-1-8 6.2.5 and EN 1992-1-1 3.1.6 (fcd = alpha_cc fck / gamma C; fjd = 2/3 kj fcd); hole clearance EN 1090-2 table 11 (2 mm to M24).
 */
import { rodArea, ROD_FUB, anchorUse } from './hanger-calc.js';

const given = (v) => (v === '' || v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const ALPHA_V = { '4.6': 0.6, '5.6': 0.6, '8.8': 0.6, '4.8': 0.5, '5.8': 0.5, '6.8': 0.5, '10.9': 0.5 };
const FUB = { ...ROD_FUB, '10.9': 1000 };
const row = (code, value, limit, unit, clause, note = '') => ({ code, value, limit, unit, clause, note, util: limit > 0 ? value / limit : Infinity, ok: value <= limit + 1e-9 });

export function checkConnection(x = {}) {
  const S = { gammaM0: 1, gammaM2: 1.25, gammaC: 1.5, ...(x.settings || {}) };
  const N = Math.max(0, given(x.N) ?? 0), Nc = Math.max(0, given(x.Nc) ?? 0), V = Math.max(0, given(x.V) ?? 0);
  const B = x.bolts || {}, P = x.plate || {}, n = given(B.n), rows = [], notChecked = [];
  const size = B.size, cls = B.cls;
  const As = given(B.As) ?? (size ? rodArea(size) : null), fub = given(B.fub) ?? FUB[cls] ?? null, d = size ? Number(String(size).replace(/^M/, '')) : null;
  if (!n || n < 1 || !As || !fub) notChecked.push('bolt-tension', 'bolt-shear', 'bolt-combined', 'bolt-bearing', 'anchor');
  else {
    const Ft = N / n, Fv = V / n;
    const FtRd = 0.9 * fub * As / S.gammaM2, av = ALPHA_V[cls] ?? 0.5, FvRd = av * fub * As / S.gammaM2;
    if (N > 0) rows.push(row('bolt-tension', Ft, FtRd, 'N', 'EN 1993-1-8 table 3.4'));
    if (V > 0) rows.push(row('bolt-shear', Fv, FvRd, 'N', 'EN 1993-1-8 table 3.4', 'thread in the shear plane'));
    if (N > 0 && V > 0) { const u = Fv / FvRd + Ft / (1.4 * FtRd); rows.push({ code: 'bolt-combined', value: u, limit: 1, unit: '', clause: 'EN 1993-1-8 table 3.4', note: '', util: u, ok: u <= 1 + 1e-9 }); }
    // bearing of the plate on the bolt: needs the plate's fu and the edge distances
    const fu = given(P.fu), t = given(P.t), e1 = given(B.e1), e2 = given(B.e2), d0 = given(B.d0) ?? (d ? d + 2 : null);
    if (V > 0) {
      if (fu && t && e1 && e2 && d0 && d) {
        const ab = Math.min(e1 / (3 * d0), fub / fu, 1), k1 = Math.min(2.8 * e2 / d0 - 1.7, 2.5);
        rows.push(row('bolt-bearing', Fv, k1 * ab * fu * d * t / S.gammaM2, 'N', 'EN 1993-1-8 table 3.4', 'end bolt'));
      } else notChecked.push('bolt-bearing');
    }
    // anchors: the typed design resistances
    const A = x.anchor || {}, NRd = given(A.NRd), VRd = given(A.VRd);
    if ((N > 0 || V > 0)) {
      const u = anchorUse(N / n, V / n, NRd, VRd);
      if (u === null) notChecked.push('anchor');
      else rows.push({ code: 'anchor', value: u, limit: 1, unit: '', clause: 'EN 1992-4 table 7.3 (typed NRd, VRd)', note: '', util: u, ok: u <= 1 + 1e-9 });
    }
  }
  // plate bending from the bolt tension, a strip cantilevering over the lever arm m
  const b = given(P.b), t = given(P.t), fy = given(P.fy), m = given(x.m), nr = Math.max(1, given(x.rows) ?? 2);
  if (N > 0) {
    if (b && t && fy && m) rows.push(row('plate-bending', (N / nr) * m, (b * t * t / 4) * fy / S.gammaM0, 'N·mm', 'EN 1993-1-1 6.2.5', `${nr} bolt lines, width b`));
    else notChecked.push('plate-bending');
  }
  // bearing on the concrete or grout under the plate
  if (Nc > 0) {
    const C = x.concrete || {}, fck = given(C.fck), h = given(P.h);
    if (b && h && fck) { const kj = given(C.kj) ?? 1, acc = given(C.alphaCc) ?? 1, fjd = (2 / 3) * kj * acc * fck / S.gammaC; rows.push(row('concrete-bearing', Nc / (b * h), fjd, 'MPa', 'EN 1993-1-8 6.2.5', 'no load spread beyond the plate')); }
    else notChecked.push('concrete-bearing');
  }
  return { rows, notChecked: [...new Set(notChecked)], ok: rows.every((r) => r.ok) };
}

/** The load on the fixing of one support. `support.type`: a hanger or spring pulls on what holds it (N); the others press on it (Nc). V = the horizontal load on the structure. */
export function connLoads(support, h = null) {
  const wz = Math.abs(support?.reactions?.weight?.[2] || 0) || (h && h.weight) || 0;   // the stress reaction, else the tributary weight the horizontal loads used
  const hang = support?.type === 'hanger' || support?.type === 'spring';
  const Fa = h ? Math.abs(h.friction + h.anchor) + 0 : 0, Fl = h ? h.seismic.lateral : 0, Fs = h ? h.seismic.axial : 0;
  const V = Math.hypot(Fa + Fs, Fl);
  return { N: hang ? wz + (h ? h.seismic.vertical : 0) : 0, Nc: hang ? 0 : wz + (h ? h.seismic.vertical : 0), V };
}
