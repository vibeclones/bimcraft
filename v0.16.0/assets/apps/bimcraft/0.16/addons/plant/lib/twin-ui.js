/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file: English fallback words of the Process twin section; the same words are in lang/en.json (twin.*) and the add-on's language file wins */
/**
 * twin-ui.js — the "Process twin" section of the Plant tab (0.16 FX.1356): the plant graph's P&ID with live values on it (a simulation, or readings
 * from a controller through Studio's read-only reader), trends and playback, measured against simulated, tag / IFC GlobalId / PLC fields, the PLC I/O
 * list, an FMI description, and a commissioning copy that has no link to a plant.
 *   mountTwin({ el, section, t, graph: async () => PlantGraph, layout: async () => layout doc, storage, say, download, tint }) → the section element
 * Nothing here writes to a controller; the reader goes through guardNet (twin.js).
 */
import { Twin, structureOf, defaultFields, allocateAddresses, ioListCsv, ioCheck, fmuDescription, readFmuDescription, mapFmu, guardNet, runScenario } from './twin.js';
import { liveSvg } from './twin-svg.js';

export const WORDS = {
  'twin.title': 'Process twin',
  'twin.intro': 'Live values on the P&ID: flow along each line, valve openings, tank levels, pump state, instrument values and alarms. They come from a simulation of the plant graph, or from a controller read through Studio (read only: nothing here can write to a plant). Not a safety function, not an alarm system.',
  'twin.read': 'Read the plant graph',
  'twin.start': 'Run simulation', 'twin.pause': 'Pause', 'twin.step': 'Step 10 s', 'twin.reset': 'Start again',
  'twin.time': 'Simulated time: {s} s',
  'twin.empty': 'The plant graph has no equipment yet. Read the model first (P&ID section) or add equipment.',
  'twin.valve': 'Valve', 'twin.open': 'Opening', 'twin.pump': 'Pump', 'twin.on': 'Running',
  'twin.alarms': 'Alarms', 'twin.noalarms': 'No alarms.', 'twin.alarm.high': 'high', 'twin.alarm.low': 'low',
  'twin.trend': 'Trend', 'twin.playback': 'Playback', 'twin.live': 'Back to live',
  'twin.playing': 'Showing recorded second {s}',
  'twin.compare': 'Measured against simulated', 'twin.compare.none': 'No measured values yet.',
  'twin.csv.in': 'Measured values (CSV: address,value)', 'twin.csv.load': 'Use these readings',
  'twin.csv.done': '{n} readings used.',
  'twin.read.ctl': 'Read from a controller (Studio, read only)', 'twin.read.host': 'Host', 'twin.read.go': 'Read now',
  'twin.read.nostudio': 'Reading a controller needs Studio (the browser cannot open a network connection to a plant). The simulation and the CSV readings work here.',
  'twin.fields': 'Tag, IFC GlobalId and PLC fields', 'twin.f.tag': 'Tag', 'twin.f.guid': 'IFC GlobalId', 'twin.f.plc': 'PLC address', 'twin.f.io': 'I/O', 'twin.f.low': 'Alarm low', 'twin.f.high': 'Alarm high',
  'twin.fill.iec': 'Fill addresses (IEC 61131)', 'twin.fill.modbus': 'Fill addresses (Modbus)',
  'twin.io.csv': 'PLC I/O list (CSV)', 'twin.fmu.out': 'FMI description (XML)', 'twin.fmu.in': 'Import FMI description',
  'twin.fmu.done': '{m} variables match tags, {u} do not.', 'twin.fmu.bad': 'That file is not an FMI 2 or 3 model description.',
  'twin.fmu.note': 'The FMI file describes the twin\'s variables by name. It holds no compiled model, so another tool maps by name; it does not run on its own.',
  'twin.cc': 'Commissioning copy', 'twin.cc.note': 'COMMISSIONING COPY: its own values, no link to a plant. What you do here changes nothing outside this copy.',
  'twin.cc.run': 'Run a test: stop the pump at 5 s, start it at 20 s, close the suction valve at 30 s (60 s)', 'twin.cc.done': 'Test finished: {n} alarms raised.',
  'twin.3d': 'Colour the model by state', 'twin.3d.done': '{n} elements coloured.',
  'twin.iocheck': '{n} I/O list problems: a signal with no address or an address used twice.',
};

export function mountTwin({ el, section, t: t0, graph, layout, storage, say = () => {}, download = () => {}, tint = null, net = () => null, readerFactory = null }) {
  const t = (k, v) => { const r = t0 ? t0(k, v) : k; return r && r !== k ? r : String(WORDS[k] ?? k).replace(/\{(\w+)\}/g, (m, n) => (v && v[n] !== undefined ? v[n] : m)); };
  let live = null, active = null, timer = null, replay = null, typed = {}, structure = null, cc = false, tab = null;
  try { typed = JSON.parse(storage.get('twinfields') || '{}') || {}; } catch { typed = {}; }
  const saveTyped = () => { try { storage.set('twinfields', JSON.stringify(typed)); } catch { /* storage full */ } };
  const body = el('div', { 'data-twin': '' });
  const stage = el('div', { 'data-twin-stage': '', style: 'overflow:auto;max-width:100%' });
  const bar = el('div', { style: 'display:flex;gap:0.25rem;flex-wrap:wrap;align-items:center;margin:0.25rem 0' });
  const status = el('p', { role: 'status', 'data-twin-status': '' });
  const ctl = el('div', { 'data-twin-ctl': '' }), alarmBox = el('div', { 'data-twin-alarms': '' }), trendBox = el('div', { 'data-twin-trend': '' }), cmpBox = el('div', { 'data-twin-compare': '' }), fieldBox = el('div', { 'data-twin-fields': '' });
  const btn = (label, fn, attrs = {}) => el('button', { type: 'button', class: 'btn-line btn-sm-cc', ...attrs, on: { click: fn } }, label);

  async function load() {
    const g = await graph();
    structure = structureOf(g);
    if (!structure.equipment.length) { body.replaceChildren(el('p', {}, t('twin.empty')), btn(t('twin.read'), () => load().catch((e) => say(e.message)), { 'data-twin-read': '' })); return; }
    live = new Twin({ structure, fields: typed });
    active = live; cc = false; replay = null;
    build(); await draw();
  }
  const cur = () => active;
  async function draw() {
    const tw = cur(), doc = await layout(), sh = doc.sheets[0];
    const fr = replay != null ? tw.frameAt(replay) : tw.frame;
    const view = { frame: fr || tw.frame, alarms: replay != null && fr ? fr.alarms : tw.alarms(), measured: replay != null && fr ? fr.measured : tw.measuredNow(), fields: tw.fields, mode: tw.mode };
    const E = await import('../../../schematic/plant.js');
    stage.innerHTML = liveSvg(E.toSvg(doc, 0, {}), sh, view);
    stage.firstElementChild && stage.firstElementChild.setAttribute('style', 'max-width:100%;height:auto');
    status.textContent = (cc ? t('twin.cc.note') + ' ' : '') + (replay != null && fr ? t('twin.playing', { s: fr.t }) : t('twin.time', { s: Math.round(tw.time) }));
    drawAlarms(view); drawTrend(); drawCompare();
  }
  function drawAlarms(view) {
    const items = Object.entries(view.alarms);
    alarmBox.replaceChildren(el('h4', {}, t('twin.alarms')), items.length ? el('ul', { class: 'plant-list' }, ...items.map(([tag, k]) => el('li', { 'data-twin-alarm': tag }, tag + ': ' + t('twin.alarm.' + k)))) : el('p', {}, t('twin.noalarms')));
  }
  function drawTrend() {
    const tw = cur(), tags = Object.keys(tw.fields).filter((k) => tw.fields[k].signal).sort();
    if (!tab) tab = tags.find((k) => tw.fields[k].signal === 'flow') || tags[0];
    const sel = el('select', { class: 'select-cc', 'aria-label': t('twin.trend'), 'data-twin-trendtag': '', on: { change: (e) => { tab = e.target.value; drawTrend(); } } }, ...tags.map((k) => { const o = el('option', { value: k }, k); if (k === tab) o.selected = true; return o; }));
    const ser = tw.series(tab), W = 300, H = 60;
    let svg = '';
    if (ser.length > 1) {
      const t0_ = ser[0][0], t1 = ser[ser.length - 1][0], ys = ser.map((p) => p[1]), lo = Math.min(...ys), hi = Math.max(...ys), sp = hi - lo || 1;
      svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" data-twin-trendsvg><polyline fill="none" stroke="#1f77b4" stroke-width="1.2" points="${ser.map((p) => (((p[0] - t0_) / (t1 - t0_ || 1)) * W).toFixed(1) + ',' + (H - 4 - ((p[1] - lo) / sp) * (H - 8)).toFixed(1)).join(' ')}"/></svg>`;
    }
    const slider = el('input', { type: 'range', min: 0, max: Math.max(0, tw.hist.length - 1), value: replay ?? Math.max(0, tw.hist.length - 1), 'aria-label': t('twin.playback'), 'data-twin-playback': '', on: { input: (e) => { stop(); replay = Number(e.target.value); draw(); } } });
    const holder = el('div', {}); holder.innerHTML = svg;
    trendBox.replaceChildren(el('h4', {}, t('twin.trend')), sel, holder, el('label', {}, t('twin.playback') + ' ', slider), ' ', btn(t('twin.live'), () => { replay = null; draw(); }, { 'data-twin-golive': '' }));
  }
  function drawCompare() {
    const rows = cur().compare(5);
    cmpBox.replaceChildren(el('h4', {}, t('twin.compare')), rows.length ? el('table', { class: 'plant-table' }, el('tr', {}, ...['Tag', 'Measured', 'Simulated', '%'].map((h) => el('th', {}, h))),
      ...rows.map((r) => el('tr', { 'data-twin-cmp': r.tag, 'data-within': r.within ? 1 : 0 }, el('td', {}, r.tag), el('td', {}, String(r.measured)), el('td', {}, String(r.simulated)), el('td', {}, r.pct + (r.within ? '' : ' !'))))) : el('p', {}, t('twin.compare.none')));
  }
  function drawFields() {
    const tw = cur();
    const rows = Object.keys(tw.fields).sort().map((tag) => {
      const f = tw.fields[tag];
      const plc = el('input', { type: 'text', value: f.plc || '', maxlength: 40, 'aria-label': tag + ' ' + t('twin.f.plc'), style: 'width:5rem', 'data-twin-plc': tag, on: { change: (e) => { typed[tag] = { ...(typed[tag] || {}), plc: e.target.value }; tw.setFields(tag, { plc: e.target.value }); saveTyped(); } } });
      const io = el('select', { class: 'select-cc', 'aria-label': tag + ' ' + t('twin.f.io'), on: { change: (e) => { typed[tag] = { ...(typed[tag] || {}), io: e.target.value }; tw.setFields(tag, { io: e.target.value }); saveTyped(); } } }, ...['', 'AI', 'AO', 'DI', 'DO'].map((v) => { const o = el('option', { value: v }, v || '-'); if (v === f.io) o.selected = true; return o; }));
      const lim = (k, label) => el('input', { type: 'number', step: 'any', value: f[k] ?? '', 'aria-label': tag + ' ' + label, style: 'width:3.5rem', 'data-twin-lim': tag + ':' + k, on: { change: (e) => { const v = e.target.value === '' ? null : Number(e.target.value); typed[tag] = { ...(typed[tag] || {}), [k]: v }; tw.setFields(tag, { [k]: v }); tw.refresh(); saveTyped(); draw(); } } });
      return el('tr', {}, el('td', {}, tag), el('td', { title: f.guid || '', style: 'max-width:5rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, f.guid || ''), el('td', {}, plc), el('td', {}, io), el('td', {}, f.signal && f.io !== 'DI' && f.io !== 'DO' ? lim('alarmLow', t('twin.f.low')) : ''), el('td', {}, f.signal && f.io !== 'DI' && f.io !== 'DO' ? lim('alarmHigh', t('twin.f.high')) : ''));
    });
    const fill = (scheme) => () => { const a = allocateAddresses(tw.fields, scheme); for (const [tag, f] of Object.entries(a)) if (f.plc !== tw.fields[tag].plc) { typed[tag] = { ...(typed[tag] || {}), plc: f.plc, io: f.io }; tw.setFields(tag, { plc: f.plc }); } saveTyped(); drawFields(); };
    const problems = ioCheck(tw.fields);
    const fmuIn = el('input', { type: 'file', accept: '.xml', 'aria-label': t('twin.fmu.in'), 'data-twin-fmuin': '', on: { change: async (e) => { const f0 = e.target.files[0]; if (!f0) return; const d = readFmuDescription(await f0.text()); say(d ? t('twin.fmu.done', { m: mapFmu(d, tw).matched.length, u: mapFmu(d, tw).unmatched.length }) : t('twin.fmu.bad')); } } });
    fieldBox.replaceChildren(el('h4', {}, t('twin.fields')),
      el('div', { style: 'overflow-x:auto;max-width:100%' }, el('table', { class: 'plant-table' }, el('tr', {}, ...[t('twin.f.tag'), t('twin.f.guid'), t('twin.f.plc'), t('twin.f.io'), t('twin.f.low'), t('twin.f.high')].map((h) => el('th', {}, h))), ...rows)),
      problems.length ? el('p', { 'data-twin-iocheck': '' }, t('twin.iocheck', { n: problems.length })) : null,
      el('div', { style: 'display:flex;gap:0.25rem;flex-wrap:wrap;margin:0.25rem 0' },
        btn(t('twin.fill.iec'), fill('iec'), { 'data-twin-filliec': '' }), btn(t('twin.fill.modbus'), fill('modbus')),
        btn(t('twin.io.csv'), () => download('plc-io-list.csv', ioListCsv(structure, tw.fields), 'text/csv'), { 'data-twin-iocsv': '' }),
        btn(t('twin.fmu.out'), () => download('modelDescription.xml', fmuDescription(tw), 'application/xml'), { 'data-twin-fmuout': '' })),
      el('label', {}, t('twin.fmu.in') + ' ', fmuIn), el('p', {}, t('twin.fmu.note')));
  }
  function drawCtl() {
    const tw = cur(), valves = [...tw.sim.valves.keys()], pumps = [...tw.sim.pumps.keys()];
    const vsel = el('select', { class: 'select-cc', 'aria-label': t('twin.valve'), 'data-twin-valve': '' }, ...valves.map((v) => el('option', { value: v }, v)));
    const range = el('input', { type: 'range', min: 0, max: 100, value: 100, 'aria-label': t('twin.open'), 'data-twin-open': '', on: { input: () => { tw.sim.setValve(vsel.value, range.value / 100); tw.refresh(); draw(); } } });
    vsel.addEventListener('change', () => { range.value = Math.round((tw.sim.valves.get(vsel.value) ?? 1) * 100); });
    const psel = el('select', { class: 'select-cc', 'aria-label': t('twin.pump'), 'data-twin-pump': '' }, ...pumps.map((v) => el('option', { value: v }, v)));
    const pb = btn(t('twin.pump') + ' ' + t('twin.on'), () => { const on = !(tw.sim.pumps.get(psel.value)); tw.sim.setPump(psel.value, on); pb.setAttribute('aria-pressed', String(on)); tw.refresh(); draw(); }, { 'aria-pressed': 'true', 'data-twin-pumptoggle': '' });
    ctl.replaceChildren(...(valves.length ? [vsel, el('label', {}, t('twin.open') + ' ', range)] : []), ...(pumps.length ? [psel, pb] : []));
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } const b = bar.querySelector('[data-twin-run]'); if (b) { b.setAttribute('aria-pressed', 'false'); b.textContent = t('twin.start'); } }
  function start() { replay = null; timer = setInterval(() => { cur().tick(1); draw(); }, 400); const b = bar.querySelector('[data-twin-run]'); if (b) { b.setAttribute('aria-pressed', 'true'); b.textContent = t('twin.pause'); } }
  function build() {
    bar.replaceChildren(
      btn(t('twin.start'), () => (timer ? stop() : start()), { 'data-twin-run': '', 'aria-pressed': 'false' }),
      btn(t('twin.step'), () => { replay = null; cur().run(10); draw(); }, { 'data-twin-step': '' }),
      btn(t('twin.reset'), () => { stop(); load().catch((e) => say(e.message)); }, { 'data-twin-reset': '' }),
      btn(t('twin.cc'), () => {
        stop(); cc = !cc; replay = null; tab = null;
        if (cc) { active = live.commissioningCopy(); } else active = live;
        bar.querySelector('[data-twin-cc]').setAttribute('aria-pressed', String(cc));
        drawCtl(); drawFields(); draw();
      }, { 'data-twin-cc': '', 'aria-pressed': 'false' }),
      btn(t('twin.cc.run'), () => { if (!cc) { say(t('twin.cc.note')); return; } const r = runScenario(active, [{ at: 5, pump: [[...active.sim.pumps.keys()][0], false] }, { at: 20, pump: [[...active.sim.pumps.keys()][0], true] }, { at: 30, valve: [[...active.sim.valves.keys()][0], 0] }], 60); say(t('twin.cc.done', { n: r.alarms.length })); draw(); }, { 'data-twin-ccrun': '' }));
    if (tint) bar.append(btn(t('twin.3d'), () => { try { const r = tint(Object.keys(cur().fields).map((tag) => ({ tag, state: cur().alarms()[tag] || 'ok', text: '' }))); say(t('twin.3d.done', { n: r && r.matched != null ? r.matched : 0 })); } catch (e) { say(e.message); } }, { 'data-twin-3d': '' }));
    const csvIn = el('textarea', { rows: 3, style: 'width:100%', 'aria-label': t('twin.csv.in'), 'data-twin-csv': '', placeholder: '%IW40,41.5' });
    const host = el('input', { type: 'text', placeholder: '192.168.1.10', 'aria-label': t('twin.read.host'), style: 'width:9rem', 'data-twin-host': '' });
    const nt = net();
    const ctlRead = nt ? el('div', {}, host, btn(t('twin.read.go'), async () => {
      try {
        const tw = live, items = Object.entries(tw.fields).filter(([, f]) => f.plc && /^(hr|ir|co|di):|^[34]\d{4}$/.test(f.plc) && (f.io === 'AI' || f.io === 'DI'));
        const reader = (readerFactory || (async (n) => (await import('../../../live/index.js')).makeReader(n)))(guardNet(nt));
        const samples = await (await reader).read({ protocol: 'modbus', host: host.value.trim(), unit: 1, nodes: items.map(([, f]) => f.plc), tags: items.map(([, f]) => ({ node: f.plc, type: f.io === 'DI' ? 'bool' : 'u16' })) });
        say(t('twin.csv.done', { n: tw.feed(samples).length })); draw();
      } catch (e) { say(e.message); }
    })) : el('p', {}, t('twin.read.nostudio'));
    body.replaceChildren(bar, status, stage, ctl, alarmBox, trendBox, cmpBox,
      el('h4', {}, t('twin.csv.in')), csvIn, btn(t('twin.csv.load'), () => {
        const rows = csvIn.value.split(/\r?\n/).map((l) => l.split(',')).filter((r) => r.length >= 2 && r[0].trim());
        const n = cur().feed(rows.map(([node, value]) => ({ node: node.trim(), value: Number(value), quality: Number.isFinite(Number(value)) ? 'good' : 'bad' })));
        say(t('twin.csv.done', { n: n.length })); draw();
      }, { 'data-twin-csvload': '' }),
      el('h4', {}, t('twin.read.ctl')), ctlRead, fieldBox);
    drawCtl(); drawFields();
  }
  const root = section(t('twin.title'), [el('p', {}, t('twin.intro')), btn(t('twin.read'), () => load().catch((e) => { say(e.message); }), { 'data-twin-load': '' }), body]);
  root.setAttribute('data-plant-twin', '');
  root.addEventListener('toggle', () => { if (!root.open) stop(); });
  root.twin = { load, get active() { return active; }, get live() { return live; }, stop, start };
  return root;
}
