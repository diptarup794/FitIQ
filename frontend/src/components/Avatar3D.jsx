import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { roomText } from '../api'
import { applyPrint } from './showroom/fabric.js'
import { bodyAsset, bodyGeometry, bodySliceRing, buildBodyGarment, fitBody, loadBodyAsset, projectPhoto } from './bodyMesh.js'
import { backdropMaterial, projectLook } from './realLook.js'
import { SHOT_W, SHOT_H, shotCamera } from './mannequinShot.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'

/*
  Parametric mannequin built from the Fit Profile (all units cm).

  The body is lofted through anatomical superellipse cross-sections (flatter back, chest /
  bust and glute lobes, calf bulge, deltoid caps, sculpted head). Every cross-section that
  corresponds to a measurement (chest, waist, hip, neck, thigh) is rescaled so its PERIMETER
  equals the measured circumference - realism never changes the numbers.

  Garments are cloth shells whose perimeter = body perimeter + predicted ease per region,
  rendered either in the product colour ("garment") or coloured by fit status ("fitmap").
*/

const V = THREE.Vector3
export const STATUS_COLOR = { good: '#1f9d63', snug: '#d9a514', roomy: '#79a9e0', tight: '#e8742c', short: '#9a6fd0', loose: '#4a7fd0', long: '#9a6fd0', none: '#a7adb5' }

// ---------------------------------------------------------------------------- geometry helpers
function ring2D({ w, df, db, n = 2, lobes = [], C = null, cx = 0, cz = 0 }, seg) {
  const pts = []
  for (let j = 0; j < seg; j++) {
    const th = (j / seg) * Math.PI * 2
    const c = Math.cos(th), s = Math.sin(th)
    const x = w * Math.sign(c) * Math.abs(c) ** (2 / n)
    let z = (s >= 0 ? df : db) * Math.sign(s) * Math.abs(s) ** (2 / n)
    for (const L of lobes) {
      if (Math.sign(s) !== L.side) continue
      for (const x0 of [L.x, -L.x]) z += L.side * L.amp * Math.exp(-((x - x0) ** 2) / (2 * L.s * L.s)) * Math.abs(s) ** 0.6
    }
    pts.push([x, z])
  }
  if (C) {
    let P = 0
    for (let j = 0; j < seg; j++) { const a = pts[j], b = pts[(j + 1) % seg]; P += Math.hypot(a[0] - b[0], a[1] - b[1]) }
    const f = C / P
    for (const p of pts) { p[0] *= f; p[1] *= f }
  }
  return pts.map(([x, z]) => [x + cx, z + cz])
}

const perimeter = (pts) => pts.reduce((acc, p, i) => acc + p.distanceTo(pts[(i + 1) % pts.length]), 0)
const centroid = (pts) => pts.reduce((a, p) => a.add(p), new V()).multiplyScalar(1 / pts.length)

function place(pts2, center, u = new V(1, 0, 0), v = new V(0, 0, 1)) {
  return pts2.map(([x, z]) => new V().copy(center).addScaledVector(u, x).addScaledVector(v, z))
}

function catmull(a, b, c, d, t) {
  const t2 = t * t, t3 = t2 * t
  return new V(
    0.5 * (2 * b.x + (-a.x + c.x) * t + (2 * a.x - 5 * b.x + 4 * c.x - d.x) * t2 + (-a.x + 3 * b.x - 3 * c.x + d.x) * t3),
    0.5 * (2 * b.y + (-a.y + c.y) * t + (2 * a.y - 5 * b.y + 4 * c.y - d.y) * t2 + (-a.y + 3 * b.y - 3 * c.y + d.y) * t3),
    0.5 * (2 * b.z + (-a.z + c.z) * t + (2 * a.z - 5 * b.z + 4 * c.z - d.z) * t2 + (-a.z + 3 * b.z - 3 * c.z + d.z) * t3),
  )
}

// Smoothly loft through rings (arrays of Vector3 with equal length); optional per-ring colours.
export function loft(rings, { sub = 4, capStart = false, capEnd = false, colors = null } = {}) {
  const seg = rings[0].length
  const all = [], cols = []
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[Math.max(i - 1, 0)], r1 = rings[i], r2 = rings[i + 1], r3 = rings[Math.min(i + 2, rings.length - 1)]
    for (let s = 0; s < sub; s++) {
      const t = s / sub
      all.push(r1.map((_, j) => catmull(r0[j], r1[j], r2[j], r3[j], t)))
      if (colors) cols.push(new THREE.Color(colors[i]).lerp(new THREE.Color(colors[i + 1]), t))
    }
  }
  all.push(rings[rings.length - 1])
  if (colors) cols.push(new THREE.Color(colors[colors.length - 1]))
  const pos = [], col = [], idx = [], uv = []
  all.forEach((r, i) => r.forEach((p, j) => {
    pos.push(p.x, p.y, p.z)
    uv.push(j / seg, i / Math.max(all.length - 1, 1))
    if (colors) col.push(cols[i].r, cols[i].g, cols[i].b)
  }))
  for (let i = 0; i < all.length - 1; i++)
    for (let j = 0; j < seg; j++) {
      const a = i * seg + j, b = i * seg + ((j + 1) % seg), c = (i + 1) * seg + j, d = (i + 1) * seg + ((j + 1) % seg)
      idx.push(a, c, b, b, c, d)
    }
  const cap = (ri, flip) => {
    const ctr = centroid(all[ri].map((p) => p.clone()))
    const k = pos.length / 3
    pos.push(ctr.x, ctr.y, ctr.z)
    uv.push(0.5, ri / Math.max(all.length - 1, 1))
    if (colors) col.push(cols[ri].r, cols[ri].g, cols[ri].b)
    for (let j = 0; j < seg; j++) {
      const a = ri * seg + j, b = ri * seg + ((j + 1) % seg)
      flip ? idx.push(k, a, b) : idx.push(k, b, a)
    }
  }
  if (capStart) cap(0, false)
  if (capEnd) cap(all.length - 1, true)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  if (colors) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

// frame for a limb ring: u = sideways (frontal plane), v = forward
function frame(dir) {
  const d = dir.clone().normalize()
  const u = new V().crossVectors(d, new V(0, 0, 1))
  if (u.lengthSq() < 1e-6) u.set(1, 0, 0)
  u.normalize()
  const v = new V().crossVectors(u, d).normalize()
  if (v.z < 0) v.negate()
  return { u, v }
}

const lerp = (a, b, t) => a + (b - a) * t

// ---------------------------------------------------------------------------- body
export function buildBody(m, H, female) {
  const g = (k, d) => m[k] ?? d
  const chest = g('chest', female ? 92 : 100), waist = g('waist', female ? 80 : 88), hip = g('hip', female ? 100 : 98)
  const S = g('shoulder', female ? 36 : 41), sleeve = g('sleeve', female ? 54 : 59), neck = g('neck', female ? 34 : 40)
  const thigh = g('thigh', female ? 58 : 56), inseam = g('inseam', H * 0.48)
  const sc = H / 172
  const SEG = 72
  const yc = Math.min(inseam, H * 0.5)
  const yHip = yc + 0.055 * H
  const yWaist = Math.max(0.6 * H, yHip + 0.06 * H)
  const yChest = 0.715 * H
  const glute = (amp) => ({ x: 0.4, amp, s: 0.33, side: -1 })

  // Torso key cross-sections: [y, spec]
  const spec = (C, k, front, n, lobes = []) => {
    const w = C / (Math.PI * (1 + k))
    const D = 2 * k * w
    return { w, df: D * front, db: D * (1 - front), n, C, lobes: lobes.map((L) => ({ ...L, x: L.x * w, s: L.s * w })) }
  }
  const T = [
    [yc - 2.2, spec(hip * 0.36, 0.95, 0.5, 2.0)],
    [yc + 1.5, spec(hip * 0.84, 0.76, 0.44, 2.2, [glute(female ? 2.6 : 1.8)])],
    [yHip, spec(hip, 0.73, 0.42, 2.35, [glute(female ? 3.4 : 2.4)])],
    [lerp(yHip, yWaist, 0.55), spec(waist + (hip - waist) * 0.45, 0.7, 0.48, 2.3)],
    [yWaist, spec(waist, female ? 0.72 : 0.77, 0.5, 2.2)],
    [lerp(yWaist, yChest, 0.5), spec(female ? Math.min(chest * 0.86, waist + (chest - waist) * 0.7) : (waist + chest) / 2 + 1.5, 0.7, 0.5, 2.3)],
    [yChest, spec(chest, female ? 0.72 : 0.66, female ? 0.58 : 0.55, 2.35,
      female ? [{ x: 0.43, amp: Math.max(2.5, Math.min(7, (chest - waist) * 0.28)), s: 0.27, side: 1 }] : [{ x: 0.42, amp: 1.4, s: 0.34, side: 1 }])],
    [0.75 * H, spec(chest * 0.97, 0.6, 0.5, 2.6)],
    [0.785 * H, { w: S * 0.5, df: S * 0.2, db: S * 0.23, n: 2.7 }],
    [0.808 * H, { w: S * 0.42, df: S * 0.15, db: S * 0.19, n: 2.5 }],
    [0.825 * H, { w: neck / 4.2, df: neck / 7.2, db: neck / 6.0, n: 2.2 }],
    [0.842 * H, { ...spec(neck * 1.02, 0.95, 0.47, 2), cz: 0.3 }],
    [0.866 * H, { ...spec(neck * 0.93, 0.98, 0.45, 2), cz: 0.9 }],
  ]
  const torsoRings = T.map(([y, s]) => place(ring2D(s, SEG), new V(0, y, 0)))

  // head: chin -> crown
  const hs = sc * (female ? 0.95 : 1)
  const HD = [
    [0.874, 3.8, 6.6, 3.0, 1.6], [0.89, 5.9, 8.4, 5.2, 1.0], [0.908, 6.9, 9.1, 8.0, 0.6], [0.93, 7.5, 9.3, 9.6, 0.3],
    [0.952, 7.5, 8.6, 10.0, 0.0], [0.972, 6.6, 7.0, 9.0, -0.2], [0.988, 4.4, 4.6, 6.2, -0.3], [0.998, 1.4, 1.4, 2.0, -0.3],
  ].map(([f, w, df, db, cz]) => place(ring2D({ w: w * hs, df: df * hs, db: db * hs, n: 2.15, cz: cz * hs }, SEG), new V(0, f * H, 0)))
  const headRings = [torsoRings[torsoRings.length - 1], ...HD]

  // arms (A-pose, slight elbow bend)
  const shoulderY = 0.8 * H
  const L = sleeve * 0.98
  const arms = [-1, 1].map((side) => {
    const sh = new V(side * S * 0.49, shoulderY, -0.6)
    // men: arms hang straighter with a little lat flare; women: softer A-pose
    const a1 = female ? 0.2 : 0.17, a2 = female ? 0.15 : 0.07
    const d1 = new V(side * Math.sin(a1), -Math.cos(a1), 0).normalize()
    const elbow = sh.clone().addScaledVector(d1, L * 0.55)
    const d2 = new V(side * Math.sin(a2), -Math.cos(a2), female ? 0.18 : 0.08).normalize()
    const wrist = elbow.clone().addScaledVector(d2, L * 0.45)
    const cf = female ? 0.9 : 1
    const prof = [[0, 0.33], [0.1, 0.325], [0.32, 0.31], [0.52, 0.255], [0.62, 0.275], [0.82, 0.215], [1, null]]
    const centers = [], rings = []
    prof.forEach(([t, k]) => {
      const p = t <= 0.55 ? sh.clone().lerp(elbow, t / 0.55) : elbow.clone().lerp(wrist, (t - 0.55) / 0.45)
      const dir = t <= 0.55 ? d1 : d2
      const C = k ? k * chest * cf : (female ? 15.2 : 17)
      const { u, v } = frame(dir)
      centers.push({ p, dir, C, u, v })
      rings.push(place(ring2D({ w: 1, df: 0.92, db: 0.92, n: 2, C }, SEG), p, u, v))
    })
    // hand: palm faces the thigh -> wide axis is "forward" (v)
    const { u, v } = frame(d2)
    const hand = [[0, 2.3, 3.1], [3, 1.6, 4.3], [8, 1.5, 4.5], [11.5, 1.3, 4.0], [15.5, 1.05, 3.1], [18.5, 0.7, 1.4]].map(([t, th, wd]) =>
      place(ring2D({ w: th * sc, df: wd * sc, db: wd * sc, n: 2.3 }, SEG), wrist.clone().addScaledVector(d2, t * sc), u, v))
    const thumbBase = wrist.clone().addScaledVector(d2, 2.5 * sc).addScaledVector(v, 3.2 * sc).addScaledVector(u, -side * 0.3)
    const thumbDir = d2.clone().addScaledVector(v, 0.6).normalize()
    const tf = frame(thumbDir)
    const thumb = [0, 3, 6, 7.5].map((t, i) => place(ring2D({ w: [1.2, 1.0, 0.85, 0.3][i] * sc, df: [1.3, 1.05, 0.9, 0.3][i] * sc, db: [1.3, 1.05, 0.9, 0.3][i] * sc }, 24), thumbBase.clone().addScaledVector(thumbDir, t * sc), tf.u, tf.v))
    const deltoid = { p: sh.clone().add(new V(-side * 0.6, -1.8, 0)), r: (0.335 * chest * cf) / (2 * Math.PI) }
    return { rings, hand, thumb, centers, deltoid, sh, d1, d2, elbow, wrist, L }
  })

  // legs
  const hipRingHalfW = Math.max(...torsoRings[2].map((p) => Math.abs(p.x)))
  const legs = [-1, 1].map((side) => {
    const xh = side * hipRingHalfW * 0.45
    const prof = [
      [yc + 6, 1.0, 0], [yc - 1, 0.98, 0.2], [yc - 0.07 * H, 0.9, 0.4], [0.33 * H, 0.7, 0.6], [0.285 * H, 0.61, 0.8],
      [0.235 * H, 0.6, -1.0], [0.17 * H, 0.5, -0.6], [0.1 * H, 0.4, -0.2], [0.062 * H, 0.365, 0], [0.045 * H, 0.38, 0],
    ]
    // men stand with feet about hip-width apart; women with knees and feet closer together
    const kn = female ? 0.84 : 1.08, an = female ? 0.8 : 1.2
    const xAt = (y) => (y > 0.285 * H ? lerp(xh * kn, xh, (y - 0.285 * H) / (yc + 6 - 0.285 * H)) : lerp(xh * an, xh * kn, (y - 0.045 * H) / (0.24 * H)))
    const centers = prof.map(([y, k, z]) => ({ p: new V(xAt(y), y, z * sc), C: k * thigh }))
    const rings = centers.map(({ p, C }, i) => place(ring2D({ w: 1, df: i >= 5 && i <= 6 ? 1.08 : 0.95, db: i >= 5 && i <= 6 ? 1.12 : 0.95, n: 2, C }, SEG), p))
    // shoe-like mannequin foot along +z
    const ax = centers[centers.length - 1].p.x
    const foot = [[-5.5, 2.4, 3.2, 4.4], [-3, 3.8, 4.2, 4.9], [2, 4.3, 3.7, 4.0], [8, 4.7, 2.7, 3.0], [14, 4.4, 2.0, 2.2], [18.5, 3.3, 1.5, 1.6], [21.5, 1.4, 0.9, 1.1]].map(([z, w, h, cy]) =>
      place(ring2D({ w: w * sc, df: h * sc, db: Math.min(h, cy) * sc, n: 2.4 }, SEG), new V(ax + side * 0.6, cy * sc, z * sc), new V(1, 0, 0), new V(0, 1, 0)))
    return { rings, centers, foot }
  })

  return { female, torsoRings, headRings, arms, legs, T, yc, yHip, yWaist, yChest, H, sc, SEG, chest, waist, hip, S, thigh, neck, sleeve }
}

/* Body geometries only (no face details) - used by the showroom's display mannequin. */
export function bodyGeometries(B) {
  const geos = [loft(B.torsoRings, { sub: 5, capStart: true }), loft(B.headRings, { sub: 4, capEnd: true })]
  B.arms.forEach((a) => {
    geos.push(loft(a.rings, { sub: 4 }), loft(a.hand, { sub: 3, capEnd: true }), loft(a.thumb, { sub: 3, capEnd: true }))
    const d = new THREE.SphereGeometry(1, 32, 24); d.scale(a.deltoid.r, a.deltoid.r, a.deltoid.r); d.translate(a.deltoid.p.x, a.deltoid.p.y, a.deltoid.p.z); geos.push(d)
    const er = (0.255 * B.chest * (B.female ? 0.9 : 1)) / (2 * Math.PI) * 0.9
    const e = new THREE.SphereGeometry(1, 24, 16); e.scale(er, er, er); e.translate(a.elbow.x, a.elbow.y, a.elbow.z); geos.push(e)
  })
  B.legs.forEach((l) => geos.push(loft(l.rings, { sub: 4 }), loft(l.foot, { sub: 3, capStart: true, capEnd: true })))
  return geos
}

// ---------------------------------------------------------------------------- garment
const NEUTRAL = '#dde1e7'
const MIN_GAP = 0.45            // cm: a garment never sits closer than this to the body
export const LABEL = { chest: 'Chest', waist: 'Waist', hip: 'Hip', shoulder: 'Shoulder', sleeve: 'Sleeve', thigh: 'Thigh', inseam: 'Length' }
export const WORD = { good: 'good fit', snug: 'close to tight', roomy: 'close to loose', tight: 'tight', loose: 'loose', short: 'short', long: 'long' }

// kept for measurement lines on the bare body
function scaleRing(pts, addC) {
  const c = centroid(pts.map((p) => p.clone()))
  const P = perimeter(pts)
  const f = Math.max(0.7, (P + addC) / P)
  return pts.map((p) => c.clone().add(p.clone().sub(c).multiplyScalar(f)))
}

/* Offset a body cross-section outward by the predicted ease (circumference cm).
   Positive ease -> radial offset ease/2pi plus drape folds; negative ease (too small)
   -> the garment hugs the skin at MIN_GAP (it can never disappear into the body). */
function offsetRing(pts, ease, { minGap = MIN_GAP, folds = true, phase = 0 } = {}) {
  const c = centroid(pts.map((p) => p.clone()))
  const d = Math.max(minGap, ease / (2 * Math.PI))
  const foldAmp = folds ? Math.min(1.6, Math.max(0, (d - 1.2) * 0.32)) : 0
  return pts.map((p) => {
    const dx = p.x - c.x, dz = p.z - c.z
    const r = Math.hypot(dx, dz) || 1
    const th = Math.atan2(dz, dx)
    const fold = foldAmp * (0.6 * Math.sin(7 * th + phase) + 0.4 * Math.sin(12 * th + phase * 1.7))
    const extra = Math.max(minGap, d + fold)
    return new V(c.x + (dx / r) * (r + extra), p.y, c.z + (dz / r) * (r + extra))
  })
}

function torsoAt(B, y) {
  const T = B.T, R = B.torsoRings
  if (y <= T[0][0]) return R[0].map((p) => new V(p.x, y, p.z))
  for (let i = 0; i < T.length - 1; i++) {
    if (y >= T[i][0] && y <= T[i + 1][0]) {
      const t = (y - T[i][0]) / (T[i + 1][0] - T[i][0])
      return R[i].map((p, j) => p.clone().lerp(R[i + 1][j], t))
    }
  }
  return R[R.length - 1]
}

function interp(points, y) {           // piecewise-linear over [[y, value], ...] sorted by y
  if (y <= points[0][0]) return points[0][1]
  for (let i = 0; i < points.length - 1; i++)
    if (y <= points[i + 1][0]) return lerp(points[i][1], points[i + 1][1], (y - points[i][0]) / (points[i + 1][0] - points[i][0]))
  return points[points.length - 1][1]
}

function armAt(a, t) {
  return t <= 0.55 ? a.sh.clone().lerp(a.elbow, t / 0.55) : a.elbow.clone().lerp(a.wrist, Math.min(1, (t - 0.55) / 0.45)).addScaledVector(a.d2, Math.max(0, t - 1) * a.L)
}
const ARM_K = [[0, 0.33], [0.1, 0.325], [0.32, 0.31], [0.52, 0.255], [0.62, 0.275], [0.82, 0.215], [1, 0.2], [1.2, 0.2]]

/* Returns { meshes, zones: [{region, status, ease, anchor:V, ring?:V[] , marker?:V}] } */
// ---------------------------------------------------------------- photo projection (front of garment)
// Maps the real catalogue photo onto the front of a garment mesh. Registration is silhouette to
// silhouette: each height on the 3D garment maps to a row of the photo (via collar / shoulder / hip /
// hem anchors), and left-right garment edges map to the photo garment's edges on that row. So prints
// land where they are on the real garment whatever the size or body. Stored as a vec3 attribute
// (u, v, front weight); the material blends the photo in (see applyPrint in showroom/fabric.js).
// Generic: per-height extents of a mesh (x range, z range) and a per-vertex (u, v, front weight).
function photoAttr(mesh, uvAt) {
  const pos = mesh.geometry.getAttribute('position'), n = pos.count
  const key = (y) => Math.round(y * 2)
  const ext = new Map()
  for (let i = 0; i < n; i++) {
    const k = key(pos.getY(i)), x = pos.getX(i), z = pos.getZ(i)
    const e = ext.get(k) || { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
    e.x0 = Math.min(e.x0, x); e.x1 = Math.max(e.x1, x); e.z0 = Math.min(e.z0, z); e.z1 = Math.max(e.z1, z); ext.set(k, e)
  }
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), e = ext.get(key(y))
    const [u, v] = uvAt(x, y, e)
    const zc = (e.z0 + e.z1) / 2, zt = (z - zc) / Math.max(1e-3, (e.z1 - e.z0) / 2)
    const t = Math.min(1, Math.max(0, (zt - 0.05) / 0.5))
    out[i * 3] = u; out[i * 3 + 1] = Math.min(1, Math.max(0, v)); out[i * 3 + 2] = t * t * (3 - 2 * t)
  }
  mesh.geometry.setAttribute('photoUvw', new THREE.BufferAttribute(out, 3))
}

const rowAt = (rows, f) => {
  const R = rows.length, g = Math.min(1, Math.max(0, f)) * (R - 1), i0 = Math.min(R - 2, Math.floor(g)), a = g - i0
  return rows[i0].map((q, j) => lerp(q, rows[i0 + 1][j], a))
}

function frontProject(mesh, B, F) {
  const pos = mesh.geometry.getAttribute('position'), n = pos.count, H = B.H
  let top = -Infinity, hem = Infinity
  for (let i = 0; i < n; i++) { const y = pos.getY(i); if (y > top) top = y; if (y < hem) hem = y }
  const pts = [[top, 0]]
  if (F.v_shoulder != null) pts.push([0.81 * H, F.v_shoulder])
  if (F.v_hip != null && 0.525 * H > hem + 2) pts.push([0.525 * H, F.v_hip])
  pts.push([hem, 1])
  const P = [pts[0]]
  pts.slice(1).forEach((q) => { const l = P[P.length - 1]; if (q[0] < l[0] - 1 && q[1] > l[1] + 0.01) P.push(q) })
  if (P[P.length - 1][0] !== hem) P.push([hem, 1])
  const vAt = (y) => {
    for (let i = 0; i < P.length - 1; i++) if (y <= P[i][0] && y >= P[i + 1][0]) return lerp(P[i][1], P[i + 1][1], (P[i][0] - y) / Math.max(1e-6, P[i][0] - P[i + 1][0]))
    return y > P[0][0] ? 0 : 1
  }
  photoAttr(mesh, (x, y, e) => {
    const v = Math.min(1, Math.max(0, vAt(y)))
    const [xl, xr] = rowAt(F.rows, v)
    const hw = Math.max(1e-3, Math.abs(e.x0), Math.abs(e.x1))
    return [xl + ((Math.max(-1, Math.min(1, x / hw)) + 1) / 2) * (xr - xl), v]
  })
}

// Jeans / trousers: the seat block maps waist -> crotch onto the photo's pelvis rows; each 3D leg
// maps onto the matching photo leg (traced centre line + half-width), crotch -> hem. Works for
// walking / slightly turned poses because each leg follows its own line in the photo.
function bottomProject(pelvisMeshes, legMeshes, B, F, topY, hemY) {
  const vc = F.v_crotch
  // the seat is usually covered in catalogue photos (hands in pockets, shirt tails, belts), so only
  // well-covered seat blocks are projected; otherwise the seat keeps the fabric tile / colour
  if (F.pelvis_ok) pelvisMeshes.forEach((m) => photoAttr(m, (x, y, e) => {
    const f = (topY - y) / Math.max(1e-3, topY - B.yc)
    const [xl, xr] = rowAt(F.pelvis, f)
    const hw = Math.max(1e-3, Math.abs(e.x0), Math.abs(e.x1))
    return [xl + ((Math.max(-1, Math.min(1, x / hw)) + 1) / 2) * (xr - xl), Math.min(1, f) * vc]
  }))
  const legs = [...F.legs].sort((a, b) => a.reduce((s, q) => s + q[0], 0) - b.reduce((s, q) => s + q[0], 0))
  // seat not usable: fill it from the photographed upper thigh on the same side (below hands and
  // shirt tails), so its colour and fabric texture match the legs instead of a flat colour
  if (!F.pelvis_ok) pelvisMeshes.forEach((m) => photoAttr(m, (x, y, e) => {
    const L = legs[x < 0 ? 0 : 1] || legs[0]
    const f = Math.min(1, Math.max(0, (topY - y) / Math.max(1e-3, topY - B.yc)))
    const [cu, cv, hw] = rowAt(L, 0.16 + 0.12 * f)
    const hwx = Math.max(1e-3, Math.abs(e.x0), Math.abs(e.x1))
    const s = Math.max(-1, Math.min(1, (Math.abs(x) / hwx) * 2 - 1))     // 0..1 across each half of the seat
    return [cu + s * 0.6 * hw * (x < 0 ? -1 : 1), cv]
  }))
  legMeshes.forEach((m, li) => {
    const L = legs[li]
    if (!L) return
    photoAttr(m, (x, y, e) => {
      const sN = (B.yc - y) / Math.max(1e-3, B.yc - hemY)
      const [cu, cv, hw] = rowAt(L, sN)
      const c = (e.x0 + e.x1) / 2, h = Math.max(1e-3, (e.x1 - e.x0) / 2)
      return [cu + Math.max(-1, Math.min(1, (x - c) / h)) * hw, cv]
    })
  })
}

// AW-26 garment length (cm) for a size label, or the middle size when none is given
export function garmentLength(product, size) {
  const sz = product?.sizes || []
  const hit = sz.find((s) => s.label === size) || sz[Math.floor(sz.length / 2)]
  return hit?.measurements?.length ?? null
}

export function buildGarment(B, garment, mode, { base = false, minGap: gapOverride = null, seatExtra = 0 } = {}) {
  const st = garment.regions || {}
  const has = (r) => !!st[r]
  const E = (r, d) => (st[r]?.ease ?? d)
  const cat = garment.category || ''
  const fitmap = mode === 'fitmap' && !base
  const H = B.H
  const meshes = [], zones = []
  const zoneCol = (r) => (has(r) ? STATUS_COLOR[st[r].status] || NEUTRAL : NEUTRAL)
  const mat = new THREE.MeshPhysicalMaterial({
    color: fitmap ? 0xffffff : new THREE.Color(garment.colour || '#8a9bb0'), vertexColors: fitmap,
    roughness: base ? 0.9 : 0.8, sheen: base ? 0.3 : 1, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffffff'),
    side: THREE.DoubleSide,
  })
  const minGap = gapOverride ?? (base ? 0.28 : MIN_GAP)
  const mesh = (rings, colors, opts = {}) => meshes.push(new THREE.Mesh(loft(rings, { sub: 2, colors: fitmap ? colors : null, ...opts }), mat))
  const rightmost = (ring) => ring.reduce((a, p) => (p.x > a.x ? p : a), ring[0])

  if (garment.group !== 'bottom') {
    // ---------------------------------------------------------------- tops / kurtas / dresses
    const isDress = cat.includes('dress'), isKurta = cat.includes('kurta'), isBaseTee = cat === 'base_tshirt'
    const eC = E('chest', 10), eW = E('waist', has('chest') ? eC : 10), eH = E('hip', has('waist') ? eW : eW + 2), eS = E('shoulder', 3)
    const easeY = [[B.yHip, eH], [B.yWaist, eW], [B.yChest, eC], [0.75 * H, eC * 0.85], [0.8 * H, Math.max(1.2, eS * 1.2)], [0.83 * H, 1.5]]
    // dresses / kurtas: hem from the real AW-26 garment length (high point of shoulder to hem), else a default
    const fromLength = (isDress || isKurta) && garment.length > 0 ? Math.max(0.06 * H, Math.min(B.yc - 2, 0.818 * H - garment.length)) : null
    const hemY = garment.hemY ?? fromLength ?? (isBaseTee ? 0.6 * H : isDress ? 0.36 * H : isKurta ? 0.43 * H : B.yc + 0.02 * H)
    const delt = B.arms[1].deltoid
    const shoulderHalf = delt.p.x + delt.r + minGap + Math.max(0, eS) * 0.35
    const band = { hip: [B.yHip, 6], waist: [B.yWaist, 5], chest: [B.yChest, 6.5], shoulder: [0.795 * H, 3.2] }
    const colorAt = (y) => {
      for (const r of ['shoulder', 'chest', 'waist', 'hip']) if (has(r) && Math.abs(y - band[r][0]) <= band[r][1]) return zoneCol(r)
      return NEUTRAL
    }
    const rings = [], colors = []
    if (hemY < B.yc) {                       // flare below the crotch for kurtas / dresses
      const hipRing = offsetRing(torsoAt(B, B.yHip), eH, { minGap })
      const flare = isDress ? (garment.fit_type === 'slim' ? 1.08 : 1.3) : 1.18
      const c = centroid(hipRing.map((p) => p.clone()))
      const NR = 26                            // fixed ring count so size changes can morph smoothly
      const long = Math.max(0, (B.yc - hemY) / (0.4 * H))   // longer skirts flare a little more at the hem
      for (let k = 0; k < NR; k++) {
        const t = k / NR, y = lerp(hemY, B.yHip, t)
        const f = lerp(flare + 0.12 * long, 1.04, Math.pow(t, 0.8))
        rings.push(hipRing.map((p) => { const d = p.clone().sub(c).multiplyScalar(f); const th = Math.atan2(d.z, d.x); d.multiplyScalar(1 + 0.025 * (1 - t) * Math.sin(9 * th)); return new V(c.x + d.x, y, c.z + d.z) }))
        colors.push(NEUTRAL)
      }
    }
    for (let y = hemY < B.yc ? B.yHip : Math.max(hemY, B.yc + 1); y <= 0.826 * H + 0.01; y += 2.2) {
      let ring = offsetRing(torsoAt(B, y), interp(easeY, y), { minGap: !base && y < 0.63 * H ? minGap + 0.55 : minGap, folds: y < B.yChest, phase: y * 0.15 })
      if (y >= 0.745 * H) {
        const target = shoulderHalf * (y <= 0.792 * H ? lerp(0.9, 1, (y - 0.745 * H) / (0.047 * H)) : lerp(1, 0.78, (y - 0.792 * H) / (0.034 * H)))
        const cur = Math.max(...ring.map((q) => Math.abs(q.x)))
        if (cur < target) ring = ring.map((q) => new V(q.x * (target / cur), q.y, q.z))
      }
      rings.push(ring); colors.push(colorAt(y))
    }
    mesh(rings, colors)
    const front = !base && garment.vision?.front
    if (front?.kind !== 'bottom' && front?.rows?.length > 1) frontProject(meshes[meshes.length - 1], B, front)
    if (!base && ((cat.includes('shirt') && !cat.includes('tshirt')) || isKurta)) {       // collar
      mesh([offsetRing(torsoAt(B, 0.84 * H), 2.2, { folds: false }), offsetRing(torsoAt(B, 0.857 * H), 1.4, { folds: false })], [NEUTRAL, NEUTRAL], { sub: 1 })
    }
    // sleeves: circumferential room follows chest ease; length follows sleeve ease
    // sleeve length: read from the product photo when available (short / elbow / 3/4 / full / none)
    const sT = base ? null : garment.vision?.sleeve_t ?? null
    const fullLen = Math.min(1.12, Math.max(0.8, (B.arms[0].L + E('sleeve', 2) - 1.5) / B.arms[0].L))
    const long = sT != null ? sT >= 0.6 : (cat.includes('shirt') && !cat.includes('tshirt')) || isKurta
    const sleeveRoom = long ? Math.max(2 * Math.PI * minGap, eC * 0.45 + 2) : Math.max(5, eC * 0.5 + 3)
    const lenT = sT != null ? (sT >= 0.95 ? fullLen : Math.max(0.12, sT + (sT < 0.55 ? 0.07 : 0.03))) : long ? fullLen : isDress ? 0.12 : 0.36
    const sleeveless = sT != null && sT < 0.06
    if (!sleeveless) B.arms.forEach((a, ai) => {
      const nS = Math.max(3, Math.ceil((lenT - 0.04) / 0.12) + 1)
      const ts = sT != null
        ? Array.from({ length: nS }, (_, i) => lerp(0.04, lenT, i / (nS - 1)))
        : long ? [0.04, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85, lenT - 0.04, lenT] : [0.04, lenT * 0.5, lenT]
      const srings = [], scol = []
      ts.forEach((t, i) => {
        const p = armAt(a, t)
        const dir = t <= 0.55 ? a.d1 : a.d2
        const { u, v } = frame(dir)
        const C = interp(ARM_K, t) * B.chest * (B.female ? 0.9 : 1) + sleeveRoom + (t < 0.1 ? 3 : 0)
        const r2 = ring2D({ w: 1, df: 0.95, db: 0.95, n: 2, C }, B.SEG)
        srings.push(place(r2, p, u, v))
        scol.push(t < 0.13 && has('shoulder') ? zoneCol('shoulder') : t > lenT - 0.1 && has('sleeve') ? zoneCol('sleeve') : NEUTRAL)
      })
      mesh(srings, scol)
      if (!base && ai === 1 && has('sleeve')) zones.push({ region: 'sleeve', ...st.sleeve, ring: srings[srings.length - 1], anchor: rightmost(srings[srings.length - 1]) })
    })
    if (!base) {
      ;['chest', 'waist', 'hip'].forEach((r) => {
        if (!has(r)) return
        const y = band[r][0]
        if (y < Math.max(hemY, B.yc + 1)) return
        const ring = offsetRing(torsoAt(B, y), interp(easeY, y), { minGap: minGap + 0.25, folds: false })
        zones.push({ region: r, ...st[r], ring, anchor: rightmost(ring) })
      })
      if (has('shoulder')) zones.push({ region: 'shoulder', ...st.shoulder, marker: new V(shoulderHalf - 1, 0.797 * H, 0), anchor: new V(shoulderHalf, 0.81 * H, 0) })
    }
  } else {
    // ---------------------------------------------------------------- jeans / trousers
    const eW = E('waist', base ? 0.8 : 1.5), eH = E('hip', base ? 3 : 7), eT = E('thigh', base ? 3 : 8)
    const lowerEase = base ? 4 : { slim: 3, regular: 7, relaxed: 11, oversized: 22 }[garment.fit_type || 'regular']
    const topY = 0.588 * H
    const easeY = [[B.yc, eH * 0.8 + seatExtra], [B.yHip, eH + seatExtra * 0.6], [topY, eW]]
    const colorAt = (y) => (has('waist') && y > topY - 4.5 ? zoneCol('waist') : has('hip') && Math.abs(y - B.yHip) < 6 ? zoneCol('hip') : NEUTRAL)
    const rings = [], colors = []
    for (let y = B.yc + 1; y <= topY + 0.01; y += 2) { rings.push(offsetRing(torsoAt(B, y), interp(easeY, y), { minGap, folds: false })); colors.push(colorAt(y)) }
    const firstPelvis = meshes.length
    mesh(rings, colors)
    // crotch block: straight walls closed by a flat cap (a tapered underside reads as a dark wedge
    // between the thighs)
    mesh([B.yc + 1, B.yc - 0.5, B.yc - 2.2, B.yc - 3.4].map((y) => offsetRing(torsoAt(B, Math.max(y, B.yc - 2.2)).map((q) => new V(q.x, y, q.z)), eH * 0.8, { minGap: minGap + 0.3, folds: false })), [colors[0], colors[0], colors[0], colors[0]], { sub: 2, capEnd: true })
    if (!base) mesh([offsetRing(torsoAt(B, topY - 2.2), eW + 2, { folds: false }), offsetRing(torsoAt(B, topY + 1), eW + 2, { folds: false })], [colorAt(topY), colorAt(topY)], { sub: 1 })
    const inseamShort = Math.max(0, -E('inseam', 0) - 4)
    const hemY = 0.035 * H + inseamShort
    const pelvisMeshes = meshes.slice(firstPelvis), firstLeg = meshes.length
    B.legs.forEach((l, li) => {
      const lr = [], lc = []
      l.centers.forEach((c, i) => {
        if (c.p.y < hemY + 1 || i > 8) return
        const t = i / 8
        const e = lerp(eT, lowerEase, Math.min(1, t * 1.5))
        const C = c.C + Math.max(2 * Math.PI * minGap, e)
        lr.push(place(ring2D({ w: 1, df: 0.97, db: 0.97, n: 2, C }, B.SEG), c.p.clone().setZ(c.p.z * 0.4)))
        lc.push(i <= 2 && has('thigh') ? zoneCol('thigh') : i >= 7 && has('inseam') ? zoneCol('inseam') : NEUTRAL)
      })
      // keep the top of each leg inside the seat's outline, so legs emerge from under the seat
      // instead of sticking out as a ledge below the hip line (slim trousers: thigh ease > seat ease)
      lr.forEach((ring, ri) => {
        const y = ring[0].y
        if (y < B.yc - 0.07 * H + 1) return
        const seat = offsetRing(torsoAt(B, Math.max(y, B.yc + 1)), interp(easeY, Math.max(y, B.yc + 1)), { minGap, folds: false })
        const sx = Math.max(...seat.map((q) => Math.abs(q.x))) - 0.5
        const sz0 = Math.min(...seat.map((q) => q.z)) + 0.5, sz1 = Math.max(...seat.map((q) => q.z)) - 0.5
        const cx = ring.reduce((a, q) => a + q.x, 0) / ring.length, cz = ring.reduce((a, q) => a + q.z, 0) / ring.length
        const ox = Math.max(...ring.map((q) => Math.abs(q.x))), z0 = Math.min(...ring.map((q) => q.z)), z1 = Math.max(...ring.map((q) => q.z))
        // full clamp at/above the crotch, fading out by the upper thigh
        const w = y >= B.yc ? 1 : (y - (B.yc - 0.07 * H)) / (0.07 * H)
        const kx = ox > sx ? lerp(1, Math.max(0.5, (sx - Math.abs(cx)) / Math.max(1e-3, ox - Math.abs(cx))), w) : 1
        const kz = z1 > sz1 || z0 < sz0 ? lerp(1, Math.max(0.5, Math.min((sz1 - cz) / Math.max(1e-3, z1 - cz), (cz - sz0) / Math.max(1e-3, cz - z0))), w) : 1
        // inner side: never pulled away from the midline; near the crotch it reaches the midline so the
        // two legs meet like a real crotch seam (no dark gap under the seat)
        const sd = Math.sign(cx) || 1
        const inner = Math.abs(cx) - Math.min(...ring.map((q) => Math.abs(q.x)))
        const wi = y >= B.yc - 1 ? 1 : Math.max(0, (y - (B.yc - 0.05 * H)) / (0.05 * H - 1))
        // inner half flattened onto the midline (a = 0 on the leg's centre line, 1 at its inner edge), so
        // the thighs press together like real trouser legs instead of leaving a V-shaped valley
        lr[ri] = ring.map((q) => {
          const dx = q.x - cx, zq = cz + (q.z - cz) * kz
          if (dx * sd >= 0) return new V(cx + dx * kx, q.y, zq)
          const a = Math.min(1, Math.abs(dx) / Math.max(1e-3, inner))
          return new V(lerp(q.x, sd * 0.2, wi * Math.min(1, a * 1.6)), q.y, zq)
        })
      })
      const last = lr[lr.length - 1]
      lr.push(last.map((p) => new V(p.x, hemY, p.z))); lc.push(has('inseam') ? zoneCol('inseam') : lc[lc.length - 1])
      mesh(lr, lc)
      if (!base && li === 1) {
        if (has('thigh')) zones.push({ region: 'thigh', ...st.thigh, ring: lr[1], anchor: rightmost(lr[1]) })
        if (has('inseam')) zones.push({ region: 'inseam', ...st.inseam, ring: lr[lr.length - 1], anchor: rightmost(lr[lr.length - 1]) })
      }
    })
    const bf = !base && garment.vision?.front
    if (bf?.kind === 'bottom' && bf.legs?.length === 2) bottomProject(pelvisMeshes, meshes.slice(firstLeg, firstLeg + 2), B, bf, topY, hemY)
    if (!base) {
      if (has('waist')) { const ring = offsetRing(torsoAt(B, topY - 0.6), eW + 2.4, { folds: false }); zones.push({ region: 'waist', ...st.waist, ring, anchor: rightmost(ring) }) }
      if (has('hip')) { const ring = offsetRing(torsoAt(B, B.yHip), eH, { minGap: MIN_GAP + 0.25, folds: false }); zones.push({ region: 'hip', ...st.hip, ring, anchor: rightmost(ring) }) }
    }
  }
  return { meshes, zones }
}

// ---------------------------------------------------------------------------- component
export default function Avatar3D({ measurements = {}, height = 170, gender = 'male', garment = null, showRings = true, autoRotate = true, compact = false, mode = 'garment', showLabels = true, look = null, lookGarment = null, onLook = null, photoFront = true }) {
  const mount = useRef(null)
  const ctx = useRef({})
  const [assetState, setAssetState] = useState('loading')
  const [photoBtn, setPhotoBtn] = useState(false)          // photo-real look applied, camera moved away from the front

  useEffect(() => {
    const el = mount.current
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 0.82
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    el.appendChild(renderer.domElement)
    const labels = new CSS2DRenderer()
    Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    el.appendChild(labels.domElement)
    const scene = new THREE.Scene()
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environmentIntensity = 0.55
    const camera = new THREE.PerspectiveCamera(28, 1, 1, 3000)
    scene.add(new THREE.HemisphereLight(0xfff8f0, 0xa89880, 0.45))
    const key = new THREE.DirectionalLight(0xfff3e6, 2.1)
    key.position.set(140, 300, 220); key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    Object.assign(key.shadow.camera, { left: -90, right: 90, top: 220, bottom: -20, near: 50, far: 800 })
    key.shadow.radius = 6
    scene.add(key)
    const rim = new THREE.DirectionalLight(0xdfe8ff, 0.9); rim.position.set(-220, 160, -200); scene.add(rim)
    const floor = new THREE.Mesh(new THREE.CircleGeometry(120, 64), new THREE.ShadowMaterial({ opacity: 0.16 }))
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor)
    const disc = new THREE.Mesh(new THREE.CircleGeometry(48, 64), new THREE.MeshStandardMaterial({ color: 0xe2ecea, roughness: 0.9 }))
    disc.rotation.x = -Math.PI / 2; disc.position.y = -0.2; disc.receiveShadow = true; scene.add(disc)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enablePan = false; controls.enableDamping = true; controls.minDistance = 120; controls.maxDistance = 800
    const group = new THREE.Group(); scene.add(group)
    camera.layers.enable(2)                                   // layer 2: fit-map rings, drawn over the front photo too
    // front view: the try-on picture composited with the selected size (realLook.js), shown exactly where the
    // shot camera saw it (feathered at the sides). Backdrop -> 3D mannequin without the garment -> composite -> rings.
    const photoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    const bgScene = new THREE.Scene(), bgMat = backdropMaterial(), bgPlane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat); bgScene.add(bgPlane)
    const photoScene = new THREE.Scene(), photoPlane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); photoPlane.visible = false; photoScene.add(photoPlane)
    const depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false })
    const photo = { on: false, comp: null, url: null, hide: [] }
    const setComp = (comp) => {                               // swap in a new composite, free the previous one
      const old = photo.comp
      photo.comp = comp
      if (comp) { photoPlane.material = comp.material; photoPlane.visible = true; bgMat.uniforms.bg.value.set(...comp.bg) } else photoPlane.visible = false
      if (old && old !== comp) old.dispose()
    }
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight
      renderer.setSize(w, h); labels.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix()
      const sx = (h * SHOT_W / SHOT_H) / w                     // same vertical framing as the shot; wider or narrower canvas
      photoPlane.scale.set(sx, 1, 1); bgPlane.scale.set(sx, 1, 1)
    }
    const ro = new ResizeObserver(() => { resize(); wake() }); ro.observe(el); resize()
    controls.addEventListener('start', () => { if (photo.on) { photo.on = false; setPhotoBtn(true) } })
    let raf
    // draw only while something changes (drag, damping, rebuild, loading): an idle 3D view must not keep the GPU
    // busy - the photo-real try-on model shares it. Idle: 2 frames a second (catches late texture loads).
    let busyUntil = 0, last = 0
    const wake = (ms = 1200) => { busyUntil = Math.max(busyUntil, performance.now() + ms) }
    controls.addEventListener('change', () => wake())
    controls.addEventListener('start', () => wake(60000))
    controls.addEventListener('end', () => { busyUntil = performance.now() + 1500 })
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const now = performance.now()
      const moved = controls.update()
      if (!moved && now > busyUntil && now - last < 500) return
      last = now
      if (photo.on && photo.comp) {
        renderer.autoClear = false; renderer.clear()
        renderer.render(bgScene, photoCam)
        camera.layers.set(0); photo.hide.forEach((m) => { m.visible = false })
        renderer.render(scene, camera)                       // the mannequin where the selected size leaves the photo's garment
        photo.hide.forEach((m) => { m.visible = true })
        renderer.render(photoScene, photoCam)
        renderer.clearDepth()
        camera.layers.set(0); scene.overrideMaterial = depthOnly; renderer.render(scene, camera)   // depth only: rings hide behind the body
        scene.overrideMaterial = null; camera.layers.set(2); renderer.render(scene, camera)
        camera.layers.set(0); camera.layers.enable(2); renderer.autoClear = true
      } else renderer.render(scene, camera)
      labels.render(scene, camera)
    }
    loop()
    ctx.current = { renderer, scene, camera, controls, group, photo, setComp, wake }
    return () => { cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); setComp(null); pmrem.dispose(); renderer.dispose(); el.innerHTML = '' }
  }, [])

  useEffect(() => {
    const { group, camera, controls } = ctx.current
    if (!group) return
    group.children.slice().forEach((c) => { group.remove(c); c.geometry?.dispose?.() })
    const H = height || 170, female = gender === 'female'
    const photo = ctx.current.photo
    const keepPhoto = !!look && mode === 'garment' && photo.url === look.url    // same look, another size: keep the front view up until the new size is ready
    if (!keepPhoto) { photo.on = false; photo.url = null; ctx.current.setComp(null); setPhotoBtn(false) }   // never show an earlier garment's photo
    photo.hide = []
    ctx.current.wake?.(2500)
    const buildToken = (ctx.current.lookToken = (ctx.current.lookToken || 0) + 1)   // late results from before are dropped
    ctx.current.toFront = () => {                             // the catalogue camera: the front photo lines up exactly
      const sc = shotCamera(H)
      camera.fov = sc.fov; camera.position.copy(sc.position); camera.updateProjectionMatrix()
      controls.target.set(0, H * 0.5, 0); controls.update()
      ctx.current.photo.on = true; setPhotoBtn(false); ctx.current.wake?.(1500)
    }
    const skin = new THREE.MeshPhysicalMaterial({ color: 0xd9cdbd, roughness: 0.5, metalness: 0, clearcoat: 0.18, clearcoatRoughness: 0.5, sheen: 0.2, sheenColor: new THREE.Color('#fff4ea') })
    const add = (geo, mat = skin) => { const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); return mesh }
    const asset = bodyAsset(gender)
    if (!asset && assetState !== 'failed') {                 // realistic body still loading (one fetch per gender)
      loadBodyAsset(gender).then(() => setAssetState('ready')).catch(() => setAssetState('failed'))
      return
    }
    const baseG = garment && (garment.group !== 'bottom'
      ? { group: 'bottom', category: 'base', fit_type: 'regular', colour: '#454a52', regions: {} }
      : { group: 'top_knit', category: 'base_tshirt', fit_type: 'regular', colour: '#f0eee9', regions: {} })
    let built = null
    if (asset) {
      // realistic body (Anny / MakeHuman mesh, measurement-exact) and garments built on its surface
      const fit = fitBody(asset, measurements, H, female)
      const bodyMeshObj = add(bodyGeometry(fit))
      const baseMeshes = []
      if (showRings && !garment) {
        ;[[fit.yChest, '#d0392b'], [fit.yWaist, '#e08a1e'], [fit.yHip, '#1f9d63']].forEach(([y, c]) => {
          const ring = bodySliceRing(fit, y, 0.35)
          if (ring) group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring), new THREE.LineBasicMaterial({ color: c })))
        })
      }
      if (garment) {
        if (garment.group !== 'dress') buildBodyGarment(fit, baseG, 'garment', { base: true, statusColor: STATUS_COLOR }).meshes.forEach((m2) => { m2.castShadow = true; group.add(m2); baseMeshes.push(m2) })
        const under = garment.group !== 'bottom' && baseMeshes.length ? baseMeshes : null     // tops / kurtas stay outside the trousers
        built = buildBodyGarment(fit, garment, mode, { statusColor: STATUS_COLOR, under })
        const F = garment.vision?.front
        if (mode === 'garment' && !look && photoFront && F && ((F.kind === 'bottom' && F.legs?.length === 2) || (F.kind !== 'bottom' && F.rows?.length > 1))) projectPhoto(built.meshes[0], fit, F)
        if (mode === 'garment' && !look && garment.print) applyPrint(built.meshes, null, photoFront ? garment.print : { ...garment.print, front: null })   // real AW-26 fabric + photo front
        built.meshes.forEach((m2) => { m2.castShadow = true; group.add(m2) })
        if (mode === 'garment' && look) {                    // photo-real look (one per product) mapped onto this size's garment
          const token = buildToken
          const mainCh = garment.group === 'bottom' ? 1 : 0
          const source = buildBodyGarment(fit, lookGarment || garment, 'garment', { statusColor: STATUS_COLOR, under }).meshes   // the size in the photo
          source.forEach((m2) => m2.updateMatrixWorld())
          photo.hide = built.meshes
          const t0 = performance.now()
          projectLook({ renderer: ctx.current.renderer, fit, H, views: look.views?.length ? look.views : [{ url: look.url, seg: look.seg, yaw: 0 }], mainCh, body: bodyMeshObj, base: baseMeshes, main: built.meshes, source, alive: () => ctx.current.lookToken === token , composite: false })
            .then((res) => {
              source.forEach((m2) => m2.geometry.dispose())
              if (!res || ctx.current.lookToken !== token) { res?.comp?.dispose(); return }
              window.__fitiqWarpMs = Math.round(performance.now() - t0); window.__fitiqWarps = (window.__fitiqWarps || 0) + 1
              const first = photo.url !== look.url
              ctx.current.setComp(res.comp); photo.url = look.url
              if (first || photo.on) ctx.current.toFront(); else ctx.current.wake?.(800)
              onLook?.(true)
            }).catch((e) => { console.error(e); onLook?.(false) })
        }
      }
    } else {
      const B = buildBody(measurements, H, female)
      add(loft(B.torsoRings, { sub: 5, capStart: true }))
      add(loft(B.headRings, { sub: 4, capEnd: true }))
      B.arms.forEach((a) => {
        add(loft(a.rings, { sub: 4 })); add(loft(a.hand, { sub: 3, capEnd: true })); add(loft(a.thumb, { sub: 3, capEnd: true }))
        const d = add(new THREE.SphereGeometry(1, 32, 24)); d.scale.setScalar(a.deltoid.r); d.position.copy(a.deltoid.p)
      })
      B.legs.forEach((l) => { add(loft(l.rings, { sub: 4 })); add(loft(l.foot, { sub: 3, capStart: true, capEnd: true })) })
      if (showRings && !garment) {
        ;[[B.yChest, '#d0392b'], [B.yWaist, '#e08a1e'], [B.yHip, '#1f9d63']].forEach(([y, c]) => {
          group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(scaleRing(torsoAt(B, y), 0.9)), new THREE.LineBasicMaterial({ color: c })))
        })
      }
      if (garment) {
        if (garment.group !== 'dress') buildGarment(B, baseG, 'garment', { base: true }).meshes.forEach((m2) => { m2.castShadow = true; group.add(m2) })
        built = buildGarment(B, garment, mode)
        if (mode === 'garment' && garment.print) applyPrint(built.meshes, null, garment.print)
        built.meshes.forEach((m2) => { m2.castShadow = true; group.add(m2) })
      }
    }
    if (built) {
      const { zones } = built
      zones.forEach((z) => {
        const color = STATUS_COLOR[z.status] || STATUS_COLOR.none
        const glow = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.4 })
        if (z.ring) {
          const curve = new THREE.CatmullRomCurve3(z.ring.map((p2) => p2.clone()), true)
          const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 96, z.region === 'inseam' || z.region === 'sleeve' ? 0.45 : 0.38, 8, true), glow)
          tube.layers.set(2); group.add(tube)
        }
        if (z.marker) [-1, 1].forEach((sx) => {
          const dot = new THREE.Mesh(new THREE.SphereGeometry(1.5, 20, 14), glow)
          dot.position.set(sx * z.marker.x, z.marker.y, z.marker.z); dot.layers.set(2); group.add(dot)
        })
        if (showLabels) {
          const div = document.createElement('div')
          div.className = `zone-label zone-${z.status}`
          div.innerHTML = `<b>${LABEL[z.region] || z.region}</b> ${z.flare ? 'flared' : WORD[z.status] || z.status}<span>${roomText(z.ease, z.region, z.flare)}</span>`
          const obj = new CSS2DObject(div)
          obj.position.copy(z.anchor).add(new V(3, 0, 0))
          obj.center.set(0, 0.5)
          group.add(obj)
        }
      })
    }
    const target = new V(garment && showLabels ? H * 0.09 : 0, H * (garment?.group === 'bottom' ? 0.42 : 0.55), 0)
    if (!(keepPhoto && photo.on)) controls.target.copy(target)     // the front view stays exactly on the catalogue camera
    if (!ctx.current.placed) {
      camera.position.set(garment ? H * 0.45 : H * 0.85, H * 0.66, H * 2.2)
      ctx.current.placed = true
    }
    controls.autoRotate = autoRotate && !garment
    controls.autoRotateSpeed = 1.2
  }, [JSON.stringify(measurements), height, gender, JSON.stringify(garment), showRings, autoRotate, mode, showLabels, assetState, look?.url, look?.seg, JSON.stringify(lookGarment), photoFront])

  return (
    <div className="avatar-box" style={compact ? { aspectRatio: '3/3.4' } : undefined}>
      <div ref={mount} style={{ position: 'absolute', inset: 0 }} />
      <div className="hint">Drag to rotate · scroll to zoom</div>
      {photoBtn && <button className="avatar-front-btn" onClick={() => ctx.current.toFront?.()}>Front view</button>}
    </div>
  )
}
