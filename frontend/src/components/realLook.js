import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { api } from '../api'
import { SHOT_H, SHOT_VERSION, SHOT_W, VIEW_YAWS, mannequinShots, shotCamera } from './mannequinShot.js'

/*
  Photo-real garments on the 3D mannequin - one try-on per product, every size instant.

  1. The mannequin (the shopper's own body - identical for every size) is rendered from a fixed catalogue camera
     wearing the SOURCE size's 3D garment (the recommended size) in plain grey: that picture carries its outline.
  2. The server's try-on model paints the real AW-26 garment (fabric, print, drape, shading) into that outline -
     once per product and body (~30 s the first time, cached afterwards).
  3. Every size is then derived in the browser in a fraction of a second: sizes differ only in the garment's
     outline, so the size-B garment mesh takes its texture from the matching point of the source-size mesh as seen
     in the photo (same body vertex; along the length, hem maps to hem). The front view is composited in screen
     space: the photo, minus the source garment where size B doesn't reach (the 3D mannequin shows through), plus
     the warped size-B garment. For the source size this is the photo itself, pixel for pixel. The rotated 3D view
     uses the same mapping on the lit garment.
*/

const sigOf = (body, g) => JSON.stringify({
  v: SHOT_VERSION, b: [body.gender, body.height, body.m],
  g: [g.group, g.category, g.fit_type, g.length, g.vision?.sleeve_t ?? null, Object.entries(g.regions || {}).map(([k, v]) => [k, v.ease]).sort()],
})

// Fetch (or make) the real look for the product's source size. Changing the selected size never asks the model.
export function useRealLook({ productId, sourceSize, body, garmentFor, enabled }) {
  const [state, setState] = useState({ status: 'idle' })
  const run = useRef(0)
  const bodyKey = JSON.stringify(body)
  const forKey = `${productId}|${sourceSize}|${bodyKey}`

  useEffect(() => {
    if (!enabled || !sourceSize || !body?.m) { setState({ status: 'idle' }); return }
    const id = ++run.current
    const alive = () => id === run.current
    let timer = null
    const prefetchOnly = localStorage.getItem('fitiq.prefetchAll') === '1'      // batch preparation (scripts/08_precompute_looks.mjs)
    setState({ status: 'rendering', for: forKey })
    ;(async () => {
      try {
        const g = garmentFor(sourceSize)
        // four sides (front, left, back, right): the API paints all of them, so the 3D garment is real all round
        const shots = await mannequinShots({ measurements: body.m, height: body.height, gender: body.gender, garment: g, yaws: VIEW_YAWS })
        if (!alive()) return
        let r = await api.tryon(shots[0].shot, productId, sourceSize, sigOf(body, g), prefetchOnly, shots)
        if (prefetchOnly) { window.__fitiqPrefetched = (window.__fitiqPrefetched || 0) + 1; return }
        const started = Date.now()
        while (alive() && r.status === 'pending') {
          setState({ ...r, started, for: forKey })
          await new Promise((res) => { timer = setTimeout(res, 1500) })
          if (!alive()) return
          r = await api.tryonStatus(r.key)
        }
        if (alive()) setState({ ...r, for: forKey })
      } catch (e) {
        if (alive()) setState({ status: 'failed', error: e.message, for: forKey })
      }
    })()
    return () => { run.current++; clearTimeout(timer) }
  }, [forKey, enabled])

  // a result belongs to one product + body: never hand an earlier one to the view
  return state.for === forKey ? state : { status: enabled ? 'rendering' : 'idle' }
}

// ------------------------------------------------------------------ the photo and its layer mask
const SW = 320, SH = 480                                   // analysis resolution of the photo and its layer mask
const imgCache = new Map()
const readImage = (src) => new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = src })
function pixels(img, smooth) {
  const cv = document.createElement('canvas'); cv.width = SW; cv.height = SH
  const c2 = cv.getContext('2d', { willReadFrequently: true }); c2.imageSmoothingEnabled = smooth; c2.drawImage(img, 0, 0, SW, SH)
  return c2.getImageData(0, 0, SW, SH).data
}
const rawTexture = (img) => {                              // values as stored (sRGB), sampled without conversion
  const t = new THREE.Texture(img)
  t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true
  return t
}
function loadLook(url, segUrl) {
  const key = `${url}|${segUrl}`
  if (!imgCache.has(key)) {
    const p = (async () => {
      const img = await readImage(url)
      const tex = new THREE.Texture(img)                   // lit 3D view (colour managed)
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.needsUpdate = true
      const segImg = segUrl ? await readImage(segUrl) : null
      return { tex, raw: rawTexture(img), segTex: segImg ? rawTexture(segImg) : null, px: pixels(img, true), seg: segImg ? pixels(segImg, false) : null }
    })()
    p.catch(() => imgCache.delete(key))
    imgCache.set(key, p)
  }
  return imgCache.get(key)
}

// ------------------------------------------------------------------ shot-camera render helpers
const depthMat = new THREE.ShaderMaterial({
  vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'void main() { gl_FragColor = vec4(gl_FragCoord.z, 0.0, 0.0, 1.0); }',
  side: THREE.DoubleSide,
})
const depthPrepass = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide })
const white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false })

// a throw-away scene of stand-ins for `meshes` (same geometry and placement) wearing `mat`
// matrix of a mesh in the figure's frame (frameInv = inverse of the figure's world matrix); an unplaced mesh
// (no parent, e.g. the source-size garment) is already in that frame
function localMatrix(m, frameInv) {
  m.updateWorldMatrix(true, false)
  return m.parent && frameInv ? new THREE.Matrix4().multiplyMatrices(frameInv, m.matrixWorld) : m.matrixWorld.clone()
}
function standIns(sc, meshes, mat, order = 0, frameInv = null) {
  meshes.forEach((m) => {
    const d = new THREE.Mesh(m.geometry, mat); d.matrixAutoUpdate = false; d.matrix.copy(localMatrix(m, frameInv)); d.renderOrder = order; sc.add(d)
  })
}
function renderTo(renderer, rt, sc, cam) {
  const prevTarget = renderer.getRenderTarget(), prevColor = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha(), prevAuto = renderer.autoClear
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.autoClear = true; renderer.render(sc, cam)
  renderer.setRenderTarget(prevTarget); renderer.setClearColor(prevColor, prevAlpha); renderer.autoClear = prevAuto
}

// depth of the scene as seen by the shot camera (for occlusion); null when float targets aren't supported
function shotDepth(renderer, occluders, cam, frameInv = null) {
  const W = SHOT_W / 2, H = SHOT_H / 2
  try {
    const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, format: THREE.RGBAFormat })
    const sc = new THREE.Scene(); standIns(sc, occluders, depthMat, 0, frameInv)
    const prevColor = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha(), prevTarget = renderer.getRenderTarget()
    renderer.setRenderTarget(rt); renderer.setClearColor(0xffffff, 1); renderer.clear(); renderer.render(sc, cam)
    const buf = new Float32Array(W * H * 4)
    renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf)
    renderer.setRenderTarget(prevTarget); renderer.setClearColor(prevColor, prevAlpha)
    rt.dispose()
    return { buf, W, H }
  } catch {
    return null
  }
}

// ------------------------------------------------------------------ size-B -> source-size correspondence
// part of the body a garment vertex belongs to: arms and legs never borrow fabric from another limb or the torso
function partsOf(mesh, fit) {
  const ud = mesh.geometry.userData || {}, P = mesh.geometry.getAttribute('position')
  const names = []; Object.entries(fit.L || {}).forEach(([n, i]) => { names[i] = n })
  const out = new Array(P.count)
  for (let k = 0; k < P.count; k++) {
    const side = P.getX(k) >= 0 ? 'L' : 'R', n = names[ud.group?.[k]] || ''
    out[k] = ud.tArm?.[k] > 0.06 ? `a${side}` : /thigh|calf|foot|toe|knee|shin/.test(n) ? `l${side}` : 't'
  }
  return out
}
// vertical extent of the non-arm part of the main garment mesh
function torsoSpan(mesh, parts) {
  const P = mesh.geometry.getAttribute('position')
  let lo = Infinity, hi = -Infinity
  for (let k = 0; k < P.count; k++) if (parts[k][0] !== 'a') { const y = P.getY(k); if (y < lo) lo = y; if (y > hi) hi = y }
  return { lo, hi }
}
// nearest source vertex (same part) for every vertex of the size-B main mesh; length is stretched hem to hem
function matchMain(B, A, fit) {
  const pb = partsOf(B, fit), pa = partsOf(A, fit)
  const PB = B.geometry.getAttribute('position'), PA = A.geometry.getAttribute('position')
  const sb = torsoSpan(B, pb), sa = torsoSpan(A, pa)
  const top = Math.min(sa.hi, sb.hi)
  const stretch = isFinite(sa.lo) && isFinite(sb.lo) && top - sb.lo > 1 ? (top - sa.lo) / (top - sb.lo) : 1
  const idsA = A.geometry.userData?.ids, idsB = B.geometry.userData?.ids
  const byId = new Map(); if (idsA) idsA.forEach((id, k) => byId.set(id, k))
  const C = 2.5, grids = {}
  const cell = (x, y, z) => `${Math.floor(x / C)},${Math.floor(y / C)},${Math.floor(z / C)}`
  for (let k = 0; k < PA.count; k++) {
    const g = (grids[pa[k]] ||= new Map()), key = cell(PA.getX(k), PA.getY(k), PA.getZ(k))
    if (!g.has(key)) g.set(key, []); g.get(key).push(k)
  }
  const nearest = (part, x, y, z) => {
    const g = grids[part] || grids.t
    if (!g) return -1
    const cx = Math.floor(x / C), cy = Math.floor(y / C), cz = Math.floor(z / C)
    let best = -1, bd = Infinity
    for (let r = 0; r < 24; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue
        const list = g.get(`${cx + dx},${cy + dy},${cz + dz}`)
        if (list) for (const k of list) { const d = (PA.getX(k) - x) ** 2 + (PA.getY(k) - y) ** 2 + (PA.getZ(k) - z) ** 2; if (d < bd) { bd = d; best = k } }
      }
      if (best >= 0 && Math.sqrt(bd) <= r * C) break
    }
    return best
  }
  const src = new Int32Array(PB.count)
  for (let k = 0; k < PB.count; k++) {
    const x = PB.getX(k), y = PB.getY(k), z = PB.getZ(k)
    const j = idsB ? byId.get(idsB[k]) : undefined
    if (pb[k][0] === 'a') {                                 // sleeves hang the same in every size: same body vertex
      src[k] = j !== undefined && pa[j] === pb[k] ? j : nearest(pb[k], x, y, z)
    } else if (Math.abs(stretch - 1) < 1e-3 && j !== undefined && pa[j] === pb[k]) {
      src[k] = j                                            // same length: same body vertex
    } else {
      const yy = y >= top ? y : top - (top - y) * stretch    // hem maps to hem
      src[k] = nearest(pb[k], x, yy, z)
    }
  }
  return src
}

// ------------------------------------------------------------------ materials of the front composite
const SEG_GLSL = `uniform sampler2D seg; uniform vec3 ch; uniform float hasSeg; uniform vec2 segTexel;
  float segAt(vec2 uv) {                                     // the parser's mask is blocky: soften it a little
    if (hasSeg < 0.5) return 1.0;
    float s = 0.0;
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += dot(texture2D(seg, uv + vec2(float(i), float(j)) * segTexel * 1.5).rgb, ch);
    return smoothstep(0.3, 0.7, s / 9.0);
  }`
const segUniforms = (segTex, ch) => ({
  seg: { value: segTex }, ch: { value: new THREE.Vector3(ch === 0, ch === 1, 0) }, hasSeg: { value: segTex ? 1 : 0 },
  segTexel: { value: new THREE.Vector2(1 / (segTex?.image?.width || SHOT_W), 1 / (segTex?.image?.height || SHOT_H)) },
})
// size-B garment as the photo shows it: raw photo texel at the source point, alpha = "garment" in the layer mask
function warpMaterial(raw, segTex, ch) {
  return new THREE.ShaderMaterial({
    uniforms: { photo: { value: raw }, ...segUniforms(segTex, ch) },
    side: THREE.DoubleSide, blending: THREE.NoBlending, toneMapped: false,
    vertexShader: 'attribute vec3 photoUvw; varying vec2 vU; void main() { vU = vec2(photoUvw.x, 1.0 - photoUvw.y); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D photo; varying vec2 vU; ${SEG_GLSL}
      void main() {
        vec2 uv = clamp(vU, vec2(0.0), vec2(1.0));
        float inside = step(0.0, vU.x) * step(vU.x, 1.0) * step(0.0, vU.y) * step(vU.y, 1.0);
        // garment, or a body part (hand) in front of it in the picture: the overlay paints the fabric on under hands,
        // and the live 3D hands are drawn over it again (the body depth pass)
        float hand = smoothstep(0.3, 0.7, texture2D(seg, uv).b);
        // a larger size's edge may read a point just past the source outline: the overlay paints a margin there
        float rim = 0.0;
        for (int i = 0; i < 8; i++) { float a = float(i) * 0.785398; rim = max(rim, texture2D(seg, uv + vec2(cos(a), sin(a)) * segTexel * 5.0).r * ch.x + texture2D(seg, uv + vec2(cos(a), sin(a)) * segTexel * 5.0).g * ch.y); }
        float own = max(max(segAt(uv), hand), smoothstep(0.3, 0.7, rim)) * inside;
        gl_FragColor = vec4(texture2D(photo, uv).rgb * own, own);
      }`,
  })
}
// the composite drawn over the 3D underlay at the catalogue camera (premultiplied alpha)
function compositeMaterial({ raw, segTex, tB, mA, ch, texel }) {
  return new THREE.ShaderMaterial({
    uniforms: { photo: { value: raw }, tB: { value: tB }, mA: { value: mA }, texel: { value: texel }, dbg: { value: window.__fitiqDbg ? 1 : 0 }, ...segUniforms(segTex, ch) },
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D photo; uniform sampler2D tB; uniform sampler2D mA; uniform vec2 texel; uniform float dbg; varying vec2 vUv; ${SEG_GLSL}
      void main() {
        vec3 p = texture2D(photo, vUv).rgb;
        vec4 b = texture2D(tB, vUv);
        float sm = hasSeg > 0.5 ? segAt(vUv) : 1.0;          // no mask: the whole picture
        float ma = texture2D(mA, vUv).r, bn = b.a;           // source garment's outline, widened a little (the model's drape
        for (int i = 0; i < 8; i++) {                       // can sit a few pixels outside it); size B the same way (so the source size is the photo exactly)
          float a = float(i) * 0.785398;
          vec2 d = vec2(cos(a), sin(a)) * texel;
          ma = max(ma, max(texture2D(mA, vUv + d * 4.0).r, texture2D(mA, vUv + d * 9.0).r));
          bn = max(bn, max(texture2D(tB, vUv + d * 4.0).a, texture2D(tB, vUv + d * 9.0).a));
        }
        // the picture supplies only the garment itself (its own layer mask); the body, the other garment and the
        // backdrop are the live 3D render underneath (same camera), so nothing below a hem or beside a sleeve can
        // differ in shade. Where the source garment is but size B doesn't reach: the 3D mannequin too.
        float shrink = sm * ma * (1.0 - bn);
        float keep = (1.0 - b.a) * sm * (1.0 - shrink);
        float al = b.a + keep;
        vec3 prem = keep * p + b.rgb;
        float e = smoothstep(0.0, 0.08, vUv.x) * smoothstep(0.0, 0.08, 1.0 - vUv.x);
        gl_FragColor = vec4(prem * e, al * e);
        if (dbg > 0.5) gl_FragColor = vec4(shrink, b.a, ma * 0.5 + sm * 0.5, 1.0);
      }`,
  })
}
// plain backdrop in the photo's own background colour (seen only where the source garment is taken away)
export function backdropMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { bg: { value: new THREE.Vector3(0.91, 0.94, 0.93) } },
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform vec3 bg; varying vec2 vUv; void main() { float e = smoothstep(0.0, 0.08, vUv.x) * smoothstep(0.0, 0.08, 1.0 - vUv.x); gl_FragColor = vec4(bg * e, e); }',
  })
}

// drop the garment's triangles below the hem the picture shows (judged on the source-size garment)
function cutAtHem(main, srcY, yh) {
  main.forEach((m, mi) => {
    const I = m.geometry.getIndex(), ys = srcY[mi]
    if (!I) return
    const keep = []
    for (let k = 0; k < I.count; k += 3) {
      const a = I.getX(k), b = I.getX(k + 1), c2 = I.getX(k + 2)
      if (Math.max(ys[a], ys[b], ys[c2]) >= yh - 0.5) keep.push(a, b, c2)
    }
    if (keep.length > I.count * 0.3) m.geometry.setIndex(keep)
  })
}

// lit 3D garment wearing up to four painted views: each point blends the views that face it squarely
function addPhotoViews(mat, texs) {
  const t = [0, 1, 2, 3].map((i) => texs[i] || texs[0])
  mat.onBeforeCompile = (sh) => {
    t.forEach((x, i) => { sh.uniforms[`ph${i}`] = { value: x } })
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 pvA; attribute vec4 pvB; attribute vec4 pw; varying vec4 vA; varying vec4 vB; varying vec4 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvA = pvA; vB = pvB; vW = pw;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D ph0; uniform sampler2D ph1; uniform sampler2D ph2; uniform sampler2D ph3; varying vec4 vA; varying vec4 vB; varying vec4 vW; vec3 photoGlow = vec3(0.0);')
      .replace('#include <map_fragment>', `#include <map_fragment>
  float ws = vW.x + vW.y + vW.z + vW.w;
  if (ws > 0.002) {
    vec3 acc = texture2D(ph0, vec2(vA.x, 1.0 - vA.y)).rgb * vW.x + texture2D(ph1, vec2(vA.z, 1.0 - vA.w)).rgb * vW.y
             + texture2D(ph2, vec2(vB.x, 1.0 - vB.y)).rgb * vW.z + texture2D(ph3, vec2(vB.z, 1.0 - vB.w)).rgb * vW.w;
    acc /= ws;
    float a = clamp(ws * 1.5, 0.0, 1.0);
    diffuseColor.rgb = mix(diffuseColor.rgb, acc * 0.55, a);   // the painted views already carry their shading:
    photoGlow = acc * a * 0.5;                                  // half of it shows regardless of the 3D lights
  }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += photoGlow;')
  }
  mat.customProgramCacheKey = () => 'fitiq-photo-views'
}

/* Paint the finished look onto the size-B garment and prepare the front composite.
   views: [{ url, seg, yaw }] - the painted pictures (views[0] = front; with the Gemini engine also left, back, right).
   main: the size-B garment meshes (main garment, skirt, collar); source: the same garment built in the source size
   (the one in the pictures); base: base-layer meshes (identical in every size); body: the mannequin mesh.
   mainCh: 0 = upper garment (top / dress / kurta), 1 = lower garment (trousers / skirt) in the layer masks.
   composite: false = only the lit 3D garment (no front composite); keepBase: leave the base layer's own material
   (e.g. a styled outfit piece) - it still hides what it covers.
   Returns { tex, comp: { material, bg, dispose } | null } or null when superseded. */
export async function projectLook({ renderer, fit, H, views, mainCh, body, base, main, source, alive = () => true, composite = true, keepBase = false }) {
  const looks = await Promise.all(views.map((vw) => loadLook(vw.url, vw.seg)))
  if (!alive()) return null
  const { tex, raw, segTex, px, seg } = looks[0]
  const NV = looks.length
  const cams = views.map((vw) => shotCamera(H, vw.yaw || 0))
  const cam = cams[0]
  // Everything below works in the figure's own frame: the source garment is built unplaced, while the body, base
  // layer and size-B garment may sit inside a moved or spinning figure (showroom). Mixing the two put a rotated body
  // through an unrotated garment, so random patches read as hidden and lost their fabric.
  const frame = body?.parent || main[0]?.parent || null
  if (frame) frame.updateWorldMatrix(true, false)
  const frameInv = frame ? frame.matrixWorld.clone().invert() : null
  const depths = cams.map((c) => shotDepth(renderer, [body, ...base, ...source], c, frameInv))     // the scene as it was in each picture
  const lin = (d) => (2 * cam.near * cam.far) / (cam.far + cam.near - (2 * d - 1) * (cam.far - cam.near))
  const idx = (u, t) => (Math.min(SH - 1, Math.max(0, Math.round((1 - t) * (SH - 1)))) * SW + Math.min(SW - 1, Math.max(0, Math.round(u * (SW - 1))))) * 4
  const own = (vi, u, t, ch) => !looks[vi].seg || looks[vi].seg[idx(u, t) + ch] > 127
  const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }
  // true colour of each layer: robust mean of its pixels (middle 60% by brightness)
  const layerColour = (ch) => {
    const cols = []
    for (let k = 0; k < SW * SH; k += 2) { const i = k * 4; if (!seg || seg[i + ch] > 127) cols.push([px[i], px[i + 1], px[i + 2]]) }
    if (!cols.length) return null
    cols.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
    const mid = cols.slice(Math.floor(cols.length * 0.2), Math.max(1, Math.ceil(cols.length * 0.8)))
    const m = mid.reduce((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]], [0, 0, 0]).map((x) => x / mid.length / 255)
    return new THREE.Color().setRGB(m[0], m[1], m[2], THREE.SRGBColorSpace)
  }
  // the hem the front picture shows: lowest row of the garment's own pixels in the centre band (world y, z = 0 plane)
  const hemY = (ch) => {
    if (!seg) return null
    for (let row = SH - 1; row >= 0; row--) {
      let n = 0
      for (let x = Math.round(SW * 0.4); x <= Math.round(SW * 0.6); x++) if (seg[(row * SW + x) * 4 + ch] > 127) n++
      if (n > SW * 0.03) return H * 0.5 + (0.5 - (row + 0.5) / SH) * H * 1.08
    }
    return null
  }
  // per vertex and view: (u, 1 - t) in that picture and how much to trust it (facing, not hidden, own layer); plus y
  const v = new THREE.Vector3(), n = new THREE.Vector3(), toCam = new THREE.Vector3(), q = new THREE.Vector3()
  const projectMesh = (mesh, channel) => {
    const M = localMatrix(mesh, frameInv)
    const geo = mesh.geometry
    if (!geo.getAttribute('normal')) geo.computeVertexNormals()
    const P = geo.getAttribute('position'), N = geo.getAttribute('normal')
    const uv = new Float32Array(P.count * NV * 2), w = new Float32Array(P.count * NV), ys = new Float32Array(P.count)
    // a loft (skirt tube, collar) may be wound inside-out: judge facing with outward normals
    let out = 0
    for (let i = 0; i < P.count; i += 5) {
      v.fromBufferAttribute(P, i).applyMatrix4(M); n.fromBufferAttribute(N, i).transformDirection(M)
      out += v.x * n.x + v.z * n.z > 0 ? 1 : -1
    }
    const flip = out < 0 ? -1 : 1
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(M)
      n.fromBufferAttribute(N, i).transformDirection(M).multiplyScalar(flip)
      ys[i] = v.y
      for (let vi = 0; vi < NV; vi++) {
        const c3 = cams[vi], depth = depths[vi]
        toCam.copy(c3.position).sub(v).normalize()
        const c = n.dot(toCam)
        q.copy(v).project(c3)
        const u = (q.x + 1) / 2, t = (q.y + 1) / 2
        let wt = NV > 1 ? (c > 0 ? smooth(0.12, 0.6, c) ** 2 : 0)
          : c > 0 ? smooth(0.1, 0.4, c) : 0.85 * smooth(0.1, 0.4, -c)       // front only: its fabric carried to the back
        if (c > 0 && depth) {                                  // hidden behind an arm etc. in that picture?
          const x = Math.round(u * (depth.W - 1)), y = Math.round(t * (depth.H - 1))
          let far = 0
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(depth.W - 1, Math.max(0, x + dx)), yy = Math.min(depth.H - 1, Math.max(0, y + dy))
            far = Math.max(far, depth.buf[(yy * depth.W + xx) * 4])
          }
          if (lin((q.z + 1) / 2) > lin(far) + 1.2) wt = 0
        }
        if (u < 0 || u > 1 || t < 0 || t > 1 || !own(vi, u, t, channel)) wt = 0
        uv[(i * NV + vi) * 2] = u; uv[(i * NV + vi) * 2 + 1] = 1 - t; w[i * NV + vi] = wt
      }
    }
    return { uv, w, ys }
  }
  // per-vertex attributes from a projection, optionally through a vertex map (size B -> source size)
  const attrs = (geo, S, count, map) => {
    const pvA = new Float32Array(count * 4), pvB = new Float32Array(count * 4), pw = new Float32Array(count * 4), front = new Float32Array(count * 3)
    for (let k = 0; k < count; k++) {
      const j = map ? map[k] : k
      if (j < 0) continue
      for (let vi = 0; vi < NV; vi++) {
        const o = (j * NV + vi) * 2, target = vi < 2 ? pvA : pvB, tv = (vi % 2) * 2
        target[k * 4 + tv] = S.uv[o]; target[k * 4 + tv + 1] = S.uv[o + 1]; pw[k * 4 + vi] = S.w[j * NV + vi]
      }
      front[k * 3] = S.uv[j * NV * 2]; front[k * 3 + 1] = S.uv[j * NV * 2 + 1]; front[k * 3 + 2] = S.w[j * NV]
    }
    geo.setAttribute('pvA', new THREE.BufferAttribute(pvA, 4)); geo.setAttribute('pvB', new THREE.BufferAttribute(pvB, 4))
    geo.setAttribute('pw', new THREE.BufferAttribute(pw, 4))
    geo.setAttribute('photoUvw', new THREE.BufferAttribute(front, 3))        // the front picture (front composite)
  }

  const colours = {}
  const texs = looks.map((l) => l.tex)
  const litMaterial = (channel) => {
    if (!(channel in colours)) colours[channel] = layerColour(channel)
    const mat = new THREE.MeshPhysicalMaterial({ color: colours[channel] || new THREE.Color('#888888'), roughness: 0.85, sheen: 0.35, sheenRoughness: 0.7, sheenColor: new THREE.Color('#ffffff'), side: THREE.DoubleSide })
    addPhotoViews(mat, texs)
    mat.needsUpdate = true
    return mat
  }
  // base layer: keeps its own 3D material (the pictures paint only this garment; where it hid the base layer, e.g.
  // below a kurta's real hem, a texture from them would differ in shade from the rest)
  void keepBase
  // size-B garment: every vertex reads the pictures where its source-size counterpart was
  const srcY = []
  main.forEach((m, mi) => {
    const geo = m.geometry, P = geo.getAttribute('position'), A = source[mi]
    const sameLayout = A && A.geometry.getAttribute('position').count === P.count
    let S, map = null
    if (A && (mi === 0 || sameLayout)) {                     // main mesh: matched vertices; lofts (skirt, collar): same ring layout
      S = projectMesh(A, mainCh)
      if (mi === 0) map = matchMain(m, A, fit)
    } else S = projectMesh(m, mainCh)                         // nothing to match: its own projection
    attrs(geo, S, P.count, map)
    // the hem is cut where the picture shows it, on this size's own garment: every size keeps the garment's
    // real length (a bigger size's longer cut must not hang below the photo's hem)
    const Mm = localMatrix(m, frameInv)
    const ys = new Float32Array(P.count)
    for (let k = 0; k < P.count; k++) ys[k] = v.fromBufferAttribute(P, k).applyMatrix4(Mm).y
    srcY.push(ys)
    m.material = litMaterial(mainCh)
  })

  if (!composite) {
    const yh0 = mainCh === 0 ? hemY(0) : null
    if (yh0 != null) cutAtHem(main, srcY, yh0)
    return { tex, comp: null }
  }
  // ---- front composite (catalogue camera): warped size-B garment + source-garment outline, at 2x the shot
  const W2 = SHOT_W * 2, H2 = SHOT_H * 2
  const tB = new THREE.WebGLRenderTarget(W2, H2, { samples: 4 }), mA = new THREE.WebGLRenderTarget(W2, H2, { samples: 4 })
  const warp = warpMaterial(raw, segTex, mainCh)
  // only the body hides the garment here: the base layer sits under it (any poke-through is a 3D artefact the photo
  // doesn't have) and everything in front of it in the photo is already outside its garment mask
  const scB = new THREE.Scene(); standIns(scB, [body], depthPrepass, 0, frameInv); standIns(scB, main, warp, 1, frameInv)
  renderTo(renderer, tB, scB, cam)
  const scA = new THREE.Scene(); standIns(scA, [body], depthPrepass, 0, frameInv); standIns(scA, source, white, 1, frameInv)
  renderTo(renderer, mA, scA, cam)
  const material = compositeMaterial({ raw, segTex, tB: tB.texture, mA: mA.texture, ch: mainCh, texel: new THREE.Vector2(1 / W2, 1 / H2) })
  // the rotated 3D view: cut the garment where the photo's hem is (on the source garment). The front composite
  // above needs no cut - its alpha is the photo's own garment mask.
  const yh = mainCh === 0 ? hemY(0) : null
  if (yh != null) cutAtHem(main, srcY, yh)
  const c0 = (2 * SW + 2) * 4
  const bg = [px[c0] / 255, px[c0 + 1] / 255, px[c0 + 2] / 255]   // the photo's backdrop
  return { tex, comp: { material, bg, dispose: () => { tB.dispose(); mA.dispose(); material.dispose(); warp.dispose() } } }
}
