/* SPDX-License-Identifier: Apache-2.0 */
/**
 * support-pdf.js — PDF of the support drawings, the isometric and the calculation report (FX.1359). No new writer: the drawings go through BimCraft's own
 * vector PDF (pdf.js toPdf), the report through its document PDF (report/doc-pdf.js docPdf) — the writers the plans and the specifications already use.
 *
 *   entitiesPdf(sheets: [{ entities, paper: { w, h } }], { title }) → Promise<{ bytes, missing }>   one page per sheet; iso.js entities (line, circle, poly, hatch, text)
 *   reportPdf(markdown, { title, footer }) → Promise<{ bytes, pages, missing }>   the report's Markdown (support-report.js `markdown`)
 */
const PEN = { pipe: 0.7, frame: 0.5, dim: 0.18, bom: 0.18, symbol: 0.35, text: 0.18, weld: 0.1 };

export function itemsOf(entities) {
  const items = [];
  for (const e of entities || []) {
    const w = PEN[e.role] || 0.25;
    if (e.type === 'line') items.push({ k: 'path', pts: [[e.x1, e.y1], [e.x2, e.y2]], closed: false, w, dash: null, fill: false });
    else if (e.type === 'circle') items.push({ k: 'circle', c: [e.cx, e.cy], r: e.r, w, dash: null });
    else if (e.type === 'poly') items.push({ k: 'path', pts: e.pts.map((p) => [p.x, p.y]), closed: !!e.closed, w, dash: null, fill: false });
    else if (e.type === 'hatch') for (const l of e.loops) { const pts = []; for (let i = 0; i + 1 < l.length; i += 2) pts.push([l[i], l[i + 1]]); items.push({ k: 'path', pts, closed: true, w: 0.05, dash: null, fill: true }); }
    else if (e.type === 'text') items.push({ k: 'text', x: e.x, y: e.y - (e.va === 'middle' ? e.h * 0.35 : 0), s: String(e.s), h: e.h, align: e.ha === 'left' ? 'left' : e.ha === 'right' ? 'right' : 'center', rot: e.rot || 0 });
  }
  return items;
}

export async function entitiesPdf(sheets, { title = '' } = {}) {
  const { toPdf } = await import('../../../pdf.js');
  const lists = sheets.map((s) => ({ w: s.paper.w, h: s.paper.h, items: itemsOf(s.entities) }));
  return toPdf(lists, { title });
}

export async function reportPdf(markdown, { title = '', footer = '' } = {}) {
  const [{ docPdf }, { parseMarkdown }] = await Promise.all([import('../../../report/doc-pdf.js'), import('../../../report/md-blocks.js')]);
  return docPdf(parseMarkdown(String(markdown || '')), { title, paper: 'a4', footer });
}
