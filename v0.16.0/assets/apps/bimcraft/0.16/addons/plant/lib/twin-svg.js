/* SPDX-License-Identifier: Apache-2.0 */
/**
 * twin-svg.js — the live layer on the P&ID (0.16 FX.1356). DOM-free: text in, text out (tested in Node).
 *
 *   liveSvg(baseSvg, sheet, view) → the P&ID sheet's SVG with a `<g class="twin-live">` laid over it
 *     sheet = one sheet of the layout (PidLink.sheets().sheets[i]: equipment [{ tag, kind, x, y, w, h }], lines [{ number, path, items }])
 *     view  = { frame (Twin.frame), alarms (Twin.alarms()), measured (Twin.measuredNow()), fields (Twin.fields), mode }
 *   What it draws: flow along each line as moving dashes and an arrow pointing the way it flows (still when nothing flows: grey, dotted),
 *   valve opening bars, tank and vessel levels, a pump running mark, each instrument's value (measured, then simulated beside it) and a red ring on an alarm.
 *   The motion is a CSS animation and stops for people who ask for reduced motion; the arrows and numbers carry the same facts without it.
 */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const r2 = (v) => Math.round(v * 100) / 100;
const fmt = (v) => (v == null || !Number.isFinite(v) ? '-' : Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));

export const STYLE = '.twin-live .tw-flow{animation:tw-dash 1s linear infinite}@keyframes tw-dash{to{stroke-dashoffset:-4.4}}'
  + '.twin-live .tw-ring{animation:tw-pulse 1.2s ease-in-out infinite}@keyframes tw-pulse{50%{opacity:.35}}'
  + '@media (prefers-reduced-motion: reduce){.twin-live .tw-flow,.twin-live .tw-ring{animation:none}}'
  + '.twin-live text{font-family:sans-serif;stroke:none}';

function longest(path) {
  let best = [0, 1, -1];
  for (let i = 1; i < path.length; i++) { const d = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); if (d > best[2]) best = [i - 1, i, d]; }
  return best;
}
function arrow(a, b, color) {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L, s = 2.2;
  return `<path class="tw-arrow" d="M${r2(mx + ux * s)} ${r2(my + uy * s)} L${r2(mx - ux * s - uy * s * 0.8)} ${r2(my - uy * s + ux * s * 0.8)} L${r2(mx - ux * s + uy * s * 0.8)} ${r2(my - uy * s - ux * s * 0.8)} Z" fill="${color}" stroke="none"/>`;
}

export function liveSvg(baseSvg, sheet, view = {}) {
  const { frame = { signals: {}, valves: {}, pumps: {}, levels: {}, flows: {} }, alarms = {}, measured = {}, fields = {}, mode = 'live' } = view;
  const out = [`<g class="twin-live" data-twin-mode="${esc(mode)}"><style>${STYLE}</style>`];
  for (const l of sheet.lines || []) {
    const f = frame.flows[l.number] || { q: 0, dir: 0 }, on = f.dir > 0 && l.path.length > 1;
    const color = on ? '#1f77b4' : '#8a8a8a';
    out.push(`<g class="tw-line" data-line="${esc(l.number)}" data-flowing="${on ? 1 : 0}">`);
    out.push(`<polyline class="${on ? 'tw-flow' : 'tw-still'}" points="${l.path.map((p) => r2(p[0]) + ',' + r2(p[1])).join(' ')}" stroke="${color}" stroke-width="${on ? 1.3 : 0.9}" stroke-dasharray="${on ? '2.2 2.2' : '0.8 2.4'}" fill="none" opacity="0.85"/>`);
    if (l.path.length > 1) {
      const [i, j] = longest(l.path), a = l.path[i], b = l.path[j];
      if (on) out.push(arrow(a, b, color), `<text x="${r2((a[0] + b[0]) / 2)}" y="${r2((a[1] + b[1]) / 2 + 6)}" text-anchor="middle" font-size="2.3" fill="${color}" class="tw-qty">${fmt(f.q)} m3/h</text>`);
    }
    for (const it of l.items || []) {
      const tag = it.tag;
      if (it.cls === 'valve') {
        const open = (frame.valves[tag] ?? 1), c = open > 0 ? '#2e8b57' : '#c0392b';
        out.push(`<g class="tw-valve" data-tag="${esc(tag)}" data-open="${r2(open)}"><circle cx="${r2(it.x)}" cy="${r2(it.y)}" r="2.2" fill="${c}" opacity="0.35" stroke="none"/>`
          + `<rect x="${r2(it.x - 3.5)}" y="${r2(it.y + 9)}" width="7" height="1.3" fill="none" stroke="#555" stroke-width="0.25"/><rect x="${r2(it.x - 3.5)}" y="${r2(it.y + 9)}" width="${r2(7 * open)}" height="1.3" fill="${c}" stroke="none"/>`
          + `<text x="${r2(it.x)}" y="${r2(it.y + 12.4)}" text-anchor="middle" font-size="2" fill="${c}">${Math.round(open * 100)} %</text></g>`);
      } else {
        const sim = frame.signals[tag], meas = measured[tag], al = alarms[tag], f2 = fields[tag] || {}, unit = f2.unit || '';
        const cx = it.x, cy = it.y - 14, c = al ? '#d33a2f' : '#1d3557';
        out.push(`<g class="tw-inst" data-tag="${esc(tag)}" data-alarm="${al || ''}">`);
        if (al) out.push(`<circle class="tw-ring" cx="${r2(cx)}" cy="${r2(cy)}" r="6.6" fill="none" stroke="#d33a2f" stroke-width="0.9"/><text x="${r2(cx + 7.5)}" y="${r2(cy - 4)}" font-size="2.4" font-weight="bold" fill="#d33a2f">${al === 'high' ? 'HI' : 'LO'}</text>`);
        out.push(`<text x="${r2(cx)}" y="${r2(cy - 8.2)}" text-anchor="middle" font-size="2.6" font-weight="bold" fill="${c}" class="tw-val">${fmt(meas != null ? meas : sim)} ${esc(unit)}</text>`);
        if (meas != null && sim != null) out.push(`<text x="${r2(cx)}" y="${r2(cy - 11.2)}" text-anchor="middle" font-size="2" fill="#666" class="tw-sim">sim ${fmt(sim)}</text>`);
        out.push('</g>');
      }
    }
    out.push('</g>');
  }
  for (const e of sheet.equipment || []) {
    if (e.kind === 'tank' || e.kind === 'vessel') {
      const lv = frame.levels[e.tag];
      if (lv != null) out.push(`<g class="tw-level" data-tag="${esc(e.tag)}" data-level="${r2(lv)}"><rect x="${r2(e.x + 0.6)}" y="${r2(e.y + e.h - (e.h - 1.2) * lv - 0.6)}" width="${r2(e.w - 1.2)}" height="${r2((e.h - 1.2) * lv)}" fill="#1f77b4" opacity="0.28" stroke="none"/><text x="${r2(e.x + e.w / 2)}" y="${r2(e.y + e.h / 2)}" text-anchor="middle" font-size="3" fill="#1d3557">${Math.round(lv * 100)} %</text></g>`);
    } else if (e.kind === 'pump') {
      const on = frame.pumps[e.tag];
      out.push(`<g class="tw-pump" data-tag="${esc(e.tag)}" data-on="${on ? 1 : 0}"><circle cx="${r2(e.x + e.w - 1)}" cy="${r2(e.y + 1)}" r="2" fill="${on ? '#2e8b57' : '#8a8a8a'}" stroke="none"/><text x="${r2(e.x + e.w / 2)}" y="${r2(e.y - 2)}" text-anchor="middle" font-size="2.4" fill="${on ? '#2e8b57' : '#777'}">${on ? 'RUN' : 'STOP'}</text></g>`);
    }
  }
  out.push('</g>');
  return String(baseSvg).replace(/<\/svg>\s*$/, out.join('') + '</svg>');
}
