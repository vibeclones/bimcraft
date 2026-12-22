/* SPDX-License-Identifier: Apache-2.0 */
/**
 * twin.js — the plant process twin (0.16 FX.1356). DOM-free, no network, tested in Node (test/t-twin.mjs).
 *
 * What it adds on top of the plant graph (SU.1561), the live store (XE.9, lib/live) and the process model (CH.4):
 *   - fields on every component: tag, IFC GlobalId, PLC address, I/O type, signal, unit, range and alarm limits (cleanFields, defaultFields, allocateAddresses)
 *   - the PLC I/O list as CSV (ioListCsv)
 *   - a simulator that drives valve openings, pumps, tank levels and flows from the graph (Simulator) so a P&ID and 3D can show a plant running with no controller
 *   - a Twin: simulated values and (read-only) measured values side by side in two LiveStores, alarms with a deadband, a recorded history with playback,
 *     measured against simulated (compare)
 *   - a read-only guard for the connection to a real controller (guardNet): reads leave, writes throw, in this file, whatever the host does
 *   - virtual commissioning: a copy of the structure with its own simulator and NO link (commissioningCopy); it cannot reach a plant
 *   - an FMI 2.0 model description of the twin and the reverse (fmuDescription / readFmuDescription): the DESCRIPTION only, no compiled model inside
 *
 * Nothing here writes to a controller. A drafting and teaching aid, not a safety function, not an alarm system.
 */
import { LiveStore } from '../../../live/store.js';
import { csv } from './core.js';

export const IO_TYPES = ['AI', 'AO', 'DI', 'DO'];
export const SIGNALS = {
  flow: { unit: 'm3/h', lo: 0, hi: 60, high: 55, low: null, deadband: 2, io: 'AI' },
  level: { unit: '%', lo: 0, hi: 100, high: 90, low: 10, deadband: 3, io: 'AI' },
  pressure: { unit: 'bar', lo: 0, hi: 10, high: 8, low: null, deadband: 0.3, io: 'AI' },
  temperature: { unit: 'C', lo: 0, hi: 120, high: 90, low: null, deadband: 2, io: 'AI' },
  position: { unit: '%', lo: 0, hi: 100, high: null, low: null, deadband: 0, io: 'AO' },
  status: { unit: '', lo: 0, hi: 1, high: null, low: null, deadband: 0, io: 'DO' },
};
const LETTER = { F: 'flow', L: 'level', P: 'pressure', T: 'temperature', Z: 'position' };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const str = (v, n = 80) => (v == null ? '' : String(v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n));
const numOrNull = (v) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/** The graph as plain data (no class, no link): all a Twin needs, so a commissioning copy holds nothing it could write through. */
export function structureOf(graph) {
  const live = (l) => graph.live(l);
  return JSON.parse(JSON.stringify({
    equipment: live(graph.equipment).map((e) => ({ tag: e.tag, kind: e.kind, name: e.name || '', guid: e.guid || '' })),
    lines: live(graph.lines).map((l) => ({ id: l.id, number: l.number, size: l.size || '', run: l.run || '', from: l.from || null, to: l.to || null })),
    items: live(graph.items).map((i) => ({ tag: i.tag, cls: i.cls, kind: i.kind, line: i.line, loc: i.loc || '' })),
  }));
}

/** Every thing that can carry a signal or a PLC address: equipment, valves, instruments and lines. */
export function componentsOf(S) {
  const lineOf = new Map(S.lines.map((l) => [l.id, l]));
  return [
    ...S.equipment.map((e) => ({ tag: e.tag, cls: 'equipment', kind: e.kind, guid: e.guid, line: '', description: e.name || e.kind })),
    ...S.items.map((i) => ({ tag: i.tag, cls: i.cls, kind: i.kind, guid: '', line: (lineOf.get(i.line) || {}).number || '', description: i.cls === 'valve' ? i.kind + ' valve' : 'instrument ' + i.kind })),
    ...S.lines.map((l) => ({ tag: l.number, cls: 'line', kind: 'line', guid: l.run, line: l.number, description: 'line ' + l.number + (l.size ? ' ' + l.size + '"' : '') })),
  ];
}

export function signalOf(c) {
  if (c.cls === 'instrument') return LETTER[String(c.kind).toUpperCase()[0]] || 'flow';
  if (c.cls === 'valve') return 'position';
  if (c.cls === 'equipment' && c.kind === 'pump') return 'status';
  return null;
}
const isSwitch = (c) => c.cls === 'instrument' && /^[A-Z]S[HL]{0,2}$/.test(String(c.kind).toUpperCase());

export function cleanFields(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = {
    guid: str(r.guid, 40), plc: str(r.plc, 40), io: IO_TYPES.includes(r.io) ? r.io : '', signal: Object.hasOwn(SIGNALS, r.signal) ? r.signal : '',
    unit: str(r.unit, 12), lo: numOrNull(r.lo), hi: numOrNull(r.hi), alarmLow: numOrNull(r.alarmLow), alarmHigh: numOrNull(r.alarmHigh), deadband: numOrNull(r.deadband), node: str(r.node, 120),
  };
  if (out.lo != null && out.hi != null && !(out.lo < out.hi)) { out.lo = null; out.hi = null; }
  if (out.alarmLow != null && out.alarmHigh != null && !(out.alarmLow < out.alarmHigh)) { out.alarmLow = null; out.alarmHigh = null; }
  return out;
}

/** Fields for every component that has a signal, from its kind; what a person typed (`typed`) is kept untouched. */
export function defaultFields(S, typed = {}) {
  const out = {};
  for (const c of componentsOf(S)) {
    const sig = signalOf(c), t = typed[c.tag] ? cleanFields(typed[c.tag]) : null;
    if (!sig && !t) continue;
    const d = sig ? SIGNALS[sig] : {};
    const base = sig ? { guid: c.guid, signal: sig, unit: d.unit, lo: d.lo, hi: d.hi, alarmLow: d.low, alarmHigh: d.high, deadband: d.deadband,
      io: isSwitch(c) ? 'DI' : c.cls === 'valve' ? (c.kind === 'control' ? 'AO' : 'DO') : c.cls === 'equipment' ? 'DO' : 'AI' } : { guid: c.guid };
    const merged = { ...cleanFields(base) };
    if (t) for (const [k, v] of Object.entries(t)) if (v !== '' && v != null) merged[k] = v;
    if (!merged.guid) merged.guid = c.guid || '';
    out[c.tag] = merged;
  }
  return out;
}

/** Fill the PLC address of every field that has none, in tag order: IEC 61131 (%IW0, %QW0, %IX0.0, %QX0.0) or Modbus (ir:0, hr:0, di:0, co:0). Typed addresses stay. */
export function allocateAddresses(fields, scheme = 'iec') {
  const used = new Set(Object.values(fields).map((f) => f.plc).filter(Boolean)), n = { AI: 0, AO: 0, DI: 0, DO: 0 }, out = {};
  const mk = (io, k) => scheme === 'modbus' ? { AI: 'ir:', AO: 'hr:', DI: 'di:', DO: 'co:' }[io] + k
    : io === 'AI' ? '%IW' + k * 2 : io === 'AO' ? '%QW' + k * 2 : io === 'DI' ? '%IX' + Math.floor(k / 8) + '.' + (k % 8) : '%QX' + Math.floor(k / 8) + '.' + (k % 8);
  for (const tag of Object.keys(fields).sort()) {
    const f = { ...fields[tag] };
    if (!f.plc && f.io) { let a; do a = mk(f.io, n[f.io]++); while (used.has(a)); f.plc = a; used.add(a); }
    out[tag] = f;
  }
  return out;
}

export const IO_HEAD = ['Tag', 'Description', 'Class', 'Kind', 'IFC GlobalId', 'Line', 'I/O', 'PLC address', 'Signal', 'Unit', 'Range low', 'Range high', 'Alarm low', 'Alarm high', 'Deadband', 'Source node'];
export function ioRows(S, fields) {
  const byTag = new Map(componentsOf(S).map((c) => [c.tag, c]));
  return Object.keys(fields).sort().map((tag) => {
    const f = fields[tag], c = byTag.get(tag) || { cls: '', kind: '', line: '', description: '' };
    return [tag, c.description, c.cls, c.kind, f.guid, c.line, f.io, f.plc, f.signal, f.unit, f.lo ?? '', f.hi ?? '', f.alarmLow ?? '', f.alarmHigh ?? '', f.deadband ?? '', f.node];
  });
}
export const ioListCsv = (S, fields) => csv([IO_HEAD, ...ioRows(S, fields)]);

/** Problems with the I/O list: a signal with no I/O type or address, an address used twice. */
export function ioCheck(fields) {
  const out = [], seen = new Map();
  for (const [tag, f] of Object.entries(fields)) {
    if (f.signal && !f.io) out.push({ tag, code: 'io-type' });
    if (f.io && !f.plc) out.push({ tag, code: 'no-address' });
    if (f.plc) { if (seen.has(f.plc)) out.push({ tag, code: 'dup-address', with: seen.get(f.plc) }); else seen.set(f.plc, tag); }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------------ the simulator
const TANKISH = new Set(['tank', 'vessel']);
export class Simulator {
  constructor(S, { nominal = 40, volume = 20, levels = {} } = {}) {
    this.S = S; this.nominal = nominal; this.volume = volume; this.t = 0;
    this.valves = new Map(S.items.filter((i) => i.cls === 'valve').map((i) => [i.tag, 1]));
    this.pumps = new Map(S.equipment.filter((e) => e.kind === 'pump').map((e) => [e.tag, true]));
    this.levels = new Map(S.equipment.filter((e) => TANKISH.has(e.kind)).map((e) => [e.tag, fin(levels[e.tag]) ? levels[e.tag] : 0.5]));
    this.flows = new Map(S.lines.map((l) => [l.number, 0]));
    this.equipKind = new Map(S.equipment.map((e) => [e.tag, e.kind]));
    this._solve();
  }
  setValve(tag, open) { if (!this.valves.has(tag)) return false; this.valves.set(tag, Math.min(1, Math.max(0, Number(open) || 0))); return true; }
  setPump(tag, on) { if (!this.pumps.has(tag)) return false; this.pumps.set(tag, !!on); return true; }
  setLevel(tag, v) { if (!this.levels.has(tag)) return false; this.levels.set(tag, Math.min(1, Math.max(0, Number(v) || 0))); return true; }
  _open(l) { let o = 1; for (const i of this.S.items) if (i.cls === 'valve' && i.line === l.id) o = Math.min(o, this.valves.get(i.tag) ?? 1); return o; }
  _solve() {
    const S = this.S, q = this.flows, N = this.nominal;
    const out = (tag) => S.lines.filter((l) => l.from && l.from.equip === tag), inn = (tag) => S.lines.filter((l) => l.to && l.to.equip === tag);
    const open = new Map(S.lines.map((l) => [l.number, this._open(l)]));
    const pumpQ = new Map();
    for (const e of S.equipment.filter((x) => x.kind === 'pump')) {
      const suction = inn(e.tag), dis = out(e.tag);
      const sOpen = suction.length ? Math.min(...suction.map((l) => open.get(l.number))) : 1;
      const dOpen = dis.length ? Math.max(...dis.map((l) => open.get(l.number))) : 1;
      const feeds = suction.map((l) => l.from && this.levels.get(l.from.equip)).filter((v) => v !== undefined);
      const dry = feeds.length > 0 && feeds.every((v) => v <= 0.001);
      pumpQ.set(e.tag, this.pumps.get(e.tag) && !dry ? N * Math.min(sOpen, dOpen) : 0);
    }
    for (let pass = 0; pass < 6; pass++) {
      for (const l of S.lines) {
        const f = l.from && l.from.equip, t = l.to && l.to.equip, o = open.get(l.number);
        let v;
        if (f && pumpQ.has(f)) v = pumpQ.get(f) / Math.max(1, out(f).length) * (o > 0 ? 1 : 0);
        else if (t && pumpQ.has(t)) v = pumpQ.get(t) / Math.max(1, inn(t).length) * (o > 0 ? 1 : 0);
        else if (f && TANKISH.has(this.equipKind.get(f)) && this.levels.get(f) > 0.001) v = N * 0.3 * o;
        else if (f && this.equipKind.has(f)) { const into = inn(f).reduce((s, x) => s + (q.get(x.number) || 0), 0); v = into / Math.max(1, out(f).length) * o; }
        else v = 0;
        q.set(l.number, v);
      }
    }
    this.pumpQ = pumpQ;
  }
  step(dt) {
    this.t += dt;
    this._solve();
    for (const [tag, lv] of this.levels) {
      const inflow = this.S.lines.filter((l) => l.to && l.to.equip === tag).reduce((s, l) => s + this.flows.get(l.number), 0);
      const outflow = this.S.lines.filter((l) => l.from && l.from.equip === tag).reduce((s, l) => s + this.flows.get(l.number), 0);
      this.levels.set(tag, Math.min(1, Math.max(0, lv + (inflow - outflow) * dt / 3600 / this.volume)));
    }
    this._solve();
    return this.snapshot();
  }
  snapshot() {
    const S = this.S, sig = {}, lineOf = new Map(S.lines.map((l) => [l.id, l])), wob = (k) => 1 + 0.004 * Math.sin(this.t * 0.7 + k);
    let k = 0;
    for (const i of S.items.filter((x) => x.cls === 'instrument')) {
      const l = lineOf.get(i.line), kind = LETTER[String(i.kind).toUpperCase()[0]] || 'flow', q = l ? this.flows.get(l.number) : 0; k++;
      let v;
      if (kind === 'flow') v = q;
      else if (kind === 'level') { const ends = l ? [l.from, l.to].filter(Boolean).map((x) => x.equip).filter((t) => this.levels.has(t)) : []; v = ends.length ? this.levels.get(ends[0]) * 100 : 0; }
      else if (kind === 'pressure') v = q > 0.01 ? 1.5 + 5 * Math.min(1.2, q / this.nominal) : 0.3;
      else if (kind === 'temperature') v = 20 + 25 * Math.min(1, q / this.nominal);
      else v = q > 0.01 ? 1 : 0;
      sig[i.tag] = isSwitch({ cls: 'instrument', kind: i.kind }) ? (v > 0.01 ? 1 : 0) : Math.round(v * wob(k) * 1000) / 1000;
    }
    for (const [tag, o] of this.valves) sig[tag] = Math.round(o * 100);
    for (const [tag, on] of this.pumps) sig[tag] = on ? 1 : 0;
    const flows = {}; for (const [n, v] of this.flows) flows[n] = { q: Math.round(v * 1000) / 1000, dir: v > 0.01 ? 1 : 0 };
    return { t: this.t, signals: sig, valves: Object.fromEntries(this.valves), pumps: Object.fromEntries(this.pumps), levels: Object.fromEntries(this.levels), flows };
  }
}

// ------------------------------------------------------------------------------------------------------------------ the twin
export class Twin {
  /** mode 'live' may be given a link; mode 'commissioning' never. `clock0` = the ms the simulated clock starts at. */
  constructor({ structure, fields = {}, mode = 'live', clock0 = Date.UTC(2026, 0, 1), sim = {}, history = 2000, staleS = 3600 } = {}) {
    this.S = JSON.parse(JSON.stringify(structure)); this.mode = mode === 'commissioning' ? 'commissioning' : 'live';
    this.fields = defaultFields(this.S, fields); this.clock0 = clock0; this.maxHistory = history;
    this.sim = new Simulator(this.S, sim); this.hist = []; this.link = null;
    const now = () => this.clock0 + Math.round(this.sim.t * 1000);
    this.simStore = new LiveStore({ now, staleS, trend: history }); this.measStore = new LiveStore({ now, staleS, trend: history });
    this.defineStores();
    this.frame = this.sim.snapshot();
  }
  defineStores() {
    const map = (source) => Object.entries(this.fields).filter(([, f]) => f.signal).map(([tag, f]) => ({
      id: tag, source, node: tag, label: tag, unit: f.unit, low: f.alarmLow ?? undefined, high: f.alarmHigh ?? undefined, deadband: f.deadband || undefined,
      range: f.lo != null && f.hi != null ? [f.lo, f.hi] : undefined, target: { kind: 'pid', id: tag } }));
    this.simStore.define(map('sim')); this.measStore.define(map('plc'));
  }
  setFields(tag, raw) { this.fields[tag] = { ...(this.fields[tag] || {}), ...cleanFields({ ...(this.fields[tag] || {}), ...raw }) }; this.defineStores(); }
  attach(link) {
    if (this.mode === 'commissioning') throw new Error('twin: a commissioning copy has no plant link');
    this.link = link; return this;
  }
  get time() { return this.sim.t; }
  at() { return this.clock0 + Math.round(this.sim.t * 1000); }
  /** One step of the simulation: values into the simulated store, one history frame. */
  tick(dt = 1) {
    const f = this.sim.step(dt), at = this.at();
    this.simStore.apply('sim', Object.entries(f.signals).map(([node, value]) => ({ node, value, quality: 'good', at })));
    this.frame = f;
    this.hist.push({ ...f, alarms: this.alarms(), measured: this.measuredNow() });
    if (this.hist.length > this.maxHistory) this.hist.splice(0, this.hist.length - this.maxHistory);
    return f;
  }
  /** After a hand change (a valve, the pump, a limit): solve again and put the values into the store without recording a frame. */
  refresh() {
    this.sim._solve(); this.frame = this.sim.snapshot();
    this.simStore.apply('sim', Object.entries(this.frame.signals).map(([node, value]) => ({ node, value, quality: 'good', at: this.at() })));
    return this.frame;
  }
  run(seconds, dt = 1) { for (let t = 0; t < seconds; t += dt) this.tick(dt); return this.frame; }
  /** Measured samples from a reader ([{ node (the PLC address), value, quality, at }]) → by address → by tag. Read only. */
  feed(samples) {
    const byAddr = new Map(Object.entries(this.fields).filter(([, f]) => f.plc || f.node).map(([tag, f]) => [f.node || f.plc, tag]));
    const rows = [];
    for (const s of Array.isArray(samples) ? samples : []) { const tag = byAddr.get(s && s.node) || (this.fields[s && s.node] ? s.node : null); if (tag) rows.push({ ...s, node: tag, at: s.at ?? this.at() }); }
    return this.measStore.apply('plc', rows);
  }
  /** Plain values for playback and the view: the measured value when one is held, else the simulated one. */
  measuredNow() { const o = {}; for (const r of this.measStore.rows()) if (r.value != null) o[r.id] = r.value; return o; }
  alarms() {
    const o = {};
    for (const tag of Object.keys(this.fields)) {
      const m = this.measStore.rows().find((r) => r.id === tag), s = this.simStore.rows().find((r) => r.id === tag);
      const st = m && m.value != null ? m.state : s ? s.state : 'waiting';
      if (st === 'high' || st === 'low') o[tag] = st;
    }
    return o;
  }
  /** Measured against simulated, per signal that has both: difference, percent of the range, and whether it is inside the tolerance (default 5 percent of the range). */
  compare(tolPct = 5) {
    const out = [], meas = new Map(this.measStore.rows().map((r) => [r.id, r])), simr = new Map(this.simStore.rows().map((r) => [r.id, r]));
    for (const [tag, f] of Object.entries(this.fields)) {
      const m = meas.get(tag), s = simr.get(tag);
      if (!m || !s || m.value == null || s.value == null) continue;
      const span = f.lo != null && f.hi != null ? f.hi - f.lo : Math.max(1, Math.abs(s.value));
      const diff = Math.round((m.value - s.value) * 1000) / 1000, pct = Math.round(Math.abs(diff) / span * 1000) / 10;
      out.push({ tag, measured: m.value, simulated: s.value, diff, pct, within: pct <= tolPct, unit: f.unit });
    }
    return out;
  }
  /** Playback: the recorded frame i (clamped). */
  frameAt(i) { return this.hist.length ? this.hist[Math.min(this.hist.length - 1, Math.max(0, Math.round(i)))] : null; }
  series(tag) { return this.hist.map((h) => [h.t, h.signals[tag]]).filter((p) => p[1] !== undefined); }
  historyCsv(tags = null) {
    const list = tags || Object.keys(this.fields).filter((t) => this.fields[t].signal).sort();
    return csv([['time_s', ...list], ...this.hist.map((h) => [h.t, ...list.map((t) => h.signals[t] ?? '')])]);
  }
  /** Virtual commissioning: a copy of the structure, the fields and the CURRENT simulator state, with its own stores and no link at all. */
  commissioningCopy() {
    const c = new Twin({ structure: this.S, fields: this.fields, mode: 'commissioning', clock0: this.clock0, history: this.maxHistory });
    for (const [k, v] of this.sim.valves) c.sim.setValve(k, v);
    for (const [k, v] of this.sim.pumps) c.sim.setPump(k, v);
    for (const [k, v] of this.sim.levels) c.sim.setLevel(k, v);
    c.sim.t = this.sim.t; c.sim._solve(); c.frame = c.sim.snapshot();
    return c;
  }
}

/** A test run on a commissioning copy: steps [{ at (s), valve? [tag, open], pump? [tag, on] }] applied at their time; runs to `seconds`; returns what happened. */
export function runScenario(twin, steps, seconds, dt = 1) {
  if (twin.mode !== 'commissioning') throw new Error('twin: scenarios run on a commissioning copy only');
  const todo = [...steps].sort((a, b) => a.at - b.at), raised = [];
  for (let t = 0; t < seconds; t += dt) {
    while (todo.length && todo[0].at <= twin.sim.t) { const s = todo.shift(); if (s.valve) twin.sim.setValve(...s.valve); if (s.pump) twin.sim.setPump(...s.pump); if (s.level) twin.sim.setLevel(...s.level); }
    twin.tick(dt);
    for (const [tag, kind] of Object.entries(twin.alarms())) if (!raised.some((r) => r.tag === tag && r.kind === kind)) raised.push({ tag, kind, t: twin.sim.t });
  }
  return { alarms: raised, frame: twin.frame, steps: twin.hist.length };
}

// ------------------------------------------------------------------------------------------------------------------ the read-only guard
export class ReadOnlyError extends Error { constructor(m) { super(m); this.name = 'ReadOnlyError'; this.code = 'read_only'; } }
const OPCUA_WRITE = [0x01, 0x00, 0xa1, 0x02];   // the binary node id of WriteRequest (673)
/** Why these bytes are not a read, or '' when they are. Modbus: only function codes 1 to 4. MQTT: no PUBLISH, no CONNECT with a will. OPC UA: no Write service. BACnet: nothing is sent. */
export function whyNotRead(protocol, bytes) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  if (protocol === 'modbus') return b.length >= 8 && b[7] >= 1 && b[7] <= 4 ? '' : 'modbus function ' + (b[7] ?? '?') + ' is not a read';
  if (protocol === 'mqtt') { const type = b[0] >> 4; if (type === 3) return 'MQTT PUBLISH is a write'; if (type === 1 && b.length > 9 && (b[9] & 0x04)) return 'MQTT CONNECT with a will'; return ''; }
  if (protocol === 'opcua') { const head = Array.from(b.slice(0, 48)); for (let i = 0; i + 4 <= head.length; i++) if (OPCUA_WRITE.every((v, k) => head[i + k] === v)) return 'OPC UA Write service'; return ''; }
  return protocol + ' is not offered to the twin';
}
/** Wraps the host's liveNet (open, send, recv, close) so that nothing but reads can leave. Any other method of the net is not reachable through the wrapper. */
export function guardNet(net) {
  const proto = new Map();
  return Object.freeze({
    async open(o) { const id = await net.open(o); proto.set(id, o && o.protocol); return id; },
    async send(id, bytes) { const why = whyNotRead(proto.get(id), bytes); if (why) throw new ReadOnlyError('read only: ' + why); return net.send(id, bytes); },
    recv: (id, ms) => net.recv(id, ms),
    close: (id) => { proto.delete(id); return net.close(id); },
  });
}

// ------------------------------------------------------------------------------------------------------------------ FMI 2.0 description
const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
/** The twin's variables as an FMI 2.0 modelDescription.xml: inputs (valve openings, pump commands), outputs (every other signal). Co-Simulation, no binary: a description for tools that map by name. */
export function fmuDescription(twin, { name = 'PlantTwin', guid = '{00000000-0000-4000-8000-000000000000}' } = {}) {
  const tags = Object.keys(twin.fields).filter((t) => twin.fields[t].signal).sort();
  const isIn = (t) => ['position', 'status'].includes(twin.fields[t].signal);
  const vars = tags.map((t, i) => {
    const f = twin.fields[t], inp = isIn(t), start = twin.frame.signals[t] ?? 0;
    return `    <ScalarVariable name="${xml(t)}" valueReference="${i}" causality="${inp ? 'input' : 'output'}" variability="continuous"${inp ? '' : ' initial="calculated"'}${f.guid ? ` description="IFC ${xml(f.guid)}"` : ''}>\n      <Real${f.unit ? ` unit="${xml(f.unit)}"` : ''}${inp ? ` start="${start}"` : ''}/>\n    </ScalarVariable>`;
  });
  const outs = tags.map((t, i) => [t, i]).filter(([t]) => !isIn(t));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<fmiModelDescription fmiVersion="2.0" modelName="${xml(name)}" guid="${xml(guid)}" generationTool="CadCraft BimCraft Plant" numberOfEventIndicators="0">\n  <CoSimulation modelIdentifier="${xml(name)}" canHandleVariableCommunicationStepSize="true"/>\n  <ModelVariables>\n${vars.join('\n')}\n  </ModelVariables>\n  <ModelStructure>\n    <Outputs>\n${outs.map(([, i]) => `      <Unknown index="${i + 1}"/>`).join('\n')}\n    </Outputs>\n  </ModelStructure>\n</fmiModelDescription>\n`;
}
/** Reads a modelDescription.xml (untrusted text) → { modelName, fmiVersion, variables: [{ name, vr, causality, unit, start }] }; null when it is not FMI 2.0 or 3.0. */
export function readFmuDescription(text) {
  const s = String(text || ''); if (s.length > 4e6) return null;
  const head = /<fmiModelDescription\b([^>]*)>/.exec(s); if (!head) return null;
  const attr = (a, n) => { const m = new RegExp('\\b' + n + '="([^"]*)"').exec(a); return m ? m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&') : ''; };
  const ver = attr(head[1], 'fmiVersion'); if (!/^[23]\./.test(ver)) return null;
  const variables = [];
  const re = /<ScalarVariable\b([^>]*)>([\s\S]*?)<\/ScalarVariable>|<(Float64|Float32|Boolean|Int32)\b([^>]*?)\/>/g;
  let m;
  while ((m = re.exec(s)) && variables.length < 5000) {
    if (m[1] !== undefined) { const real = /<Real\b([^>]*)\/?>/.exec(m[2]); variables.push({ name: attr(m[1], 'name'), vr: Number(attr(m[1], 'valueReference')), causality: attr(m[1], 'causality') || 'local', unit: real ? attr(real[1], 'unit') : '', start: real && attr(real[1], 'start') !== '' ? Number(attr(real[1], 'start')) : null }); }
    else variables.push({ name: attr(m[4], 'name'), vr: Number(attr(m[4], 'valueReference')), causality: attr(m[4], 'causality') || 'local', unit: attr(m[4], 'unit'), start: attr(m[4], 'start') !== '' ? Number(attr(m[4], 'start')) : null });
  }
  return { modelName: attr(head[1], 'modelName'), fmiVersion: ver, variables: variables.filter((v) => v.name) };
}
/** Which variables of an imported description match tags of this twin by name (case-insensitive), and which do not. */
export function mapFmu(desc, twin) {
  const tags = new Map(Object.keys(twin.fields).map((t) => [t.toLowerCase(), t]));
  const matched = [], unmatched = [];
  for (const v of desc.variables) { const t = tags.get(v.name.toLowerCase()); (t ? matched : unmatched).push(t ? { ...v, tag: t } : v); }
  return { matched, unmatched };
}
