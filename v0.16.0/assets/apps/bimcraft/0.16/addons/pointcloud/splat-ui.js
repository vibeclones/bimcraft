/* SPDX-License-Identifier: Apache-2.0 */
/**
 * splat-ui.js — Gaussian splat captures in the Point clouds add-on (MW.1213). A capture is one more kind of entry in the tab beside tiled clouds: held whole in memory (it does not go
 * through the tiler), listed with its count, hidden and shown by its row, framed by Zoom to the cloud, placed (move, turn, scale, the units question), drawn as true splats
 * (splat-view.js) or as plain colored points (Show as points), cut by the view's section cut and section box, and linked to the model file the way a scan is (the file's bytes
 * stay in this browser's storage; the model file holds the link and the place only). The host adapter gives the view it draws in: hostMod.splat(ctx) → { ok, why, parent, renderer,
 * invalidate, clipPlanes, rotation(ydown), anchor(box), fromModel(v), up, fit(box), undo(label, undo, redo), doc }.
 *   window.ccPointCloud.splats  { open(file), list(), stats(), remove(id), hide(id, on), points(id, on), zoom(id), place(id, patch) }
 */
import * as THREE from 'three';
import { el } from './ui.js';
import { createSplatView } from './splat-view.js';
import { IS_PHONE } from './cloud-view.js';

export const BUDGET = IS_PHONE ? 250000 : 1000000;   // splats drawn; a capture with more is thinned evenly when it is read
const UNIT_M = { m: 1, ft: 0.3048, ftUS: 1200 / 3937 };
const PLACE0 = Object.freeze({ x: 0, y: 0, z: 0, turn: 0, scale: 1, hidden: false });
const num = (v, d) => (Number.isFinite(Number(v)) && Math.abs(Number(v)) < 1e9 ? Number(v) : d);
const cleanPlace = (p) => ({ x: num(p?.x, 0), y: num(p?.y, 0), z: num(p?.z, 0), turn: num(p?.turn, 0), scale: num(p?.scale, 1) > 0 ? num(p?.scale, 1) : 1, hidden: !!p?.hidden });
const KEY = (id) => 'cts/' + id + '/file';
const fmtN = (n) => Number(n).toLocaleString('en-US');

export function mountSplats(ctx, hostMod) {
  const t = ctx.t, entries = new Map();   // id → entry
  let selected = null, loadingSaved = false;
  const box = el('details', { className: 'pc-fold', open: true, 'data-pcs-fold': '' });
  const list = el('ul', { className: 'pc-list', 'data-pcs-list': '' });
  const note = el('p', { className: 'pc-note', 'data-pcs-note': '' });
  const why = el('p', { className: 'pc-note', 'data-pcs-why': '', hidden: true });
  const fileIn = el('input', { type: 'file', accept: '.splat,.spz,.ksplat,.ply', 'data-pcs-file': '' });
  const fields = {};
  const field = (key, input) => { fields[key] = input; return el('label', { className: 'pc-field' }, el('span', { className: 'pc-field-l' }, t('spl.place.' + key)), input); };
  const asPoints = el('input', { type: 'checkbox', 'data-pcs-points': '' });
  const placeBox = el('div', { 'data-pcs-place': '', hidden: true },
    el('label', { className: 'pc-field' }, el('span', { className: 'pc-field-l' }, t('spl.points')), asPoints),
    ...['x', 'y', 'z', 'turn', 'scale'].map((k) => field(k, el('input', { type: 'number', step: 'any', className: 'field-cc', ['data-pcs-' + k]: '', value: String(PLACE0[k]) }))),
    el('button', { type: 'button', className: 'btn-line', 'data-pcs-reset': '', onclick: () => selected && setPlace(selected, { ...PLACE0, hidden: entries.get(selected)?.place.hidden }) }, t('spl.place.reset')));
  box.append(el('summary', {}, t('spl.title')), el('p', { className: 'pc-note' }, t('spl.what')), el('label', { className: 'pc-field' }, el('span', { className: 'pc-field-l' }, t('spl.file')), fileIn), list, note, why, placeBox, el('p', { className: 'pc-note', 'data-pcs-tools': '' }, t('spl.tools')));

  const host = () => hostMod.splat?.(ctx) || null;
  const doc = () => host()?.doc?.() || null;

  // ---------------------------------------------------------------- where it sits
  /** The matrix of the capture's own (center-relative) coordinates in the host's world. */
  function matrixOf(e) {
    const h = host(), k = UNIT_M[e.unit] || 1, view = e.view, c = view.center, lb = view.localBox();
    const B = new THREE.Matrix4().multiplyMatrices(h.rotation(e.ydown), new THREE.Matrix4().makeScale(k, k, k));   // capture → rotated meters
    const bb = new THREE.Box3(); for (let i = 0; i < 8; i++) bb.expandByPoint(new THREE.Vector3(i & 1 ? lb.max[0] : lb.min[0], i & 2 ? lb.max[1] : lb.min[1], i & 4 ? lb.max[2] : lb.min[2]).applyMatrix4(B));
    const a = h.anchor({ min: bb.min.toArray(), max: bb.max.toArray() });
    const base = new THREE.Matrix4().makeTranslation(a[0], a[1], a[2]).multiply(B);
    const mid = bb.getCenter(new THREE.Vector3()).add(new THREE.Vector3(...a)), p = e.place;
    const up = new THREE.Vector3(...h.up), move = new THREE.Vector3(...h.fromModel([p.x, p.y, p.z]));
    const M = new THREE.Matrix4().makeTranslation(move.x, move.y, move.z)
      .multiply(new THREE.Matrix4().makeTranslation(mid.x, mid.y, mid.z)).multiply(new THREE.Matrix4().makeRotationAxis(up, (p.turn * Math.PI) / 180)).multiply(new THREE.Matrix4().makeScale(p.scale, p.scale, p.scale))
      .multiply(new THREE.Matrix4().makeTranslation(-mid.x, -mid.y, -mid.z)).multiply(base).multiply(new THREE.Matrix4().makeTranslation(c[0], c[1], c[2]));
    return M;
  }
  /** The capture's box in the host's world. */
  function worldBox(e) {
    const lb = e.view.localBox(), c = e.view.center, M = matrixOf(e), bb = new THREE.Box3();
    for (let i = 0; i < 8; i++) bb.expandByPoint(new THREE.Vector3((i & 1 ? lb.max[0] : lb.min[0]) - c[0], (i & 2 ? lb.max[1] : lb.min[1]) - c[1], (i & 4 ? lb.max[2] : lb.min[2]) - c[2]).applyMatrix4(M));
    return { min: bb.min.toArray(), max: bb.max.toArray() };
  }
  function apply(e) { e.view.setMatrix(matrixOf(e)); e.view.setVisible(!e.place.hidden); }
  function setPlace(id, patch, keepIt = true) {
    const e = entries.get(id); if (!e) return;
    e.place = cleanPlace({ ...e.place, ...patch }); apply(e); if (keepIt) keep(); refresh();
  }

  // ---------------------------------------------------------------- the model file's link
  function keep() {
    const d = doc(); if (!d || loadingSaved) return;
    d.setData('splats', [...entries.values()].map((e) => ({ id: e.id, name: e.name, unit: e.unit, place: e.place, points: e.view.asPoints, total: e.total, shown: e.shown, ydown: e.ydown, missing: !!e.missing })));
  }

  // ---------------------------------------------------------------- reading and adding
  async function readBytes(name, bytes, limit) {
    const M = await import('../../io/meshfmt/read-splat.js'), ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1]?.toLowerCase(), o = { shapes: true, limit };
    if (ext === 'splat') return M.readSplat(bytes, o);
    if (ext === 'spz') return M.readSpz(bytes, o);
    if (ext === 'ksplat') return M.readKsplat(bytes, o);
    return M.readSplatPly(bytes, o);
  }
  function build(e, S, h) {
    const view = createSplatView({ workerUrl: ctx.api.url('splat-worker.js'), invalidate: () => h.invalidate(), clipPlanes: () => h.clipPlanes(), pointSize: () => ctx.view.size, phone: IS_PHONE });
    view.load({ P: S.points.P, C: S.points.C, shapes: S.points.shapes });
    h.parent.add(view.group);
    e.view = view; e.shown = S.points.count; e.total = S.points.of; e.dropped = S.info.dropped || 0; e.ydown = S.up === 'ydown';
    if (!h.ok) view.setPoints(true);
    apply(e);
  }
  /** Open a capture file. → the entry's id, or null (not a splat file, no view, or the person said no to the units question). */
  async function open(file, { saved = null, quiet = false } = {}) {
    const h = host();
    if (!h) { ctx.status(t('spl.err.noview')); return null; }
    const M = await import('../../io/meshfmt/read-splat.js');
    if (!saved && !(await M.isSplatFile(file))) return null;
    let S;
    try { S = await readBytes(file.name, new Uint8Array(await file.arrayBuffer()), BUDGET); }
    catch (err) { ctx.status(err && err.notSplat ? t('spl.err.notsplat', { file: file.name }) : t('spl.err.read', { file: file.name, why: String(err && err.message || err).slice(0, 200) })); return null; }
    let unit = saved ? saved.unit : null;
    if (!unit) {
      if (window.ccImportUnits) {
        const a = await window.ccImportUnits.resolve({ file, format: t('spl.units.format'), stated: null, choices: ['m', 'ft', 'usft'], suggest: 'm', say: (s) => ctx.status(s) });
        if (!a) return null;
        unit = a.unit === 'usft' ? 'ftUS' : a.unit;
      } else unit = 'm';
    }
    const id = saved ? saved.id : 's' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
    const e = { id, name: file.name, unit, place: cleanPlace(saved?.place), view: null, shown: 0, total: 0, dropped: 0, ydown: true };
    build(e, S, h); S.points = null;
    if (saved?.points || !h.ok) e.view.setPoints(true);
    entries.set(id, e); selected = id;
    if (!saved) {
      h.undo?.(t('spl.undo.import'), () => drop(id, { forget: false }), () => { reAdd(id).catch(() => {}); });   // one Undo step takes the import back
      try { await ctx.getStore().put(KEY(id), new Uint8Array(await file.arrayBuffer())); } catch { e.notStored = true; }
      keep();
    }
    e.view.setPoints(e.view.asPoints);
    if (!quiet) { zoom(id); ctx.status(t('spl.opened', { name: file.name, count: fmtN(e.shown) })); }
    refresh();
    return id;
  }
  /** Redo of an import: read the kept bytes again. */
  async function reAdd(id) {
    const d = doc(), s = d && (d.data('splats') || []).find((x) => x.id === id);
    const gone = removed.get(id); const saved = gone || s; if (!saved) return;
    const bytes = await ctx.getStore().get(KEY(id)); if (!bytes) return;
    removed.delete(id);
    await open(new File([bytes], saved.name), { saved, quiet: true });
  }
  const removed = new Map();
  function drop(id, { forget = true } = {}) {
    const e = entries.get(id); if (!e) return;
    removed.set(id, { id, name: e.name, unit: e.unit, place: e.place, points: e.view.asPoints, total: e.total, ydown: e.ydown });
    e.view.dispose(); entries.delete(id);
    if (selected === id) selected = [...entries.keys()].pop() || null;
    if (forget) ctx.getStore().delete(KEY(id)).catch(() => {});
    keep(); host()?.invalidate(); refresh();
  }
  function zoom(id) { const e = entries.get(id), h = host(); if (e && !e.missing && h) h.fit(worldBox(e)); }

  // ---------------------------------------------------------------- the tab
  function refresh() {
    list.replaceChildren();
    if (!entries.size) list.append(el('li', { className: 'pc-note' }, t('spl.empty')));
    for (const e of entries.values()) {
      const st = e.view?.stats();
      list.append(el('li', { 'data-pcs-row': e.id, className: e.id === selected ? 'pc-open' : '' },
        el('span', { className: 'pc-list-name', onclick: () => { selected = e.id; refresh(); } }, e.name + ' · ' + (e.missing ? t('spl.missing.short') : t('spl.count', { count: fmtN(e.shown) }))),
        el('button', { type: 'button', className: 'btn-line', 'data-pcs-hide': e.id, onclick: () => setPlace(e.id, { hidden: !e.place.hidden }) }, e.place.hidden ? t('spl.show') : t('spl.hide')),
        el('button', { type: 'button', className: 'btn-line', 'data-pcs-zoom': e.id, onclick: () => zoom(e.id) }, t('spl.zoom')),
        el('button', { type: 'button', className: 'btn-line', 'data-pcs-remove': e.id, onclick: () => drop(e.id) }, t('spl.remove'))));
      void st;
    }
    const e = entries.get(selected);
    placeBox.hidden = !e;
    const msgs = [];
    if (e) {
      asPoints.checked = e.view.asPoints;
      for (const k of ['x', 'y', 'z', 'turn', 'scale']) fields[k].value = String(e.place[k]);
      if (e.total > e.shown + e.dropped) msgs.push(t('spl.thinned', { shown: fmtN(e.shown), total: fmtN(e.total) }));
      if (e.dropped) msgs.push(t('spl.dropped', { count: fmtN(e.dropped) }));
      msgs.push(t('spl.units.now', { unit: e.unit === 'm' ? t('pc.unit.m') : e.unit === 'ft' ? t('pc.unit.ft') : t('pc.unit.ftus') }));
    }
    note.textContent = msgs.join(' ');
    const h = host(), forced = h && !h.ok;
    why.hidden = !forced; why.textContent = forced ? t(h.why || 'spl.why.points') : '';
    asPoints.disabled = !!forced;
  }
  for (const k of ['x', 'y', 'z', 'turn', 'scale']) fields[k].addEventListener('change', () => selected && setPlace(selected, { [k]: fields[k].value === '' ? PLACE0[k] : fields[k].value }));
  asPoints.addEventListener('change', () => { const e = entries.get(selected); if (!e) return; e.view.setPoints(asPoints.checked); keep(); refresh(); });
  fileIn.addEventListener('change', async () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) await openChecked(f); });
  async function openChecked(f) { try { return await open(f); } catch (err) { ctx.status(t('spl.err.read', { file: f.name, why: String(err && err.message || err).slice(0, 200) })); return null; } }

  // ---------------------------------------------------------------- back from the model file
  async function restore() {
    const d = doc(); if (!d) return;
    loadingSaved = true;
    try {
      for (const id of [...entries.keys()]) { entries.get(id).view.dispose(); entries.delete(id); }
      selected = null;
      const saved = d.data('splats');
      for (const s of Array.isArray(saved) ? saved : []) {
        if (!s || typeof s.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(s.id)) continue;
        const bytes = await ctx.getStore().get(KEY(s.id)).catch(() => null);
        if (!bytes) {   // the file is no longer in this browser: the row stays, and says so
          const msg = t('spl.link.missing', { file: String(s.name || '').slice(0, 200) });
          entries.set(s.id, { id: s.id, name: String(s.name || '').slice(0, 200), unit: s.unit, place: cleanPlace(s.place), view: { stats: () => ({}), asPoints: false, dispose() {}, setPoints() {} }, shown: num(s.shown, 0), total: num(s.total, 0), dropped: 0, missing: true });
          ctx.status(msg); host()?.print?.(msg); continue;
        }
        const unit = Object.hasOwn(UNIT_M, s.unit) ? s.unit : 'm';
        await open(new File([bytes], String(s.name || 'capture.splat')), { saved: { ...s, unit, place: s.place }, quiet: true });
      }
    } finally { loadingSaved = false; }
    refresh();
  }
  hostMod.splatAttach?.(ctx, { restore, entries: () => entries });
  ctx.on('cloud', () => refresh());

  const api = {
    open: openChecked, restore,
    list: () => [...entries.values()].map((e) => ({ id: e.id, name: e.name, shown: e.shown, total: e.total, dropped: e.dropped, unit: e.unit, hidden: e.place.hidden, points: e.view.asPoints, missing: !!e.missing })),
    stats: (id = selected) => { const e = entries.get(id); return e ? { ...e.view.stats(), id: e.id, shown: e.shown, total: e.total, budget: BUDGET, place: { ...e.place }, unit: e.unit, box: worldBox(e), matrix: matrixOf(e).toArray() } : null; },
    remove: (id) => drop(id), hide: (id, on) => setPlace(id, { hidden: !!on }), points: (id, on) => { const e = entries.get(id); if (e) { e.view.setPoints(on); keep(); refresh(); } },
    zoom, place: (id, patch) => setPlace(id, patch), select: (id) => { selected = id; refresh(); }, get selected() { return selected; },
  };
  ctx.splats = api;
  ctx.openSplat = (file) => openChecked(file);
  api.dispose = () => { for (const e of entries.values()) e.view.dispose(); entries.clear(); };
  refresh();
  return box;
}

/** Route a file picked in the tab's own scan field: a splat capture goes to the splat entry, anything else is left to the tab as before (the event is passed on). */
export function hookInput(ctx, root) {
  const f = root.querySelector('[data-pc-file]'); if (!f) return;
  let pass = false;
  f.addEventListener('change', async (ev) => {
    if (pass) return;
    const file = f.files && f.files[0]; if (!file || !/\.(splat|spz|ksplat|ply)$/i.test(file.name)) return;
    ev.stopImmediatePropagation();
    const M = await import('../../io/meshfmt/read-splat.js');
    if (ctx.openSplat && await M.isSplatFile(file)) { f.value = ''; await ctx.openSplat(file); return; }
    pass = true; try { f.dispatchEvent(new Event('change', { bubbles: true })); } finally { pass = false; }
  }, true);
}
