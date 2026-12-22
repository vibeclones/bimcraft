/* SPDX-License-Identifier: Apache-2.0 */
/**
 * stale-keep.js — the "out of date" marks that survive a reopen (FX.1359). window.ccStale (assets/scripts/stale.js) remembers, in memory only, which
 * thing was made from which inputs (a signature of them, never the inputs). Here those signatures of the Plant add-on (keys 'plant.*') are kept in the
 * model file (design-store.js, the property set CadCraft_PlantDesign, key `marks`) and put back when the file is opened again, so a drawing, a report or a
 * load push made before the file was closed still says "out of date" when the pipe changed meanwhile, and says nothing when it did not.
 *
 *   pack(dump) → plain object ready to store · unpack(raw) → { key: { sig, at } } with every entry checked
 *   makeKeep(api, D, ST) → { ready() }   ready(): put the kept marks back (once per model), and keep every later mark; safe to call often
 *   ST is a function returning window.ccStale (or null: nothing is kept, nothing breaks)
 */
const PREFIX = 'plant.';
export function pack(dump) {
  const marks = {};
  for (const [k, v] of Object.entries(dump || {})) if (k.startsWith(PREFIX) && v && /^[0-9a-f]{8}$/.test(v.sig)) marks[k] = { sig: v.sig, at: Number(v.at) || 0 };
  return { v: 1, marks };
}
export function unpack(raw) {
  const out = {};
  const m = raw && typeof raw === 'object' && raw.marks && typeof raw.marks === 'object' ? raw.marks : {};
  for (const [k, v] of Object.entries(m)) if (k.startsWith(PREFIX) && k.length < 80 && v && typeof v.sig === 'string' && /^[0-9a-f]{8}$/.test(v.sig)) out[k] = { sig: v.sig, at: Number(v.at) || 0 };
  return out;
}

export function makeKeep(api, D, ST, label = 'Keep out-of-date marks') {
  let model, timer = null, off = null, quiet = false;
  const nameNow = () => { try { return api.model?.current?.()?.name || ''; } catch { return ''; } };
  const save = () => {
    const S = ST(); if (!S || quiet) return;
    clearTimeout(timer);
    timer = setTimeout(() => { try { D.set('marks', pack(S.dump(PREFIX)), label); } catch { /* no model open: the marks stay in this session */ } }, 400);
  };
  return {
    ready() {
      const S = ST(); if (!S || typeof S.dump !== 'function') return false;
      const now = nameNow();
      if (model !== now) {
        const first = model === undefined;
        model = now;
        quiet = true;
        try { S.restore(unpack(D.get('marks', null)), { prefix: PREFIX, replace: !first }); } finally { quiet = false; }
      }
      if (!off) off = S.onChange((k) => { if (String(k).startsWith(PREFIX) || k === PREFIX) save(); });
      return true;
    },
  };
}
