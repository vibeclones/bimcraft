/* SPDX-License-Identifier: Apache-2.0 */
/** splat-worker.js — sorts a splat capture back to front off the main thread. { type:'init', P, n } once; { type:'sort', id, eye, fwd } any time → { id, order } (the order buffer is handed over; give it back with { type:'give', order }). */
import { orderFor } from './splat-math.js';
let P = null, n = 0; const spare = [];
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { P = m.P; n = m.n; }
  else if (m.type === 'give') { spare.push(m.order); }
  else if (m.type === 'sort' && P) {
    const t0 = performance.now(), out = spare.pop() || new Uint32Array(n);
    orderFor(P, n, m.eye, m.fwd, out);
    self.postMessage({ id: m.id, order: out, ms: performance.now() - t0 }, [out.buffer]);
  }
};
