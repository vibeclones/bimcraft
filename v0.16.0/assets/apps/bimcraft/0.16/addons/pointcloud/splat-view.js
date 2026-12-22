/* SPDX-License-Identifier: Apache-2.0 */
/**
 * splat-view.js — a Gaussian splat capture drawn as true splats in the app's three.js view (WebGL2). Our own pass, written from the published description of the method:
 * every splat is an ellipsoid of one color and one opacity. One instanced quad a splat: the vertex stage projects the ellipsoid's 3D covariance to a 2D ellipse on the
 * screen (the perspective's local linear map) and sizes the quad to cover it, clamped so one near splat cannot fill the view; the fragment stage fades by the Gaussian
 * falloff and drops what is nearly clear. Premultiplied alpha, depth test on, depth write off, drawn after the opaque model. The order of drawing (back to front) comes
 * from a worker that sorts when the eye has turned more than a few degrees or moved; the instance order buffer is swapped when the sort comes back (never every frame).
 * Per-splat data lives in a float texture (3 texels a splat), the instance attribute is the splat's number in draw order.
 *   createSplatView({ workerUrl, invalidate, clipPlanes, pointSize }) → view: .load(capture), .group, .setMatrix(m), .setPoints(on), .stats(), .localBox(), .dispose()
 *   capture = { P: Float32Array (n x 3), C: Uint8Array (n x 3, sRGB bytes), shapes: { scale, rot, opacity } }
 */
import * as THREE from 'three';
import { halfAxes, covariance, orderFor, needsResort } from './splat-math.js';

export const SPLAT_RENDER_ORDER = 5000;   // after the model's opaque and transparent parts (glass, x-ray, section caps use orders below this)
const TEXW = 2048;

const VS = `
  precision highp float; precision highp sampler2D;
  attribute float aIdx; uniform highp sampler2D uTex; uniform vec2 uViewport; uniform float uTexW; uniform float uMaxPx;
  varying vec4 vColor; varying vec2 vPos;
  #include <clipping_planes_pars_vertex>
  vec4 fetch(float k){ float id = aIdx * 3.0 + k; float y = floor(id / uTexW); float x = id - y * uTexW; return texelFetch(uTex, ivec2(int(x), int(y)), 0); }
  vec3 srgbToLinear(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  void main(){
    vec4 t0 = fetch(0.0), t1 = fetch(1.0), t2 = fetch(2.0);
    vec4 mvPosition = modelViewMatrix * vec4(t0.xyz, 1.0);
    bool ortho = projectionMatrix[3][3] > 0.5;
    float tz = -mvPosition.z;
    if (!ortho && tz < 0.02) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vColor = vec4(0.0); vPos = vec2(9.0); return; }
    vec4 cp = projectionMatrix * mvPosition;
    mat3 V = mat3(t0.w, t1.x, t1.y, t1.x, t1.z, t1.w, t1.y, t1.w, t2.x);
    mat3 W = mat3(modelViewMatrix);
    mat3 Vc = W * V * transpose(W);
    float fx = projectionMatrix[0][0] * uViewport.x * 0.5, fy = projectionMatrix[1][1] * uViewport.y * 0.5;
    vec3 j0, j1;
    if (ortho) { j0 = vec3(fx, 0.0, 0.0); j1 = vec3(0.0, fy, 0.0); }
    else { j0 = vec3(fx / tz, 0.0, fx * mvPosition.x / (tz * tz)); j1 = vec3(0.0, fy / tz, fy * mvPosition.y / (tz * tz)); }
    float a = dot(j0, Vc * j0) + 0.3, b = dot(j0, Vc * j1), d = dot(j1, Vc * j1) + 0.3;
    float mid = 0.5 * (a + d), rad = length(vec2(0.5 * (a - d), b));
    float l1 = mid + rad, l2 = max(mid - rad, 0.1);
    vec2 v1 = rad < 1e-6 ? vec2(1.0, 0.0) : normalize(vec2(b, l1 - a));
    if (abs(b) < 1e-9) v1 = a >= d ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec2 ax1 = min(3.0 * sqrt(l1), uMaxPx) * v1, ax2 = min(3.0 * sqrt(l2), uMaxPx) * vec2(v1.y, -v1.x);
    vec2 corner = position.xy;
    vec2 px = corner.x * ax1 + corner.y * ax2;
    gl_Position = cp; gl_Position.xy += px * 2.0 / uViewport * cp.w;
    vPos = corner * 3.0;
    float pk = t2.y; float r = floor(pk / 65536.0), g = floor((pk - r * 65536.0) / 256.0), bl = pk - r * 65536.0 - g * 256.0;
    vColor = vec4(srgbToLinear(vec3(r, g, bl) / 255.0), t2.z);
    #include <clipping_planes_vertex>
  }`;
const FS = `
  precision highp float;
  varying vec4 vColor; varying vec2 vPos;
  #include <clipping_planes_pars_fragment>
  void main(){
    #include <clipping_planes_fragment>
    float r2 = dot(vPos, vPos);
    if (r2 > 9.0) discard;
    float alpha = vColor.a * exp(-0.5 * r2);
    if (alpha < 0.0039) discard;
    vec4 c = linearToOutputTexel(vec4(vColor.rgb, 1.0));
    gl_FragColor = vec4(c.rgb * alpha, alpha);
  }`;
const PT_VS = `attribute vec3 color; varying vec3 vC; uniform float uSize;
  #include <clipping_planes_pars_vertex>
  void main(){ vC = color; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition; gl_PointSize = uSize;
    #include <clipping_planes_vertex>
  }`;
const PT_FS = `varying vec3 vC;
  #include <clipping_planes_pars_fragment>
  void main(){
    #include <clipping_planes_fragment>
    gl_FragColor = linearToOutputTexel(vec4(vC, 1.0)); }`;
const lin = (b) => { const c = b / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const LIN = new Float32Array(256).map((_, i) => lin(i));

export function createSplatView({ workerUrl, invalidate = () => {}, clipPlanes = () => [], pointSize = () => 2, phone = false } = {}) {
  const st = { n: 0, worker: null, busy: false, last: null, sorts: 0, sortMs: 0, lastAt: 0, jobId: 0, points: false, radius: 1, center: [0, 0, 0], half: [0, 0, 0], disposed: false, firstSortMs: 0, lastFwd: null };
  const group = new THREE.Group(); group.name = 'splats'; group.matrixAutoUpdate = false;
  let mesh = null, pts = null, tex = null, geo = null, mat = null, pmat = null, P = null, idx = null, idxAttr = null;
  const v2 = new THREE.Vector2(), inv = new THREE.Matrix4(), e3 = new THREE.Vector3(), d3 = new THREE.Vector3();

  function startWorker() {
    if (!workerUrl || typeof Worker === 'undefined') return;
    try {
      const w = new Worker(workerUrl, { type: 'module' });
      w.onmessage = (ev) => {
        const m = ev.data; st.busy = false;
        if (st.disposed || !idxAttr) return;
        if (m.id !== st.jobId) { w.postMessage({ type: 'give', order: m.order }, [m.order.buffer]); invalidate(); return; }   // a newer order was made here meanwhile: this one is out of date
        const o = m.order; for (let i = 0; i < st.n; i++) idx[i] = o[i];
        w.postMessage({ type: 'give', order: o }, [o.buffer]);
        idxAttr.needsUpdate = true; st.sorts++; st.sortMs = m.ms; st.last = st.pending; st.lastFwd = st.last.fwd; invalidate();
      };
      w.onerror = () => { st.busy = false; };
      const copy = P.slice(); w.postMessage({ type: 'init', P: copy, n: st.n }, [copy.buffer]);
      st.worker = w;
    } catch { st.worker = null; }
  }

  function before(renderer, scene, camera) {
    if (!mesh) return;
    renderer.getDrawingBufferSize(v2); mat.uniforms.uViewport.value.copy(v2);
    pmat.uniforms.uSize.value = pointSize() * (renderer.getPixelRatio ? renderer.getPixelRatio() : 1);
    const planes = clipPlanes() || []; mat.clippingPlanes = planes; pmat.clippingPlanes = planes;
    if (st.points) return;
    inv.copy(mesh.matrixWorld).invert();
    camera.getWorldPosition(e3); const eye = e3.clone().applyMatrix4(inv).toArray();
    camera.getWorldDirection(d3); const fwd = d3.transformDirection(inv).toArray();
    if (st.last && !needsResort(st.last, eye, fwd, st.radius)) return;
    if (!st.last) {   // the first frame: sorted here so it is right at once
      const t0 = performance.now(); orderFor(P, st.n, eye, fwd, idx); st.jobId++; st.firstSortMs = performance.now() - t0; idxAttr.needsUpdate = true; st.last = { eye, fwd }; st.sorts++; st.lastFwd = fwd;
      if (!st.worker) startWorker();
      return;
    }
    if (st.busy || !st.worker || performance.now() - st.lastAt < 80) {
      if (!st.worker) { const t0 = performance.now(); orderFor(P, st.n, eye, fwd, idx); st.jobId++; st.sortMs = performance.now() - t0; idxAttr.needsUpdate = true; st.last = { eye, fwd }; st.sorts++; st.lastFwd = fwd; }
      else if (!st.busy) setTimeout(invalidate, 90);
      return;
    }
    st.busy = true; st.lastAt = performance.now(); st.pending = { eye, fwd }; st.jobId++;
    st.worker.postMessage({ type: 'sort', id: st.jobId, eye, fwd });
  }

  const api = {
    group,
    get count() { return st.n; },
    /** Build the draw state; the arrays are not kept (the capture's own are freed by the caller). */
    load(cap) {
      const n = cap.P.length / 3, S = cap.shapes;
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { const v = cap.P[i * 3 + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
      const c = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2);
      st.n = n; st.center = c; st.half = [0, 1, 2].map((a) => (hi[a] - lo[a]) / 2); st.radius = Math.hypot(...st.half) || 1;
      P = new Float32Array(n * 3); for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) P[i * 3 + a] = cap.P[i * 3 + a] - c[a];
      const rows = Math.ceil((n * 3) / TEXW), data = new Float32Array(TEXW * rows * 4), CH = 32768;
      for (let s0 = 0; s0 < n; s0 += CH) {
        const m = Math.min(CH, n - s0), ax = halfAxes(S.scale.subarray(s0 * 3, (s0 + m) * 3), S.rot.subarray(s0 * 4, (s0 + m) * 4), m), cv = covariance(ax, m);
        for (let k = 0; k < m; k++) {
          const i = s0 + k, o = i * 12;
          data[o] = P[i * 3]; data[o + 1] = P[i * 3 + 1]; data[o + 2] = P[i * 3 + 2]; data[o + 3] = cv[k * 6];
          data[o + 4] = cv[k * 6 + 1]; data[o + 5] = cv[k * 6 + 2]; data[o + 6] = cv[k * 6 + 3]; data[o + 7] = cv[k * 6 + 4];
          data[o + 8] = cv[k * 6 + 5]; data[o + 9] = cap.C[i * 3] * 65536 + cap.C[i * 3 + 1] * 256 + cap.C[i * 3 + 2]; data[o + 10] = S.opacity[i];
        }
      }
      tex = new THREE.DataTexture(data, TEXW, rows, THREE.RGBAFormat, THREE.FloatType);
      tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
      geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      idx = new Float32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
      idxAttr = new THREE.InstancedBufferAttribute(idx, 1); idxAttr.setUsage(THREE.DynamicDrawUsage); geo.setAttribute('aIdx', idxAttr); geo.instanceCount = n;
      mat = new THREE.ShaderMaterial({
        vertexShader: VS, fragmentShader: FS, clipping: true, transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide, toneMapped: false,
        blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        uniforms: { uTex: { value: tex }, uViewport: { value: new THREE.Vector2(1280, 800) }, uTexW: { value: TEXW }, uMaxPx: { value: phone ? 256 : 512 } },
      });
      mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = SPLAT_RENDER_ORDER; mesh.name = 'splat-draw'; mesh.onBeforeRender = before;
      const pg = new THREE.BufferGeometry(), col = new Float32Array(n * 3);
      for (let i = 0; i < n * 3; i++) col[i] = LIN[cap.C[i]];
      pg.setAttribute('position', new THREE.BufferAttribute(P, 3)); pg.setAttribute('color', new THREE.BufferAttribute(col, 3));
      pmat = new THREE.ShaderMaterial({ vertexShader: PT_VS, fragmentShader: PT_FS, clipping: true, uniforms: { uSize: { value: 2 } } });
      pts = new THREE.Points(pg, pmat); pts.frustumCulled = false; pts.visible = false; pts.name = 'splat-points'; pts.renderOrder = SPLAT_RENDER_ORDER - 1; pts.onBeforeRender = before;
      group.add(mesh, pts);
      st.last = null;
    },
    setMatrix(m) { st.jobId++; group.matrix.copy(m); group.matrixWorldNeedsUpdate = true; group.updateMatrixWorld(true); st.last = null; invalidate(); },
    setPoints(on) { st.points = !!on; if (mesh) { mesh.visible = !on; pts.visible = !!on; } st.last = null; invalidate(); },
    get asPoints() { return st.points; },
    setVisible(v) { group.visible = !!v; invalidate(); },
    /** The capture's box in its own coordinates (not centered). */
    localBox() { return { min: st.center.map((v, a) => v - st.half[a]), max: st.center.map((v, a) => v + st.half[a]) }; },
    get center() { return st.center.slice(); },   // the capture's own middle: the group's matrix must carry it (see centerShift)
    stats() { return { splats: st.n, drawn: group.visible && mesh && !st.points ? st.n : 0, points: st.points ? st.n : 0, sorts: st.sorts, sortMs: st.sortMs, firstSortMs: st.firstSortMs, sorting: st.busy, hasWorker: !!st.worker, fwd: st.lastFwd, renderOrder: SPLAT_RENDER_ORDER }; },
    dispose() {
      st.disposed = true; if (st.worker) { st.worker.terminate(); st.worker = null; }
      group.removeFromParent(); geo?.dispose(); mat?.dispose(); pmat?.dispose(); pts?.geometry.dispose(); tex?.dispose();
      mesh = pts = geo = mat = pmat = tex = P = idx = idxAttr = null; st.n = 0;
    },
  };
  return api;
}
