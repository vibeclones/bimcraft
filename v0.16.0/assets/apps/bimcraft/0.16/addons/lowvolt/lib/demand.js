/* SPDX-License-Identifier: Apache-2.0 */
/**
 * demand.js — connected load and demand load per board and for the building (DOM-free). An aid for an engineer to check.
 *
 * Connected load of a load = watts · quantity / power factor, in VA. The person's own per-load factor and a board's diversity factor are NOT used:
 * the only factors here are the rules' (from the rule pack applied, each with its clause) and the person's own per load kind, marked as theirs.
 * A board = every load it feeds, its own circuits and the boards below it, so the factors apply to what its feeder carries. The building = every
 * load once, with the factors on the building's totals (so it need not be the sum of the boards).
 *
 * A rule: { kind, occupancies?: [ids] (none = all), method, clause, read, ... }
 *   full      100 %
 *   bands     bands: [[up to VA | null, percent], ...], on the total of that kind, portion by portion
 *   join      the loads are counted with another kind (into)
 *   count     counts: [percent for 1, 2, ... units], the last one for more; floorLargest: n = never less than the n largest units
 *   threshold from / pct: with this many units or more, pct
 *   managed   the load-management limit, where the load has one (vehicle charging)
 *   largest   an extra line: pct − 100 percent of the largest single unit of the kinds listed
 *   pool      kinds: [...], bands: the loads of those kinds are added into ONE sum and the bands run on that sum; each kind keeps its line
 *             with its share of the pooled demand. area: { vaPerM2, replaces: [kinds] } and perCircuit (VA): with a floor area typed, the
 *             connected loads of the replaced kinds leave the pool and area × vaPerM2 goes in as a line; circuits × perCircuit as another.
 * A kind with no rule is counted at full load and said so. Heating and cooling: with noncoincident on, only the larger is counted.
 */
export const DEMAND_KINDS = ['lighting', 'socket', 'heating', 'cooling', 'motor', 'kitchen', 'appliance', 'ev', 'general'];

/** bands on a total VA → demand VA and the portions used. */
export function bandDemand(va, bands) {
  let left = va, from = 0, demand = 0; const parts = [];
  for (const [upTo, pct] of bands) {
    const width = upTo === null || upTo === undefined ? Infinity : upTo - from, take = Math.min(left, width);
    if (take > 0) { demand += take * pct / 100; parts.push({ va: take, pct }); left -= take; }
    if (upTo !== null && upTo !== undefined) from = upTo;
    if (left <= 0) break;
  }
  if (left > 0) { demand += left; parts.push({ va: left, pct: 100 }); }
  return { demand, parts };
}

/** The circuits each board feeds, its own and those of the boards below. */
function loadsOf(project) {
  const boards = new Map(project.boards.map((b) => [b.id, b])), byBoard = new Map(project.boards.map((b) => [b.id, []]));
  for (const c of project.circuits) if (byBoard.has(c.board)) byBoard.get(c.board).push(c);
  const feederBoard = new Map(project.circuits.map((c) => [c.id, c.board]));
  const children = new Map(project.boards.map((b) => [b.id, []]));
  for (const b of project.boards) { const up = feederBoard.get(b.fedFrom); if (up && children.has(up)) children.get(up).push(b.id); }
  const under = (id, seen) => {
    if (seen.has(id)) return [];
    seen.add(id);
    const own = [];
    for (const c of byBoard.get(id) || []) for (const l of c.loads) if (l.watts * l.qty > 0) own.push({ load: l, circuit: c, board: boards.get(c.board) });
    for (const child of children.get(id) || []) own.push(...under(child, seen));
    return own;
  };
  return { under, all: () => project.boards.flatMap((b) => (byBoard.get(b.id) || []).flatMap((c) => c.loads.filter((l) => l.watts * l.qty > 0).map((l) => ({ load: l, circuit: c, board: b })))) };
}

/** items → { lines, loadVA, demandVA }. rules = the applied rules for this occupancy. */
export function demandOf(items, demand, opts = {}) {
  const occ = demand.occupancy;
  const rules = (demand.rules || []).filter((r) => !r.occupancies || !r.occupancies.length || r.occupancies.includes(occ));
  const ruleFor = (kind) => rules.find((r) => r.kind === kind);
  const groups = new Map();
  const unit = (x) => x.load.watts / x.load.pf;
  for (const x of items) {
    let kind = x.load.kind;
    const r = ruleFor(kind);
    if (r && r.method === 'join' && !(demand.own && demand.own[kind] !== undefined)) kind = r.into;
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push(x);
  }
  const lines = [];
  // a pool rule: the kinds listed are summed and banded together (a kind with the person's own factor leaves the pool)
  const pool = rules.find((r) => r.method === 'pool'), own0 = demand.own || {};
  const dw = demand.dwelling || {}, area = pool && pool.area && opts.whole ? Math.max(0, Number(dw.area) || 0) : 0;
  const poolKinds = pool ? pool.kinds.filter((k) => own0[k] === undefined || own0[k] === null) : [];
  const replaced = pool && pool.area && area > 0 ? pool.area.replaces.filter((k) => poolKinds.includes(k)) : [];
  const notes = [];
  for (const kind of DEMAND_KINDS) {
    const list = groups.get(kind); if (!list) continue;
    const loadVA = list.reduce((s, x) => s + unit(x) * x.load.qty, 0), units = list.reduce((s, x) => s + x.load.qty, 0);
    const joined = [...new Set(list.map((x) => x.load.kind))].filter((k) => k !== kind);
    let demandVA = loadVA, clause = '', read = '', how = { key: 'lowvolt.dm.how.norule' }, parts = null;
    const r = ruleFor(kind), own = demand.own ? demand.own[kind] : undefined;
    if (poolKinds.includes(kind)) {
      clause = pool.clause || ''; read = pool.read || '';
      how = replaced.includes(kind) ? { key: 'lowvolt.dm.how.byarea' } : { key: 'lowvolt.dm.how.pooled' };
      demandVA = 0;
    } else if (own !== undefined && own !== null) { demandVA = loadVA * own / 100; how = { key: 'lowvolt.dm.how.own' }; }
    else if (r) {
      clause = r.clause || ''; read = r.read || ''; how = { key: 'lowvolt.dm.how.full' };
      if (r.method === 'bands') { const b = bandDemand(loadVA, r.bands); demandVA = b.demand; parts = b.parts; how = { key: 'lowvolt.dm.how.bands' }; }
      else if (r.method === 'count') {
        const n = Math.max(1, Math.round(units)), pct = r.counts[Math.min(n, r.counts.length) - 1];
        demandVA = loadVA * pct / 100; how = { key: 'lowvolt.dm.how.count', vars: { n } };
        if (r.floorLargest) {
          const each = list.flatMap((x) => Array(Math.min(r.floorLargest, Math.ceil(x.load.qty))).fill(unit(x))).sort((a, b) => b - a);
          const floor = Math.min(loadVA, each.slice(0, r.floorLargest).reduce((s, v) => s + v, 0));
          if (floor > demandVA) { demandVA = floor; how = { key: 'lowvolt.dm.how.floor', vars: { n: r.floorLargest } }; }
        }
      } else if (r.method === 'threshold') { if (units >= r.from) { demandVA = loadVA * r.pct / 100; how = { key: 'lowvolt.dm.how.count', vars: { n: units } }; } else how = { key: 'lowvolt.dm.how.under', vars: { n: r.from } }; }
      else if (r.method === 'managed') {
        demandVA = list.reduce((s, x) => { const full = unit(x) * x.load.qty; return s + (x.load.managedW ? Math.min(full, x.load.managedW / x.load.pf) : full); }, 0);
        how = { key: demandVA < loadVA ? 'lowvolt.dm.how.managed' : 'lowvolt.dm.how.full' };
      }
    }
    lines.push({ kind, joined, units, loadVA, demandVA, factorPct: loadVA > 0 ? demandVA / loadVA * 100 : 0, clause, read, how, parts, own: own !== undefined && own !== null, ruled: !!r, ...(poolKinds.includes(kind) ? { pooled: true, replaced: replaced.includes(kind) } : {}) });
  }
  if (pool) {
    const mine = lines.filter((l) => l.pooled);
    const calc = (kind, va, units, how) => ({ kind, joined: [], units, loadVA: va, demandVA: 0, factorPct: 0, clause: pool.clause || '', read: pool.read || '', how, parts: null, own: false, ruled: true, pooled: true, computed: true });
    if (area > 0) mine.push(calc('area', area * pool.area.vaPerM2, 1, { key: 'lowvolt.dm.how.area', vars: { m2: area, va: pool.area.vaPerM2 } }));
    const circuits = Math.max(0, Math.round(Number(dw.circuits) || 0));
    if (pool.perCircuit > 0 && opts.whole && circuits > 0) mine.push(calc('circuits', circuits * pool.perCircuit, circuits, { key: 'lowvolt.dm.how.circuits', vars: { n: circuits, va: pool.perCircuit } }));
    const sum = mine.filter((l) => !l.replaced).reduce((s, l) => s + l.loadVA, 0), b = bandDemand(sum, pool.bands);
    for (const l of mine) { if (!l.replaced) l.demandVA = sum > 0 ? b.demand * l.loadVA / sum : 0; l.factorPct = l.loadVA > 0 ? l.demandVA / l.loadVA * 100 : 0; if (l.computed) lines.push(l); }
    if (sum > 0 || mine.length) lines.push({ kind: 'pool', joined: [], units: 1, loadVA: sum, demandVA: 0, factorPct: 0, clause: pool.clause || '', read: pool.read || '', how: { key: 'lowvolt.dm.how.poolsum' }, parts: b.parts, own: false, ruled: true, info: true, computed: true, poolDemandVA: b.demand });
    if (opts.whole) {
      notes.push({ key: 'lowvolt.dm.note.notbuilt' });
      if (pool.area && area <= 0 && poolKinds.some((k) => pool.area.replaces.includes(k))) notes.push({ key: 'lowvolt.dm.note.noarea' });
    }
  }
  // heating and cooling that never run together: only the larger counts
  const nc0 = demand.noncoincidentRule, forced = !!(nc0 && nc0.forced && nc0.forced.occupancies.includes(occ));
  const nc = forced ? { clause: nc0.forced.clause, read: nc0.forced.read } : nc0, heat = lines.find((l) => l.kind === 'heating'), cool = lines.find((l) => l.kind === 'cooling');
  let dropped = '';
  if ((demand.noncoincident || forced) && nc && heat && cool) {
    const small = heat.demandVA >= cool.demandVA ? cool : heat;
    dropped = small.kind;
    Object.assign(small, { demandVA: 0, factorPct: 0, clause: nc.clause, read: nc.read || '', how: { key: 'lowvolt.dm.how.noncoincident' }, parts: null });
  }
  // the largest motor: an extra line on top of the loads already counted
  const big = rules.find((r) => r.method === 'largest');
  if (big) {
    const m = items.filter((x) => (big.kinds || ['motor']).includes(x.load.kind) && x.load.kind !== dropped).reduce((v, x) => Math.max(v, unit(x)), 0);
    if (m > 0) lines.push({ kind: 'largestMotor', joined: [], units: 1, loadVA: m, demandVA: m * (big.pct - 100) / 100, factorPct: big.pct - 100, clause: big.clause, read: big.read || '', how: { key: 'lowvolt.dm.how.largest' }, parts: null, extra: true, own: false, ruled: true });
  }
  const counted = (l) => !l.extra && !l.info && !l.replaced;
  return { lines, notes, forced, loadVA: lines.filter(counted).reduce((s, l) => s + l.loadVA, 0), demandVA: lines.reduce((s, l) => s + l.demandVA, 0) };
}

/** Amperes of a demand at a system's voltage (three phase: line to line; single: line to line where there is one). */
export function amps(va, sys) {
  if (!sys) return null;
  const v = sys.phases === 3 ? Math.sqrt(3) * sys.voltsLL : (sys.voltsLL || sys.voltsLN);
  return v > 0 ? va / v : null;
}

/** calculate the demand of a cleaned project. */
export function buildingDemand(project) {
  const demand = project.demand, tree = loadsOf(project), sys = new Map(project.systems.map((s) => [s.id, s]));
  const boards = project.boards.map((b) => { const d = demandOf(tree.under(b.id, new Set()), demand), s = sys.get(b.system) || null; return { id: b.id, name: b.name, tag: b.tag, system: s, amps: amps(d.demandVA, s), ...d }; });
  const all = tree.all(), building = demandOf(all, demand, { whole: true }), srcSys = sys.get(project.source.system) || null;
  const noKind = all.filter((x) => x.load.kind === 'general').map((x) => ({ board: x.board.tag || x.board.name, circuit: x.circuit.name || x.circuit.number, name: x.load.name, va: x.load.watts * x.load.qty / x.load.pf }));
  return { boards, building: { ...building, system: srcSys, amps: amps(building.demandVA, srcSys) }, noKind, pack: demand.name, from: demand.from, occupancy: demand.occupancy, hasRules: demand.rules.length > 0 };
}

const METHODS = ['full', 'bands', 'join', 'count', 'threshold', 'managed', 'largest', 'pool'];
const str = (v, n = 160) => (v === null || v === undefined ? '' : String(v).slice(0, n));
const pct = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 200 ? Number(v) : null);

/** A rule list as written in a pack or a file, with anything unreadable left out. */
export function cleanRule(r) {
  if (!r || typeof r !== 'object' || !METHODS.includes(r.method)) return null;
  if (r.method !== 'largest' && r.method !== 'pool' && !DEMAND_KINDS.includes(r.kind)) return null;
  const out = { kind: r.method === 'largest' ? 'largestMotor' : r.method === 'pool' ? 'pool' : r.kind, method: r.method, clause: str(r.clause), read: ['none', 'secondary', 'standard'].includes(r.read) ? r.read : 'none' };
  if (Array.isArray(r.occupancies) && r.occupancies.length) out.occupancies = r.occupancies.slice(0, 20).map((x) => str(x, 30));
  if (r.method === 'bands') {
    const bands = (Array.isArray(r.bands) ? r.bands : []).slice(0, 12).map((b) => [b && b[0] === null ? null : Number(b && b[0]), pct(b && b[1])]);
    if (!bands.length || bands.some(([u, p]) => p === null || (u !== null && !(u > 0)))) return null;
    out.bands = bands;
  }
  if (r.method === 'pool') {
    const kinds = Array.isArray(r.kinds) ? r.kinds : [];
    if (!kinds.length || kinds.some((k) => !DEMAND_KINDS.includes(k))) return null;
    out.kinds = [...new Set(kinds)];
    const bands = (Array.isArray(r.bands) ? r.bands : []).slice(0, 12).map((b) => [b && b[0] === null ? null : Number(b && b[0]), pct(b && b[1])]);
    if (!bands.length || bands.some(([u, p]) => p === null || (u !== null && !(u > 0)))) return null;
    out.bands = bands;
    if (r.area !== undefined) {
      const a = r.area, va = Number(a && a.vaPerM2), rep = Array.isArray(a && a.replaces) ? a.replaces : [];
      if (!(va > 0 && va <= 1000) || !rep.length || rep.some((k) => !out.kinds.includes(k))) return null;
      out.area = { vaPerM2: va, replaces: [...new Set(rep)] };
    }
    if (r.perCircuit !== undefined) { const v = Number(r.perCircuit); if (!(v >= 0 && v <= 100000)) return null; out.perCircuit = v; }
  }
  if (r.method === 'join') { if (!DEMAND_KINDS.includes(r.into)) return null; out.into = r.into; }
  if (r.method === 'count') { out.counts = (Array.isArray(r.counts) ? r.counts : []).slice(0, 40).map(pct); if (!out.counts.length || out.counts.includes(null)) return null; if (Number(r.floorLargest) > 0) out.floorLargest = Math.min(10, Math.round(Number(r.floorLargest))); }
  if (r.method === 'threshold') { out.from = Number(r.from); out.pct = pct(r.pct); if (!(out.from > 0) || out.pct === null) return null; }
  if (r.method === 'largest') { out.pct = pct(r.pct); if (out.pct === null || out.pct < 100) return null; out.kinds = (Array.isArray(r.kinds) ? r.kinds : ['motor']).filter((k) => DEMAND_KINDS.includes(k)); }
  return out;
}
/** The demand part of a project: what a pack gave, plus the person's choices. */
export function cleanDemand(d0) {
  const d = d0 && typeof d0 === 'object' ? d0 : {};
  const rules = (Array.isArray(d.rules) ? d.rules : []).slice(0, 80).map(cleanRule).filter(Boolean);
  const occupancies = (Array.isArray(d.occupancies) ? d.occupancies : []).slice(0, 20).map((o) => ({ id: str(o && o.id, 30), name: str(o && o.name, 80) })).filter((o) => o.id);
  const own = {};
  for (const k of DEMAND_KINDS) { const v = d.own && d.own[k]; if (v !== null && v !== undefined && v !== '' && pct(v) !== null) own[k] = pct(v); }
  const nc = d.noncoincidentRule && typeof d.noncoincidentRule === 'object' ? { clause: str(d.noncoincidentRule.clause), read: str(d.noncoincidentRule.read, 20) } : null;
  const f = nc && d.noncoincidentRule.forced, fo = f && typeof f === 'object' && Array.isArray(f.occupancies) ? f.occupancies.slice(0, 20).map((x) => str(x, 30)).filter(Boolean) : [];
  if (nc && fo.length) nc.forced = { occupancies: fo, clause: str(f.clause), read: str(f.read, 20) };
  const dw = d.dwelling && typeof d.dwelling === 'object' ? d.dwelling : {}, num = (v, hi, whole) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(hi, whole ? Math.round(n) : n) : 0; };
  return { from: str(d.from, 40), name: str(d.name, 80), occupancy: occupancies.some((o) => o.id === d.occupancy) ? d.occupancy : occupancies[0] ? occupancies[0].id : '', occupancies, noncoincident: d.noncoincident === true, noncoincidentRule: nc, rules, own, dwelling: { area: num(dw.area, 100000, false), circuits: num(dw.circuits, 50, true) } };
}
