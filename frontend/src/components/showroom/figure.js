import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { bodyGeometries } from '../Avatar3D.jsx'
import { mannequinMaterial } from './fabric.js'

/*
  Showroom figure: a human-like model (sculpted head, eyes, painted lips/brows, strand hair, skin)
  or an abstract display mannequin (porcelain / stone / onyx). Faces are generic, not any real person.
  The body comes from buildBody(), so every measurement stays exact.
*/
export const SKIN_TONES = ['#f2c9a5', '#e0ac82', '#c68a5e', '#a86b45', '#7a4a2e', '#55331f']
export const HAIR = { male: '#17110d', female: '#a8834c' }        // women: honey blonde
const V = THREE.Vector3
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const gauss = (dx, dy, sx, sy) => Math.exp(-((dx * dx) / (sx * sx) + (dy * dy) / (sy * sy)))

export function inset(geo, d) {
  geo.computeVertexNormals()
  const p = geo.attributes.position, n = geo.attributes.normal
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) - n.getX(i) * d, p.getY(i) - n.getY(i) * d, p.getZ(i) - n.getZ(i) * d)
  p.needsUpdate = true
  geo.computeVertexNormals()
}

const skinParams = (c) => ({
  roughness: 0.5, metalness: 0, clearcoat: 0.08, clearcoatRoughness: 0.55,
  sheen: 0.35, sheenRoughness: 0.5, sheenColor: c.clone().lerp(new THREE.Color('#ffd9c4'), 0.6),
  emissive: c.clone().multiplyScalar(0.045),      // a touch of warmth, like light scattering in skin
})
export function skinMaterial(tone) {
  const c = new THREE.Color(tone)
  return new THREE.MeshPhysicalMaterial({ color: c, ...skinParams(c) })
}

// -------------------------------------------------------------------- head
function headFrame(B) {
  const H = B.H, s = B.sc * (B.female ? 0.95 : 1)
  return { H, s, c: new V(0, 0.934 * H, -0.4 * s), rx: 7.7 * s, ry: 11.3 * s, rz: 9.9 * s }
}

// Sculpt a smooth head from a dense ellipsoid: jaw taper, sockets, brow, cheekbones, nose, lips, chin.
function sculptHead(B, tone, hairCol) {
  const { H, s, c, rx, ry, rz } = headFrame(B)
  const female = B.female
  const g = new THREE.SphereGeometry(1, 220, 170)            // dense enough for crisp lips and brows
  const pos = g.attributes.position
  const cols = new Float32Array(pos.count * 3)
  const skin = new THREE.Color(tone)
  const lip = skin.clone().lerp(new THREE.Color(female ? '#b02c48' : '#8e4a44'), female ? 0.78 : 0.5)
  const lipDark = lip.clone().multiplyScalar(0.55)
  const brow = new THREE.Color(hairCol), liner = new THREE.Color('#120c0a')
  const blush = skin.clone().lerp(new THREE.Color('#e46d6d'), female ? 0.32 : 0.15)
  const shade = skin.clone().multiplyScalar(0.72), light = skin.clone().lerp(new THREE.Color('#ffffff'), 0.14)
  const tmp = new THREE.Color()
  for (let i = 0; i < pos.count; i++) {
    let X = pos.getX(i) * rx, Y = pos.getY(i) * ry, Z = pos.getZ(i) * rz
    const yw = c.y + Y
    // jaw: gentle taper to a rounded chin (squarer for men), tuck behind the jaw into the neck
    const jaw = sstep(0.912 * H, 0.872 * H, yw)
    X *= 1 - (female ? 0.2 : 0.13) * jaw
    if (Z < 0) Z *= (1 - 0.4 * sstep(0.905 * H, 0.87 * H, yw)) * (yw > 0.92 * H ? 1.04 : 1)
    X *= 0.97
    // a real face is fairly upright in front: flatten the lower face/chin so it doesn't tilt into shadow
    let faceW = 0
    if (Z > 0) {
      const fy = sstep(0.862 * H, 0.886 * H, yw) * sstep(0.975 * H, 0.95 * H, yw)
      const fx = Math.exp(-Math.pow(X / (6.4 * s), 2))
      faceW = 0.75 * fx * fy
      const zFace = rz * 0.9 * Math.sqrt(Math.max(0, 1 - Math.pow(X / (rx * 1.02), 2))) - 0.08 * Math.max(0, yw - 0.94 * H) - 0.1 * Math.max(0, 0.895 * H - yw)
      Z += (Math.max(Z, zFace) - Z) * faceW
    }
    const front = sstep(0.05, 0.55, Z / rz)
    let d = 0, wSock = 0, wBlush = 0, wBrow = 0, wLiner = 0, wShade = 0
    for (const k of [-1, 1]) {
      const kx = k * X
      const sock = gauss(kx - 3.1 * s, yw - 0.931 * H, 1.7 * s, 1.05 * s)
      d -= 0.85 * s * sock; wSock += sock
      d += 0.45 * s * gauss(kx - 3.3 * s, yw - 0.9455 * H, 2.7 * s, 0.8 * s)                 // brow ridge
      d += (female ? 0.6 : 0.5) * s * gauss(kx - 4.4 * s, yw - 0.92 * H, 1.8 * s, 1.3 * s)  // cheekbones
      d += 0.5 * s * gauss(kx - 1.3 * s, yw - 0.9095 * H, 0.75 * s, 0.6 * s)               // nostril wings
      if (!female) d += 0.35 * s * gauss(kx - 5.6 * s, yw - 0.885 * H, 1.4 * s, 1.2 * s)   // jaw angle
      // arched brow: thick at the inner end, thinning and lifting towards the outer third
      const t = (kx - 1.25 * s) / (4.6 * s)
      if (t > -0.15 && t < 1.15) {
        const by = 0.9462 * H + (female ? 0.75 : 0.45) * s * Math.sin(Math.min(1, Math.max(0, t)) * Math.PI * 0.85) - 0.1 * s * t
        const th = (female ? 0.42 : 0.6) * s * (1 - 0.5 * Math.max(0, t))
        wBrow += Math.exp(-Math.pow((yw - by) / th, 4)) * sstep(-0.15, 0.05, t) * sstep(1.15, 0.9, t)
      }
      // eyeliner around the lid opening
      const e = Math.hypot((kx - 3.1 * s) / (1.25 * s), (yw - 0.931 * H) / (0.62 * s))
      wLiner += Math.exp(-Math.pow((e - 1) / (female ? 0.22 : 0.14), 2)) * (yw > 0.929 * H ? 1 : 0.4)
      wBlush += gauss(kx - 4.4 * s, yw - 0.914 * H, 1.8 * s, 1.2 * s)
      wShade += gauss(kx - 4.9 * s, yw - 0.903 * H, 1.3 * s, 1.0 * s)                       // hollow under the cheekbone
      wShade += 0.7 * gauss(kx - 0.95 * s, yw - 0.922 * H, 0.45 * s, 1.6 * s)               // sides of the nose
    }
    // nose: bridge grows into the tip, then tucks under
    const t = (0.94 * H - yw) / (0.031 * H)
    const nk = female ? 0.8 : 1
    if (t > 0 && t <= 1) d += nk * (0.5 + 2.05 * Math.pow(t, 1.6)) * s * Math.exp(-(X * X) / Math.pow((0.66 + 0.6 * t) * s * nk, 2))
    else if (t > 1) d += nk * 2.55 * s * Math.exp(-Math.pow((0.909 * H - yw) / (0.55 * s), 2)) * Math.exp(-(X * X) / Math.pow(1.35 * s, 2))
    // philtrum, full lips with a cupid's bow, mouth corners, chin
    d += 0.2 * s * gauss(X, yw - 0.9047 * H, 0.55 * s, 0.6 * s)
    const bow = 0.18 * s * (Math.exp(-Math.pow((Math.abs(X) - 0.55 * s) / (0.35 * s), 2)) - 0.6 * gauss(X, 0, 0.3 * s, 1))
    const lipW = (female ? 2.35 : 2.2) * s
    const up = gauss(X, yw - 0.9017 * H - bow, lipW, (female ? 0.6 : 0.5) * s)
    const lo = gauss(X, yw - 0.8958 * H, lipW * 0.9, (female ? 0.72 : 0.6) * s)
    d += (female ? 0.62 : 0.5) * s * up + (female ? 0.75 : 0.6) * s * lo
    const line = gauss(X, yw - 0.8988 * H, lipW * 1.05, 0.16 * s)
    d -= 0.3 * s * line
    d += (female ? 0.5 : 0.75) * s * gauss(X, yw - 0.878 * H, (female ? 2.0 : 2.6) * s, 1.3 * s)
    const wLip = Math.min(1, (up + lo) * 1.35) * sstep(lipW * 1.15, lipW * 0.75, Math.abs(X))
    // move along the ellipsoid normal
    const n = new V(X / (rx * rx), (Y / (ry * ry)) * (1 - faceW), Z / (rz * rz)).normalize()
    X += n.x * d * front; Y += n.y * d * front; Z += n.z * d * front
    pos.setXYZ(i, X + c.x, Y + c.y, Z + c.z)
    // painted make-up: contour + highlight, socket shade, blush, lips, liner, brows
    const hl = gauss(X, yw - 0.925 * H, 0.6 * s, 2.0 * s) + gauss(X, yw - 0.958 * H, 2.5 * s, 1.2 * s) + 0.6 * gauss(X, yw - 0.879 * H, 1.2 * s, 0.7 * s)
    tmp.copy(skin).lerp(light, Math.min(1, hl) * 0.8 * front)
    tmp.lerp(shade, Math.min(1, wShade) * 0.38 * front)
    tmp.multiplyScalar(1 - 0.13 * Math.min(1, wSock) * front)
    tmp.lerp(blush, Math.min(1, wBlush) * 0.55 * front)
    tmp.lerp(lip, wLip * front)
    tmp.lerp(lipDark, line * 0.8 * sstep(lipW * 1.1, lipW * 0.6, Math.abs(X)) * front)
    tmp.lerp(liner, Math.min(1, wLiner) * (female ? 0.85 : 0.45) * front)
    tmp.lerp(brow, Math.min(1, wBrow) * 0.95 * front)
    cols[i * 3] = tmp.r; cols[i * 3 + 1] = tmp.g; cols[i * 3 + 2] = tmp.b
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3))
  g.computeVertexNormals()
  return g
}

// Surface point of the (sculpted) head at a given x / y on the face, found by marching in from the front
function faceZ(geo, x, y, tol) {
  const p = geo.attributes.position
  let best = -1e9
  for (let i = 0; i < p.count; i++) if (Math.abs(p.getX(i) - x) < tol && Math.abs(p.getY(i) - y) < tol && p.getZ(i) > best) best = p.getZ(i)
  return best
}

function addEyes(group, B, headGeo, skinMat) {
  const { H, s } = headFrame(B)
  const sclera = new THREE.MeshPhysicalMaterial({ color: '#f3efe8', roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.05 })
  const iris = new THREE.MeshPhysicalMaterial({ color: '#3a2415', roughness: 0.3, clearcoat: 1 })
  const pupil = new THREE.MeshStandardMaterial({ color: '#040404', roughness: 0.2 })
  const lash = new THREE.MeshStandardMaterial({ color: '#0d0907', roughness: 0.7 })
  const R = (B.female ? 1.16 : 1.08) * s
  for (const k of [-1, 1]) {
    const ex = k * 3.1 * s, ey = 0.931 * H
    const zs = faceZ(headGeo, ex, ey, 0.6 * s)
    const cz = zs + 0.12 * s - R
    const eye = new THREE.Group(); eye.position.set(ex, ey, cz)
    eye.add(new THREE.Mesh(new THREE.SphereGeometry(R, 32, 24), sclera))
    const ir = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), iris); ir.scale.set(0.56 * s, 0.56 * s, 0.22 * s); ir.position.z = R * 0.93; eye.add(ir)
    const pu = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), pupil); pu.scale.set(0.24 * s, 0.24 * s, 0.1 * s); pu.position.z = R * 1.0; eye.add(pu)
    eye.rotation.y = -k * 0.08                          // slight convergence
    // upper and lower lids (skin) so the eye looks almond-shaped, not round
    const upper = new THREE.Mesh(new THREE.SphereGeometry(R * 1.07, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.42), skinMat)
    upper.rotation.x = 0.95; eye.add(upper)                         // covers the top of the iris, like a relaxed eye
    const crease = new THREE.Mesh(new THREE.TorusGeometry(R * 1.1, 0.07 * s, 6, 24, Math.PI * 0.8), new THREE.MeshStandardMaterial({ color: new THREE.Color(skinMat.color).multiplyScalar(0.62), roughness: 0.6 }))
    crease.rotation.set(-0.55, 0, Math.PI * 0.1); crease.position.set(0, 0.32 * s, 0.1 * s); eye.add(crease)
    const lower = new THREE.Mesh(new THREE.SphereGeometry(R * 1.05, 32, 12, 0, Math.PI * 2, Math.PI * 0.7, Math.PI * 0.3), skinMat)
    lower.rotation.x = -0.55; eye.add(lower)
    if (B.female) {
      const l = new THREE.Mesh(new THREE.TorusGeometry(R * 1.08, 0.07 * s, 6, 24, Math.PI * 0.75), lash)
      l.rotation.set(-0.35, 0, Math.PI * 0.125); l.position.z = 0.35 * s; l.position.y = 0.05 * s; eye.add(l)
    }
    group.add(eye)
  }
}

function addEars(group, B, skinMat) {
  const { H, s, rx } = headFrame(B)
  for (const k of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), skinMat)
    ear.scale.set(0.7 * s, 2.7 * s, 1.65 * s); ear.position.set(k * (rx * 0.95), 0.925 * H, -0.7 * s); ear.rotation.y = k * 0.3
    ear.castShadow = true; group.add(ear)
  }
}

// -------------------------------------------------------------------- hair
let strandTex = null
function strands() {
  if (strandTex) return strandTex
  const c = document.createElement('canvas'); c.width = 256; c.height = 256
  const x = c.getContext('2d')
  x.fillStyle = '#808080'; x.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 900; i++) {
    const v = 90 + Math.random() * 140
    x.strokeStyle = `rgb(${v},${v},${v})`; x.globalAlpha = 0.35 + Math.random() * 0.4; x.lineWidth = 0.6 + Math.random() * 1.4
    const px = Math.random() * 256
    x.beginPath(); x.moveTo(px, 0); x.bezierCurveTo(px + (Math.random() - 0.5) * 12, 90, px + (Math.random() - 0.5) * 12, 170, px + (Math.random() - 0.5) * 8, 256); x.stroke()
  }
  strandTex = new THREE.CanvasTexture(c)
  strandTex.wrapS = strandTex.wrapT = THREE.RepeatWrapping
  strandTex.colorSpace = THREE.SRGBColorSpace
  return strandTex
}
function hairMaterial(col, rep = [6, 1]) {
  const map = strands().clone(); map.needsUpdate = true; map.repeat.set(rep[0], rep[1])
  const c = new THREE.Color(col)
  return new THREE.MeshPhysicalMaterial({
    color: c.clone().multiplyScalar(1.5), map, bumpMap: map, bumpScale: 0.4, roughness: 0.5, metalness: 0,
    sheen: 0.45, sheenColor: c.clone().lerp(new THREE.Color('#a8794f'), 0.35), sheenRoughness: 0.35,
    anisotropy: 0.6, side: THREE.DoubleSide,
  })
}

// Scalp hair: a shell over the head, trimmed to a natural hairline (forehead, temples, nape)
function scalp(B, extra, male = false) {
  const { H, s, c, rx, ry, rz } = headFrame(B)
  const g = new THREE.SphereGeometry(1, 96, 64)
  const pos = g.attributes.position
  const keep = new Uint8Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    let X = pos.getX(i) * rx * 0.97, Y = pos.getY(i) * ry, Z = pos.getZ(i) * rz
    const yw = c.y + Y
    if (Z < 0) Z *= yw > 0.92 * H ? 1.04 : 1
    const th = Math.atan2(X, Z), a = Math.abs(th) / Math.PI
    // forehead -> temples (slightly receding for men) -> above the ears -> nape
    const hairline = male
      ? 0.957 * H + 0.006 * H * Math.exp(-Math.pow((a - 0.17) / 0.07, 2)) - 0.024 * H * sstep(0.2, 0.42, a) - 0.04 * H * sstep(0.6, 0.86, a)
      : 0.956 * H - 0.026 * H * sstep(0.12, 0.42, a) - 0.044 * H * sstep(0.58, 0.86, a)
    keep[i] = yw > hairline - 0.004 * H ? 1 : 0
    const n = new V(X / (rx * rx), Y / (ry * ry), Z / (rz * rz)).normalize()
    const edge = sstep(hairline - 0.004 * H, hairline + 0.016 * H, yw)      // hair thins out at the hairline
    const off = (0.1 * s + 0.3 * s * edge) + extra(X, yw, th, a) * edge
    pos.setXYZ(i, X + n.x * off + c.x, Y + n.y * off + c.y, Z + n.z * off + c.z)
  }
  const idx = g.index.array, out = []
  for (let i = 0; i < idx.length; i += 3) if (keep[idx[i]] && keep[idx[i + 1]] && keep[idx[i + 2]]) out.push(idx[i], idx[i + 1], idx[i + 2])
  g.setIndex(out)
  g.computeVertexNormals()
  return g
}

// A sheet of hair: rows x cols grid, uv.u across, uv.v along the strands
function sheet(rows) {
  const nr = rows.length, nc = rows[0].length
  const pos = [], uv = [], idx = []
  rows.forEach((r, i) => r.forEach((p, j) => { pos.push(p.x, p.y, p.z); uv.push(j / (nc - 1), i / (nr - 1)) }))
  for (let i = 0; i < nr - 1; i++) for (let j = 0; j < nc - 1; j++) {
    const a = i * nc + j, b = a + 1, c = a + nc, d = c + 1
    idx.push(a, c, b, b, c, d)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx); g.computeVertexNormals()
  return g
}

function buildHair(group, B, col) {
  const { H, s, c, rx, ry, rz } = headFrame(B)
  const female = B.female
  let seed = 11
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  if (!female) {
    // film-star cut: tall swept-back quiff at the front, side part, short tapered sides and nape
    const geo = scalp(B, (X, yw, th, a) => {
      const top = sstep(0.94 * H, 0.99 * H, yw)
      const frontLift = sstep(0.55, 0.0, a)
      let e = s * (0.35 + 1.1 * top + 2.6 * frontLift * top * top)
      e -= 0.6 * s * gauss(X - 2.7 * s, 0, 0.32 * s, 1) * top * sstep(0.75, 0.2, a)   // side-part groove
      e += 0.25 * s * Math.sin(th * 30 + yw * 0.7) * top                            // combed texture
      return e * (yw < 0.94 * H ? 0.35 : 1)
    }, true)
    const m = new THREE.Mesh(geo, hairMaterial(col, [16, 1])); m.castShadow = true; group.add(m)
    return
  }
  // top-model hair: side part, crown volume, long soft waves with lighter caramel ends
  const capMat = hairMaterial(col, [14, 1])
  const cap = new THREE.Mesh(scalp(B, (X, yw, th, a) => s * (0.7 + 0.9 * sstep(0.93 * H, 0.99 * H, yw) * (X < 2.4 * s ? 1 : 0.6))
    - 0.45 * s * gauss(X - 2.4 * s, 0, 0.3 * s, 1) * sstep(0.96 * H, 0.99 * H, yw) * sstep(0.7, 0.2, a)), capMat)
  cap.castShadow = true; group.add(cap)
  const sheetMat = hairMaterial('#ffffff', [18, 1]); sheetMat.vertexColors = true; sheetMat.sheenColor.set('#f0d9a8'); sheetMat.sheen = 0.25; sheetMat.roughness = 0.62; sheetMat.bumpScale = 0.25
  const base = new THREE.Color(col).multiplyScalar(1.15), tips = new THREE.Color('#e3c48c')
  const paint = (geo) => {
    const uv = geo.attributes.uv, colA = new Float32Array(uv.count * 3), t = new THREE.Color()
    for (let i = 0; i < uv.count; i++) { t.copy(base).lerp(tips, Math.pow(uv.getY(i), 2.2) * 0.75); colA.set([t.r, t.g, t.b], i * 3) }
    geo.setAttribute('color', new THREE.BufferAttribute(colA, 3)); return geo
  }
  const backZ = -12.5 * s
  const headPt = (th, y, grow) => {
    const yy = Math.max(y, 0.915 * H)
    const k = Math.sqrt(Math.max(0.05, 1 - Math.pow((yy - c.y) / ry, 2)))
    return new V(Math.sin(th) * (rx * k + grow), y, c.z + Math.cos(th) * (rz * k * (Math.cos(th) < 0 ? 1.04 : 1) + grow))
  }
  ;[[1.2 * s, 0.72, 0.98], [1.9 * s, 0.735, 1.04], [2.6 * s, 0.755, 1.1]].forEach(([grow, endF, th0], layer) => {
    const cols = 56, rowsN = 40
    const len = Array.from({ length: cols }, () => endF * H + (rnd() - 0.5) * 0.035 * H)
    const rows = []
    for (let i = 0; i < rowsN; i++) {
      const v = i / (rowsN - 1), row = []
      for (let j = 0; j < cols; j++) {
        const u = j / (cols - 1)
        const th = th0 * Math.PI * 0.32 + u * (2 * Math.PI - 2 * th0 * Math.PI * 0.32)
        const y = 0.97 * H + (len[j] - 0.97 * H) * v
        const p = headPt(th, y, grow * (1 + 0.6 * sstep(0.95 * H, 0.9 * H, y)))          // fuller below the ears
        const back = sstep(0.9 * H, 0.83 * H, y)
        p.z += (backZ - 0.7 * s * layer - p.z) * back * (Math.cos(th) < 0.2 ? 1 : 0.9)
        p.x *= 1 + 0.42 * back
        // soft S-waves that grow towards the ends
        const w = sstep(0.9 * H, 0.78 * H, y)
        p.x += Math.sin(v * 15 + u * 3 + layer) * 0.9 * s * w * Math.sign(Math.sin(th) || 1)
        p.z += Math.cos(v * 15 + u * 5) * 0.6 * s * w
        row.push(p)
      }
      rows.push(row)
    }
    const m = new THREE.Mesh(paint(sheet(rows)), sheetMat); m.castShadow = true; group.add(m)
  })
}

// -------------------------------------------------------------------- photo face
// Project an aligned face crop (from /api/cv/face) onto the front of the sculpted head:
// photo eyes land on the model's eyes and the photo mouth on the model's mouth.
function faceDecal(headGeo, B, face, tex) {
  const { H, s, c, rz } = headFrame(B)
  const ex = 3.1 * s
  const ku = face.eyes.dx / (2 * ex)                                   // crop units per cm (horizontal)
  const kv = (face.mouth_y - face.eyes.y) / ((0.931 - 0.899) * H)       // crop units per cm (vertical)
  const g = headGeo.clone()
  g.computeVertexNormals()
  const pos = g.attributes.position, nrm = g.attributes.normal
  const uv = new Float32Array(pos.count * 2), keep = new Uint8Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    const u = 0.5 + x * ku, vt = face.eyes.y - (y - 0.931 * H) * kv
    uv[i * 2] = u; uv[i * 2 + 1] = 1 - vt
    keep[i] = z > c.z + 0.12 * rz && u > 0 && u < 1 && vt > 0 && vt < 1 ? 1 : 0
    pos.setXYZ(i, x + nrm.getX(i) * 0.05, y + nrm.getY(i) * 0.05, z + nrm.getZ(i) * 0.05)
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  g.deleteAttribute('color')
  const idx = g.index.array, out = []
  for (let i = 0; i < idx.length; i += 3) if (keep[idx[i]] && keep[idx[i + 1]] && keep[idx[i + 2]]) out.push(idx[i], idx[i + 1], idx[i + 2])
  g.setIndex(out)
  const m = new THREE.MeshPhysicalMaterial({ map: tex, transparent: true, depthWrite: false, roughness: 0.55, sheen: 0.25, sheenColor: new THREE.Color('#ffd9c4'), clearcoat: 0.05 })
  const mesh = new THREE.Mesh(g, m); mesh.renderOrder = 2
  return mesh
}

// -------------------------------------------------------------------- figure
export function buildFigure(B, { finish = 'human', skin = SKIN_TONES[2], female = B.female, insetTorso = true, hair, face = null, faceTex = null } = {}) {
  if (face && faceTex && finish === 'human') { skin = face.skin || skin; hair = face.hair || hair }
  const group = new THREE.Group()
  const human = finish === 'human'
  const mat = human ? skinMaterial(skin) : mannequinMaterial(finish)
  const geos = bodyGeometries(B)
  if (insetTorso) {
    inset(geos[0], 1.3)                                            // torso sits safely inside any garment
    geos.forEach((g, i) => { if (i >= 2 && i < 12 && ((i - 2) % 5 === 0 || (i - 2) % 5 === 3)) inset(g, 0.9) })   // upper arms + deltoids
  }
  const shoe = new THREE.MeshPhysicalMaterial({ color: '#f4f4f2', roughness: 0.45, clearcoat: 0.3 })
  const feet = new Set([geos.length - 1, geos.length - 3])          // bodyGeometries ends with leg, foot, leg, foot
  geos.forEach((g, i) => {
    if (human && i === 1) return                                    // the sculpted head + neck replace the plain head
    const m = new THREE.Mesh(g, human && feet.has(i) ? shoe : mat); m.castShadow = true; m.receiveShadow = true; group.add(m)
  })
  if (human) {
    const hairCol = hair || HAIR[B.female ? 'female' : 'male']
    const headGeo = sculptHead(B, skin, hairCol)
    const headMat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', vertexColors: true, ...skinParams(new THREE.Color(skin)) })
    const head = new THREE.Mesh(headGeo, headMat); head.castShadow = true; head.receiveShadow = true; group.add(head)
    const { s: hs } = headFrame(B)
    // neck: sized from the neck measurement, slightly tapered, leaning forward a touch like a real neck
    const nr = (B.neck || (B.female ? 33 : 39)) / (2 * Math.PI)
    const nh = 0.06 * B.H
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(nr * 0.86, nr * 0.98, nh, 40, 4, true), mat)
    neck.scale.z = 0.96; neck.rotation.x = 0.12; neck.position.set(0, 0.858 * B.H, -1.4 * hs); neck.castShadow = true; group.add(neck)
    if (face && faceTex) group.add(faceDecal(headGeo, B, face, faceTex))   // the photo provides eyes, brows and lips
    else addEyes(group, B, headGeo, mat)
    if (!B.female) addEars(group, B, mat)
    buildHair(group, B, hairCol)
  }
  return group
}
