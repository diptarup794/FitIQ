import * as THREE from 'three'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { buildBody, buildGarment, garmentLength } from '../Avatar3D.jsx'
import { applyPrint, fabricFromComposition, fabricMaterial, printFromVision } from './fabric.js'

/*
  The showroom set (units: cm, plinth top at y = 0):
  glossy plinth with LED rim, reflective floor, curved gradient cyclorama, glowing arch panels,
  garment rails with real catalog items, two display mannequins and drifting fabric swatches.
*/
const PLINTH_R = 64
export const FLOOR_Y = -12

const STD = {
  male: { H: 176, m: { chest: 100, waist: 86, hip: 98, shoulder: 44, sleeve: 60, neck: 39, thigh: 56, inseam: 80 } },
  female: { H: 163, m: { chest: 90, waist: 74, hip: 98, shoulder: 38, sleeve: 55, neck: 33, thigh: 56, inseam: 76 } },
}

const hdr = (c, k) => new THREE.Color(c).multiplyScalar(k)

function archShape(w, h) {
  const s = new THREE.Shape()
  s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(w / 2, h - w / 2)
  s.absarc(0, h - w / 2, w / 2, 0, Math.PI, false)
  s.lineTo(-w / 2, 0)
  return s
}

export function buildStage(scene, { tier, renderer }) {
  const root = new THREE.Group(); scene.add(root)
  const T = { reflector: tier !== 'low' }
  const disposables = []
  const track = (o) => { disposables.push(o); return o }

  // ---- backdrop: curved cyclorama with an animated vertical gradient
  const bgMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { top: { value: new THREE.Color('#30374a') }, bottom: { value: new THREE.Color('#0a0c12') }, time: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform float time; varying vec3 vP;
      void main(){ float h = clamp((vP.y + 200.0) / 1100.0, 0.0, 1.0);
        float wave = 0.06 * sin(atan(vP.z, vP.x) * 3.0 + time * 0.25) * h;
        vec3 c = mix(bottom, top, smoothstep(0.0, 1.0, h + wave));
        gl_FragColor = vec4(c, 1.0); }`,
  })
  const cyc = new THREE.Mesh(track(new THREE.SphereGeometry(1600, 48, 24)), bgMat)
  root.add(cyc)
  scene.fog = new THREE.Fog('#0a0c12', 700, 1900)

  // ---- floor (mirror + glossy overlay on medium/high; glossy only on phones)
  const floorCol = new THREE.Color('#0e1118')
  let reflector = null
  if (T.reflector) {
    const s = renderer.getSize(new THREE.Vector2())
    reflector = new Reflector(track(new THREE.CircleGeometry(1500, 64)), { textureWidth: s.x * 0.5, textureHeight: s.y * 0.5, color: 0x8a8f99 })
    reflector.rotation.x = -Math.PI / 2; reflector.position.y = FLOOR_Y - 0.3
    root.add(reflector)
  }
  const floorMat = new THREE.MeshStandardMaterial({ color: floorCol, roughness: T.reflector ? 0.5 : 0.32, metalness: 0.25, transparent: T.reflector, opacity: T.reflector ? 0.8 : 1 })
  const floor = new THREE.Mesh(track(new THREE.CircleGeometry(1500, 64)), floorMat)
  floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR_Y; floor.receiveShadow = true
  root.add(floor)

  // soft blue neon tile grid: thin glowing seams, fading with distance, with a slow shimmer
  const gridMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    uniforms: { time: { value: 0 }, color: { value: new THREE.Color('#2f8bff') }, strength: { value: 0.3 } },
    vertexShader: 'varying vec2 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `uniform float time; uniform vec3 color; uniform float strength; varying vec2 vW;
      void main(){
        float tile = 70.0;
        vec2 g = abs(fract(vW / tile + 0.5) - 0.5) * tile;          // distance to the nearest seam (cm)
        float d = min(g.x, g.y);
        float line = exp(-d * 1.4) * 0.8 + exp(-d * 0.25) * 0.1;  // crisp seam + soft halo
        float r = length(vW);
        float fade = (1.0 - smoothstep(150.0, 1300.0, r)) * smoothstep(70.0, 110.0, r);   // fade far away and under the plinth
        vec2 id = floor(vW / tile + 0.5);
        float shimmer = 0.75 + 0.25 * sin(time * 0.8 + id.x * 1.7 + id.y * 2.3);
        float wave = 0.5 + 0.5 * sin(r * 0.012 - time * 0.9);      // gentle ripple outwards from the stage
        gl_FragColor = vec4(color * line * fade * shimmer * (0.7 + 0.3 * wave) * strength, 1.0);
      }`,
  })
  const grid = new THREE.Mesh(track(new THREE.PlaneGeometry(2800, 2800)), gridMat)
  grid.rotation.x = -Math.PI / 2; grid.position.y = FLOOR_Y + 0.15; grid.renderOrder = 1
  root.add(grid)

  // ---- plinth with LED rim ring and floor halo
  const plinth = new THREE.Mesh(track(new THREE.CylinderGeometry(PLINTH_R, PLINTH_R + 4, 12, 96)),
    new THREE.MeshPhysicalMaterial({ color: '#121319', roughness: 0.22, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08 }))
  plinth.position.y = -6; plinth.receiveShadow = true; plinth.castShadow = true; root.add(plinth)
  const topDisc = new THREE.Mesh(track(new THREE.CircleGeometry(PLINTH_R - 1, 96)), new THREE.MeshPhysicalMaterial({ color: '#1b1d24', roughness: 0.35, metalness: 0.2, clearcoat: 0.8 }))
  topDisc.rotation.x = -Math.PI / 2; topDisc.position.y = 0.05; topDisc.receiveShadow = true; root.add(topDisc)
  const ledMat = new THREE.MeshBasicMaterial({ color: hdr('#19e3d2', 4) })
  const led = new THREE.Mesh(track(new THREE.TorusGeometry(PLINTH_R + 0.4, 0.7, 12, 160)), ledMat)
  led.rotation.x = Math.PI / 2; led.position.y = -0.6; root.add(led)
  const haloMat = new THREE.MeshBasicMaterial({ color: hdr('#19e3d2', 1.6), transparent: true, opacity: 0.55, depthWrite: false })
  const halo = new THREE.Mesh(track(new THREE.RingGeometry(PLINTH_R + 26, PLINTH_R + 28, 160)), haloMat)
  halo.rotation.x = -Math.PI / 2; halo.position.y = FLOOR_Y + 0.2; root.add(halo)

  // ---- boutique back wall: curved wall of vertical slats with soft LED strips, plus two fluted columns
  const panelMats = []
  const slatMat = new THREE.MeshStandardMaterial({ color: '#3a2d24', roughness: 0.6, metalness: 0.05 })   // smoked walnut, reads as wood not black
  const ledStrip = new THREE.MeshBasicMaterial({ color: hdr('#f4f7ff', 0.9), vertexColors: true, fog: false })
  panelMats.push(ledStrip)
  const WALL_R = 640, wallH = 430
  const slatGeo = track(new THREE.BoxGeometry(9, wallH, 5))
  const stripGeo = (() => {
    const g = new THREE.PlaneGeometry(2.2, wallH - 30, 1, 12)
    const col = [], pos = g.attributes.position
    for (let i = 0; i < pos.count; i++) { const f = 0.25 + 0.75 * Math.pow((pos.getY(i) + (wallH - 30) / 2) / (wallH - 30), 1.3); col.push(f, f, f) }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    return track(g)
  })()
  const N = 112, ARC = 1.5
  for (let i = 0; i < N; i++) {
    const a = -ARC + (2 * ARC * i) / (N - 1)                  // arc behind the stage, wrapping round behind the wardrobes
    const x = Math.sin(a) * WALL_R, z = -Math.cos(a) * WALL_R + 40
    const slat = new THREE.Mesh(slatGeo, slatMat)
    slat.position.set(x, FLOOR_Y + wallH / 2, z); slat.rotation.y = -a; root.add(slat)
    if (i % 5 === 2 && Math.abs(a) > 0.2) {                  // LED strip between slats, leaving the centre for the sign
      const st = new THREE.Mesh(stripGeo, ledStrip)
      st.position.set(Math.sin(a) * (WALL_R - 3.5), FLOOR_Y + wallH / 2, -Math.cos(a) * (WALL_R - 3.5) + 40); st.rotation.y = -a
      root.add(st)
    }
  }
  // soft warm wall-washers on the side walls (behind the wardrobes) so the room never falls to black there
  ;[-1, 1].forEach((k) => {
    const w = new THREE.SpotLight('#ffe6c8', 1.1, 0, 0.62, 1, 0)
    w.position.set(k * 330, FLOOR_Y + 470, 60); w.target.position.set(k * 600, FLOOR_Y + 150, -60)
    root.add(w, w.target)
  })
  // fluted columns with warm up-lights
  const fluteGeo = (() => {
    const pts = []
    for (let i = 0; i <= 64; i++) { const t = (i / 64) * Math.PI * 2; pts.push(new THREE.Vector2(Math.cos(t) * (16 + 1.1 * Math.cos(t * 16)), Math.sin(t) * (16 + 1.1 * Math.cos(t * 16)))) }
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: wallH, bevelEnabled: false, curveSegments: 4 })
    g.rotateX(-Math.PI / 2)
    return track(g)
  })()
  const marble = new THREE.MeshPhysicalMaterial({ color: '#e9e4dc', roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.2 })
  const brass = new THREE.MeshStandardMaterial({ color: '#c8a15a', roughness: 0.3, metalness: 1 })
  ;[-1, 1].forEach((k) => {
    const x = k * 300, z = -470
    const col = new THREE.Mesh(fluteGeo, marble); col.position.set(x, FLOOR_Y, z); col.castShadow = true; col.receiveShadow = true; root.add(col)
    ;[FLOOR_Y + 6, FLOOR_Y + wallH - 6].forEach((y) => { const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(22, 22, 12, 48)), brass); cap.position.set(x, y, z); root.add(cap) })
    const up = new THREE.SpotLight('#ffd9a8', 3.2, 0, 0.32, 0.9, 0)
    up.position.set(x, FLOOR_Y + 2, z + 40); up.target.position.set(x, FLOOR_Y + 380, z); root.add(up, up.target)
  })

  // ---- neon "pantaloons" sign on the back wall (canvas texture, tinted by the mood colour, blooms)
  const sign = (() => {
    const W = 2048, Hc = 640
    const cv = document.createElement('canvas'); cv.width = W; cv.height = Hc
    const x = cv.getContext('2d')
    const font = "800 300px 'Avenir Next', 'Helvetica Neue', 'Segoe UI', Arial, sans-serif"
    x.font = font; x.textAlign = 'center'; x.textBaseline = 'middle'
    const word = 'pantaloons', cx = W / 2, cy = Hc * 0.42
    // outer glow, then the hollow neon tube, then a hot white core
    for (const [blur, w, a] of [[80, 26, 0.35], [40, 18, 0.55], [16, 12, 0.85]]) {
      x.save(); x.shadowColor = 'rgba(255,255,255,1)'; x.shadowBlur = blur; x.strokeStyle = `rgba(255,255,255,${a})`; x.lineWidth = w; x.lineJoin = 'round'
      x.strokeText(word, cx, cy); x.restore()
    }
    x.lineWidth = 5; x.strokeStyle = '#ffffff'; x.strokeText(word, cx, cy)
    // tagline
    x.font = "600 64px 'Avenir Next', 'Helvetica Neue', Arial, sans-serif"
    x.save(); x.shadowColor = '#fff'; x.shadowBlur = 24; x.fillStyle = 'rgba(255,255,255,.9)'
    const tag = 'F I T I Q   ·   D E S I G N E R   S H O W R O O M'
    x.fillText(tag, cx, Hc * 0.83); x.restore()
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, color: hdr('#19e3d2', 1.4) })
    const m = new THREE.Mesh(track(new THREE.PlaneGeometry(250, 250 * Hc / W)), mat)
    m.position.set(0, 282, -585)
    root.add(m)
    // brushed backing plate
    const plate = new THREE.Mesh(track(new THREE.PlaneGeometry(290, 96)), new THREE.MeshStandardMaterial({ color: '#0b0d13', roughness: 0.4, metalness: 0.7 }))
    plate.position.set(0, 282, -588); root.add(plate)
    return { mat, tex }
  })()

  // ---- rails (filled in later from the catalog) and the three swappable alternatives
  const props = new THREE.Group(); root.add(props)
  const altGroup = new THREE.Group(); root.add(altGroup)
  const spinners = []
  let pickables = [], rackPick = []

  // premium suit jacket details: white shirt + tie in the V, satin lapels, buttons
  function addSuitDetails(g, B, S, item) {
    const H = S.H, cz = B.chest / (2 * Math.PI) + 2.6, nz = (B.neck || 39) / (2 * Math.PI) + 1.2
    const tri = (pts, mat) => { const geo = new THREE.BufferGeometry().setFromPoints(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z))); geo.setIndex([0, 1, 2]); geo.computeVertexNormals(); const m = new THREE.Mesh(geo, mat); g.add(m); return m }
    const shirt = new THREE.MeshStandardMaterial({ color: '#f3f1ec', roughness: 0.8, side: THREE.DoubleSide })
    const lapel = new THREE.MeshStandardMaterial({ color: new THREE.Color(item.colour_hex).multiplyScalar(0.7), roughness: 0.45, side: THREE.DoubleSide })
    const tie = new THREE.MeshStandardMaterial({ color: item.tie || '#7a1f2b', roughness: 0.5, side: THREE.DoubleSide })
    const yTop = 0.83 * H, yV = 0.66 * H
    tri([[-5.2, yTop, nz + 1], [5.2, yTop, nz + 1], [0, yV, cz + 0.4]], shirt)                       // shirt in the V
    tri([[-1.3, yTop - 1.5, nz + 1.6], [1.3, yTop - 1.5, nz + 1.6], [0, yV + 2, cz + 0.8]], tie)          // tie
    tri([[-1.6, yTop - 0.2, nz + 1.7], [1.6, yTop - 0.2, nz + 1.7], [0, yTop - 3, nz + 2.2]], tie)        // knot
    for (const k of [-1, 1]) {                                                                          // lapels
      tri([[k * 5.6, yTop + 0.5, nz + 1.1], [k * 10.5, 0.74 * H, cz - 1.2], [k * 0.4, yV - 0.5, cz + 0.9]], lapel)
    }
    const btn = new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.3, metalness: 0.4 })
    ;[yV - 4, yV - 12].forEach((y) => { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 0.4, 16), btn); b.rotation.x = Math.PI / 2; b.position.set(0.6, y, cz + 1.3); g.add(b) })
  }

  function dressStd(gender, item, { scale = 1 } = {}) {
    const S = STD[gender] || STD.male
    const B = buildBody(S.m, S.H, gender === 'female')
    const g = new THREE.Group()
    const col = item.vision?.colour_hex || item.colour_hex
    const garment = { group: item.group, category: item.category, colour: col, fit_type: item.fit_type, length: garmentLength(item), vision: item.vision, regions: {} }
    const mat = fabricMaterial(fabricFromComposition(item.fabric_composition), col)
    const ms = buildGarment(B, garment, 'garment').meshes
    ms.forEach((m) => { m.material = mat })
    applyPrint(ms, mat, printFromVision(item.vision))   // real AW-26 fabric
    ms.forEach((m) => { m.castShadow = true; g.add(m) })
    if (item.suit) addSuitDetails(g, B, S, item)
    g.scale.setScalar(scale)
    return { g, B, S }
  }

  /* The garment on a hanger: the real garment cut out of its "On you" library picture (same fabric, colour and
     print the shopper sees on the stage - /api/products/:id/hanger.png). Until that picture exists the 3D garment in
     the catalogue colour / print stands in. `top` is where the garment starts below the hook; `scale` as dressStd. */
  const hangerTex = new Map()
  function realOnHanger(holder, item, gender, fallback, { top, scale = 1 }) {
    const url = `/api/products/${item.id}/hanger.png`
    const pxPerCm = 960 / (1.08 * (gender === 'female' ? 160 : 172))   // library pictures: 960 px = 1.08 x the form's height
    const ids = { ...fallback.children.find((c) => c.isMesh)?.userData }
    const use = (tex) => {
      const img = tex.image
      if (!img?.width || !holder.children.includes(fallback)) return
      const w = (img.width / pxPerCm) * scale, h = (img.height / pxPerCm) * scale
      const card = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0.8, 0.79, 0.77), transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, toneMapped: false }))
      card.position.y = top - h / 2
      Object.assign(card.userData, ids)
      card.castShadow = true
      holder.remove(fallback)
      holder.add(card)
    }
    if (hangerTex.has(url)) { const t = hangerTex.get(url); if (t.image?.width) use(t); else t.userData.wait.push(use); return }
    const t = new THREE.TextureLoader().load(url, () => { t.userData.wait.forEach((f) => f(t)) }, undefined, () => hangerTex.delete(url))
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8
    t.userData.wait = [use]
    hangerTex.set(url, t)
  }

  const metal = new THREE.MeshStandardMaterial({ color: '#d4d7dd', roughness: 0.22, metalness: 1 })
  const wood = new THREE.MeshPhysicalMaterial({ color: '#8a5a32', roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.3 })
  const tube = (pts, r, mat, closed = false) => new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(([x, y, z = 0]) => new THREE.Vector3(x, y, z)), closed), 48, r, 10, closed), mat)

  // showroom hanger: chrome hook + curved wooden shoulder hanger (tops) or clip hanger (bottoms)
  function hanger(kind, w) {
    const h = new THREE.Group()
    h.add(tube([[0, -3.5], [0, 0.5], [0.4, 2.8], [2.2, 4.4], [4, 3.2], [3.8, 1.6]], 0.32, metal))   // hook over the rail
    if (kind === 'bottom') {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w + 4, 1.6, 1.4), metal); bar.position.y = -4.2; h.add(bar)
      ;[-1, 1].forEach((k) => {
        const clip = new THREE.Mesh(new THREE.BoxGeometry(2.2, 3.4, 2.2), new THREE.MeshStandardMaterial({ color: '#2a2c31', roughness: 0.4, metalness: 0.6 }))
        clip.position.set(k * (w / 2 - 1), -6.2, 0); h.add(clip)
      })
    } else {
      const half = w / 2
      // shoulder arms follow the slope of the shoulders, slightly thicker in the middle
      h.add(tube([[-half, -8.5], [-half * 0.55, -5.6], [0, -3.6], [half * 0.55, -5.6], [half, -8.5]], 0.9, wood))
      ;[-1, 1].forEach((k) => { const tip = new THREE.Mesh(new THREE.SphereGeometry(1.05, 16, 12), wood); tip.position.set(k * half, -8.5, 0); h.add(tip) })
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.6, 12), metal); neck.position.y = -3.2; h.add(neck)
    }
    return h
  }

  function setProps(items, gender) {
    props.children.slice().forEach((c) => { props.remove(c); c.traverse((o) => o.geometry?.dispose?.()) })
    spinners.length = 0
    rackPick = []
    if (!items.length) return
    const railY = 215, s = 1, PER = 6, GAP = 17
    const chrome = metal
    ;[1].forEach((sx, side) => {
      const x = sx * 430, z0 = -170
      const len = PER * GAP + 40
      const rack = new THREE.Group()
      // chrome garment rack: top rail, two uprights, base bars on castors-like feet
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, len, 16), chrome)
      rail.rotation.x = Math.PI / 2; rail.position.set(0, railY, 0); rack.add(rail)
      ;[-1, 1].forEach((k) => {
        const zz = k * len / 2
        const up = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, railY - FLOOR_Y, 16), chrome); up.position.set(0, (railY + FLOOR_Y) / 2, zz); rack.add(up)
        const base = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 70, 12), chrome); base.rotation.z = Math.PI / 2; base.position.set(0, FLOOR_Y + 6, zz); rack.add(base)
        ;[-1, 1].forEach((j) => { const w = new THREE.Mesh(new THREE.SphereGeometry(3.2, 16, 12), new THREE.MeshStandardMaterial({ color: '#1a1b20', roughness: 0.4 })); w.position.set(j * 34, FLOOR_Y + 3.2, zz); rack.add(w) })
        const cap = new THREE.Mesh(new THREE.SphereGeometry(2.2, 16, 12), chrome); cap.position.set(0, railY, zz); rack.add(cap)
      })
      // soft spot on each rack so the clothes read in the dark
      const l = new THREE.SpotLight('#fff3e6', 2.2, 0, 0.42, 0.8, 0)
      l.position.set(x * 0.6, 470, z0 + 260); l.target.position.set(x, 120, z0)
      props.add(l, l.target)
      rack.position.set(x, 0, z0)
      props.add(rack)
      const list = items.slice(side * PER, side * PER + PER)
      list.forEach((item, i) => {
        const { g, S } = dressStd(gender, item, { scale: s })
        g.scale.z = 0.42                                       // no body inside: the garment hangs flat
        const bottom = item.group === 'bottom'
        const holder = new THREE.Group()
        holder.add(hanger(bottom ? 'bottom' : 'top', bottom ? 34 : (S.m.shoulder + 4) * s))
        const topOfGarment = bottom ? 0.62 * S.H : 0.8 * S.H
        g.position.y = (bottom ? -7.5 : -6.5) - topOfGarment * s
        holder.add(g)
        // hanger plane is perpendicular to the rail; the hook's inner curve sits on the rail
        holder.position.set(x - 2.2, railY - 2.6, z0 + len / 2 - 26 - i * GAP)
        holder.rotation.y = 0
        holder.traverse((o) => { o.userData.rackId = item.id })
        realOnHanger(holder, item, gender, g, { top: bottom ? -7.5 : -6.5, scale: s })
        rackPick.push(holder)
        props.add(holder)
        spinners.push({ o: holder, base: 0, amp: 0.025, sp: 0.4 + i * 0.11 })
      })
    })
  }

  // face-out wall display: garments on waterfall arms either side of the sign (visible in the first view)
  const wall = new THREE.Group(); root.add(wall)
  function setWall(items, gender) {
    wall.children.slice().forEach((c) => { wall.remove(c); c.traverse((o) => o.geometry?.dispose?.()) })
    if (!items.length) return
    const s = 1, armY = 232, wallZ = -592
    ;[-1, 1].forEach((k, side) => {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(200, 3, 3), metal); bar.position.set(k * 245, armY + 4, wallZ); wall.add(bar)
      for (let i = 0; i < 3; i++) {
        const item = items[(side * 3 + i) % items.length]
        const x = k * (172 + i * 72)
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 34, 12), metal); arm.rotation.x = Math.PI / 2; arm.position.set(x, armY, wallZ + 17); wall.add(arm)
        const { g, S } = dressStd(gender, item, { scale: s })
        g.scale.z = 0.4
        const bottom = item.group === 'bottom'
        const holder = new THREE.Group()
        holder.add(hanger(bottom ? 'bottom' : 'top', bottom ? 34 : (S.m.shoulder + 4) * s))
        g.position.y = (bottom ? -7.5 : -6.5) - (bottom ? 0.62 : 0.8) * S.H * s
        holder.add(g)
        holder.position.set(x - 2.2, armY - 2.4, wallZ + 30)
        wall.add(holder)
        realOnHanger(holder, item, gender, g, { top: bottom ? -7.5 : -6.5, scale: s })
      }
    })
    const l = new THREE.SpotLight('#fff3e6', 2.4, 0, 0.55, 0.8, 0); l.position.set(0, 520, -300); l.target.position.set(0, 170, wallZ); wall.add(l, l.target)
  }

  // ---- two all-glass display wardrobes at the sides of the stage (seen when you rotate the view).
  //      A warm light is always on inside; click one to fly to it and open it, click a garment to try it on.
  const WD_POS = [[-480, -60, Math.PI / 2 - 0.28], [480, -60, -(Math.PI / 2 - 0.28)]]
  const wds = WD_POS.map(([x, z, ry]) => {
    const group = new THREE.Group(); group.position.set(x, FLOOR_Y, z); group.rotation.y = ry; root.add(group)
    return { group, doors: [], k: 0, target: 0, items: [], light: null, strip: null }
  })
  let pulling = null
  const W = 170, Hh = 235, D = 62
  const glassFront = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0, metalness: 0, transparent: true, opacity: 0.025, envMapIntensity: 0.35, depthWrite: false, side: THREE.DoubleSide })
  const glassBack = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.1, transparent: true, opacity: 0.03, envMapIntensity: 0.3, depthWrite: false, side: THREE.DoubleSide })
  const frameM = new THREE.MeshStandardMaterial({ color: '#1a1b20', roughness: 0.35, metalness: 0.8 })
  // fake volumetric light cone: bright at the lamp, fading towards the garment and at the edges
  const coneMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    uniforms: { strength: { value: 0.16 }, color: { value: new THREE.Color('#ffe6c2') } },
    vertexShader: 'varying float vY; varying vec3 vN; varying vec3 vV; void main(){ vY = uv.y; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    // NB: every pow() input is clamped to [0,1]. With MSAA a GPU may evaluate varyings slightly outside the
    // triangle (vY < 0); pow(negative) is NaN, and bloom smears a NaN pixel into big black rectangles.
    fragmentShader: 'uniform float strength; uniform vec3 color; varying float vY; varying vec3 vN; varying vec3 vV; void main(){ float d = clamp(abs(dot(normalize(vN), normalize(vV))), 0.0, 1.0); float y = clamp(vY, 0.0, 1.0); float a = clamp(strength * pow(y, 1.4) * pow(d, 1.6), 0.0, 1.0); gl_FragColor = vec4(color * a, a); }',
  })
  const brassM = new THREE.MeshStandardMaterial({ color: '#c8a15a', roughness: 0.3, metalness: 1 })
  const glowTex = (fn) => {
    const cv = document.createElement('canvas'); cv.width = 128; cv.height = 256
    const x = cv.getContext('2d'), img = x.createImageData(128, 256)
    for (let j = 0; j < 256; j++) for (let i = 0; i < 128; i++) {
      const v = Math.max(0, Math.min(1, fn(i / 127, 1 - j / 255))) * 255, o = (j * 128 + i) * 4
      img.data[o] = v; img.data[o + 1] = v; img.data[o + 2] = v; img.data[o + 3] = 255
    }
    x.putImageData(img, 0, 0)
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t
  }
  const sm = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
  const backGlow = new THREE.MeshBasicMaterial({ color: '#ffd7a6', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0.22,
    map: glowTex((u, v) => sm(0, 0.22, u) * sm(1, 0.78, u) * (0.18 + 0.82 * sm(0.05, 0.75, v)) * (1 - 0.25 * sm(0.85, 1, v))) })
  const shelfGlow = new THREE.MeshBasicMaterial({ color: '#ffd7a6', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0.16,
    map: glowTex((u, v) => sm(0, 0.15, u) * sm(1, 0.85, u) * sm(0, 0.3, v) * sm(1, 0.7, v)) })
  function buildWardrobe(wd, items, gender) {
    const G = wd.group
    G.children.slice().forEach((c) => { G.remove(c); c.traverse((o) => o.geometry?.dispose?.()) })
    wd.doors = []; wd.items = []; wd.k = 0; wd.target = 0
    const cab = (o) => { o.userData.wdCab = true; return o }
    const bar = (w, h, d, x, y, z, m = frameM) => { const b = cab(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)); b.position.set(x, y, z); G.add(b); return b }
    const pane = (w, h, x, y, z, ry, m) => { const g = cab(new THREE.Mesh(new THREE.PlaneGeometry(w, h), m)); g.position.set(x, y, z); g.rotation.y = ry; G.add(g); return g }
    // slim metal frame (vertical + horizontal edges), solid top and plinth, glass everywhere else
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bar(3, Hh, 3, sx * (W / 2 - 1.5), Hh / 2, sz * (D / 2 - 1.5))
    bar(W, 8, D, 0, Hh - 4, 0); bar(W, 10, D, 0, 5, 0)
    pane(W - 6, Hh - 18, 0, Hh / 2, -D / 2 + 1, 0, glassBack)
    for (const sx of [-1, 1]) pane(D - 6, Hh - 18, sx * (W / 2 - 1), Hh / 2, 0, Math.PI / 2, glassFront)
    // backlight: a warm additive glow behind the clothes that fades out to the edges and the bottom,
    // so the cabinet reads bright inside but stays see-through (and lights nothing outside)
    const back = cab(new THREE.Mesh(new THREE.PlaneGeometry(W - 8, Hh - 20), backGlow)); back.position.set(0, Hh / 2, -D / 2 + 2.5); G.add(back)
    const shelf = cab(new THREE.Mesh(new THREE.PlaneGeometry(W - 8, D - 8), shelfGlow)); shelf.rotation.x = -Math.PI / 2; shelf.position.set(0, 10.2, 0); G.add(shelf)
    const kick = new THREE.Mesh(new THREE.BoxGeometry(W - 8, 0.8, 0.8), wd.strip || new THREE.MeshBasicMaterial({ color: hdr('#ffd9a0', 1.2) }))
    kick.position.set(0, 2, D / 2 + 0.5); G.add(kick)
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, W - 10, 16), metal); rail.rotation.z = Math.PI / 2; rail.position.set(0, Hh - 26, 0); G.add(rail)
    // warm interior light: top LED strip, two vertical strips, and a point light
    wd.strip = new THREE.MeshBasicMaterial({ color: hdr('#ffd9a0', 0.9) })
    const top = new THREE.Mesh(new THREE.BoxGeometry(W - 12, 1.2, 2), wd.strip); top.position.set(0, Hh - 10, D / 2 - 8); G.add(top)
    // downlight from the top of the cabinet onto the clothes; its cone and range stay inside the wardrobe
    wd.cones = []
    items.slice(0, 5).forEach((item, i, arr) => {
      const { g, S } = dressStd(gender, item, { scale: 0.8 })
      g.scale.z = 0.8 * 0.42
      const bottom = item.group === 'bottom'
      const holder = new THREE.Group()
      holder.add(hanger(bottom ? 'bottom' : 'top', bottom ? 28 : (S.m.shoulder + 4) * 0.8))
      g.position.y = (bottom ? -7.5 : -6.5) - (bottom ? 0.62 : 0.8) * S.H * 0.8
      holder.add(g)
      holder.position.set(-W / 2 + 25 + i * ((W - 50) / Math.max(1, arr.length - 1)), Hh - 28.5, 2)
      holder.rotation.y = 0.5
      holder.userData.base = holder.position.clone()
      holder.traverse((o) => { o.userData.wdId = item.id })
      // the garment is lit from within the cabinet only: a warm self-glow instead of a real light
      g.traverse((o) => { if (o.isMesh && o.material?.color) { o.material = o.material.clone(); o.material.emissive = o.material.color.clone().lerp(new THREE.Color('#ffe9c8'), 0.35).multiplyScalar(0.42) } })
      realOnHanger(holder, item, gender, g, { top: bottom ? -7.5 : -6.5, scale: 0.8 })
      G.add(holder); wd.items.push(holder)
      // round downlight above this garment with a soft conical beam
      const lx = holder.position.x
      const puck = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.4, 0.9, 32), new THREE.MeshBasicMaterial({ color: hdr('#fff1d8', 1.6) }))
      puck.position.set(lx, Hh - 8.6, 4); G.add(puck)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(3.9, 0.45, 8, 32), frameM); ring.rotation.x = Math.PI / 2; ring.position.set(lx, Hh - 8.4, 4); G.add(ring)
      const coneH = Hh - 9 - 55
      const cone = new THREE.Mesh(new THREE.ConeGeometry(17, coneH, 48, 1, true), coneMat.clone())
      cone.position.set(lx, Hh - 9 - coneH / 2, 4); G.add(cone); wd.cones.push(cone)
    })
    // two glass doors with slim brass edges, hinged at the sides
    ;[-1, 1].forEach((k) => {
      const pivot = new THREE.Group(); pivot.position.set(k * (W / 2 - 2), 0, D / 2); G.add(pivot)
      const dw = W / 2 - 3
      const gl = cab(new THREE.Mesh(new THREE.PlaneGeometry(dw, Hh - 18), glassFront)); gl.position.set(-k * dw / 2, Hh / 2, 0); pivot.add(gl)
      wd.doors.push({ pivot, k })
    })
  }
  function setWardrobes(lists, gender) { wds.forEach((wd, i) => buildWardrobe(wd, lists[i] || [], gender)) }
  function wardrobeOpen(i, open) { wds.forEach((wd, j) => { wd.target = j === i && open ? 1 : 0 }) }
  // a straight-on view of wardrobe i, close enough to pick a garment comfortably
  function wardrobeView(i, fit = 1.3) {
    const G = wds[i].group, n = new THREE.Vector3(Math.sin(G.rotation.y), 0, Math.cos(G.rotation.y))
    const c = G.position.clone().add(new THREE.Vector3(0, 125, 0))
    const c2 = G.position.clone().add(new THREE.Vector3(0, Hh * 0.52, 0))
    return { pos: c2.clone().addScaledVector(n, 470 * fit).add(new THREE.Vector3(0, 12, 0)), target: c2 }
  }
  let hoverItem = null
  function hoverWardrobe(id) {
    wds.forEach((wd) => wd.items.forEach((h) => {
      const on = !!id && h.children.some((c) => c.userData.wdId === id)
      if (h !== pulling?.h) { h.position.z = h.userData.base.z + (on ? 12 : 0); h.rotation.y = on ? 0.15 : 0.5 }
    }))
    hoverItem = id
  }
  function pullOut(id, done) {
    for (const wd of wds) {
      const h = wd.items.find((x) => x.userData.base && x.children.some((c) => c.userData.wdId === id))
      if (h) { pulling = { h, t0: performance.now(), done }; return }
    }
    done?.()
  }

  // three alternatives on lit plinths behind the hero - click one to swap it in
  const ALT_POS = [[-125, -470, 0], [185, -330, 0]]               // one either side of the hero
  const altLights = ALT_POS.map(([x, z, lift]) => {
    const l = new THREE.SpotLight('#fff1e0', 2.6, 0, 0.3, 0.75, 0)
    l.position.set(x * 0.85, 430, z + 230); l.target.position.set(x, 80 + lift, z)
    l.castShadow = false
    root.add(l, l.target)
    return l
  })
  // the side stands show the real look (the same sharp cut-out as the stage figure), not the rough 3D stand-in;
  // the 3D figure stays only until the picture arrives (or if it is not made yet)
  let altCards = []
  function photoStand(holder, fig, item, gender, i) {
    const Hc = gender === 'female' ? 160 : 172
    const url = `/api/products/${item.id}/stand.webp${item.fit?.size ? `?size=${encodeURIComponent(item.fit.size)}` : ''}`
    const im = new Image()
    im.onload = () => {
      if (!holder.parent) return
      const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height
      const g = cv.getContext('2d'); g.drawImage(im, 0, 0)
      const px = g.getImageData(0, 0, cv.width, cv.height), D = px.data       // a touch dimmer than the hero, lit from above
      for (let y = 0; y < cv.height; y++) {
        const t = y / cv.height, f = 0.74 + 0.1 * Math.exp(-(((t - 0.34) / 0.36) ** 2)) - 0.08 * Math.max(0, t - 0.7)
        for (let x = 0, o = y * cv.width * 4; x < cv.width; x++, o += 4) { D[o] *= f; D[o + 1] *= f; D[o + 2] = Math.min(255, D[o + 2] * f * 1.02) }
      }
      g.putImageData(px, 0, 0)
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.NoColorSpace; tex.anisotropy = 8
      const hp = Hc * 1.08, wp = hp * (im.width / im.height)
      const card = new THREE.Mesh(new THREE.PlaneGeometry(wp, hp), new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.04, toneMapped: false }))
      card.position.y = Hc * 0.5
      card.layers.set(1)                                   // drawn after the room's tone mapping, like the stage figure
      card.userData.altId = item.id
      const shTex = (() => {
        const c = document.createElement('canvas'); c.width = c.height = 64
        const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 2, 32, 32, 32)
        gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64)
        return new THREE.CanvasTexture(c)
      })()
      const sh = new THREE.Mesh(new THREE.PlaneGeometry(Hc * 0.4, Hc * 0.18), new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false }))
      sh.rotation.x = -Math.PI / 2; sh.position.y = 0.3
      holder.remove(fig); fig.traverse((o) => o.geometry?.dispose?.())
      holder.add(card, sh)
      altCards.push(card)
      const sp = spinners.find((s) => s.o === holder); if (sp) sp.amp = 0
      holder.rotation.y = 0
    }
    im.src = url
  }
  function faceCamera(cam) {                              // the pictures always face the viewer, like the stage figure
    altCards.forEach((c) => {
      const p = c.parent?.getWorldPosition(new THREE.Vector3())
      if (p) c.rotation.y = Math.atan2(cam.x - p.x, cam.z - p.z)
    })
  }
  function setAlternatives(items, gender, { buildFigure, finish, skin, tag }) {
    altCards = []
    altGroup.children.slice().forEach((c) => { altGroup.remove(c); c.traverse((o) => { o.geometry?.dispose?.(); o.element?.remove() }) })
    pickables = []
    items.slice(0, ALT_POS.length).forEach((item, i) => {
      const [x, z, lift] = ALT_POS[i]
      const { g, B, S } = dressStd(gender, item)
      const holder = new THREE.Group()
      const fig = buildFigure(B, { finish, skin, female: gender === 'female' })
      // neutral base layer so the figure is dressed
      const baseG = item.group !== 'bottom'
        ? { group: 'bottom', category: 'base', fit_type: 'regular', colour: '#2b2e36', regions: {} }
        : { group: 'top_knit', category: 'base_tshirt', fit_type: 'regular', colour: '#eeece6', regions: {} }
      if (item.group !== 'dress') {
        const bm = fabricMaterial(baseG.group === 'bottom' ? 'cotton_twill' : 'cotton_jersey', baseG.colour)
        buildGarment(B, baseG, 'garment', { base: true }).meshes.forEach((m) => { m.material = bm; fig.add(m) })
      }
      fig.add(g)
      const pedH = 8 + lift
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(36, 38, pedH, 64), new THREE.MeshPhysicalMaterial({ color: '#15161c', roughness: 0.3, clearcoat: 1 }))
      ped.position.y = -pedH / 2; ped.receiveShadow = true
      const ringMat = new THREE.MeshBasicMaterial({ color: hdr('#ffffff', 1.5), transparent: true, opacity: 0.35 })
      const ring = new THREE.Mesh(new THREE.TorusGeometry(37.5, 0.5, 8, 120), ringMat)
      ring.rotation.x = Math.PI / 2; ring.position.y = -0.6
      holder.add(fig, ped, ring)
      photoStand(holder, fig, item, gender, i)
      holder.position.set(x, FLOOR_Y + pedH, z)
      holder.scale.setScalar(0.92)
      holder.userData = { altId: item.id, ringMat }
      holder.traverse((o) => { o.userData.altId = item.id })
      // floating label (clickable)
      const el = tag(item, i)
      holder.userData.tag = el
      const label = new CSS2DObject(el)
      label.position.set(0, S.H * 1.08, 0)
      holder.add(label)
      altGroup.add(holder)
      pickables.push(holder)
      spinners.push({ o: holder, base: x > 0 ? -0.3 : 0.3, amp: 0.45, sp: 0.16 + i * 0.03 })
    })
  }
  function hover(id) {
    pickables.forEach((h) => {
      const on = h.userData.altId === id
      h.userData.ringMat.opacity = on ? 1 : 0.35
      h.userData.ringMat.color.copy(hdr(on ? '#ffb020' : '#ffffff', on ? 3 : 1.5))
      h.userData.tag?.classList.toggle('show', on)
    })
  }

  // ---- preset colours (blend between snapshots)
  let from = null
  const signCol = new THREE.Color().copy(sign.mat.color)
  const snap = () => ({ sign: signCol.clone(), top: bgMat.uniforms.top.value.clone(), bottom: bgMat.uniforms.bottom.value.clone(), led: ledMat.color.clone(), panel: panelMats[0].color.clone(), floor: floorMat.color.clone() })
  function begin() { from = snap() }
  function blend(P, k) {
    const f = from || snap()
    bgMat.uniforms.top.value.copy(f.top).lerp(new THREE.Color(P.bgTop), k)
    bgMat.uniforms.bottom.value.copy(f.bottom).lerp(new THREE.Color(P.bgBottom), k)
    scene.fog.color.copy(bgMat.uniforms.bottom.value)
    ledMat.color.copy(f.led).lerp(hdr(P.led, 4), k)
    haloMat.color.copy(ledMat.color).multiplyScalar(0.4)
    panelMats.forEach((m) => m.color.copy(f.panel).lerp(hdr(P.panel, P.panelK ?? 1.1), k))
    floorMat.color.copy(f.floor).lerp(new THREE.Color(P.floor), k)
    signCol.copy(f.sign || signCol).lerp(hdr(P.led, 1.4), k)
  }

  function update(t) {
    bgMat.uniforms.time.value = t
    gridMat.uniforms.time.value = t
    // neon flickers on during the entrance, then hums gently
    const on = Math.min(1, Math.max(0, (t - 0.6) / 1.4))           // fades in smoothly, then stays steady
    sign.mat.color.copy(signCol).multiplyScalar(on)
    const pulse = 0.85 + 0.15 * Math.sin(t * 2.2)
    led.scale.setScalar(1)
    haloMat.opacity = 0.35 + 0.25 * pulse
    spinners.forEach((s) => { s.o.rotation.y = s.base + Math.sin(t * s.sp) * s.amp })
    // wardrobe doors ease towards their target; the interior light brightens as they open
    wds.forEach((wd) => {
      wd.k += (wd.target - wd.k) * 0.06
      wd.doors.forEach(({ pivot, k }) => { pivot.rotation.y = k * wd.k * 1.95 })
      wd.cones?.forEach((c, i) => { c.material.uniforms.strength.value = (0.42 + 0.18 * wd.k) * (0.9 + 0.1 * Math.sin(t * 2 + i * 1.3)) })
      if (wd.strip) wd.strip.color.copy(hdr('#ffd9a0', 2.2 + wd.k))
      wd.items.forEach((h, i) => { if (h !== pulling?.h) h.rotation.z = Math.sin(t * 1.3 + i) * 0.015 * wd.k })
    })
    if (pulling) {
      const { h, t0, done } = pulling, a = Math.min(1, (performance.now() - t0) / 900)
      const e = 1 - Math.pow(1 - a, 3)
      h.position.set(h.userData.base.x, h.userData.base.y + 6 * e, h.userData.base.z + 80 * e)
      h.rotation.y = 0.5 * (1 - e)
      if (a >= 1) { pulling = null; setTimeout(() => { h.position.copy(h.userData.base); h.rotation.y = 0.5 }, 400); done?.() }
    }
  }

  return {
    root, reflector, setProps, setWall, setAlternatives, faceCamera, hover, begin, blend, update, altLights,
    get pickables() { return pickables },
    get rackPickables() { return rackPick },
    get wardrobes() { return wds.map((w) => w.group) },
    openWardrobeIndex() { return wds.findIndex((w) => w.target > 0) },
    setWardrobes, wardrobeOpen, wardrobeView, pullOut, hoverWardrobe,
    dispose() { disposables.forEach((d) => d.dispose?.()); sign.tex.dispose(); reflector?.dispose?.(); scene.remove(root) },
  }
}
