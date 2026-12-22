import * as THREE from 'three'

/*
  Procedural fabric materials: each fabric family gets a generated weave normal map
  (no image downloads) plus its own roughness / sheen, so cotton, denim, linen and
  silky fabrics catch the studio light differently.
*/
const KIND = {
  cotton_jersey: 'knit', pique: 'pique', rib_knit: 'rib', viscose_elastane: 'knit',
  rigid_denim: 'denim', stretch_denim: 'denim', power_stretch_denim: 'denim', cotton_twill: 'twill',
  linen_blend: 'linen', cotton_oxford: 'oxford', cotton_poplin: 'plain', cotton_stretch: 'plain', cotton_cambric: 'plain',
  rayon: 'silky', poly_crepe: 'crepe',
}
const LOOK = {
  knit: { roughness: 0.86, sheen: 0.9, sheenRoughness: 0.55, normal: 0.45, rep: [70, 46] },
  rib: { roughness: 0.8, sheen: 0.8, sheenRoughness: 0.5, normal: 0.7, rep: [60, 30] },
  pique: { roughness: 0.88, sheen: 0.7, sheenRoughness: 0.6, normal: 0.6, rep: [60, 40] },
  denim: { roughness: 0.92, sheen: 0.35, sheenRoughness: 0.8, normal: 0.75, rep: [50, 60] },
  twill: { roughness: 0.82, sheen: 0.55, sheenRoughness: 0.6, normal: 0.5, rep: [55, 55] },
  linen: { roughness: 0.94, sheen: 0.5, sheenRoughness: 0.7, normal: 0.6, rep: [40, 34] },
  oxford: { roughness: 0.8, sheen: 0.6, sheenRoughness: 0.6, normal: 0.45, rep: [60, 50] },
  plain: { roughness: 0.74, sheen: 0.6, sheenRoughness: 0.55, normal: 0.3, rep: [70, 60] },
  silky: { roughness: 0.42, sheen: 1, sheenRoughness: 0.3, normal: 0.12, rep: [30, 30], clearcoat: 0.08 },
  crepe: { roughness: 0.6, sheen: 0.9, sheenRoughness: 0.4, normal: 0.35, rep: [80, 80] },
}
export const fabricKind = (fabric) => KIND[fabric] || 'plain'

function heightPattern(kind, ctx, N) {
  const img = ctx.createImageData(N, N)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const slubRow = Array.from({ length: N }, () => 0.6 + 0.4 * rnd())
  const slubCol = Array.from({ length: N }, () => 0.6 + 0.4 * rnd())
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let h
    const u = x / N, v = y / N
    switch (kind) {
      case 'knit': { // rows of interlocking V loops
        const cx = (u * 8) % 1, cy = (v * 8) % 1
        h = 0.5 + 0.5 * Math.cos((Math.abs(cx - 0.5) * 2 - cy) * Math.PI * 2) * Math.sin(cx * Math.PI); break
      }
      case 'rib': h = 0.5 + 0.5 * Math.sin(u * Math.PI * 2 * 8); break
      case 'pique': { const cx = (u * 10) % 1, cy = (v * 10) % 1; h = Math.max(0, 1 - Math.hypot(cx - 0.5, cy - 0.5) * 2.4); break }
      case 'denim': case 'twill': { // diagonal twill wale
        const k = kind === 'denim' ? 12 : 16
        h = 0.5 + 0.5 * Math.sin((u + v) * Math.PI * 2 * k) * (0.75 + 0.25 * slubRow[y]); break
      }
      case 'linen': { // uneven slub threads in both directions
        const a = Math.sin(u * Math.PI * 2 * 14) * slubCol[x], b = Math.sin(v * Math.PI * 2 * 14) * slubRow[y]
        h = 0.5 + 0.25 * (a + b); break
      }
      case 'oxford': { const a = Math.sin(u * Math.PI * 2 * 16), b = Math.sin(v * Math.PI * 2 * 8); h = 0.5 + 0.25 * (a * (b > 0 ? 1 : -1) + b); break }
      case 'crepe': h = rnd(); break
      case 'silky': h = 0.5 + 0.08 * Math.sin(v * Math.PI * 2 * 3); break
      default: { const a = Math.sin(u * Math.PI * 2 * 20), b = Math.sin(v * Math.PI * 2 * 20); h = 0.5 + 0.25 * (a * Math.sign(b) + b * Math.sign(a)) }
    }
    const i = (y * N + x) * 4
    img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.max(0, Math.min(255, h * 255)); img.data[i + 3] = 255
  }
  return img
}

const cache = {}
function normalMap(kind) {
  if (cache[kind]) return cache[kind]
  const N = 128
  const c = document.createElement('canvas'); c.width = c.height = N
  const ctx = c.getContext('2d')
  const hp = heightPattern(kind, ctx, N).data
  const out = ctx.createImageData(N, N)
  const H = (x, y) => hp[(((y + N) % N) * N + ((x + N) % N)) * 4] / 255
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * 2, dy = (H(x, y + 1) - H(x, y - 1)) * 2
    const n = new THREE.Vector3(-dx, -dy, 1).normalize()
    const i = (y * N + x) * 4
    out.data[i] = (n.x * 0.5 + 0.5) * 255; out.data[i + 1] = (n.y * 0.5 + 0.5) * 255; out.data[i + 2] = (n.z * 0.5 + 0.5) * 255; out.data[i + 3] = 255
  }
  ctx.putImageData(out, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  return (cache[kind] = tex)
}

export function fabricMaterial(fabric, colour, { base = false } = {}) {
  const kind = base ? 'knit' : fabricKind(fabric)
  const L = LOOK[kind]
  const tex = normalMap(kind).clone(); tex.needsUpdate = true
  tex.repeat.set(L.rep[0], L.rep[1])
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(colour || '#8a9bb0'), roughness: Math.max(0.82, L.roughness), metalness: 0, envMapIntensity: 0.3,
    sheen: L.sheen * 0.3, sheenRoughness: Math.max(0.6, L.sheenRoughness), sheenColor: new THREE.Color(colour || '#ffffff').lerp(new THREE.Color('#ffffff'), 0.22),
    clearcoat: 0, normalMap: tex, normalScale: new THREE.Vector2(L.normal, L.normal),
    side: THREE.DoubleSide,
  })
}

// Display-mannequin finishes (no skin, no face - like a real store mannequin)
export const FINISHES = {
  porcelain: { label: 'Porcelain', color: '#f3f0ea', roughness: 0.28, clearcoat: 0.7, clearcoatRoughness: 0.15, sheen: 0 },
  stone: { label: 'Matte stone', color: '#9a9894', roughness: 0.78, clearcoat: 0, clearcoatRoughness: 0.5, sheen: 0.2 },
  onyx: { label: 'Onyx gloss', color: '#16171b', roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08, sheen: 0 },
}
export function mannequinMaterial(finish = 'porcelain') {
  const f = FINISHES[finish] || FINISHES.porcelain
  return new THREE.MeshPhysicalMaterial({ color: f.color, roughness: f.roughness, metalness: 0, clearcoat: f.clearcoat, clearcoatRoughness: f.clearcoatRoughness, sheen: f.sheen })
}

// Catalog list items only carry the composition text - map it back to a fabric family
export function fabricFromComposition(text = '') {
  const t = text.toLowerCase()
  if (t.includes('denim')) return 'rigid_denim'
  if (t.includes('rib')) return 'rib_knit'
  if (t.includes('jersey')) return 'cotton_jersey'
  if (t.includes('pique')) return 'pique'
  if (t.includes('linen')) return 'linen_blend'
  if (t.includes('crepe')) return 'poly_crepe'
  if (t.includes('rayon')) return 'rayon'
  if (t.includes('viscose')) return 'viscose_elastane'
  if (t.includes('twill')) return 'cotton_twill'
  if (t.includes('oxford')) return 'cotton_oxford'
  return 'cotton_poplin'
}

/* ---------------------------------------------------------------------------------------------
   Real AW-26 fabric: a seamless swatch cut from the product photo (backend garment_vision) is
   wrapped onto the 3D garment at its real-world scale. Loft UVs run u = around the body (0..1),
   v = along the garment (0..1), so repeats = circumference / swatch and length / swatch.
--------------------------------------------------------------------------------------------- */
const printCache = {}
function printTexture(url) {
  if (!printCache[url]) {
    const t = new THREE.TextureLoader().load(url)
    t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 8
    printCache[url] = t
  }
  return printCache[url]
}

export function printFromVision(vision) {
  if (!vision) return null
  const tile = vision.printed && vision.fabric ? { url: vision.fabric, swatch_cm: vision.swatch_cm || 14 } : {}
  // plain fabrics: the photo carries the model's folds and studio shading, so they wear their true colour
  // (with the fabric weave) instead; only real prints / graphics on tops are projected from the photo (trousers: the seamless
  // swatch, since a walking model's photo is all creases)
  const front = vision.printed && vision.front?.url && vision.front.kind !== 'bottom' ? { front: vision.front.url } : {}
  return tile.url || front.front ? { ...tile, ...front } : null
}

const frontCache = new Map()
function frontTexture(url) {
  if (!frontCache.has(url)) {
    const t = new THREE.TextureLoader().load(url)
    t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
    t.anisotropy = 8
    frontCache.set(url, t)
  }
  return frontCache.get(url)
}

// Blend the real catalogue photo onto the garment front (per-vertex photoUvw from Avatar3D.frontProject).
export function addPhoto(mat, tex) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.photoMap = { value: tex }
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 photoUvw;\nvarying vec3 vPhoto;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPhoto = photoUvw;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D photoMap;\nvarying vec3 vPhoto;')
      .replace('#include <map_fragment>', `#include <map_fragment>
  if (vPhoto.z > 0.002) {
    vec4 pc = texture2D(photoMap, vec2(vPhoto.x, 1.0 - vPhoto.y));
    diffuseColor.rgb = mix(diffuseColor.rgb, pc.rgb, pc.a * vPhoto.z);
  }`)
  }
  mat.customProgramCacheKey = () => 'fitiq-photo-front'
}

export function applyPrint(meshes, material, print) {
  if (!print || !meshes?.length) return
  const base = print.url ? printTexture(print.url) : null
  const front = print.front ? frontTexture(print.front) : null
  const sw = Math.max(6, Math.min(60, print.swatch_cm || 14))
  const size = new THREE.Vector3()
  meshes.forEach((m) => {
    const photo = front && m.geometry.getAttribute('photoUvw')
    if (!base && !photo) return
    const mat = (material || m.material).clone()
    if (base) {
      m.geometry.computeBoundingBox()
      m.geometry.boundingBox.getSize(size)
      const circ = Math.PI * (size.x + size.z) / 2
      const t = base.clone()
      t.repeat.set(Math.max(1, Math.round(circ / sw)), Math.max(1, size.y / sw))
      mat.map = t
      mat.color = new THREE.Color('#ffffff')
      if (mat.sheenColor) mat.sheenColor = new THREE.Color('#ffffff')
      if (mat.normalScale) mat.normalScale.multiplyScalar(0.5)
    }
    if (photo) addPhoto(mat, front)
    mat.needsUpdate = true
    m.material = mat
  })
}
