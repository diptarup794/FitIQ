import * as THREE from 'three'

/*
  Realistic body + garments for the 3D try-on.

  Body: Anny (NAVER LABS Europe, Apache-2.0) on the MakeHuman topology (CC0), exported by
  scripts/export_body_mesh.py as a base mesh plus weight / muscle / bust morphs, in a relaxed standing pose.
  fitBody() blends the morphs towards the Fit Profile, scales to the exact height and inseam, then corrects
  the chest, waist, hip, thigh and neck so each "tape measurement" (convex outline of the slice, the way a tape
  goes round a body) equals the measured circumference exactly.

  Garments: built from the body surface itself. Each garment slice (torso by height, each leg by height, each
  sleeve along the arm) is placed on a taut convex outline around the body slice, scaled so its circumference is
  exactly body + predicted ease for that region (never closer than MIN_GAP to the skin). Fabric therefore bridges
  hollows like real cloth, follows real shoulders / armpits / crotch, and has no folds or ledges.
*/

const V = THREE.Vector3
const lerp = (a, b, t) => a + (b - a) * t
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
export const MIN_GAP = 0.45

// ------------------------------------------------------------------ asset loading
const assets = {}, pending = {}
export function bodyAsset(gender) { return assets[gender === 'female' ? 'female' : 'male'] || null }
export function loadBodyAsset(gender) {
  const g = gender === 'female' ? 'female' : 'male'
  if (assets[g]) return Promise.resolve(assets[g])
  if (!pending[g]) {
    pending[g] = Promise.all([fetch(`/models/body_${g}.json`).then((r) => r.json()), fetch(`/models/body_${g}.bin`).then((r) => r.arrayBuffer())])
      .then(([h, buf]) => {
        const arr = (k, T) => { const a = h.arrays[k]; return new T(buf, a.offset, a.length) }
        const morphs = {}
        Object.keys(h.arrays).filter((k) => k.startsWith('morph:')).forEach((k) => { morphs[k.slice(6)] = arr(k, Float32Array) })
        assets[g] = { N: h.vertices, J: h.joints.length, joints: h.joints, labels: h.labels, base: arr('position', Float32Array), morphs, index: arr('index', Uint16Array), label: arr('label', Uint8Array) }
        return assets[g]
      })
      .catch((e) => { pending[g] = null; throw e })
  }
  return pending[g]
}

// ------------------------------------------------------------------ 2D helpers (x, z)
function hull(pts) {                                   // monotone chain, CCW
  if (pts.length < 3) return pts.slice()
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lo = [], up = []
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q) }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q) }
  return lo.slice(0, -1).concat(up.slice(0, -1))
}
const perim = (h) => h.reduce((s, q, i) => s + Math.hypot(q[0] - h[(i + 1) % h.length][0], q[1] - h[(i + 1) % h.length][1]), 0)
function centroid2(h) {                                 // area centroid of a polygon (falls back to mean)
  let a = 0, cx = 0, cz = 0
  for (let i = 0; i < h.length; i++) {
    const [x0, z0] = h[i], [x1, z1] = h[(i + 1) % h.length], c = x0 * z1 - x1 * z0
    a += c; cx += (x0 + x1) * c; cz += (z0 + z1) * c
  }
  if (Math.abs(a) < 1e-6) return h.reduce((s, q) => [s[0] + q[0] / h.length, s[1] + q[1] / h.length], [0, 0])
  return [cx / (3 * a), cz / (3 * a)]
}
function rayHull(h, cx, cz, dx, dz) {                  // distance from (cx,cz) along (dx,dz) to the polygon edge
  let best = 0
  for (let i = 0; i < h.length; i++) {
    const [ax, az] = h[i], [bx, bz] = h[(i + 1) % h.length]
    const ex = bx - ax, ez = bz - az, den = dx * ez - dz * ex
    if (Math.abs(den) < 1e-9) continue
    const t = ((ax - cx) * ez - (az - cz) * ex) / den, s = ((ax - cx) * dz - (az - cz) * dx) / den
    if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6 && t > best) best = t
  }
  return best
}

// slice the triangle mesh with the plane y = y0; points from triangles whose vertices all pass `keep`
function slicePoints(P, index, y0, keep) {
  const out = []
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2]
    if (!keep(a) || !keep(b) || !keep(c)) continue
    const ids = [a, b, c]
    for (let e = 0; e < 3; e++) {
      const i = ids[e], j = ids[(e + 1) % 3], yi = P[i * 3 + 1], yj = P[j * 3 + 1]
      if ((yi - y0) * (yj - y0) < 0) {
        const f = (y0 - yi) / (yj - yi)
        out.push([P[i * 3] + f * (P[j * 3] - P[i * 3]), P[i * 3 + 2] + f * (P[j * 3 + 2] - P[i * 3 + 2])])
      }
    }
  }
  return out
}
const tape = (P, index, y, keep) => { const h = hull(slicePoints(P, index, y, keep)); return h.length > 2 ? { h, C: perim(h), c: centroid2(h) } : null }

// ------------------------------------------------------------------ body
export function fitBody(asset, m, H, female) {
  const { N, J, base, morphs, index, label, labels, joints } = asset
  const L = Object.fromEntries(labels.map((n, i) => [n, i]))
  const total = (N + J) * 3
  const P = new Float32Array(base)
  const g = (k, d) => m?.[k] ?? d
  const chest = g('chest', female ? 92 : 100), waist = g('waist', female ? 80 : 88), hip = g('hip', female ? 100 : 98)
  const thigh = g('thigh', female ? 58 : 56), neck = g('neck', female ? 34 : 40), inseam = g('inseam', H * 0.48)

  // 1. shape morphs from body proportions (approximate; the exact numbers come from step 4)
  const add = (name, w) => { const d = morphs[name]; if (!d || !w) return; for (let i = 0; i < total; i++) P[i] += d[i] * w }
  const whtr = waist / H, wz = clamp(((whtr - (female ? 0.47 : 0.5)) / 0.06) * 0.45, -1, 1)
  add(wz > 0 ? 'weight_hi' : 'weight_lo', Math.abs(wz))
  const drop = chest - waist
  const mz = clamp((drop - (female ? 12 : 12)) / 12, -1, 1) * 0.5
  add(mz > 0 ? 'muscle_hi' : 'muscle_lo', Math.abs(mz) * (female ? 0.4 : 1))
  if (female) { const bz = clamp((drop - 13) / 10, -1, 1) * 0.7; add(bz > 0 ? 'bust_hi' : 'bust_lo', Math.abs(bz)) }

  // 2. exact height (uniform scale)
  let top = 0
  for (let i = 0; i < N; i++) top = Math.max(top, P[i * 3 + 1])
  const s = H / top
  for (let i = 0; i < total; i++) P[i] *= s

  // 3. exact inseam: crotch = lowest torso point near the midline; stretch legs / torso vertically about it
  let ycM = Infinity
  for (let i = 0; i < N; i++) if (label[i] === L.torso && Math.abs(P[i * 3]) < 2.5) ycM = Math.min(ycM, P[i * 3 + 1])
  const yc = clamp(Math.min(inseam, H * 0.5), H * 0.38, H * 0.52)
  for (let i = 0; i < N + J; i++) {
    const y = P[i * 3 + 1]
    P[i * 3 + 1] = y < ycM ? (y * yc) / ycM : yc + ((y - ycM) * (H - yc)) / (H - ycM)
  }
  const yHip = yc + 0.055 * H, yWaist = Math.max(0.6 * H, yHip + 0.06 * H), yChest = 0.715 * H

  // 4. exact circumferences. Thighs first (their correction reaches up into the hip), then the torso - chest,
  // waist and the hip tape (torso + upper thighs) - radially about the slice centre, then both once more so each
  // measurement holds with the other's correction in place.
  const isT = (i) => label[i] === L.torso
  const isTT = (i) => label[i] === L.torso || label[i] === L.thigh_L || label[i] === L.thigh_R
  const armLabs = [L.upperarm_L, L.upperarm_R, L.forearm_L, L.forearm_R, L.hand_L, L.hand_R]
  const isArm = (i) => armLabs.includes(label[i])
  const jIdx = (n) => N + joints.indexOf(n)
  const fitThighs = () => {
    for (const side of ['L', 'R']) {
      const lab = L[`thigh_${side}`], yt = yc - 2.5
      const t = tape(P, index, yt, (i) => label[i] === lab)
      if (!t) continue
      const k = thigh / t.C, yKnee = P[jIdx(`lowerleg01.${side}`) * 3 + 1]
      const sgn = Math.sign(t.c[0]) || 1, yTop = yHip + 0.02 * H
      for (let i = 0; i < N; i++) {
        const y = P[i * 3 + 1]
        let w
        // one smooth weight for thigh and seat alike: full at the thigh tape, fading to the knee below and to just
        // above the hip line (across the thigh / torso border, so there is no ledge there)
        const mineT = label[i] === lab, seat = label[i] === L.torso && y < yTop && Math.sign(P[i * 3]) === sgn
        if (!mineT && !seat) continue
        w = y >= yt ? clamp((yTop - y) / (yTop - yt), 0, 1) : mineT ? clamp((y - yKnee) / (yt - yKnee), 0, 1) : 1
        const kk = lerp(1, k, w * w * (3 - 2 * w))
        const x = t.c[0] + (P[i * 3] - t.c[0]) * kk
        P[i * 3] = Math.sign(x) === sgn ? x : 0.05 * sgn               // never across the body's midline
        P[i * 3 + 2] = t.c[1] + (P[i * 3 + 2] - t.c[1]) * kk
      }
    }
  }
  const fitTorso = () => {
    const targets = [[yHip, hip, isTT], [yWaist, waist, isT], [yChest, chest, isT]]
    const ks = targets.map(([y, C, keep]) => { const t = tape(P, index, y, keep); return t ? { y, k: C / t.C, cz: t.c[1] } : { y, k: 1, cz: 0 } })
    // k(y): 1 at the upper thigh, through hip / waist / chest, back to 1 at the shoulders
    const prof = [[yc - 0.07 * H, 1], [ks[0].y, ks[0].k], [ks[1].y, ks[1].k], [ks[2].y, ks[2].k], [0.79 * H, 1]]
    const czp = [[ks[0].y, ks[0].cz], [ks[1].y, ks[1].cz], [ks[2].y, ks[2].cz]]
    const at = (pts, y) => { if (y <= pts[0][0]) return pts[0][1]; for (let i = 0; i < pts.length - 1; i++) if (y <= pts[i + 1][0]) return lerp(pts[i][1], pts[i + 1][1], (y - pts[i][0]) / (pts[i + 1][0] - pts[i][0])); return pts[pts.length - 1][1] }
    for (let i = 0; i < N; i++) {
      if (!isTT(i)) continue
      const y = P[i * 3 + 1], k = at(prof, y), cz = at(czp, y)
      P[i * 3] *= k; P[i * 3 + 2] = cz + (P[i * 3 + 2] - cz) * k
    }
  }
  fitThighs(); fitTorso(); fitTorso(); fitThighs(); fitTorso()

  // 5. shoulders and arms. The arms sit at the measured shoulder width (joint to joint ~ 4 cm inside the
  // shoulder points); the move fades into the torso around the shoulder so there is no shelf. Then, if a fuller
  // torso would swallow an arm, the arm swings out at the shoulder (as a heavier person's arms hang) instead of
  // the whole shoulder being pushed wider.
  const jp = (n) => { const j = jIdx(n); return [P[j * 3], P[j * 3 + 1], P[j * 3 + 2]] }
  for (const side of ['L', 'R']) {
    const sj = jp(`upperarm01.${side}`), sgn = Math.sign(sj[0]) || (side === 'L' ? 1 : -1)
    const other = jp(`upperarm01.${side === 'L' ? 'R' : 'L'}`)
    const jd = Math.abs(sj[0] - other[0])
    const want = m?.shoulder ? m.shoulder - 4 : jd
    const dx = clamp((want - jd) / 2, -6, 6) * sgn
    const armJ = [`upperarm01.${side}`, `lowerarm01.${side}`, `wrist.${side}`].map(jIdx)
    const mine = (i) => (i < N ? isArm(i) && Math.sign(P[i * 3]) === sgn : armJ.includes(i))
    for (let i = 0; i < N + J; i++) {
      let w = 0
      if (mine(i)) w = 1
      else if (i < N && (isT(i) || label[i] === L.neck) && Math.sign(P[i * 3]) === sgn) {
        const d = Math.hypot(P[i * 3] - sj[0], P[i * 3 + 1] - sj[1], P[i * 3 + 2] - sj[2])
        const t = clamp((d - 4) / 12, 0, 1); w = 1 - t * t * (3 - 2 * t)
      }
      if (w) P[i * 3] += dx * w
    }
    // clearance: rotate the arm about the shoulder joint (in the body's frontal plane) until it clears the torso
    const pv = jp(`upperarm01.${side}`)
    let swung = 0
    for (let it = 0; it < 4 && swung < 0.35; it++) {
      let need = 0
      for (let y = Math.max(yWaist, pv[1] - 0.45 * H); y < pv[1] - 0.08 * H; y += 2) {
        let armIn = Infinity, armZ = 0, n = 0
        for (let i = 0; i < N; i++) {
          if (Math.abs(P[i * 3 + 1] - y) > 1.2 || Math.sign(P[i * 3]) !== sgn || !isArm(i)) continue
          armIn = Math.min(armIn, Math.abs(P[i * 3])); armZ += P[i * 3 + 2]; n++
        }
        if (!n) continue
        armZ /= n
        let torOut = -Infinity
        for (let i = 0; i < N; i++) {                          // the torso beside the arm (not the belly in front)
          if (!isT(i) || Math.abs(P[i * 3 + 1] - y) > 1.2 || Math.sign(P[i * 3]) !== sgn || Math.abs(P[i * 3 + 2] - armZ) > 5) continue
          torOut = Math.max(torOut, Math.abs(P[i * 3]))
        }
        if (armIn < Infinity && torOut > -Infinity) {
          const pen = torOut + 1.0 - armIn                   // keep ~1 cm of air between arm and body
          if (pen > 0) need = Math.max(need, Math.asin(clamp(pen / Math.max(5, pv[1] - y), 0, 0.5)))
        }
      }
      need = Math.min(need, 0.35 - swung)
      if (need < 0.002) break
      swung += need
      const c = Math.cos(need), sn = Math.sin(need) * sgn
      for (let i = 0; i < N + J; i++) {
        if (!(i < N ? isArm(i) && Math.sign(P[i * 3]) === sgn : armJ.slice(1).includes(i))) continue
        const x = P[i * 3] - pv[0], y = P[i * 3 + 1] - pv[1]
        if (y > 0) continue                                    // only what hangs below the shoulder joint swings
        P[i * 3] = pv[0] + x * c - y * sn; P[i * 3 + 1] = pv[1] + x * sn + y * c
      }
    }
  }
  {
    const yn = 0.842 * H, t = tape(P, index, yn, (i) => label[i] === L.neck)
    if (t) {
      const k = neck / t.C
      for (let i = 0; i < N; i++) {
        if (label[i] !== L.neck) continue
        const y = P[i * 3 + 1], w = clamp(1 - Math.abs(y - yn) / 4, 0, 1)
        const kk = lerp(1, k, w)
        P[i * 3] = t.c[0] + (P[i * 3] - t.c[0]) * kk; P[i * 3 + 2] = t.c[1] + (P[i * 3 + 2] - t.c[1]) * kk
      }
    }
  }
  const J3 = Object.fromEntries(joints.map((n, j) => [n, new V(P[(N + j) * 3], P[(N + j) * 3 + 1], P[(N + j) * 3 + 2])]))
  return { P: P.subarray(0, N * 3), N, index, label, L, joints: J3, H, female, yc, yHip, yWaist, yChest, sc: H / 172, chest, waist, hip, thigh, neck }
}

export function bodyGeometry(fit) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(fit.P), 3))
  g.setIndex(new THREE.BufferAttribute(fit.index, 1))
  g.computeVertexNormals()
  return g
}

// ------------------------------------------------------------------ garments
// arm parameter t: 0 shoulder, 0.55 elbow, 1 wrist (same convention as the photo sleeve detection)
function armFrame(fit, side) {
  const sh = fit.joints[`upperarm01.${side}`], el = fit.joints[`lowerarm01.${side}`], wr = fit.joints[`wrist.${side}`]
  const d1 = el.clone().sub(sh), d2 = wr.clone().sub(el), l1 = d1.length(), l2 = d2.length()
  d1.normalize(); d2.normalize()
  const tOf = (p) => {
    const a = p.clone().sub(sh).dot(d1)
    if (a <= l1) return clamp((a / l1) * 0.55, -0.3, 0.55)
    return 0.55 + (p.clone().sub(el).dot(d2) / l2) * 0.45
  }
  const at = (t) => (t <= 0.55 ? sh.clone().addScaledVector(d1, (t / 0.55) * l1) : el.clone().addScaledVector(d2, ((t - 0.55) / 0.45) * l2))
  const dir = (t) => (t <= 0.55 ? d1 : d2)
  return { sh, el, wr, tOf, at, dir, len: l1 + l2 }
}

// Re-shape a group of vertices onto taut convex outlines, one per slice along an axis, each scaled to a target
// circumference. axis(i) -> {s (position along the axis), p (2D point in the slice plane), back(p2) -> 3D}
function scaledPerim(h, c, kx, kz) { return perim(h.map(([x, z]) => [c[0] + (x - c[0]) * kx, c[1] + (z - c[1]) * kz])) }
// maxHalfX(s): how far the cloth may reach sideways at s (e.g. up to the arms); the rest of the room goes into depth
// envelopeBelow: below this s, cloth hangs in straight lines over the bumps (concave envelope of the radius profile,
// e.g. trousers fall from the knee over the calf instead of hugging the dip between them)
function hullShape(G, ids, coordOf, targetC, { bin = 1.6, smooth = 2, maxHalfX = null, envelopeBelow = null, window = 0 } = {}) {
  if (!ids.length) return []
  const pts = ids.map((i) => coordOf(i, G))
  let s0 = Infinity, s1 = -Infinity
  pts.forEach((q) => { s0 = Math.min(s0, q.s); s1 = Math.max(s1, q.s) })
  const nb = Math.max(1, Math.ceil((s1 - s0) / bin) + 1)
  const bins = Array.from({ length: nb }, () => [])
  pts.forEach((q, k) => bins[clamp(Math.round((q.s - s0) / bin), 0, nb - 1)].push(k))
  const wb = Math.round(window / bin)                     // window: outline from the neighbouring slices too (cloth bridges bumps)
  const raw = bins.map((b, bi) => {
    if (b.length < 3) return null
    let src = b
    if (wb > 0) { src = []; for (let j = Math.max(0, bi - wb); j <= Math.min(nb - 1, bi + wb); j++) src.push(...bins[j]) }
    const h = hull(src.map((k) => pts[k].p))
    if (h.length < 3) return null
    const C = perim(h)
    return { h, C, want: targetC(s0 + bi * bin, C) }
  })
  if (envelopeBelow != null) {
    const P2 = []
    raw.forEach((q, bi) => { if (q && s0 + bi * bin <= envelopeBelow) P2.push([s0 + bi * bin, q.want]) })
    if (P2.length > 2) {
      const up = []                                       // upper hull of (s, want), left to right
      for (const q of P2) { while (up.length >= 2 && ((up[up.length - 1][0] - up[up.length - 2][0]) * (q[1] - up[up.length - 2][1]) - (up[up.length - 1][1] - up[up.length - 2][1]) * (q[0] - up[up.length - 2][0])) >= 0) up.pop(); up.push(q) }
      raw.forEach((q, bi) => {
        const sv = s0 + bi * bin
        if (!q || sv > envelopeBelow) return
        for (let i = 0; i < up.length - 1; i++) if (sv >= up[i][0] && sv <= up[i + 1][0]) { q.want = Math.max(q.want, lerp(up[i][1], up[i + 1][1], (sv - up[i][0]) / ((up[i + 1][0] - up[i][0]) || 1))); break }
      })
    }
  }
  let shapes = raw.map((q, bi) => {
    if (!q) return null
    const { h, C, want } = q
    const c = centroid2(h)
    const k = Math.max(0.3, want / C)
    let kx = k, kz = k
    const lim = maxHalfX ? maxHalfX(s0 + bi * bin) : Infinity
    const hw = Math.max(...h.map((q) => Math.abs(q[0] - c[0])))
    if (k > 1 && hw * k > lim) {
      kx = Math.max(1 + 0.5 / Math.max(hw, 1), lim / hw)
      let lo = kx, hi = 6                              // depth scale so the circumference is still exact
      for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (scaledPerim(h, c, kx, mid) < want) lo = mid; else hi = mid }
      kz = (lo + hi) / 2
    }
    return { h, c, kx, kz }
  })
  // fill gaps, then smooth centre and scale along the axis so the cloth runs without steps
  for (let i = 0; i < nb; i++) if (!shapes[i]) shapes[i] = shapes[i - 1] || shapes.find(Boolean)
  for (let r = 0; r < smooth; r++) {
    shapes = shapes.map((q, i) => {
      const a = shapes[Math.max(0, i - 1)], b = shapes[Math.min(nb - 1, i + 1)]
      return { h: q.h, c: [(a.c[0] + 2 * q.c[0] + b.c[0]) / 4, (a.c[1] + 2 * q.c[1] + b.c[1]) / 4], kx: (a.kx + 2 * q.kx + b.kx) / 4, kz: (a.kz + 2 * q.kz + b.kz) / 4 }
    })
  }
  pts.forEach((q, k) => {
    const f = (q.s - s0) / bin, i0 = clamp(Math.floor(f), 0, nb - 1), i1 = Math.min(nb - 1, i0 + 1), w = f - i0
    const r = [shapes[i0], shapes[i1]].map((S) => {
      let dx = q.p[0] - S.c[0], dz = q.p[1] - S.c[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l
      const rr = rayHull(S.h, S.c[0], S.c[1], dx, dz)                 // point on the taut outline, then scaled
      return [S.c[0] + dx * rr * S.kx, S.c[1] + dz * rr * S.kz]
    })
    q.back([lerp(r[0][0], r[1][0], w), lerp(r[0][1], r[1][1], w)])
  })
  return shapes.map((S, i) => ({ s: s0 + i * bin, h: S.h.map(([x, z]) => [S.c[0] + (x - S.c[0]) * S.kx, S.c[1] + (z - S.c[1]) * S.kz]) }))
}

/* Build a garment on the fitted body.
   garment: { group, category, colour, fit_type, length, regions: {region: {status, ease}}, vision }
   under: meshes of the layer worn beneath (built on the same body); this garment is kept outside it
   returns { meshes: [THREE.Mesh], zones: [...] } with the same zone format as Avatar3D.buildGarment */
const UNDER_GAP = 0.35
const NECK_RISE = 1.1          // cm of neckline rise per cm away from the neck (steeper than any shoulder slope)
const HANG_K = 0.65           // cm of girth a hanging garment can gain per cm below the bust (~8 deg A-line sides)
export function buildBodyGarment(fit, garment, mode, { base = false, statusColor, neutral = '#dde1e7', material = null, under = null } = {}) {
  const { P, N, index, label, L, H } = fit
  const st = garment.regions || {}
  const has = (r) => !!st[r]
  const E = (r, d) => st[r]?.ease ?? d
  const cat = garment.category || ''
  const fitmap = mode === 'fitmap' && !base
  const minGap = base ? 0.28 : MIN_GAP
  const zoneCol = (r) => (has(r) ? statusColor[st[r].status] || neutral : neutral)
  const isBottom = garment.group === 'bottom'
  const isDress = cat.includes('dress') || garment.group === 'dress', isKurta = cat.includes('kurta'), isBaseTee = cat === 'base_tshirt'
  const lab = (n) => L[n]
  const zones = []

  // ---- which body vertices the garment covers
  const arms = { L: armFrame(fit, 'L'), R: armFrame(fit, 'R') }
  const sideOf = (i) => (P[i * 3] >= 0 ? 'L' : 'R')
  const tArm = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    const l = label[i]
    if ([lab('upperarm_L'), lab('forearm_L'), lab('upperarm_R'), lab('forearm_R'), lab('hand_L'), lab('hand_R')].includes(l)) {
      tArm[i] = arms[sideOf(i)].tOf(new V(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]))
    }
  }
  const legLabels = [lab('thigh_L'), lab('thigh_R'), lab('calf_L'), lab('calf_R')]
  const armLabels = [lab('upperarm_L'), lab('upperarm_R'), lab('forearm_L'), lab('forearm_R')]

  let hemY, topY, neckY = 0.826 * H, lenT = 0, sleeveless = false
  if (isBottom) {
    topY = 0.588 * H
    const inseamShort = Math.max(0, -E('inseam', 0) - 4)
    hemY = 0.035 * H + inseamShort
  } else {
    const fromLength = (isDress || isKurta) && garment.length > 0 ? clamp(0.818 * H - garment.length, 0.06 * H, fit.yc - 2) : null
    hemY = garment.hemY ?? fromLength ?? (isBaseTee ? 0.6 * H : isDress ? 0.36 * H : isKurta ? 0.43 * H : fit.yc + 0.02 * H)
    const sT = base ? null : garment.vision?.sleeve_t ?? null
    const long = sT != null ? sT >= 0.6 : (cat.includes('shirt') && !cat.includes('tshirt')) || isKurta
    const fullLen = 1.0 + Math.max(-0.1, Math.min(0.08, E('sleeve', 2) / 60))
    lenT = sT != null ? (sT >= 0.95 ? fullLen : Math.max(0.12, sT + (sT < 0.55 ? 0.07 : 0.03))) : long ? fullLen : isDress ? 0.12 : 0.36
    sleeveless = sT != null && sT < 0.06
  }
  const bodyTop = isBottom ? topY : neckY
  // tops: the neckline follows the base of the neck instead of a flat cut through the sloping shoulders (which left a
  // notched shelf). The cut is at neckY next to the neck and rises with distance from it faster than the shoulders do.
  const neck0 = !isBottom ? tape(P, index, neckY, (i) => label[i] === lab('neck') || label[i] === lab('torso')) : null
  const neckRing = !isBottom ? tape(P, index, neckY + 1.5, (i) => label[i] === lab('neck')) : null
  const nC = neckRing?.c || neck0?.c || [0, 0]
  const nR = neckRing ? neckRing.h.reduce((a, [x, z]) => a + Math.hypot(x - nC[0], z - nC[1]), 0) / neckRing.h.length : 6.5
  const cutTop = (x, z) => (isBottom ? bodyTop : neckY + NECK_RISE * Math.max(0, Math.hypot(x - nC[0], z - nC[1]) - nR - 0.8))
  const skirted = !isBottom && hemY < fit.yc                                      // kurtas / dresses: a skirt hangs from the hip
  const bodyBottom = isBottom ? hemY : skirted ? fit.yHip + 1.5 : Math.max(hemY, fit.yc + 0.5)   // tops: torso part stops at the crotch
  const inc = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    const l = label[i], y = P[i * 3 + 1]
    if (l === lab('torso')) inc[i] = y <= cutTop(P[i * 3], P[i * 3 + 2]) + 0.01 && y >= bodyBottom - 0.01 ? 1 : 0
    else if (!isBottom && armLabels.includes(l)) inc[i] = !sleeveless && tArm[i] <= lenT ? 1 : 0
    else if (isBottom && legLabels.includes(l)) inc[i] = y >= hemY && y <= topY ? 1 : 0
    else if (!isBottom && (l === lab('thigh_L') || l === lab('thigh_R'))) inc[i] = y >= bodyBottom ? 1 : 0     // hip sides carry thigh weights
  }
  // keep triangles touching the garment; snap the outside corners onto the cut (clean straight hems)
  const tris = []
  const snap = new Map()
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2]
    const n = inc[a] + inc[b] + inc[c]
    if (n === 3 || (n >= 1 && n < 3)) {
      if (n < 3) {
        // only extend across cuts that are hems / sleeve ends / necklines (not across label borders inside the body)
        const ok = [a, b, c].every((i) => inc[i] || (label[i] === lab('torso') || armLabels.includes(label[i]) || legLabels.includes(label[i])))
        if (!ok) continue
        ;[a, b, c].forEach((i) => { if (!inc[i]) snap.set(i, true) })
      }
      tris.push(a, b, c)
    }
  }
  const used = new Int32Array(N).fill(-1)
  const ids = []
  tris.forEach((i) => { if (used[i] < 0) { used[i] = ids.length; ids.push(i) } })
  const G = new Float32Array(ids.length * 3)
  ids.forEach((i, k) => {
    let x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2]
    if (snap.has(i)) {
      const l = label[i]
      if (armLabels.includes(l) || l === lab('hand_L') || l === lab('hand_R')) {     // sleeve end
        const A = arms[sideOf(i)], t = tArm[i], p = new V(x, y, z).addScaledVector(A.dir(lenT), -(t - lenT) * A.len * 0.98)
        x = p.x; y = p.y; z = p.z
      } else if (y > cutTop(x, z)) y = cutTop(x, z)
      else if (y < bodyBottom) y = bodyBottom
    }
    G[k * 3] = x; G[k * 3 + 1] = y; G[k * 3 + 2] = z
  })
  const gl = ids.map((i) => label[i])
  const gIndex = tris.map((i) => used[i])

  // ---- ease per region and slice targets
  const tapeTo = (C, ease) => Math.max(C + 2 * Math.PI * minGap, C + ease)
  const interpY = (pts, y) => { if (y <= pts[0][0]) return pts[0][1]; for (let i = 0; i < pts.length - 1; i++) if (y <= pts[i + 1][0]) return lerp(pts[i][1], pts[i + 1][1], (y - pts[i][0]) / (pts[i + 1][0] - pts[i][0])); return pts[pts.length - 1][1] }
  let torsoEase, torsoKeep
  if (isBottom) {
    const eW = E('waist', base ? 0.8 : 1.5), eH = E('hip', base ? 3 : 7)
    torsoEase = [[fit.yc, eH * 0.8], [fit.yHip, eH], [topY, eW]]
  } else {
    const eC = E('chest', 10), eW = E('waist', has('chest') ? eC : 10), eH = E('hip', has('waist') ? eW : eW + 2)
    torsoEase = [[fit.yHip, eH], [fit.yWaist, eW], [fit.yChest, eC], [0.75 * H, eC * 0.85]]
  }
  torsoKeep = (k) => gl[k] === lab('torso') || (!isBottom && (gl[k] === lab('thigh_L') || gl[k] === lab('thigh_R')))

  // torso: slices by height, about the body's vertical axis; the shoulders (above ~0.77H) blend to a normal offset
  const yShoulder0 = 0.765 * H, yShoulder1 = 0.8 * H
  // inner edge of the arms by height: loose cloth can't pass through the arms, so its extra room goes front / back
  const armIn = new Map()
  for (let i = 0; i < N; i++) {
    const l = label[i]
    if (!(armLabels.includes(l) || l === lab('hand_L') || l === lab('hand_R'))) continue
    const b = Math.round(P[i * 3 + 1]), ax = Math.abs(P[i * 3])
    armIn.set(b, Math.min(armIn.get(b) ?? Infinity, ax))
  }
  const armGap = (y) => {
    let m = Infinity
    for (let d = -2; d <= 2; d++) m = Math.min(m, armIn.get(Math.round(y) + d) ?? Infinity)
    return m - 0.5
  }
  const torsoIds = []
  for (let k = 0; k < ids.length; k++) if (torsoKeep(k)) torsoIds.push(k)
  const chestTape = !isBottom ? tape(P, index, fit.yChest, (i) => label[i] === lab('torso')) : null
  const hangC0 = chestTape ? tapeTo(chestTape.C, interpY(torsoEase, fit.yChest)) : Infinity
  const orig = G.slice()
  const torsoShapes = hullShape(G, torsoIds.filter((k) => G[k * 3 + 1] <= yShoulder1 + 2), (k) => ({
    s: G[k * 3 + 1], p: [G[k * 3], G[k * 3 + 2]],
    back: ([x, z]) => {
      const w = clamp((G[k * 3 + 1] - yShoulder0) / (yShoulder1 - yShoulder0), 0, 1)
      G[k * 3] = lerp(x, orig[k * 3], w); G[k * 3 + 2] = lerp(z, orig[k * 3 + 2], w)
    },
  }), (y, C) => {
    const want = tapeTo(C, interpY(torsoEase, y))
    if (isBottom || base || !(y < fit.yChest)) return want
    // loose cloth hangs from the bust: below it the garment widens at most at an A-line's side-seam angle (the rest
    // of a size chart's waist / hip room falls into folds, it does not stand off the body)
    return Math.max(C + 2 * Math.PI * minGap, Math.min(want, hangC0 + HANG_K * (fit.yChest - y)))
  }, { maxHalfX: (y) => armGap(y) })

  // legs (bottoms): slices by height around each leg; the leg hangs straighter the looser the cut
  const legShapes = {}
  if (isBottom) {
    const eT = E('thigh', base ? 5 : 8)
    const lowerEase = base ? 7 : { slim: 3, regular: 7, relaxed: 11, oversized: 22 }[garment.fit_type || 'regular'] ?? 7
    const straight = base ? 0.5 : { slim: 0.15, regular: 0.45, relaxed: 0.75, oversized: 0.95 }[garment.fit_type || 'regular'] ?? 0.45
    for (const side of ['L', 'R']) {
      const legIds = []
      for (let k = 0; k < ids.length; k++) if (gl[k] === lab(`thigh_${side}`) || gl[k] === lab(`calf_${side}`)) legIds.push(k)
      const yTop = fit.yc - 1, yKnee = fit.joints[`lowerleg01.${side}`].y
      const tb = tape(P, index, fit.yc - 2.5, (i) => label[i] === lab(`thigh_${side}`))
      const thighC = tb ? tapeTo(tb.C, eT) : null                 // the leg hangs from the thigh, so size it first
      legShapes[side] = hullShape(G, legIds, (k) => ({ s: G[k * 3 + 1], p: [G[k * 3], G[k * 3 + 2]], back: ([x, z]) => { G[k * 3] = x; G[k * 3 + 2] = z } }), (y, C) => {
        const t = clamp((yTop - y) / (yTop - hemY), 0, 1)
        const own = tapeTo(C, lerp(eT, lowerEase, Math.min(1, t * 1.5)))
        const hang = thighC != null ? thighC * lerp(1, 0.72, clamp((yKnee - y) / (yKnee - hemY), 0, 1)) : own
        const wk = clamp((yKnee + 10 - y) / 14, 0, 1), sw = wk * wk * (3 - 2 * wk)       // ease into the hang around the knee
        return Math.max(own, lerp(own, hang, straight * sw))
      }, { envelopeBelow: fit.joints[`lowerleg01.${side}`].y + 12, window: 5 })
    }
  }
  // sleeves: slices along the arm
  const sleeveShapes = {}
  if (!isBottom && !sleeveless) {
    const eC = E('chest', 10)
    const long = lenT >= 0.6
    const room = long ? Math.max(2 * Math.PI * minGap, eC * 0.45 + 2) : Math.max(5, eC * 0.5 + 3)
    for (const side of ['L', 'R']) {
      const A = arms[side], aIds = []
      for (let k = 0; k < ids.length; k++) if ((gl[k] === lab(`upperarm_${side}`) || gl[k] === lab(`forearm_${side}`)) && tArm[ids[k]] > 0.06) aIds.push(k)
      sleeveShapes[side] = hullShape(G, aIds, (k) => {
        const p = new V(G[k * 3], G[k * 3 + 1], G[k * 3 + 2]), t = clamp(A.tOf(p), 0, 1.2), c = A.at(Math.min(t, 1)), d = A.dir(t)
        const u = new V().crossVectors(d, new V(0, 0, 1)); if (u.lengthSq() < 1e-6) u.set(1, 0, 0); u.normalize()
        const v = new V().crossVectors(u, d).normalize()
        const q = p.clone().sub(c)
        return { s: t * A.len, p: [q.dot(u), q.dot(v)], back: ([a, b]) => { const r = c.clone().addScaledVector(u, a).addScaledVector(v, b).addScaledVector(d, q.dot(d)); G[k * 3] = r.x; G[k * 3 + 1] = r.y; G[k * 3 + 2] = r.z } }
      }, (s, C) => tapeTo(C, room * (s / A.len < 0.1 ? 1.2 : 1)), { bin: 2.2 })
    }
  }

  // ... and front / back it hangs from the bust and shoulder blades too: below the chest the cloth does not stand out
  // further than there (plus a slight A-line) - extra room is folds, not a belly. The skin clearance below still
  // wraps a body that itself sticks out further (a belly, the seat).
  let zF = -Infinity, zB = Infinity
  if (!isBottom && !base) {
    for (const k of torsoIds) if (Math.abs(G[k * 3 + 1] - fit.yChest) < 1.5) { zF = Math.max(zF, G[k * 3 + 2]); zB = Math.min(zB, G[k * 3 + 2]) }
    // at the bust itself a big size's extra room drapes into folds - it stands only a few cm off the body (the arms
    // keep it from going sideways, which used to push it all forward into a ball)
    let bF = -Infinity, bB = Infinity
    for (let i = 0; i < N; i++) if (label[i] === lab('torso') && Math.abs(P[i * 3 + 1] - fit.yChest) < 1.5) { bF = Math.max(bF, P[i * 3 + 2]); bB = Math.min(bB, P[i * 3 + 2]) }
    const stand = 1.5 + 0.08 * Math.max(0, E('chest', 10))
    if (bF > bB) { zF = Math.min(zF, bF + stand); zB = Math.max(zB, bB - stand) }
    if (zF > zB) for (const k of torsoIds) {
      const y = G[k * 3 + 1]
      if (y >= yShoulder0) continue
      const sl = 0.12 * Math.max(0, fit.yChest - y)
      G[k * 3 + 2] = clamp(G[k * 3 + 2], zB - sl, zF + sl)
    }
  }

  // everything not reshaped (shoulder tops, crotch blend, sleeve caps): push out along the body normal
  const tmp = new THREE.BufferGeometry()
  tmp.setAttribute('position', new THREE.BufferAttribute(orig, 3)); tmp.setIndex(gIndex); tmp.computeVertexNormals()
  const nrm = tmp.getAttribute('normal')
  const shaped = new Uint8Array(ids.length)
  for (let k = 0; k < ids.length; k++) if (G[k * 3] !== orig[k * 3] || G[k * 3 + 2] !== orig[k * 3 + 2] || G[k * 3 + 1] !== orig[k * 3 + 1]) shaped[k] = 1
  const offN = !isBottom ? Math.max(minGap, Math.max(1.2, E('shoulder', 3) * 1.2) / (2 * Math.PI) + 0.25) : minGap + 0.1
  for (let k = 0; k < ids.length; k++) {
    if (shaped[k]) continue
    G[k * 3] += nrm.getX(k) * offN; G[k * 3 + 1] += nrm.getY(k) * offN; G[k * 3 + 2] += nrm.getZ(k) * offN
  }
  // light Laplacian smoothing blends the reshaped slices with the normal-offset regions (no seams or lumps)
  const nbr = Array.from({ length: ids.length }, () => new Set())
  for (let t = 0; t < gIndex.length; t += 3) { const a = gIndex[t], b = gIndex[t + 1], c = gIndex[t + 2]; nbr[a].add(b).add(c); nbr[b].add(a).add(c); nbr[c].add(a).add(b) }
  const boundary = new Uint8Array(ids.length)
  snap.forEach((_, i) => { if (used[i] >= 0) boundary[used[i]] = 1 })
  for (let it = 0; it < 3; it++) {
    const S = G.slice()
    for (let k = 0; k < ids.length; k++) {
      if (boundary[k] || !nbr[k].size) continue
      let x = 0, y = 0, z = 0
      nbr[k].forEach((j) => { x += S[j * 3]; y += S[j * 3 + 1]; z += S[j * 3 + 2] })
      const n = nbr[k].size, w = shaped[k] ? 0.25 : 0.5
      G[k * 3] = lerp(S[k * 3], x / n, w); G[k * 3 + 1] = lerp(S[k * 3 + 1], y / n, w * 0.3); G[k * 3 + 2] = lerp(S[k * 3 + 2], z / n, w)
    }
  }
  // never inside the skin: keep at least minGap outside the body along the body normal
  for (let k = 0; k < ids.length; k++) {
    const nx = nrm.getX(k), ny = nrm.getY(k), nz = nrm.getZ(k)
    const d = (G[k * 3] - orig[k * 3]) * nx + (G[k * 3 + 1] - orig[k * 3 + 1]) * ny + (G[k * 3 + 2] - orig[k * 3 + 2]) * nz
    if (d < minGap) { const f = minGap - d; G[k * 3] += nx * f; G[k * 3 + 1] += ny * f; G[k * 3 + 2] += nz * f }
  }
  // ... and outside the layer underneath (trousers under a tight top on a full body would otherwise show through).
  // Both layers sit on the same body vertices, so compare offsets vertex by vertex; the push is smoothed so the
  // under-layer's edge (a waistband) leaves no step.
  const U = under?.[0]?.geometry, uIds = U?.userData?.ids
  let underHull = null
  if (U && uIds) {
    const up = U.attributes.position.array, row = new Map()
    uIds.forEach((id, j) => row.set(id, j))
    const push = new Float32Array(ids.length)
    for (let k = 0; k < ids.length; k++) {
      const j = row.get(ids[k]); if (j == null) continue
      const nx = nrm.getX(k), ny = nrm.getY(k), nz = nrm.getZ(k)
      const ex = up[j * 3] - orig[k * 3], ey = up[j * 3 + 1] - orig[k * 3 + 1], ez = up[j * 3 + 2] - orig[k * 3 + 2]
      const du = Math.max(ex * nx + ey * ny + ez * nz, Math.hypot(ex, ez))      // trousers are reshaped sideways too: full offset
      const gx = G[k * 3] - orig[k * 3], gy = G[k * 3 + 1] - orig[k * 3 + 1], gz = G[k * 3 + 2] - orig[k * 3 + 2]
      const d = Math.max(gx * nx + gy * ny + gz * nz, Math.hypot(gx, gz))
      push[k] = Math.max(0, du + UNDER_GAP - d)
    }
    for (let it = 0; it < 3; it++) {                       // spread the push to neighbours (max-blur): no ledge at the waistband
      const p0 = push.slice()
      for (let k = 0; k < ids.length; k++) nbr[k].forEach((j) => { if (p0[j] * 0.7 > push[k]) push[k] = p0[j] * 0.7 })
    }
    for (let k = 0; k < ids.length; k++) if (push[k] > 0) { G[k * 3] += nrm.getX(k) * push[k]; G[k * 3 + 1] += nrm.getY(k) * push[k]; G[k * 3 + 2] += nrm.getZ(k) * push[k] }
    const ui = U.index?.array
    if (ui) underHull = (y) => { const h = hull(slicePoints(up, ui, y, () => true)); return h.length > 2 ? h : null }
  }
  // the torso's cut edges (neckline, bodice hem) skip the smoothing above and were pushed along normals of the
  // flattened edge triangles, which tilt up / down: that left a saw-tooth edge. Put them back on the cut line and
  // even them out sideways.
  for (let it = 0; it < 4; it++) {
    const S = G.slice()
    for (let k = 0; k < ids.length; k++) {
      if (!boundary[k] || !torsoKeep(k) || !nbr[k].size) continue
      let x = 0, z = 0
      nbr[k].forEach((j) => { x += S[j * 3]; z += S[j * 3 + 2] })
      const n = nbr[k].size
      G[k * 3] = lerp(S[k * 3], x / n, 0.6); G[k * 3 + 1] = orig[k * 3 + 1]; G[k * 3 + 2] = lerp(S[k * 3 + 2], z / n, 0.6)
    }
  }
  // outline of the finished bodice at a height (for the skirt and collar, which must sit just outside its edges)
  const bodiceHull = (y) => { const h = hull(slicePoints(G, gIndex, y, torsoKeep)); return h.length > 2 ? h : null }

  // ---- colours (fit map) and geometry
  const band = { hip: [fit.yHip, 6], waist: [fit.yWaist, 5], chest: [fit.yChest, 6.5], shoulder: [0.795 * H, 3.2] }
  const colOf = (k) => {
    const y = G[k * 3 + 1], l = gl[k]
    if (isBottom) {
      if (legLabels.includes(l)) {
        if (has('inseam') && y < hemY + 6) return zoneCol('inseam')
        if (has('thigh') && y > fit.yc - 12 && y < fit.yc + 2) return zoneCol('thigh')
        return neutral
      }
      if (has('waist') && y > topY - 4.5) return zoneCol('waist')
      if (has('hip') && Math.abs(y - fit.yHip) < 6) return zoneCol('hip')
      return neutral
    }
    if (armLabels.includes(l)) {
      const t = tArm[ids[k]]
      if (t < 0.13 && has('shoulder')) return zoneCol('shoulder')
      if (t > lenT - 0.1 && has('sleeve')) return zoneCol('sleeve')
      return neutral
    }
    for (const r of ['shoulder', 'chest', 'waist', 'hip']) if (has(r) && Math.abs(y - band[r][0]) <= band[r][1]) return zoneCol(r)
    return neutral
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(G, 3))
  geo.setIndex(gIndex)
  // simple cylindrical UVs (for the repeating fabric tile): u around the body, v down the garment (cm / 100)
  const uv = new Float32Array(ids.length * 2)
  for (let k = 0; k < ids.length; k++) { uv[k * 2] = (Math.atan2(G[k * 3], G[k * 3 + 2]) / (2 * Math.PI) + 0.5); uv[k * 2 + 1] = G[k * 3 + 1] / 100 }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  if (fitmap) {
    const col = new Float32Array(ids.length * 3), c = new THREE.Color()
    for (let k = 0; k < ids.length; k++) { c.set(colOf(k)); col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  }
  geo.computeVertexNormals()
  geo.userData = { group: gl, ids, tArm: Float32Array.from(ids, (i) => tArm[i]), hemY, topY, lenT, isBottom }
  const mat = material || new THREE.MeshPhysicalMaterial({
    color: fitmap ? 0xffffff : new THREE.Color(garment.colour || '#8a9bb0'), vertexColors: fitmap,
    roughness: base ? 0.9 : 0.8, sheen: base ? 0.3 : 1, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffffff'), side: THREE.DoubleSide,
  })
  const meshes = [new THREE.Mesh(geo, mat)]

  // ---- skirt for kurtas / dresses below the crotch: flare from the hip outline to the AW-26 hem
  if (skirted) {
    const hipSlice = torsoShapes.reduce((a, b) => (Math.abs(b.s - fit.yHip) < Math.abs(a.s - fit.yHip) ? b : a), torsoShapes[0])
    const ring0 = resample(hipSlice.h, 96)
    const cx = ring0.reduce((s, q) => s + q[0], 0) / ring0.length, cz = ring0.reduce((s, q) => s + q[1], 0) / ring0.length
    const flare = isDress ? (garment.fit_type === 'slim' ? 1.08 : 1.3) : 1.18
    const long = Math.max(0, (fit.yc - hemY) / (0.4 * H))
    const NR = 26, rings = [], cols = []
    const noArm = (i) => !armLabels.includes(label[i]) && label[i] !== lab('hand_L') && label[i] !== lab('hand_R')
    const hw0 = Math.max(...ring0.map(([x]) => Math.abs(x - cx))), C0 = perim(ring0)
    // per ring: the flare sets the circumference; sideways the cloth stops short of the hanging hands, the rest of
    // the room goes front / back (so hands rest beside the skirt, never through it). The cap relaxes gradually below the hands.
    const spec = [], step = Math.abs(hemY - fit.yHip) / NR
    const caps = Array.from({ length: NR + 1 }, (_, k) => armGap(lerp(fit.yHip + 3, hemY, k / NR)) - Math.abs(cx))
    for (let k = 1; k <= NR; k++) caps[k] = Math.min(caps[k], caps[k - 1] + 0.45 * step)        // ease in and out of the hands
    for (let k = NR - 1; k >= 0; k--) caps[k] = Math.min(caps[k], caps[k + 1] + 0.45 * step)
    for (let k = 0; k <= NR; k++) {
      const t = k / NR, y = lerp(fit.yHip + 3, hemY, t)          // starts a little above the bodice hem: overlaps it, no gap
      const f = lerp(1.0, flare + 0.12 * long, Math.pow(t, 1.25))
      const cap = caps[k]
      const body = tape(P, index, y, noArm)
      const uh = underHull?.(y)
      const bodyHalf = Math.max(body ? Math.max(...body.h.map(([x]) => Math.abs(x - cx))) + minGap + 0.3 : 0, uh ? Math.max(...uh.map(([x]) => Math.abs(x - cx))) + UNDER_GAP : 0)
      let kx = f, kz = f
      if (hw0 * f > cap) {
        kx = Math.max(1, Math.max(cap, bodyHalf) / hw0)                   // never narrower than the bodice's hip line
        if (kx < f) { let lo = kx, hi = 6; for (let it = 0; it < 30; it++) { const mid = (lo + hi) / 2; if (scaledPerim(ring0, [cx, cz], kx, mid) < C0 * f) lo = mid; else hi = mid } kz = (lo + hi) / 2 }
        else kx = f
      }
      spec.push({ t, y, kx, kz, body, uh })
    }
    spec[0].kx = spec[0].kz = 1                                     // starts exactly on the bodice's hip line
    for (let r = 0; r < 3; r++) for (let k = 1; k < NR; k++) { const a = spec[k - 1], b = spec[k + 1], q = spec[k]; q.kx = Math.min((a.kx + 2 * q.kx + b.kx) / 4, Math.max(q.kx, caps[k] / hw0, 1)); q.kz = (a.kz + 2 * q.kz + b.kz) / 4 }
    // the top edge follows the bodice where it starts (just above the hip), then opens into the hip outline
    const y0 = fit.yHip + 3
    const topS = torsoShapes.reduce((a, b) => (Math.abs(b.s - y0) < Math.abs(a.s - y0) ? b : a), torsoShapes[0])
    const tc = centroid2(topS.h)
    const top = resample(topS.h, 96).map(([x, z]) => { const dx = x - tc[0], dz = z - tc[1], l = Math.hypot(dx, dz) || 1; return [x + (dx / l) * 0.2, z + (dz / l) * 0.2] })
    for (const { t, y, kx, kz, body, uh } of spec) {
      const bl = clamp((y0 - y) / 5, 0, 1), b = bl * bl * (3 - 2 * bl)
      // where the skirt overlaps the bodice it wraps just outside it (like a seam), so the bodice hem never shows
      const bh = y >= bodyBottom - 3 ? bodiceHull(Math.max(y, bodyBottom + 0.2)) : null
      rings.push(ring0.map(([x, z], i) => {
        let dx = x - cx, dz = z - cz
        const th = Math.atan2(dz, dx), w = 1 + 0.02 * t * Math.sin(8 * th)
        let px = cx + dx * kx * w, pz = cz + dz * kz * w
        px = lerp(top[i][0], px, b); pz = lerp(top[i][1], pz, b)
        if (zF > zB) { const sl = 0.12 * (fit.yChest - y); pz = clamp(pz, zB - sl, zF + sl) }     // hangs from the bust (front / back)
        if (body || uh || bh) {                                   // never inside the legs / seat, the layer beneath or the bodice
          const l = Math.hypot(px - cx, pz - cz) || 1, ux = (px - cx) / l, uz = (pz - cz) / l
          const need = Math.max(body ? rayHull(body.h, cx, cz, ux, uz) + minGap + 0.3 : 0, uh ? rayHull(uh, cx, cz, ux, uz) + UNDER_GAP : 0,
            bh ? rayHull(bh, cx, cz, ux, uz) + 0.4 : 0)
          if (l < need) { px = cx + ux * need; pz = cz + uz * need }
        }
        return new V(px, y, pz)
      }))
      cols.push(neutral)
    }
    meshes.push(new THREE.Mesh(loftRings(rings, fitmap ? cols : null), mat))
  }
  // ---- collar for shirts / kurtas
  if (!base && !isBottom && ((cat.includes('shirt') && !cat.includes('tshirt')) || isKurta)) {
    // the collar starts on the bodice's own neckline edge (just outside it and a little below, so it covers the cut)
    // and rises to the neck; both rings are sampled at the same angles around the neck so the band doesn't twist
    const edge = []
    snap.forEach((_, i) => { const k = used[i]; if (k >= 0 && torsoKeep(k) && orig[k * 3 + 1] > neckY - 2) edge.push([Math.atan2(G[k * 3 + 2] - nC[1], G[k * 3] - nC[0]), Math.hypot(G[k * 3] - nC[0], G[k * 3 + 2] - nC[1]), G[k * 3 + 1]]) })
    const tn = tape(P, index, 0.845 * H, (i) => label[i] === lab('neck'))
    const NA = 72
    const byAngle = (pts) => {                 // [angle, r, y] -> r, y at NA even angles (circular linear interpolation)
      if (pts.length < 6) return null
      pts.sort((p, q) => p[0] - q[0])
      return Array.from({ length: NA }, (_, j) => {
        const th = -Math.PI + (j / NA) * 2 * Math.PI
        let i1 = pts.findIndex((p) => p[0] >= th); if (i1 < 0) i1 = 0
        const p1 = pts[i1], p0 = pts[(i1 - 1 + pts.length) % pts.length]
        let span = p1[0] - p0[0]; if (span <= 0) span += 2 * Math.PI
        let d = th - p0[0]; if (d < 0) d += 2 * Math.PI
        const f = clamp(d / span, 0, 1)
        return [th, lerp(p0[1], p1[1], f), lerp(p0[2], p1[2], f)]
      })
    }
    const lo = byAngle(edge)
    const hi = tn ? byAngle(tn.h.map(([x, z]) => [Math.atan2(z - nC[1], x - nC[0]), Math.hypot(x - nC[0], z - nC[1]), 0.845 * H])) : null
    if (lo && hi) {
      const ring = (A, dr, dy) => A.map(([th, r, y]) => new V(nC[0] + Math.cos(th) * (r + dr), y + dy, nC[1] + Math.sin(th) * (r + dr)))
      meshes.push(new THREE.Mesh(loftRings([ring(lo, 0.4, -0.8), ring(lo, 0.5, 0.2), ring(hi, 1.1, 0)], fitmap ? [neutral, neutral, neutral] : null), mat))
    }
  }

  // ---- fit-map zones (rings on the garment surface + label anchors)
  if (!base) {
    const ringAt = (shapes, s) => { if (!shapes?.length) return null; const S = shapes.reduce((a, b) => (Math.abs(b.s - s) < Math.abs(a.s - s) ? b : a), shapes[0]); return S }
    const rightmost = (ring) => ring.reduce((a, p) => (p.x > a.x ? p : a), ring[0])
    const toRing = (h, y, grow = 0.25) => { const c = centroid2(h); return resample(h, 96).map(([x, z]) => { const dx = x - c[0], dz = z - c[1], l = Math.hypot(dx, dz) || 1; return new V(x + (dx / l) * grow, y, z + (dz / l) * grow) }) }
    const torsoR = (r, y) => { const S = ringAt(torsoShapes, y); if (S) { const ring = toRing(S.h, y); zones.push({ region: r, ...st[r], ring, anchor: rightmost(ring) }) } }
    if (isBottom) {
      if (has('waist')) torsoR('waist', topY - 0.6)
      if (has('hip')) torsoR('hip', fit.yHip)
      if (has('thigh')) { const S = ringAt(legShapes.R?.length ? legShapes.R : legShapes.L, fit.yc - 3); if (S) { const ring = toRing(S.h, fit.yc - 3); zones.push({ region: 'thigh', ...st.thigh, ring, anchor: rightmost(ring) }) } }
      if (has('inseam')) { const S = ringAt(legShapes.R, hemY + 0.6); if (S) { const ring = toRing(S.h, hemY + 0.4); zones.push({ region: 'inseam', ...st.inseam, ring, anchor: rightmost(ring) }) } }
    } else {
      ;['chest', 'waist', 'hip'].forEach((r) => { if (has(r) && band[r][0] >= Math.max(hemY, fit.yc + 1)) torsoR(r, band[r][0]) })
      if (has('shoulder')) {
        const sh = fit.joints['upperarm01.R']
        zones.push({ region: 'shoulder', ...st.shoulder, marker: new V(Math.abs(sh.x) + 1.5, sh.y + 4, sh.z), anchor: new V(Math.abs(sh.x) + 4, sh.y + 5, sh.z) })
      }
      if (has('sleeve') && !sleeveless) {
        const A = arms.L.sh.x > 0 ? arms.L : arms.R
        const side = A === arms.L ? 'L' : 'R'
        const S = ringAt(sleeveShapes[side], lenT * A.len - 0.8)
        if (S) {
          const t = Math.min(lenT, 1) - 0.01, c = A.at(t), d = A.dir(t)
          const u = new V().crossVectors(d, new V(0, 0, 1)).normalize(), v = new V().crossVectors(u, d).normalize()
          const cc = centroid2(S.h)
          const ring = resample(S.h, 64).map(([a, b]) => { const dx = a - cc[0], dz = b - cc[1], l = Math.hypot(dx, dz) || 1; return c.clone().addScaledVector(u, a + (dx / l) * 0.3).addScaledVector(v, b + (dz / l) * 0.3) })
          zones.push({ region: 'sleeve', ...st.sleeve, ring, anchor: rightmost(ring) })
        }
      }
    }
  }
  return { meshes, zones }
}

function resample(h, n) {
  const C = perim(h), out = []
  let i = 0, acc = 0
  for (let k = 0; k < n; k++) {
    const want = (k / n) * C
    while (i < h.length) {
      const a = h[i], b = h[(i + 1) % h.length], l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (acc + l >= want) { const f = l > 0 ? (want - acc) / l : 0; out.push([lerp(a[0], b[0], f), lerp(a[1], b[1], f)]); break }
      acc += l; i++
    }
    if (out.length <= k) out.push(h[h.length - 1])
  }
  return out
}

function loftRings(rings, colors) {
  const seg = rings[0].length, pos = [], col = [], idx = [], uv = []
  const c = new THREE.Color()
  rings.forEach((r, i) => r.forEach((p, j) => {
    pos.push(p.x, p.y, p.z); uv.push(j / seg, p.y / 100)
    if (colors) { c.set(colors[i]); col.push(c.r, c.g, c.b) }
  }))
  for (let i = 0; i < rings.length - 1; i++)
    for (let j = 0; j < seg; j++) {
      const a = i * seg + j, b = i * seg + ((j + 1) % seg), cc = (i + 1) * seg + j, d = (i + 1) * seg + ((j + 1) % seg)
      idx.push(a, cc, b, b, cc, d)
    }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  if (colors) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setIndex(idx); g.computeVertexNormals()
  return g
}

// ------------------------------------------------------------------ photo projection (front of garment)
// Same registration as Avatar3D.frontProject / bottomProject, but per body part: torso rows for tops, each leg
// on its own traced photo leg for trousers, the seat from the photo's pelvis rows (or the upper thigh).
export function projectPhoto(mesh, fit, F) {
  const geo = mesh.geometry, pos = geo.getAttribute('position'), n = pos.count, ud = geo.userData || {}
  const gl = ud.group, L = fit.L, H = fit.H
  if (!gl || !F) return
  const groupOf = (k) => {
    const l = gl[k]
    if (l === L.thigh_L || l === L.calf_L) return 'legL'
    if (l === L.thigh_R || l === L.calf_R) return 'legR'
    if (l === L.torso || l === L.neck) return 'torso'
    return null
  }
  const key = (y) => Math.round(y * 2)
  const ext = new Map()
  for (let k = 0; k < n; k++) {
    const g = groupOf(k); if (!g) continue
    const kk = g + key(pos.getY(k)), x = pos.getX(k), z = pos.getZ(k)
    const e = ext.get(kk) || { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
    e.x0 = Math.min(e.x0, x); e.x1 = Math.max(e.x1, x); e.z0 = Math.min(e.z0, z); e.z1 = Math.max(e.z1, z); ext.set(kk, e)
  }
  const rowAt = (rows, f) => { const R = rows.length, g = clamp(f, 0, 1) * (R - 1), i0 = Math.min(R - 2, Math.floor(g)), a = g - i0; return rows[i0].map((q, j) => lerp(q, rows[i0 + 1][j], a)) }
  let top = -Infinity, hem = Infinity
  for (let k = 0; k < n; k++) { if (groupOf(k) !== 'torso') continue; const y = pos.getY(k); top = Math.max(top, y); hem = Math.min(hem, y) }
  const vTop = (y) => {                                                 // tops: collar / shoulder / hip / hem anchors
    const pts = [[top, 0]]
    if (F.v_shoulder != null) pts.push([0.81 * H, F.v_shoulder])
    if (F.v_hip != null && 0.525 * H > hem + 2) pts.push([0.525 * H, F.v_hip])
    pts.push([hem, 1])
    for (let i = 0; i < pts.length - 1; i++) if (y <= pts[i][0] && y >= pts[i + 1][0]) return lerp(pts[i][1], pts[i + 1][1], (pts[i][0] - y) / Math.max(1e-6, pts[i][0] - pts[i + 1][0]))
    return y > top ? 0 : 1
  }
  const legs = F.legs ? [...F.legs].sort((a, b) => a.reduce((s, q) => s + q[0], 0) - b.reduce((s, q) => s + q[0], 0)) : null
  const out = new Float32Array(n * 3)
  for (let k = 0; k < n; k++) {
    const g = groupOf(k); if (!g) continue
    const x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k), e = ext.get(g + key(y))
    let u, v
    if (F.kind === 'bottom') {
      if (g === 'torso') {
        const f = clamp((ud.topY - y) / Math.max(1e-3, ud.topY - fit.yc), 0, 1)
        const hw = Math.max(1e-3, Math.abs(e.x0), Math.abs(e.x1))
        if (F.pelvis_ok) { const [xl, xr] = rowAt(F.pelvis, f); u = xl + ((clamp(x / hw, -1, 1) + 1) / 2) * (xr - xl); v = f * F.v_crotch }
        else {                                                            // seat hidden in the photo: upper-thigh fabric
          const Lg = legs[x < 0 ? 0 : 1] || legs[0], [cu, cv, lw] = rowAt(Lg, 0.16 + 0.12 * f)
          u = cu + (clamp((Math.abs(x) / hw) * 2 - 1, -1, 1)) * 0.6 * lw * (x < 0 ? -1 : 1); v = cv
        }
      } else {
        const Lg = legs?.[g === 'legR' ? 0 : 1]                           // viewer's left = model's right leg (x < 0)
        if (!Lg) continue
        const sN = (fit.yc - y) / Math.max(1e-3, fit.yc - ud.hemY)
        const [cu, cv, hw] = rowAt(Lg, sN), c = (e.x0 + e.x1) / 2, h = Math.max(1e-3, (e.x1 - e.x0) / 2)
        u = cu + clamp((x - c) / h, -1, 1) * hw; v = cv
      }
    } else {
      if (g !== 'torso') continue
      v = clamp(vTop(y), 0, 1)
      const [xl, xr] = rowAt(F.rows, v), hw = Math.max(1e-3, Math.abs(e.x0), Math.abs(e.x1))
      u = xl + ((clamp(x / hw, -1, 1) + 1) / 2) * (xr - xl)
    }
    const zc = (e.z0 + e.z1) / 2, zt = (z - zc) / Math.max(1e-3, (e.z1 - e.z0) / 2)
    const t = clamp((zt - 0.05) / 0.5, 0, 1)
    out[k * 3] = u; out[k * 3 + 1] = clamp(v, 0, 1); out[k * 3 + 2] = t * t * (3 - 2 * t)
  }
  geo.setAttribute('photoUvw', new THREE.BufferAttribute(out, 3))
}

// measurement line on the bare body: the tape outline at height y, lifted slightly off the skin
export function bodySliceRing(fit, y, lift = 0.3) {
  const { P, index, label, L } = fit
  const keep = y < fit.yc + 0.09 * fit.H ? (i) => label[i] === L.torso || label[i] === L.thigh_L || label[i] === L.thigh_R : (i) => label[i] === L.torso
  const t = tape(P, index, y, keep)
  if (!t) return null
  return resample(t.h, 96).map(([x, z]) => { const dx = x - t.c[0], dz = z - t.c[1], l = Math.hypot(dx, dz) || 1; return new V(x + (dx / l) * lift, y, z + (dz / l) * lift) })
}
