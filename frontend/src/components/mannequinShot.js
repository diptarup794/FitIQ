import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { bodyGeometry, buildBodyGarment, fitBody, loadBodyAsset } from './bodyMesh.js'

/*
  A studio "photo" of the mannequin wearing the chosen size, for the photo-real look.

  The body is the shopper's own (measurement-exact, the same for every size). The garment is the 3D garment for the
  selected size in plain grey cloth, so its outline (roomy or snug, its length, sleeve and hem) is exactly that size.
  The server then dresses this picture with the real AW-26 fabric from the catalogue photo (local image try-on
  model), keeping the mannequin and the size's shape. Everything is rendered in the browser: no customer photo.
*/
export const SHOT_VERSION = 10                    // bump when the mannequin / garment geometry changes (new try-on images)
export const SHOT_W = 640, SHOT_H = 960          // the try-on model works at 2:3

// straight-on full-length framing, like a catalogue shot (the 3D view projects the finished look back through it)
// yaw (degrees) turns the camera around the mannequin: 0 front, 90 its left side, 180 back, 270 its right side
export const VIEW_YAWS = [0, 90, 180, 270]
export function shotCamera(H, yaw = 0) {
  const fov = 16, cam = new THREE.PerspectiveCamera(fov, SHOT_W / SHOT_H, 10, 5000)
  const span = H * 1.08, dist = (span / 2) / Math.tan(THREE.MathUtils.degToRad(fov / 2))
  const a = THREE.MathUtils.degToRad(yaw)
  cam.position.set(Math.sin(a) * dist, H * 0.5, Math.cos(a) * dist); cam.lookAt(0, H * 0.5, 0); cam.updateMatrixWorld(); cam.updateProjectionMatrix()
  return cam
}

const NEUTRAL_REGIONS = (garment) => Object.fromEntries(Object.entries(garment.regions || {}).map(([k, v]) => [k, { ...v, status: 'none' }]))

const toBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q))

/* Renders of the mannequin wearing `garment` in grey from each yaw in `yaws`: [{ shot (JPEG), ids (PNG) }].
   ids: flat colours, red = the garment, green = the base layer worn with it, blue = skin, black = background -
   the server uses it to keep only the repainted garment and to build the layer mask. */
export async function mannequinShots({ measurements, height, gender, garment, yaws = VIEW_YAWS }) {
  const asset = await loadBodyAsset(gender)
  const H = height || 170, female = gender === 'female'
  const fit = fitBody(asset, measurements || {}, H, female)

  const canvas = document.createElement('canvas')
  canvas.width = SHOT_W; canvas.height = SHOT_H
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(1)
  renderer.setSize(SHOT_W, SHOT_H, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.9
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#e9efed')      // matches the 3D view's backdrop
  const pmrem = new THREE.PMREMGenerator(renderer)
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environment = env
  scene.environmentIntensity = 0.6
  scene.add(new THREE.HemisphereLight(0xfff8f0, 0xa89880, 0.5))
  const key = new THREE.DirectionalLight(0xfff3e6, 1.9); key.position.set(120, 260, 300); scene.add(key)
  const fill = new THREE.DirectionalLight(0xffffff, 0.6); fill.position.set(-200, 120, 200); scene.add(fill)

  const ids = []                                      // [mesh, flat id colour]
  const skin = new THREE.MeshPhysicalMaterial({ color: 0xd9c3ad, roughness: 0.55, clearcoat: 0.1, sheen: 0.2, sheenColor: new THREE.Color('#fff4ea') })
  const bodyM = new THREE.Mesh(bodyGeometry(fit), skin); scene.add(bodyM); ids.push([bodyM, 0x0000ff])
  const cloth = (c) => new THREE.MeshPhysicalMaterial({ color: new THREE.Color(c), roughness: 0.85, sheen: 0.6, sheenRoughness: 0.7, sheenColor: new THREE.Color('#ffffff'), side: THREE.DoubleSide })
  if (garment) {
    let under = null
    if (garment.group !== 'dress') {
      const baseG = garment.group !== 'bottom'
        ? { group: 'bottom', category: 'base', fit_type: 'regular', colour: '#3c4048', regions: {} }
        : { group: 'top_knit', category: 'base_tshirt', fit_type: 'regular', colour: '#f2f0ec', regions: {} }
      under = buildBodyGarment(fit, baseG, 'garment', { base: true, material: cloth(baseG.colour) }).meshes
      under.forEach((m) => { scene.add(m); ids.push([m, 0x00ff00]) })
    }
    const g = { ...garment, regions: NEUTRAL_REGIONS(garment) }
    buildBodyGarment(fit, g, 'garment', { material: cloth('#9a9ea4'), under: garment.group !== 'bottom' ? under : null }).meshes.forEach((m) => { scene.add(m); ids.push([m, 0xff0000]) })
  }

  const lit = ids.map(([m]) => m.material)
  const flat = ids.map(([, c]) => new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide, toneMapped: false }))
  const bg = scene.background
  const out = []
  for (const yaw of yaws) {
    const cam = shotCamera(H, yaw)
    ids.forEach(([m], i) => { m.material = lit[i] }); scene.background = bg; scene.environment = env
    renderer.render(scene, cam)
    const shot = await toBlob(canvas, 'image/jpeg', 0.92)
    ids.forEach(([m], i) => { m.material = flat[i] }); scene.background = new THREE.Color(0x000000); scene.environment = null
    renderer.render(scene, cam)
    // where the body's joints land in this picture (pixels) - the server lines the catalogue photo up with them
    const joints = {}
    for (const [name, p] of Object.entries(fit.joints)) {
      const q = p.clone().project(cam)
      joints[name] = [Math.round(((q.x + 1) / 2) * SHOT_W * 10) / 10, Math.round(((1 - q.y) / 2) * SHOT_H * 10) / 10]
    }
    out.push({ yaw, shot, ids: await toBlob(canvas, 'image/png'), joints, anchors: zoneAnchors(fit, garment, cam) })
  }
  scene.traverse((o) => { o.geometry?.dispose?.() })
  flat.forEach((m) => m.dispose())
  pmrem.dispose(); renderer.dispose(); renderer.forceContextLoss?.()
  return out
}

/* Where each fit zone sits in the picture, as fractions of its width and height, on both sides of the body:
   { chest: { l: [x, y], r: [x, y] }, ... }. Used to pin the fit labels onto the static look. */
function zoneAnchors(fit, garment, cam) {
  const V = THREE.Vector3, J = fit.joints
  const px = (p) => { const q = p.clone().project(cam); return [Math.round(((q.x + 1) / 2) * 1000) / 1000, Math.round(((1 - q.y) / 2) * 1000) / 1000] }
  const lerp = (a, b, t) => a.clone().lerp(b, t)
  const half = (c) => (c || 90) / (2 * Math.PI) * 1.1                     // half-width of a body section from its girth
  const arm = (s, t) => {                                                 // a point t of the way from shoulder to wrist
    const a = J[`upperarm01.${s}`], b = J[`lowerarm01.${s}`], c = J[`wrist.${s}`]
    const l1 = a.distanceTo(b), l2 = b.distanceTo(c), d = t * (l1 + l2)
    return d <= l1 ? lerp(a, b, d / l1) : lerp(b, c, Math.min(1, (d - l1) / l2))
  }
  const sT = garment?.vision?.sleeve_t
  const sleeveT = sT != null ? Math.min(1, sT >= 0.95 ? 1 : sT) : 1
  const both = (f) => ({ l: px(f('L', -1)), r: px(f('R', 1)) })
  const sideOf = (s) => (J[`upperarm01.${s}`].x < 0 ? -1 : 1)          // which way each named side lies in x
  const at = (y, w) => (s, k) => new V(sideOf(s) * w * 0.6, y, 0)
  const out = {
    shoulder: both((s) => J[`upperarm01.${s}`].clone()),
    chest: both(at(fit.yChest, half(fit.chest))),
    waist: both(at(fit.yWaist, half(fit.waist))),
    hip: both(at(fit.yHip, half(fit.hip))),
    sleeve: both((s) => arm(s, Math.max(0.2, sleeveT - 0.04))),
    thigh: both((s) => lerp(J[`upperleg01.${s}`], J[`lowerleg01.${s}`], 0.3)),
    inseam: both((s) => lerp(J[`lowerleg01.${s}`], J[`foot.${s}`], 0.8)),
  }
  out.length = out.hip
  return out
}

// the front render only (JPEG blob)
export async function mannequinShot(opts) {
  return (await mannequinShots({ ...opts, yaws: [0] }))[0].shot
}
