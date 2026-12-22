import * as THREE from 'three'
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js'

/*
  Studio lighting rig: key spot (soft shadows), two coloured rim spots, a softbox fill
  (RectAreaLight), a top pool light and a hemisphere ambient. Presets blend smoothly.
  Scene units are cm, so spot lights use decay 0 (no physical falloff over metres).
*/
export const PRESETS = {
  studio: {
    label: 'Studio', occasion: 'Office & everyday', tags: ['office', 'formal', 'basics', 'everyday', 'smart casual'],
    key: ['#fff3e6', 2.6], rimL: ['#bcd4ff', 2.2], rimR: ['#ffffff', 1.4], fill: ['#ffffff', 2.2], top: ['#ffffff', 1.2], hemi: 0.35,
    bgTop: '#30374a', bgBottom: '#0a0c12', panel: '#dfe7f7', panelK: 0.9, led: '#19e3d2', floor: '#0e1118', bloom: 0.35, exposure: 1.0, env: 0.55,
  },
  runway: {
    label: 'Runway', occasion: 'Casual & street', tags: ['casual', 'streetwear', 'denim', 'active', 'vacation'],
    key: ['#f2f6ff', 3.3], rimL: ['#00d2c4', 4.0], rimR: ['#ff2e88', 3.4], fill: ['#c9d8ff', 1.0], top: ['#dfe9ff', 1.6], hemi: 0.16,
    bgTop: '#18203a', bgBottom: '#04050a', panel: '#7fe9ff', led: '#ff2e88', floor: '#090b12', bloom: 0.62, exposure: 0.95, env: 0.4,
  },
  golden: {
    label: 'Golden hour', occasion: 'Festive & wedding', tags: ['festive', 'wedding', 'ethnic'],
    key: ['#ffc58a', 3.3], rimL: ['#ff8a3d', 2.8], rimR: ['#ffd36b', 1.8], fill: ['#ffe2c4', 1.8], top: ['#ffd9a8', 1.3], hemi: 0.3,
    bgTop: '#4a2a17', bgBottom: '#120905', panel: '#ffb35c', led: '#ffb020', floor: '#140c08', bloom: 0.5, exposure: 1.05, env: 0.5,
  },
  neon: {
    label: 'Neon night', occasion: 'Party', tags: ['party', 'streetwear', 'smart casual'],
    key: ['#e9e4ff', 2.0], rimL: ['#ff1f8f', 5.5], rimR: ['#00f0d8', 5.0], fill: ['#6a5cff', 1.6], top: ['#b9a8ff', 1.0], hemi: 0.1,
    bgTop: '#251040', bgBottom: '#050210', panel: '#ff3fa4', led: '#00f0d8', floor: '#07040e', bloom: 1.05, exposure: 0.92, env: 0.35,
  },
}

export function createRig(scene, { shadows = 2048 } = {}) {
  RectAreaLightUniformsLib.init()
  const spot = (pos, angle, penumbra) => {
    const s = new THREE.SpotLight(0xffffff, 0, 0, angle, penumbra, 0)
    s.position.copy(pos); scene.add(s); scene.add(s.target); return s
  }
  const key = spot(new THREE.Vector3(230, 430, 320), 0.42, 0.85)
  key.castShadow = shadows > 0
  if (shadows) {
    key.shadow.mapSize.set(shadows, shadows)
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.6; key.shadow.radius = 7
    key.shadow.camera.near = 200; key.shadow.camera.far = 1200
  }
  const rimL = spot(new THREE.Vector3(-300, 330, -280), 0.4, 0.9)
  const rimR = spot(new THREE.Vector3(300, 270, -250), 0.4, 0.9)
  const top = spot(new THREE.Vector3(0, 620, 40), 0.22, 0.95)
  const fill = new THREE.RectAreaLight(0xffffff, 0, 220, 320)
  fill.position.set(-330, 190, 260); fill.lookAt(0, 100, 0); scene.add(fill)
  const hemi = new THREE.HemisphereLight(0xffffff, 0x1a1d26, 0); scene.add(hemi)
  const lights = { key, rimL, rimR, fill, top }
  const target = (y) => [key, rimL, rimR, top].forEach((s) => s.target.position.set(0, y, 0))
  target(95)

  const cur = {}
  const apply = (P, k = 1, from = cur.snapshot) => {
    for (const n of Object.keys(lights)) {
      const [c, i] = P[n]
      const f = from?.[n]
      lights[n].color.copy(f ? f.c.clone().lerp(new THREE.Color(c), k) : new THREE.Color(c))
      lights[n].intensity = f ? f.i + (i - f.i) * k : i * k
    }
    hemi.intensity = from ? from.hemi + (P.hemi - from.hemi) * k : P.hemi * k
  }
  const snapshot = () => {
    const s = {}
    for (const n of Object.keys(lights)) s[n] = { c: lights[n].color.clone(), i: lights[n].intensity }
    s.hemi = hemi.intensity
    return s
  }
  return {
    lights, hemi, target,
    // blend from the current state to preset P with progress k (0..1)
    begin() { cur.snapshot = snapshot() },
    blend(P, k) { apply(P, k, cur.snapshot) },
    setIntensityScale(P, k) { apply(P, k, null) },
  }
}

// A studio environment for reflections: dark room with big soft boxes (procedural - no HDRI download)
export function studioEnvironment(renderer) {
  const env = new THREE.Scene()
  env.background = new THREE.Color('#06070a')
  const box = (w, h, pos, intensity, color = '#ffffff') => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }))
    m.position.copy(pos); m.lookAt(0, 0, 0); env.add(m)
  }
  box(6, 8, new THREE.Vector3(6, 4, 7), 5)            // key softbox
  box(4, 9, new THREE.Vector3(-8, 3, 4), 2.5)         // fill strip
  box(2, 10, new THREE.Vector3(-6, 3, -7), 3, '#cfe0ff') // rim strips
  box(2, 10, new THREE.Vector3(6, 3, -7), 3, '#ffe6f2')
  box(10, 10, new THREE.Vector3(0, 12, 0), 1.6)       // ceiling
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: '#0c0d10' }))
  floor.rotation.x = -Math.PI / 2; floor.position.y = -4; env.add(floor)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const tex = pmrem.fromScene(env, 0.02).texture
  pmrem.dispose()
  return tex
}
