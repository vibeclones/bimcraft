/* SPDX-License-Identifier: Apache-2.0 */
/**
 * comfort-ui.js — the comfort part of the Room air panel (0.16 FX.1355). Reads a finished room-air result (lib/comfort.js, copied from lib/cfd/ by
 * tools/cfd/sync.mjs): occupants, PMV and PPD, draught rate, local air speed at head, neck, torso and ankles, a comfort plane (PMV, draught rate or the
 * uncomfortable zones), keeping a design to compare after a change, and a report as HTML or PDF. Writes nothing into the model.
 *
 *   comfortSection({ h, t, S, R, fmt, save, render, download, api }) → [node…]   called from main.js results()
 *   OCC_DEFAULT (the starting occupants text) · parseOccupants(text) · parseEnv(S)
 */
import { assess, comfortSection as plane, compare, shareOver, CATEGORIES, POSTURES, reportHtml, reportPages, cleanEnv } from './lib/comfort.js';

export const OCC_DEFAULT = 'seated, 1000, 1500, 0, 1.2, 0.7, Desk 1\nstanding, 3000, 1500, 0, 1.6, 0.7, Visitor';
export const COMFORT_SETTINGS = { occupants: OCC_DEFAULT, cfClo: 0.7, cfTrDelta: 0, cfTu: 40, cfDr: 20, cfSpeed: 0.2, cfCat: 'B' };
const QUANT = ['zone', 'pmv', 'dr', 'ppd'];

/** posture, x, y, rot, met, clo, name — one per line (met and clo may be blank for the posture's default). */
export function parseOccupants(text) {
  return String(text || '').split(/\n|;/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s*,\s*/)).filter((r) => r.length >= 3 && POSTURES[(r[0] || '').toLowerCase()])
    .map((r, i) => ({ id: 'o' + (i + 1), posture: r[0].toLowerCase(), x: +r[1], y: +r[2], rot: +(r[3] || 0), met: r[4] ? +r[4] : undefined, clo: r[5] ? +r[5] : undefined, name: r[6] || 'Person ' + (i + 1) }))
    .filter((o) => Number.isFinite(o.x) && Number.isFinite(o.y));
}
export const envOf = (S) => cleanEnv({ clo: S.cfClo, trDelta: S.cfTrDelta, tu: S.cfTu, drLimit: S.cfDr, speedLimit: S.cfSpeed, category: S.cfCat });

const PMV_STOPS = [[49, 54, 149], [69, 117, 180], [116, 173, 209], [120, 200, 120], [254, 224, 144], [244, 109, 67], [165, 0, 38]];
function colour(q, x, lo, hi) {
  if (x !== x) return '#9a9a9a';
  if (q === 'zone') return x === 0 ? 'rgb(120,200,120)' : x === 1 ? 'rgb(244,190,70)' : 'rgb(200,40,40)';
  let f;
  if (q === 'pmv') f = (Math.max(-2, Math.min(2, x)) + 2) / 4; else f = (x - lo) / ((hi - lo) || 1);
  f = Math.max(0, Math.min(1, f));
  if (q !== 'pmv') { const a = [[255, 255, 224], [254, 224, 144], [244, 109, 67], [165, 0, 38]], p = f * 3, i = Math.min(2, Math.floor(p)), u = p - i; return 'rgb(' + a[i].map((c, k) => Math.round(c + (a[i + 1][k] - c) * u)).join(',') + ')'; }
  const p = f * (PMV_STOPS.length - 1), i = Math.min(PMV_STOPS.length - 2, Math.floor(p)), u = p - i;
  return 'rgb(' + PMV_STOPS[i].map((c, k) => Math.round(c + (PMV_STOPS[i + 1][k] - c) * u)).join(',') + ')';
}

export function comfortSection(ctx) {
  const { h, t, S, R, fmt, save, render, download, api } = ctx;
  const C = R.cf || (R.cf = { q: 'zone', at: 1100, kept: null, assessment: null, error: '' });
  const r = R.result, env = envOf(S), kids = [];
  const occ = parseOccupants(S.occupants);
  const num = (key, label, unit, o = {}) => h('label', {}, label, h('input', { type: 'number', value: S[key], step: o.step ?? 'any', min: o.min, max: o.max, 'data-cf': key, onchange: (e) => { S[key] = Number(e.target.value); save(); } }), unit ? h('span', { class: 'ra-note' }, unit) : null);
  const words = (k, v) => t('cf.' + k, v || {});
  const run = () => { try { C.assessment = assess(r, { occupants: parseOccupants(S.occupants), env: envOf(S), label: C.label || t('cf.design.now') }); C.error = ''; } catch (e) { C.error = e && e.key ? t(e.key, e.vars || {}) : String(e.message || e); } render(); };

  kids.push(h('h4', {}, t('cf.sec')));
  kids.push(h('p', { class: 'ra-note' }, t('cf.intro')));
  kids.push(h('label', { style: 'display:block' }, t('cf.occ.list'), h('textarea', { 'data-cf': 'occupants', rows: 3, onchange: (e) => { S.occupants = e.target.value; save(); } }, S.occupants), h('span', { class: 'ra-note', style: 'display:block' }, t('cf.occ.hint'))));
  kids.push(h('div', { class: 'ra-row' }, num('cfClo', t('cf.clo'), 'clo', { min: 0, max: 4 }), num('cfTrDelta', t('cf.trdelta'), 'K'), num('cfTu', t('cf.tu'), '%', { min: 0, max: 100 }),
    num('cfDr', t('cf.drlimit'), '%'), num('cfSpeed', t('cf.speedlimit'), 'm/s'),
    h('label', {}, t('cf.cat'), h('select', { 'data-cf': 'cat', onchange: (e) => { S.cfCat = e.target.value; save(); } }, Object.keys(CATEGORIES).map((c) => h('option', { value: c, selected: S.cfCat === c }, t('cf.cat.' + c)))))));
  kids.push(h('div', { class: 'ra-row' }, h('button', { type: 'button', class: 'btn-plot btn-sm-cc', 'data-cf': 'assess', onclick: run }, t('cf.assess'))));
  if (C.error) kids.push(h('p', { class: 'ra-err', role: 'alert', 'data-cf-error': '' }, C.error));
  const A = C.assessment;
  if (A) {
    const bad = (o) => o.violations.length > 0;
    kids.push(h('table', { 'data-cf-occupants': '' },
      h('thead', {}, h('tr', {}, ['cf.col.occ', 'cf.col.posture', 'PMV', 'PPD %', 'cf.col.to', 'cf.col.dr', 'cf.col.dt', 'cf.col.cat', 'cf.col.ok'].map((k) => h('th', { class: 'ra-note' }, k.startsWith('cf.') ? t(k) : k)))),
      h('tbody', {}, A.occupants.map((o) => h('tr', { 'data-cf-row': o.id, class: bad(o) ? 'ra-warn' : '' },
        h('td', {}, o.name || o.id), h('td', {}, t('cf.posture.' + o.posture)), h('td', {}, fmt(o.pmv, 2)), h('td', {}, fmt(o.ppd, 0)), h('td', {}, fmt(o.to, 1)),
        h('td', {}, fmt(o.worstDr, 0) + (o.worstPart ? ' ' + t('cf.part.' + o.worstPart) : '')), h('td', {}, fmt(o.dT, 1)), h('td', {}, o.cat || '-'), h('td', {}, bad(o) ? t('cf.rep.no') : t('cf.rep.yes')))))));
    kids.push(h('table', { 'data-cf-local': '' },
      h('thead', {}, h('tr', {}, h('th', { class: 'ra-note' }, t('cf.col.occ')), ['head', 'neck', 'torso', 'ankles'].map((p) => h('th', { class: 'ra-note' }, t('cf.part.' + p) + ' m/s')), ['head', 'neck', 'torso', 'ankles'].map((p) => h('th', { class: 'ra-note' }, t('cf.part.' + p) + ' DR %')))),
      h('tbody', {}, A.occupants.map((o) => h('tr', {}, h('td', {}, o.name || o.id), ['head', 'neck', 'torso', 'ankles'].map((p) => h('td', { class: o.parts[p].over ? 'ra-warn' : '' }, fmt(o.parts[p].speed, 2))),
        ['head', 'neck', 'torso', 'ankles'].map((p) => h('td', { class: o.parts[p].dr > A.env.drLimit ? 'ra-warn' : '' }, fmt(o.parts[p].dr, 0))))))));
    const viol = A.occupants.flatMap((o) => o.violations.map((v) => t('cf.rep.v.' + v.code, { who: o.name || o.id, part: v.part ? t('cf.part.' + v.part) : '', value: fmt(v.value, 2), limit: fmt(v.limit, 2) })));
    kids.push(h('ul', { class: viol.length ? 'ra-warn' : 'ra-note', 'data-cf-violations': '' }, (viol.length ? viol : [t('cf.rep.none')]).map((x) => h('li', {}, x))));
    kids.push(h('p', { class: 'ra-note', 'data-cf-room': '' }, t('cf.rep.room.dt', { v: fmt(A.room.dTvertical, 1) }) + ' ' + t('cf.rep.room.eff', { v: fmt(A.room.effectiveness, 2) }) + ' ' + t('cf.rep.room.co2', { v: A.room.co2 === null ? '-' : fmt(A.room.co2, 0) })));
    // the comfort plane
    kids.push(h('div', { class: 'ra-row' },
      h('label', {}, t('cf.plane'), h('select', { 'data-cf': 'q', onchange: (e) => { C.q = e.target.value; render(); } }, QUANT.map((q) => h('option', { value: q, selected: C.q === q }, t('cf.q.' + q))))),
      h('label', {}, t('view.at'), h('input', { type: 'number', step: 50, value: Math.round(C.at), 'data-cf': 'at', onchange: (e) => { C.at = Number(e.target.value); render(); } }), h('span', { class: 'ra-note' }, 'mm'))));
    try {
      const sec = plane(r, { axis: 'z', at: C.at, q: C.q, env }), px = Math.max(4, Math.min(16, Math.floor(420 / Math.max(sec.cols, sec.rows))));
      const cv = document.createElement('canvas'); cv.width = sec.cols * px; cv.height = sec.rows * px; cv.setAttribute('data-cf-canvas', C.q); cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', t('cf.q.' + C.q));
      const g = cv.getContext && cv.getContext('2d');
      if (g) {
        for (let v = 0; v < sec.rows; v++) for (let u = 0; u < sec.cols; u++) { g.fillStyle = colour(C.q, sec.values[u + sec.cols * v], sec.min, sec.max); g.fillRect(u * px, (sec.rows - 1 - v) * px, px, px); }
        A.occupants.forEach((o) => { const cx = ((o.parts.torso.x - sec.origin[0]) / sec.cell) * px, cy = (sec.rows - (o.parts.torso.y - sec.origin[1]) / sec.cell) * px; g.beginPath(); g.arc(cx, cy, Math.max(4, px * 0.7), 0, 6.283); g.fillStyle = '#111'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); });
      }
      const share = C.q === 'zone' ? shareOver(sec, 0) : NaN;
      kids.push(h('figure', { style: 'margin:0', 'data-cf-view': '' }, cv, h('figcaption', { class: 'ra-note' }, t('cf.plane.caption', { at: Math.round(C.at) }) + (C.q === 'zone' ? ' ' + t('cf.zone.legend', { pct: fmt(share * 100, 0) }) : C.q === 'pmv' ? ' ' + t('cf.pmv.legend') : ' ' + fmt(sec.min, 1) + ' to ' + fmt(sec.max, 1)))));
    } catch (e) { kids.push(h('p', { class: 'ra-err' }, String(e.message || e))); }
    // keep for comparison, compare, report
    kids.push(h('div', { class: 'ra-row' },
      h('button', { type: 'button', class: 'btn-line btn-sm-cc', 'data-cf': 'keep', onclick: () => { C.kept = { ...A, label: t('cf.design.kept') }; render(); } }, t('cf.keep')),
      h('button', { type: 'button', class: 'btn-line btn-sm-cc', 'data-cf': 'html', onclick: () => download(reportHtml(reportDoc()), 'room-comfort-report.html', 'text/html') }, t('cf.report.html')),
      h('button', { type: 'button', class: 'btn-line btn-sm-cc', 'data-cf': 'pdf', onclick: async () => { try { const P = await import('../../pdf.js'); const out = await P.toPdf(reportPages(reportDoc()), { title: t('cf.rep.title') }); download2(out.bytes); } catch (e) { C.error = String(e.message || e); render(); } } }, t('cf.report.pdf'))));
    if (C.kept) {
      kids.push(h('p', { class: 'ra-note' }, t('cf.kept.note', { label: C.kept.label })));
      kids.push(h('table', { 'data-cf-compare': '' }, h('thead', {}, h('tr', {}, [t('cf.rep.col.metric'), C.kept.label, A.label || t('cf.design.now'), t('cf.rep.col.delta'), t('cf.rep.col.better')].map((x) => h('th', { class: 'ra-note' }, x)))),
        h('tbody', {}, compare(C.kept, A).map((x) => h('tr', { 'data-cf-metric': x.key }, h('td', {}, t('cf.metric.' + x.key)), h('td', {}, fmt(x.a, 2)), h('td', {}, fmt(x.b, 2)), h('td', {}, Number.isFinite(x.delta) ? (x.delta > 0 ? '+' : '') + fmt(x.delta, 2) : '-'), h('td', {}, x.better === null ? '-' : x.better ? t('cf.rep.better') : t('cf.rep.worse')))))));
    }
  }
  kids.push(h('ul', { class: 'ra-note', 'data-cf-limits': '' }, limits().map((x) => h('li', {}, x))));
  function limits() { return ['cf.lim.rad', 'cf.lim.tu', 'cf.lim.co2', 'cf.lim.aid'].map((k) => t(k)); }
  function reportDoc() { return { title: t('cf.rep.title'), room: S.outline.split('\n').length + ' ' + t('cf.rep.corners'), date: new Date().toISOString().slice(0, 10), assessment: C.assessment, before: C.kept && C.kept !== C.assessment ? C.kept : null, limits: limits(), words }; }
  function download2(bytes) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); a.download = 'room-comfort-report.pdf'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
  return kids;
}
