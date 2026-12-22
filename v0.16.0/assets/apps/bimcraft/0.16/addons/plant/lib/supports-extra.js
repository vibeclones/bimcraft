/* SPDX-License-Identifier: Apache-2.0 */
/**
 * supports-extra.js — what FX.1359 adds to the Supports section: horizontal loads, what each support fixes to, connection checks, the isometric with numbered
 * supports and PDF. extendSupports(C, …) adds the controller's methods (reads the model, calls the engines support-hload.js, support-host.js, support-conn.js);
 * extraBlock(ctx, C, …) draws the part of the panel. Nothing here works anything out itself: the engines do, and every result says it is not engineer-reviewed.
 */
import { t } from './core.js';
import { atS, runLength } from './supports.js';
import { cleanSettings as cleanHl, horizontalLoads, structureLoads, tributaryWeights, pipeWeight, SOURCES } from './support-hload.js';
import { findHost, sideFor } from './support-host.js';
import { checkConnection, connLoads } from './support-conn.js';
import { toSvg } from './iso.js';
import { entitiesPdf, reportPdf } from './support-pdf.js';

const num = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? '' : Number(v));
const kN = (n) => Math.round(n / 10) / 100;
const CONN_DEFAULT = { size: 'M12', cls: '8.8', n: 4, b: '', h: '', t: '', fy: '', fu: '', m: '', e1: '', e2: '', NRd: '', VRd: '', fck: '', reach: 1500 };
const cleanConn = (raw) => { const r = raw && typeof raw === 'object' ? raw : {}, o = { ...CONN_DEFAULT }; for (const k of Object.keys(CONN_DEFAULT)) { if (k === 'size' || k === 'cls') o[k] = String(r[k] ?? CONN_DEFAULT[k]).slice(0, 6); else { const n = num(r[k]); o[k] = n === '' ? CONN_DEFAULT[k] : n; } } return o; };

export function extendSupports(C, { api, D, frameOf, pipeOf, stored }) {
  const keep = (kind, raw, label) => { try { if (typeof api.model?.write === 'function' && api.model.current?.()) return D.set(kind, raw, label); api.storage.set(kind + '-settings', raw); } catch { /* browser only */ } return Promise.resolve(false); };
  C.hlSettings = () => cleanHl(D.get('hl', stored('hl-settings', {})));
  C.saveHl = (x) => { const v = cleanHl(x); C.refreshStale?.(); return keep('hl', v, t('sup.write.hl')); };
  C.connSettings = () => cleanConn(D.get('conn', stored('conn-settings', {})));
  C.saveConn = (x) => { const v = cleanConn(x); C.refreshStale?.(); return keep('conn', v, t('sup.write.conn')); };
  /** Horizontal loads of every run: → { by: Map(guid → entry), notes: [code], rows } (support-hload.js). The weight of a support is its reaction from the pipe stress check, else the tributary pipe weight. */
  C.hloads = () => {
    const S = C.settings(), H = C.hlSettings(), sup = C.list().filter((x) => !x.orphan), by = new Map(), notes = new Set();
    for (const run of C.runs()) {
      const mine = sup.filter((x) => x.run === run.guid);
      if (!mine.length) continue;
      const p = pipeOf(run, S), L = runLength(run.points), trib = tributaryWeights(mine, L, pipeWeight({ od: p.od, wall: p.wall, contentsRho: p.contentsRho, insulationKgPerM: p.insulation }));
      const r = horizontalLoads({ run: { points: run.points, od: p.od, wall: p.wall }, supports: mine.map((x) => ({ guid: x.guid, s: x.s, type: x.type, mu: x.params?.mu, weight: Math.abs(x.reactions?.weight?.[2] || 0) || trib.get(x.guid) || 0 })), settings: H });
      for (const [g, e] of r.by) by.set(g, e);
      r.notes.forEach((n) => notes.add(n));
    }
    return { by, notes: [...notes] };
  };
  /** The forces on the steel as 6-vectors by support guid, for pushLoads; empty while the person has given no thermal or seismic value. */
  C.hStructure = () => {
    const H = C.hlSettings(), any = (H.alpha !== '' && H.dT !== '') || Object.keys(H.seismic).length;
    const out = new Map();
    if (!any) return out;
    for (const [g, e] of C.hloads().by) { const v = structureLoads(e); if (v.friction || v.seismicA || v.seismicL) out.set(g, v); }
    return out;
  };
  /** The structure the model has: beams, slabs, walls (analysis.read(); slabs and walls are in it from FX.1359). */
  C.structure = () => { try { const r = typeof api.analysis?.read === 'function' ? api.analysis.read() : null; return { beams: (r?.elements || []).filter((e) => e.type === 'beam' || e.type === 'column'), slabs: r?.slabs || [], walls: r?.walls || [] }; } catch { return { beams: [], slabs: [], walls: [] }; } };
  /** What each support can be fixed to: → [{ guid, mark, type, run, host | null }] */
  C.hosts = () => {
    const st = C.structure(), C2 = C.connSettings(), byRun = new Map(C.runs().map((r) => [r.guid, r]));
    return C.list().filter((x) => !x.orphan && byRun.has(x.run)).map((x) => {
      const run = byRun.get(x.run), point = frameOf(run.storey).toWorld(atS(run.points, x.s).p);
      return { guid: x.guid, mark: x.mark, type: x.type, run: run.tag || x.run.slice(0, 6), host: findHost(point, st, { side: sideFor(x.type), reach: C2.reach }) };
    });
  };
  /** Connection checks of every support: → [{ guid, mark, type, loads, host, result }] */
  C.connChecks = () => {
    const c = C.connSettings(), h = C.hloads().by, hosts = new Map(C.hosts().map((x) => [x.guid, x.host]));
    return C.list().filter((x) => !x.orphan).map((x) => {
      const loads = connLoads(x, h.get(x.guid) || null);
      const result = checkConnection({ ...loads, bolts: { n: c.n, size: c.size, cls: c.cls, e1: c.e1, e2: c.e2 }, plate: { b: c.b, h: c.h, t: c.t, fy: c.fy, fu: c.fu }, m: c.m, anchor: { NRd: c.NRd, VRd: c.VRd }, concrete: { fck: c.fck } });
      return { guid: x.guid, mark: x.mark, type: x.type, loads, host: hosts.get(x.guid) || null, result };
    });
  };
  C.connMarkdown = () => {
    const rows = C.connChecks().filter((r) => r.result.rows.length || r.result.notChecked.length);
    if (!rows.length) return '';
    const L = [`## ${t('sup.conn.title')}`, '', t('sup.conn.note'), '', `| ${t('sup.col.mark')} | ${t('sup.col.type')} | N / V kN | ${t('sup.conn.col.check')} | % | |`, '|---|---|---|---|---|---|'];
    for (const r of rows) {
      const nv = `${kN(r.loads.N + r.loads.Nc)} / ${kN(r.loads.V)}`;
      for (const q of r.result.rows) L.push(`| ${r.mark} | ${t('sup.type.' + r.type)} | ${nv} | ${t('sup.conn.code.' + q.code)} | ${Math.round(q.util * 100)} | ${q.ok ? t('sup.conn.ok') : t('sup.conn.fail')} |`);
      for (const c2 of r.result.notChecked) L.push(`| ${r.mark} | ${t('sup.type.' + r.type)} | ${nv} | ${t('sup.conn.code.' + c2)} | | ${t('sup.conn.notchecked')} |`);
    }
    return L.join('\n') + '\n';
  };
}

export function extraBlock(ctx, C, { msg, guard }) {
  const { el, list: ul, download } = ctx;
  const H = C.hlSettings(), S = H.seismic, K = C.connSettings();
  const field = (name, label, v, extra = {}) => el('label', { style: 'display:flex;flex-direction:column;font-size:0.75rem' }, label, el('input', { type: 'number', step: 'any', name, value: v === '' || v === undefined ? '' : String(v), 'aria-label': label, style: 'width:6rem', ...extra }));
  const val = (box, name) => box.querySelector(`input[name="${name}"]`)?.value ?? '';
  const text = (name, label, v) => el('label', { style: 'display:flex;flex-direction:column;font-size:0.75rem' }, label, el('input', { type: 'text', name, value: String(v), 'aria-label': label, style: 'width:5rem' }));
  const btn = (attr, label, fn) => el('button', { type: 'button', class: 'btn-line btn-sm-cc', [attr]: '', on: { click: guard(fn) } }, label);
  const row = (...k) => el('div', { style: 'display:flex;gap:0.5rem;flex-wrap:wrap;margin:0.25rem 0' }, ...k);
  const tbl = (attr, head, rows) => el('table', { class: 'plant-table', [attr]: '', style: 'width:100%;font-size:0.75rem;border-collapse:collapse;margin:0.5rem 0' }, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { style: 'text-align:left;padding:0.125rem 0.25rem' }, h)))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, String(c)))))));

  // ---- horizontal loads
  const hlBox = el('div', { 'data-plant-sup-hl': '' },
    row(field('hlAlpha', t('sup.hl.alpha'), H.alpha === '' ? '' : H.alpha * 1e6), field('hlDT', t('sup.hl.dT'), H.dT), field('hlMu', t('sup.hl.mu'), H.mu),
      el('label', { style: 'display:flex;gap:0.25rem;align-items:center;font-size:0.75rem' }, el('input', { type: 'checkbox', name: 'hlRestrained', ...(H.restrained ? { checked: '' } : {}) }), t('sup.hl.restrained'))),
    row(field('hlCoef', t('sup.hl.coef'), S.coef), field('hlSDS', 'SDS', S.SDS), field('hlAp', 'ap', S.ap), field('hlRp', 'Rp', S.Rp), field('hlIp', 'Ip', S.Ip), field('hlZh', 'z/h', S.zh), field('hlVert', t('sup.hl.vert'), S.vert)));
  const readHl = () => ({ alpha: val(hlBox, 'hlAlpha') === '' ? '' : Number(val(hlBox, 'hlAlpha')) * 1e-6, dT: val(hlBox, 'hlDT'), mu: val(hlBox, 'hlMu'), restrained: hlBox.querySelector('input[name="hlRestrained"]').checked,
    seismic: { coef: val(hlBox, 'hlCoef'), SDS: val(hlBox, 'hlSDS'), ap: val(hlBox, 'hlAp'), Rp: val(hlBox, 'hlRp'), Ip: val(hlBox, 'hlIp'), zh: val(hlBox, 'hlZh'), vert: val(hlBox, 'hlVert') } });
  const hlOut = el('div', { 'data-plant-sup-hl-out': '' });
  const showHl = () => {
    C.saveHl(readHl());
    const r = C.hloads(), sup = C.list().filter((x) => r.by.has(x.guid));
    if (!sup.length) throw new Error(t('sup.draw.none'));
    hlOut.replaceChildren(
      tbl('data-plant-sup-hl-table', [t('sup.col.mark'), t('sup.col.type'), t('sup.hl.col.move'), t('sup.hl.col.friction'), t('sup.hl.col.anchor'), t('sup.hl.col.sa'), t('sup.hl.col.sl')],
        sup.map((x) => { const e = r.by.get(x.guid); return [x.mark, t('sup.type.' + x.type), e.move === null ? '' : Math.round(e.move * 10) / 10, Math.round(Math.abs(e.friction)), Math.round(Math.abs(e.anchor)), Math.round(e.seismic.axial), Math.round(e.seismic.lateral)]; })),
      r.notes.length ? ul(r.notes.map((n) => t('sup.hl.note.' + n))) : el('p', {}, ''),
      el('p', { class: 'plant-note' }, t('sup.hl.source', { alpha: SOURCES.alpha, seismic: SOURCES.seismic })));
    msg.replaceChildren(el('p', {}, t('sup.hl.done', { n: sup.length })));
  };

  // ---- fixing
  const hostOut = el('div', { 'data-plant-sup-host-out': '' });
  const showHosts = () => {
    C.saveConn(readConn());
    const rows = C.hosts();
    if (!rows.length) throw new Error(t('sup.draw.none'));
    hostOut.replaceChildren(tbl('data-plant-sup-host-table', [t('sup.col.mark'), t('sup.col.type'), t('sup.col.run'), t('sup.host.col.host'), t('sup.host.col.dist')],
      rows.map((r) => [r.mark, t('sup.type.' + r.type), r.run, r.host ? t('sup.host.' + r.host.kind) + ' ' + (r.host.ref || '') : t('sup.host.none'), r.host ? Math.round(r.host.dist) + ' mm' : ''])));
    msg.replaceChildren(el('p', {}, t('sup.host.done', { n: rows.filter((r) => r.host).length, of: rows.length })));
  };

  // ---- connection checks
  const cBox = el('div', { 'data-plant-sup-conn': '' },
    row(text('cnSize', t('sup.conn.size'), K.size), text('cnCls', t('sup.conn.cls'), K.cls), field('cnN', t('sup.conn.n'), K.n), field('cnE1', 'e1 mm', K.e1), field('cnE2', 'e2 mm', K.e2), field('cnReach', t('sup.conn.reach'), K.reach)),
    row(field('cnB', t('sup.conn.b'), K.b), field('cnH', t('sup.conn.h'), K.h), field('cnT', t('sup.conn.t'), K.t), field('cnFy', 'fy MPa', K.fy), field('cnFu', 'fu MPa', K.fu), field('cnM', t('sup.conn.m'), K.m)),
    row(field('cnNRd', t('sup.conn.NRd'), K.NRd), field('cnVRd', t('sup.conn.VRd'), K.VRd), field('cnFck', 'fck MPa', K.fck)));
  const readConn = () => ({ size: val(cBox, 'cnSize'), cls: val(cBox, 'cnCls'), n: val(cBox, 'cnN'), e1: val(cBox, 'cnE1'), e2: val(cBox, 'cnE2'), reach: val(cBox, 'cnReach'), b: val(cBox, 'cnB'), h: val(cBox, 'cnH'), t: val(cBox, 'cnT'), fy: val(cBox, 'cnFy'), fu: val(cBox, 'cnFu'), m: val(cBox, 'cnM'), NRd: val(cBox, 'cnNRd'), VRd: val(cBox, 'cnVRd'), fck: val(cBox, 'cnFck') });
  const connOut = el('div', { 'data-plant-sup-conn-out': '' });
  const showConn = () => {
    C.saveConn(readConn());
    const rows = C.connChecks();
    if (!rows.length) throw new Error(t('sup.draw.none'));
    connOut.replaceChildren(
      tbl('data-plant-sup-conn-table', [t('sup.col.mark'), t('sup.col.type'), 'N kN', 'Nc kN', 'V kN', t('sup.conn.col.worst'), '%', ''],
        rows.map((r) => { const w = r.result.rows.slice().sort((a, b) => b.util - a.util)[0]; return [r.mark, t('sup.type.' + r.type), kN(r.loads.N), kN(r.loads.Nc), kN(r.loads.V), w ? t('sup.conn.code.' + w.code) : '', w ? Math.round(w.util * 100) : '', r.result.rows.length ? (r.result.ok ? t('sup.conn.ok') : t('sup.conn.fail')) + (r.result.notChecked.length ? ' (' + t('sup.conn.nc', { n: r.result.notChecked.length }) + ')' : '') : t('sup.conn.notchecked')]; })),
      el('p', { class: 'plant-note' }, t('sup.conn.note')));
    msg.replaceChildren(el('p', {}, t('sup.conn.done', { n: rows.length, bad: rows.filter((r) => !r.result.ok).length })));
  };

  // ---- isometric and PDF
  const isoSvg = async () => { const r = await C.isoOf(); download('isometric-supports.svg', toSvg(r), 'image/svg+xml'); msg.replaceChildren(el('p', {}, t('sup.iso.done', { n: r.supports.length }))); C.markMade('drawings'); };
  const isoPdf = async () => { const r = await C.isoOf(); const f = await entitiesPdf([r], { title: t('iso.drawing') }); download('isometric-supports.pdf', f.bytes, 'application/pdf'); msg.replaceChildren(el('p', {}, t('sup.iso.done', { n: r.supports.length }))); C.markMade('drawings'); };
  const sheetsPdf = async () => { const d = C.drawings(); if (!d.sheets.length) throw new Error(t('sup.draw.none')); const f = await entitiesPdf(d.sheets, { title: t('sup.draw.title') }); download('support-sheets.pdf', f.bytes, 'application/pdf'); msg.replaceChildren(el('p', {}, t('sup.draw.done', { n: d.sheets.length }))); C.markMade('drawings'); };
  const reportPdfGo = async () => {
    const d = C.report(null), md = d.markdown + '\n' + C.connMarkdown();
    const f = await reportPdf(md, { title: d.report?.title || t('sup.report.title'), footer: t('sup.pdf.footer') });
    download('support-report.pdf', f.bytes, 'application/pdf'); msg.replaceChildren(el('p', {}, t('sup.pdf.done', { pages: f.pages }))); C.markMade('report');
  };

  return [
    el('h4', {}, t('sup.hl.title')), el('p', {}, t('sup.hl.intro')), hlBox,
    el('div', { style: 'display:flex;gap:0.25rem;flex-wrap:wrap' }, btn('data-plant-sup-hl-go', t('sup.hl.go'), showHl)), hlOut,
    el('h4', {}, t('sup.host.title')), el('p', {}, t('sup.host.intro')), el('div', { style: 'display:flex;gap:0.25rem;flex-wrap:wrap' }, btn('data-plant-sup-host-go', t('sup.host.go'), showHosts)), hostOut,
    el('h4', {}, t('sup.conn.title')), el('p', {}, t('sup.conn.intro')), cBox, el('div', { style: 'display:flex;gap:0.25rem;flex-wrap:wrap' }, btn('data-plant-sup-conn-go', t('sup.conn.go'), showConn)), connOut,
    el('h4', {}, t('sup.pdf.title')),
    el('div', { style: 'display:flex;gap:0.25rem;flex-wrap:wrap' }, btn('data-plant-sup-iso-svg', t('sup.iso.svg'), isoSvg), btn('data-plant-sup-iso-pdf', t('sup.iso.pdf'), isoPdf), btn('data-plant-sup-sheets-pdf', t('sup.sheets.pdf'), sheetsPdf), btn('data-plant-sup-report-pdf', t('sup.report.pdf'), reportPdfGo)),
  ];
}
