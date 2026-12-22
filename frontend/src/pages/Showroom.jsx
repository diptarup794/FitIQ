import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { ArrowLeft, Camera, ChevronLeft, ChevronRight, DoorOpen, Info, PackageCheck, Sparkles, Truck, X } from 'lucide-react'
import { api, pct, rangeText, roomText } from '../api'
import { go, useApp } from '../App.jsx'
import { LABEL, STATUS_COLOR, WORD, buildBody, buildGarment, garmentLength } from '../components/Avatar3D.jsx'
import { FINISHES, applyPrint, fabricMaterial, printFromVision } from '../components/showroom/fabric.js'
import { SKIN_TONES, buildFigure, skinMaterial } from '../components/showroom/figure.js'
import { bodyAsset, bodyGeometry, buildBodyGarment, fitBody, loadBodyAsset } from '../components/bodyMesh.js'
import { SIDE, useStill } from '../components/StaticLook.jsx'
import { PRESETS, createRig, studioEnvironment } from '../components/showroom/lighting.js'
import { HERO_LAYER, TIER, createPost, detectTier } from '../components/showroom/post.js'
import { buildStage } from '../components/showroom/stage.js'
import { Tweens, ease } from '../components/showroom/tween.js'
import TourGuide from '../components/showroom/TourGuide.jsx'
import Wardrobe from '../components/showroom/Wardrobe.jsx'
import './showroom.css'

const V = THREE.Vector3
const COLOURWAYS = ['#f5f1e8', '#1f2a44', '#7a1f2b', '#2f5d50', '#c9a227', '#e46a8b', '#5b4b8a']
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const STD_BODY = {
  male: { height: 176, m: { chest: 100, waist: 86, hip: 98, shoulder: 44, sleeve: 60, neck: 39, thigh: 56, inseam: 80 } },
  female: { height: 163, m: { chest: 90, waist: 74, hip: 98, shoulder: 38, sleeve: 55, neck: 33, thigh: 56, inseam: 76 } },
}

// Camera shots. `fit` (>= 1) scales distances so the whole body fits the free area between the panels.
function shotFor(name, H, group, fit = 1.3) {
  const ty = group === 'bottom' ? 0.4 : 0.56
  const d = (k) => H * k * fit
  switch (name) {
    case 'front': return { pos: new V(0, H * 0.58, d(2.15)), target: new V(0, H * 0.5, 0) }
    case 'side': return { pos: new V(d(2.15), H * 0.58, 0), target: new V(0, H * 0.5, 0) }
    case 'back': return { pos: new V(0, H * 0.6, -d(2.15)), target: new V(0, H * 0.5, 0) }
    case 'wardrobe': return { pos: new V(-40, 150, 130), target: new V(-300, 112, -300) }
    case 'portrait': return { pos: new V(H * 0.12, H * 0.93, H * 0.6), target: new V(0, H * 0.915, 0) }
    case 'detail': return { pos: new V(H * 0.5, H * (ty + 0.12), H * 1.35), target: new V(0, H * ty, 0) }
    default: return { pos: new V(d(0.16), H * 0.62, d(2.32)), target: new V(0, H * 0.535, 0) }
  }
}

// stage grade: the studio picture is evenly lit; on the stage the spot is above - a touch brighter on the upper
// body, falling off gently to the feet and the sides, a little more contrast so it reads against the dark room
function gradeCanvas(cv) {
  const g = cv.getContext('2d')
  const px = g.getImageData(0, 0, cv.width, cv.height), D = px.data, W2 = cv.width, H2 = cv.height
  const fy = new Float32Array(H2), fx = new Float32Array(W2)
  for (let y = 0; y < H2; y++) { const t = y / H2; fy[y] = 0.8 + 0.14 * Math.exp(-(((t - 0.34) / 0.36) ** 2)) - 0.1 * Math.max(0, t - 0.7) }
  for (let x = 0; x < W2; x++) { const u = (x / W2 - 0.5) * 2; fx[x] = 1 - 0.12 * u * u }
  const curve = new Float32Array(256)                // gentle S-curve around mid grey
  for (let v = 0; v < 256; v++) { const t = v / 255; curve[v] = 255 * (t + 0.22 * t * (1 - t) * (2 * t - 1) * 2) }
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
    const o = (y * W2 + x) * 4
    if (!D[o + 3]) continue
    const f = fy[y] * fx[x]
    D[o] = curve[D[o]] * f; D[o + 1] = curve[D[o + 1]] * f; D[o + 2] = Math.min(255, curve[D[o + 2]] * f * 1.02)
  }
  g.putImageData(px, 0, 0)
}

export default function Showroom({ id }) {
  const { profile, role, notify, refreshProfile, session, setDesigner } = useApp()
  useEffect(() => { setDesigner?.(true) }, [])
  const mount = useRef(null)
  const S = useRef({})                     // three.js state (not React state)
  const [tier, setTier] = useState(detectTier)
  const [catalog, setCatalog] = useState(null)
  const [d, setD] = useState(null)
  const [sel, setSel] = useState(null)
  const [mode, setMode] = useState('garment')
  const preset = 'studio'                      // Studio lighting only
  const [finish, setFinishRaw] = useState('human')      // the model finish choice was removed: the figures are photographs
  const [skin, setSkinRaw] = useState(() => localStorage.getItem('fitiq.showroom.skin') || SKIN_TONES[2])
  const setFinish = (f) => { localStorage.setItem('fitiq.showroom.finish', f); setFinishRaw(f) }
  const setSkin = (c) => { localStorage.setItem('fitiq.showroom.skin', c); setSkinRaw(c) }
  const [cur, setCur] = useState(id)
  // Face photo on the model: built (POST /api/cv/face + figure.js faceDecal) but switched OFF for now - decision pending.
  const FACE_PHOTO_ENABLED = false
  const faceKey = `fitiq.face.${profile?.id || 'guest'}`
  const [face, setFace] = useState(null)
  const [faceTex, setFaceTex] = useState(null)
  const [faceBusy, setFaceBusy] = useState(false)
  useEffect(() => { try { setFace(JSON.parse(localStorage.getItem(faceKey)) || null) } catch { setFace(null) } }, [faceKey])
  useEffect(() => {
    if (!face?.image) { setFaceTex(null); return }
    new THREE.TextureLoader().load(face.image, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; setFaceTex(t) })
  }, [face?.image])
  const uploadFace = async (file) => {
    setFaceBusy(true)
    try {
      const r = await api.faceTexture(file)
      if (!r.ok) { notify(r.reason); return }
      const f = { image: r.image, eyes: r.eyes, mouth_y: r.mouth_y, skin: r.skin, hair: r.hair }
      try { localStorage.setItem(faceKey, JSON.stringify(f)) } catch { /* storage full: keep for this session only */ }
      setFace(f); setFinish('human'); notify('Face applied to your model - saved only on this device')
    } catch (e) { notify(e.message) } finally { setFaceBusy(false) }
  }
  const removeFace = () => { localStorage.removeItem(faceKey); setFace(null) }
  useEffect(() => { setCur(id) }, [id])
  const [colour, setColour] = useState(null)
  const [partnerId, setPartnerId] = useState('')
  const [partner, setPartner] = useState(null)
  const [spin, setSpin] = useState(false)
  const [whyOpen, setWhyOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(true)
  const [fps, setFps] = useState(null)
  const [reaction, setReaction] = useState(null)
  const [wardrobe, setWardrobe] = useState(null)        // null | { focus }

  // ---------------------------------------------------------------- data
  useEffect(() => { api.catalog(profile?.id).then((r) => setCatalog(r.products)).catch(() => setCatalog([])) }, [profile?.id])
  const gender = profile?.gender || d?.product?.gender || 'male'
  const pid = cur || catalog?.find((p) => p.gender === gender && p.group !== 'bottom')?.id
  useEffect(() => {
    if (!pid) return
    let live = true
    setD(null); setColour(null); setPartnerId(''); setPartner(null)
    api.product(pid, profile?.id, profile?.city).then((r) => {
      if (!live) return
      setD(r)
      setSel(r.recommendation?.recommended || r.product.sizes[Math.floor(r.product.sizes.length / 2)].label)
    })
    return () => { live = false }
  }, [pid, profile?.id])
  useEffect(() => {
    if (!partnerId) { setPartner(null); return }
    api.product(partnerId, profile?.id, profile?.city).then((r) => setPartner(r))
  }, [partnerId])

  const product = d?.product
  const rec = d?.recommendation
  const P = PRESETS[preset]
  const sameGender = useMemo(() => (catalog || []).filter((p) => p.gender === (product?.gender || gender)), [catalog, product?.gender, gender])
  const partners = useMemo(() => (product && product.group !== 'dress' ? sameGender.filter((p) => (product.group === 'bottom') !== (p.group === 'bottom') && p.group !== 'dress') : []), [sameGender, product])
  // the photo-real garment (the same painted look as the product page: one per product, every size derived from it)
  const [assetTick, setAssetTick] = useState(0)
  const ownBody = !!(product && profile && profile.gender === product.gender)
  const lookBody = ownBody ? { m: Object.fromEntries(Object.entries(profile.measurements).map(([k, v]) => [k, profile.fused?.[k]?.value ?? v.value])), height: profile.height, gender: profile.gender } : null
  const sizeLabels = (rec?.sizes || product?.sizes || []).map((s) => s.label)
  const sourceSize = rec?.recommended || sizeLabels[Math.floor(sizeLabels.length / 2)]
  const garmentFor = (label) => product && ({ group: product.group, category: product.category, colour: product.vision?.colour_hex || product.colour_hex, fit_type: product.fit_type, length: garmentLength(product, label), vision: product.vision, print: printFromVision(product.vision),
    regions: Object.fromEntries((rec?.regions_by_size?.[label] || []).map((r) => [r.region, { status: r.display || r.status, ease: r.ease, flare: r.flare }])) })
  const still = useStill({ productId: product?.id, sourceSize, forms: d?.forms, gender: product?.gender, garmentFor })
  const looks = useMemo(() => {
    return sameGender.filter((p) => p.id !== product?.id).sort((a, b) => (b.fit?.p_good ?? 0) - (a.fit?.p_good ?? 0)).slice(0, 10)
  }, [sameGender, product?.id])

  // three alternatives to show behind the hero: same category first, then same kind (top / bottom / dress), best fit first
  const alts = useMemo(() => {
    if (!product) return []
    const kind = (p) => (p.group === 'bottom' ? 'bottom' : p.group === 'dress' ? 'dress' : 'top')
    const score = (p) => (p.category === product.category ? 2 : kind(p) === kind(product) ? 1 : 0) + (p.fit?.p_good ?? 0.5)
    return sameGender.filter((p) => p.id !== product.id && (kind(p) === kind(product) || p.category === product.category))
      .sort((a, b) => score(b) - score(a)).slice(0, 2)
  }, [sameGender, product?.id])

  const swap = (newId) => {
    if (!newId || newId === pid) return
    history.replaceState(null, '', `#/showroom/${newId}`)
    setCur(newId)
    const item = catalog?.find((p) => p.id === newId)
  }
  S.current.swap = swap
  const [wdOpen, setWdOpen] = useState(false)
  const [wdTip, setWdTip] = useState(null)                      // hover details for a garment in the wardrobe
  S.current.onWdHover = setWdTip
  const flyTo = ({ pos, target }, ms = 1500) => {
    const st = S.current
    setSpin(false)
    const p0 = st.camera.position.clone(), t0 = st.controls.target.clone()
    st.tweens.add(ms, (k) => { st.camera.position.lerpVectors(p0, pos, k); st.controls.target.lerpVectors(t0, target, k) }, { key: 'cam', easing: ease.inOutCubic })
  }
  S.current.openWardrobe = (i = 0) => {
    const st = S.current
    if (!st.stage) return
    if (st.stage.openWardrobeIndex() === i) { st.stage.wardrobeOpen(i, false); setWdOpen(false); shot('full'); return }
    st.stage.wardrobeOpen(i, true); setWdOpen(i + 1); flyTo(st.stage.wardrobeView(i, st.fit || 1.3))
  }
  S.current.tryFromWardrobe = (id) => {
    const st = S.current
    st.stage.pullOut(id, () => {
      swap(id)
      setTimeout(() => { st.stage.wardrobeOpen(-1, false); setWdOpen(false); shot('full') }, 250)
    })
  }

  // Keep the model centred in the free area between the panels (camera view offset) and record how much room there is.
  const frameView = () => {
    const st = S.current, el = mount.current
    if (!st.camera || !el) return
    const w = el.clientWidth, h = el.clientHeight, root = el.getBoundingClientRect()
    const q = (sel) => el.parentElement?.querySelector(sel)?.getBoundingClientRect()
    const mobile = w <= 900
    let L = 0, Rr = mobile ? w : w - 360, T = 66, Bt = h - (mobile ? 120 : 160)
    const left = null, panel = q('.sr-panel'), bottom = q('.sr-bottom'), bar = q('.sr-title')
    if (!mobile) {
      if (left) L = left.right - root.left
      if (panel) Rr = panel.left - root.left
      if (bottom) Bt = bottom.top - root.top
    } else {
      if (bottom) Bt = bottom.top - root.top
    }
    const fw = Math.max(120, Rr - L), fh = Math.max(160, Bt - T)
    st.camera.setViewOffset(w, h, -((L + Rr) / 2 - w / 2), -((T + Bt) / 2 - h / 2), w, h)
    st.camera.updateProjectionMatrix()
    st.fit = Math.max(1, (h / fh) * 1.04, (h * st.camera.aspect * 0.42) / fw)
  }
  useEffect(() => { const t = setTimeout(frameView, 60); return () => clearTimeout(t) }, [product?.id, panelOpen, tier])

  // ---------------------------------------------------------------- scene setup (re-created when quality tier changes)
  useEffect(() => {
    const el = mount.current
    const T = TIER[tier]
    const renderer = new THREE.WebGLRenderer({ antialias: T.samples === 0, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, T.dpr))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.setSize(el.clientWidth, el.clientHeight)
    el.appendChild(renderer.domElement)
    const labels = new CSS2DRenderer()
    Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    labels.setSize(el.clientWidth, el.clientHeight)
    el.appendChild(labels.domElement)

    const scene = new THREE.Scene()
    scene.environment = studioEnvironment(renderer)
    scene.environmentIntensity = 0.5
    const camera = new THREE.PerspectiveCamera(30, el.clientWidth / el.clientHeight, 5, 5000)
    camera.position.set(0, 320, 1500)
    const controls = new OrbitControls(camera, renderer.domElement)
    Object.assign(controls, { enablePan: false, enableRotate: false, enableZoom: false, enableDamping: true, dampingFactor: 0.06 })
    controls.target.set(0, 95, 0)

    const stage = buildStage(scene, { tier, renderer })

    // click / tap one of the alternatives behind the hero to swap it in
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2()
    ray.layers.enableAll()                               // the photo figures are on their own layer
    let down = null, hoverId = null, hoverQueued = false
    const pick = (e) => {
      const r = renderer.domElement.getBoundingClientRect()
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(ndc, camera)
      return ray.intersectObjects(stage.pickables, true).find((h) => h.object.userData.altId)?.object.userData.altId || null
    }
    const pickRack = () => ray.intersectObjects(stage.rackPickables, true).find((h) => h.object.userData.rackId)?.object.userData.rackId || null
    const pickWardrobe = () => {
      const groups = stage.wardrobes, hits = ray.intersectObjects(groups, true)
      if (!hits.length) return null
      const idx = (o) => { while (o && !groups.includes(o)) o = o.parent; return groups.indexOf(o) }
      const open = stage.openWardrobeIndex()
      const g = hits.find((x) => x.object.userData.wdId && idx(x.object) === open)
      if (g) return { id: g.object.userData.wdId }
      return { cabinet: idx(hits[0].object) }
    }
    const cv = renderer.domElement
    cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; S.current.dragX = e.clientX; S.current.dragU = S.current.pan || 0 })
    // drag sideways: the camera slides left / right along the store (towards the wardrobes), never around the model
    cv.addEventListener('pointermove', (e) => {
      if (!e.buttons || S.current.dragX == null || S.current.stage?.openWardrobeIndex() >= 0) return
      S.current.slide?.(S.current.dragU - (e.clientX - S.current.dragX) / (cv.clientWidth * 0.6))
    })
    window.addEventListener('pointerup', () => { if (S.current) S.current.dragX = null })
    cv.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 6) {
        const w = pickWardrobe()
        if (w?.id) S.current.tryFromWardrobe?.(w.id)                       // garment inside the open wardrobe
        else if (w && w.cabinet >= 0) S.current.openWardrobe?.(w.cabinet)   // the wardrobe itself: fly to it and open it
        else {
          const id = pick(e)
          if (id) S.current.swap?.(id)
        }
      }
      down = null
    })
    cv.addEventListener('pointermove', (e) => {
      if (e.buttons || e.pointerType === 'touch' || hoverQueued) return
      hoverQueued = true
      requestAnimationFrame(() => {
        hoverQueued = false
        const id = pick(e)
        if (id !== hoverId) { hoverId = id; stage.hover(id) }
        const w = pickWardrobe()
        const wid = w?.id || null
        if (wid !== S.current.wdHover) { S.current.wdHover = wid; stage.hoverWardrobe(wid) }
        S.current.onWdHover?.(wid ? { id: wid, x: e.clientX, y: e.clientY } : null)
        cv.style.cursor = id || w ? 'pointer' : ''
      })
    })
    const rig = createRig(scene, { shadows: T.shadows })
    const post = createPost(renderer, scene, camera, tier)
    const hero = new THREE.Group(); scene.add(hero)
    const tweens = new Tweens(); tweens.reduced = reduced()

    // scan ring used for entrances and size changes
    const scanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#19e3d2').multiplyScalar(3), transparent: true, opacity: 0, depthWrite: false })
    const scan = new THREE.Mesh(new THREE.TorusGeometry(32, 0.45, 8, 120), scanMat)
    scan.rotation.x = Math.PI / 2; scene.add(scan)

    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight
      renderer.setSize(w, h); labels.setSize(w, h); post.setSize(w, h)
      camera.aspect = w / h; camera.updateProjectionMatrix(); frameView()
    }
    const ro = new ResizeObserver(resize); ro.observe(el)

    const clock = new THREE.Clock()
    let raf, frames = 0, acc = 0
    // the hero model fades away while a wardrobe is open (the camera looks across the stage at it)
    let heroK = 1
    const fadeHero = (k) => {
      hero.visible = k > 0.01
      hero.traverse((o) => {
        if (o.isCSS2DObject) { o.visible = k > 0.98; return }
        if (!o.material) return
        for (const m of [].concat(o.material)) {
          // the full opacity: what the look set (o.userData.opFull: a look that arrived while the wardrobe was open
          // must not be remembered as invisible), otherwise what it had the first time it was faded
          if (m.userData.heroOp0 === undefined) { m.userData.heroOp0 = m.opacity; m.userData.tr0 = m.transparent }
          const full = o.userData.opFull ?? m.userData.heroOp0
          const tr = k < 0.999 ? true : m.userData.tr0
          if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true }
          m.opacity = full * k
        }
      })
    }
    const loop = () => {
      const dt = Math.min(clock.getDelta(), 0.1), t = clock.elapsedTime
      tweens.update()
      stage.update(t)
      const hk = stage.openWardrobeIndex() >= 0 ? 0 : 1
      if (heroK !== hk || hk < 1) {
        heroK = hk > heroK ? Math.min(1, heroK + dt * 2.2) : Math.max(0, heroK - dt * 2.6)
        fadeHero(heroK)
      }
      S.current.heroK = heroK
      if (S.current.card) S.current.card.rotation.y = Math.atan2(camera.position.x, camera.position.z)   // the picture faces the camera
      S.current.stage?.faceCamera(camera.position)
      controls.update()
      post.render()
      labels.render(scene, camera)
      frames++; acc += dt
      if (acc > 1.5) { S.current.onFps?.(Math.round(frames / acc)); frames = 0; acc = 0 }
      raf = requestAnimationFrame(loop)
    }
    loop()
    S.current = { ...S.current, renderer, scene, camera, controls, stage, rig, post, hero, tweens, scan, scanMat, labels, entered: false, garmentMeshes: [], key: null }
    S.current.onFps = setFps
    // re-apply preset instantly on (re)creation
    stage.begin(); stage.blend(PRESETS[S.current.preset || 'studio'], 1)
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); post.dispose(); stage.dispose()
      scene.traverse((o) => { o.geometry?.dispose?.() })
      renderer.dispose(); el.innerHTML = ''
      S.current = { preset: S.current.preset }
    }
  }, [tier])

  // ---------------------------------------------------------------- lighting presets
  useEffect(() => {
    const { rig, stage, tweens, post, renderer, scene } = S.current
    S.current.preset = preset
    if (!rig) return
    rig.begin(); stage.begin()
    const b0 = post.bloom.strength, e0 = renderer.toneMappingExposure, n0 = scene.environmentIntensity
    const entering = !S.current.entered
    tweens.add(entering ? 2200 : 1200, (k) => {
      rig.blend(P, k); stage.blend(P, k)
      post.bloom.strength = b0 + (P.bloom - b0) * k
      renderer.toneMappingExposure = e0 + (P.exposure - e0) * k
      scene.environmentIntensity = n0 + (P.env - n0) * k
      S.current.scanMat.color.copy(new THREE.Color(P.led).multiplyScalar(3))
    }, { key: 'preset' })
  }, [preset, tier])

  // ---------------------------------------------------------------- background props from the catalog
  useEffect(() => {
    const { stage } = S.current
    if (!stage || !catalog || !product) return
    const altIds = new Set(alts.map((a) => a.id))
    const others = sameGender.filter((p) => p.id !== product.id && !altIds.has(p.id))
    const byChoice = (a, b) => (b.category === product.category) - (a.category === product.category) || (b.group === product.group) - (a.group === product.group)
    const tops = others.filter((p) => p.group !== 'bottom').sort(byChoice), bottoms = others.filter((p) => p.group === 'bottom').sort(byChoice)
    const fill = (list, n) => (list.length ? Array.from({ length: n }, (_, k) => list[k % list.length]) : [])
    // men: a rack of premium suits on one side; women: their chosen category first, then the rest of the womenswear
    stage.setProps([], product.gender)                       // the side wardrobes replace the open racks
    const rest = others.sort(byChoice)
    stage.setWardrobes([rest.slice(0, 5), rest.slice(5, 10).length ? rest.slice(5, 10) : rest.slice(0, 5)], product.gender)   // catalogue clothes only
    stage.setAlternatives(alts, product.gender, {
      buildFigure, finish, skin,
      tag: (item) => {
        const el = document.createElement('button')
        el.className = 'sr-alt-tag'
        el.innerHTML = `<span class="sw" style="background:${item.colour_hex}"></span><span><b>${item.short_name}</b><small>${item.fit?.size ? `Your size ${item.fit.size} · ${Math.round(item.fit.p_good * 100)}% fit` : item.brand}</small></span><em>⇄ Swap</em>`
        el.onclick = (e) => { e.stopPropagation(); S.current.swap?.(item.id) }
        el.onpointerenter = () => stage.hover(item.id)
        el.onpointerleave = () => stage.hover(null)
        return el
      },
    })
  }, [catalog, product?.id, tier, finish, skin])

  // ---------------------------------------------------------------- hero: the still "On you" picture, standing on the plinth
  // The same photo-real picture as the product page (the product in the shopper's size on a body graded to that size),
  // cut out with the try-on model's person matte. It always faces the camera; the camera only slides left and right.
  useEffect(() => {
    const st = S.current
    if (!st.hero || !product) return
    const form = d?.forms?.[sourceSize]
    const token = (st.heroToken = (st.heroToken || 0) + 1)
    const clear = () => st.hero.children.slice().forEach((c) => { st.hero.remove(c); c.traverse((o) => { o.geometry?.dispose?.(); o.material?.map?.dispose?.(); o.material?.dispose?.(); if (o.element) o.element.remove() }) })
    if (!still.url || !form) return                       // keep the current look on stage until the new one is ready
    const H = form.height
    const load = (url) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url })
    // the 2x sharpened cut-out (server, alpha included); the plain picture + matte if it is not there
    const src = still.hd ? load(still.hd).then((img) => [img, null]).catch(() => Promise.all([load(still.url), still.matte ? load(still.matte) : null]))
      : Promise.all([load(still.url), still.matte ? load(still.matte) : null])
    src.then(([img, matte]) => {
      if (st.heroToken !== token) return
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height
      const g = cv.getContext('2d')
      g.drawImage(img, 0, 0)
      if (matte) {                                       // alpha = the person matte
        const m = document.createElement('canvas'); m.width = cv.width; m.height = cv.height
        const mg = m.getContext('2d'); mg.drawImage(matte, 0, 0, cv.width, cv.height)
        const md = mg.getImageData(0, 0, cv.width, cv.height).data
        const px = g.getImageData(0, 0, cv.width, cv.height)
        for (let i = 0; i < px.data.length; i += 4) px.data[i + 3] = md[i]
        g.putImageData(px, 0, 0)
      }
      gradeCanvas(cv)
      // drawn after the room's tone mapping (post.js HeroPass): the texture's sRGB values go to the screen unchanged
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.NoColorSpace; tex.anisotropy = 8
      const hp = H * 1.08, wp = hp * (img.width / img.height)          // the picture's frame (mannequinShot.js shotCamera)
      const card = new THREE.Mesh(new THREE.PlaneGeometry(wp, hp), new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.04, toneMapped: false }))
      card.position.y = H * 0.5
      card.renderOrder = 2
      card.layers.set(HERO_LAYER)
      // separation from the busy wall: a soft shade behind the figure and a cool rim of light around it
      const glowTex = (() => {
        const c = document.createElement('canvas'), k = 0.25
        c.width = Math.round(cv.width * k); c.height = Math.round(cv.height * k)
        const x = c.getContext('2d')
        x.filter = 'blur(3px)'; x.drawImage(cv, 0, 0, c.width, c.height)
        x.globalCompositeOperation = 'source-in'; x.filter = 'none'; x.fillStyle = '#9fc4d8'; x.fillRect(0, 0, c.width, c.height)
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t
      })()
      const rim = new THREE.Mesh(new THREE.PlaneGeometry(wp * 1.018, hp * 1.01), new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.16, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending }))
      rim.position.set(0, -hp * 0.003, -1.5); rim.userData.noAO = true
      const shadeTex = (() => {
        const c = document.createElement('canvas'); c.width = 64; c.height = 128
        const x = c.getContext('2d'), gr = x.createRadialGradient(32, 52, 2, 32, 64, 64)
        gr.addColorStop(0, 'rgba(4,6,10,0.85)'); gr.addColorStop(0.55, 'rgba(4,6,10,0.55)'); gr.addColorStop(1, 'rgba(4,6,10,0)')
        x.fillStyle = gr; x.fillRect(0, 0, 64, 128)
        return new THREE.CanvasTexture(c)
      })()
      const shade = new THREE.Mesh(new THREE.PlaneGeometry(wp * 1.5, hp * 1.15), new THREE.MeshBasicMaterial({ map: shadeTex, transparent: true, depthWrite: false }))
      shade.position.set(0, hp * 0.02, -30); shade.userData.noAO = true
      card.add(shade, rim)
      const shadowTex = (() => {
        const c = document.createElement('canvas'); c.width = c.height = 128
        const x = c.getContext('2d'), gr = x.createRadialGradient(64, 64, 4, 64, 64, 64)
        gr.addColorStop(0, 'rgba(0,0,0,0.6)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(0, 0, 128, 128)
        return new THREE.CanvasTexture(c)
      })()
      const shadow = new THREE.Mesh(new THREE.PlaneGeometry(H * 0.42, H * 0.2), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }))
      shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.4
      // fit labels (Fit map view): pinned where each zone is in the picture, on the shopper's fit for the selected size
      if (mode === 'fitmap') {
        const regions = rec?.regions_by_size?.[sel] || []
        regions.forEach((r, i) => {
          const an = still.anchors?.[r.region]
          if (!an) return
          const side = SIDE[r.region] || 'l'
          const [fx, fy] = (side === 'l') === (an.l[0] <= an.r[0]) ? an.l : an.r
          const z = r.display || r.status
          const div = document.createElement('div')
          div.className = `sr-fittag still ${side} zone-${z}`
          div.innerHTML = `<i class="sr-num zone-${z}">${i + 1}</i><span><b>${LABEL[r.region] || r.region}</b><em>${r.flare ? 'flared' : WORD[z] || z}</em></span><strong>${roomText(r.ease, r.region, r.flare)}</strong>${!r.flare && r.window ? `<small>comfortable: ${rangeText(r.window[0], r.window[1], r.region)}</small>` : ''}`
          const obj = new CSS2DObject(div)
          obj.position.set((fx - 0.5) * wp, (0.5 - fy) * hp, 0.5)
          obj.center.set(side === 'l' ? 1 : 0, 0.5)
          card.add(obj)
        })
      }
      // crossfade: the previous look fades out while this one fades in (same picture - a size or view change - swaps at once)
      const same = st.cardUrl === still.url
      st.cardUrl = still.url
      if (same) clear()
      const old = st.hero.children.slice()
      old.forEach((o) => o.traverse((x) => { if (x.material) { x.material.transparent = true; x.userData.op0 = x.material.opacity } if (x.isCSS2DObject) x.element.remove() }))
      st.tweens.add(600, (k) => old.forEach((o) => o.traverse((x) => { if (x.material) x.material.opacity = (x.userData.op0 ?? 1) * (1 - k) })),
        { key: 'fadeout', done: () => old.forEach((o) => { st.hero.remove(o); o.traverse((x) => { x.geometry?.dispose?.(); x.material?.map?.dispose?.(); x.material?.dispose?.() }) }) })
      st.hero.add(shadow, card)
      st.card = card
      st.H = H; st.group = product.group
      const swapped = st.productId && st.productId !== product.id
      st.productId = product.id
      const sweep = (ms = 900) => st.tweens.add(ms, (k) => {
        st.scan.position.y = H * (0.02 + 0.98 * k)
        st.scan.scale.setScalar(0.9 + 0.25 * Math.sin(k * Math.PI))
        st.scanMat.opacity = Math.sin(k * Math.PI) * 0.9
      }, { key: 'scan', easing: ease.inOutCubic })
      const fadeSet = (k) => card.traverse((x) => { if (x.material) { x.userData.opFull ??= x.material.opacity; x.material.opacity = x.userData.opFull * k * (st.heroK ?? 1) } })
      fadeSet(same ? 1 : 0)
      if (!same) st.tweens.add(600, fadeSet, { key: 'fadein' })
      if (!st.entered) {                                 // entrance: the camera dollies in, the lights fade up
        st.entered = true
        frameView()
        const s = shotFor('full', H, product.group, st.fit)
        const p0 = st.camera.position.clone(), t0 = st.controls.target.clone().set(0, H * 0.75, 0)
        st.tweens.add(2600, (k) => { st.camera.position.lerpVectors(p0, s.pos, k); st.controls.target.lerpVectors(t0, s.target, k) }, { key: 'cam', easing: ease.inOutCubic })
        setTimeout(() => sweep(1400), 900)
      } else sweep()
    }).catch((e) => console.error(e))
  }, [product?.id, sel, mode, tier, still.url, still.matte, still.hd, still.anchors, rec])

  // colourway: tween the garment colour instead of rebuilding
  useEffect(() => {
    const { garmentMat, tweens } = S.current
    if (!garmentMat || !product) return
    const from = garmentMat.color.clone(), to = new THREE.Color(colour || product.colour_hex)
    tweens.add(500, (k) => { garmentMat.color.copy(from).lerp(to, k); garmentMat.sheenColor.copy(garmentMat.color).lerp(new THREE.Color('#ffffff'), 0.22) }, { key: 'colour' })
  }, [colour])

  const shot = (name) => {
    const st = S.current
    if (!st.camera || !st.H) return
    setSpin(false)
    const s = shotFor(name, st.H, st.group, st.fit)
    const p0 = st.camera.position.clone(), t0 = st.controls.target.clone()
    st.pan = 0
    st.tweens.add(1300, (k) => {
      st.camera.position.lerpVectors(p0, s.pos, k)
      st.controls.target.lerpVectors(t0, s.target, k)
    }, { key: 'cam', easing: ease.inOutCubic })
  }
  // slide the camera along the store: u = 0 the full look, -1 the left wardrobe, +1 the right one
  const slideTo = (u, ms = 0) => {
    const st = S.current
    if (!st.camera || !st.H || !st.stage) return
    u = Math.max(-1, Math.min(1, u))
    // a sideways track at the same distance, turning a little towards that side's wardrobe
    const full = shotFor('full', st.H, st.group, st.fit)
    const pos = full.pos.clone().add(new V(u * 260, 0, 0)), target = full.target.clone().add(new V(u * 380, 0, 0))
    st.pan = u
    if (!ms) { st.tweens.add(1, () => {}, { key: 'cam' }); st.camera.position.copy(pos); st.controls.target.copy(target); return }
    const p0 = st.camera.position.clone(), t0 = st.controls.target.clone()
    st.tweens.add(ms, (j) => { st.camera.position.lerpVectors(p0, pos, j); st.controls.target.lerpVectors(t0, target, j) }, { key: 'cam', easing: ease.inOutCubic })
  }
  S.current.slide = slideTo

  const capture = () => {
    const { renderer, post } = S.current
    if (!renderer) return
    post.render()
    const a = document.createElement('a')
    a.href = renderer.domElement.toDataURL('image/png')
    a.download = `FitIQ-showroom-${product?.id || 'look'}-${sel || ''}.png`
    a.click()
    notify('Look saved as an image')
  }

  const pickSize = (label) => {
    setSel(label)
  }

  // Tapu's hands: execute what the agent decided (size, fit map, camera, wardrobe, swap)
  const onAgentAction = (a) => {
    if (a.type === 'set_size' && product?.sizes?.some((x) => x.label === a.size)) setSel(a.size)
    else if (a.type === 'show_fitmap' && rec) { setMode('fitmap'); setPanelOpen(true) }
    else if (a.type === 'camera') (a.shot === 'detail' ? shot('detail') : shot('full'))
    else if (a.type === 'open_wardrobe') S.current.openWardrobe?.(a.side === 'right' ? 1 : 0)
    else if (a.type === 'swap_product') S.current.swap?.(a.id)
  }

  // proactive nudge: one helpful line per product when something deserves attention
  useEffect(() => {
    if (!rec || !product || !sel) return
    const key = `fitiq.nudge.${product.id}`
    if (sessionStorage.getItem(key)) return
    const st0 = d?.stock?.[rec.recommended]
    let msg = null
    if (rec.confidence === 'low') msg = `I'm not fully sure about your measurements for this one. Tap me and say "my chest is 98 cm" to sharpen it.`
    else if (rec.between_sizes && rec.alternate) msg = `You're between ${rec.recommended} and ${rec.alternate.label || rec.alternate}. Ask me "what about ${rec.alternate.label || rec.alternate}?" and I'll compare them on your body.`
    else if (st0 && !st0.in_stock_nearby && st0.nearest_in_stock) msg = `Heads-up: size ${rec.recommended} is sold out near you, but ${st0.nearest_in_stock.name} has it. Want me to reserve it?`
    if (!msg) return
    const t = setTimeout(() => { sessionStorage.setItem(key, '1'); setReaction(msg) }, localStorage.getItem('fitiq.tour.done') ? 4500 : 60000)
    return () => clearTimeout(t)
  }, [rec?.recommended, product?.id])

  const tourSteps = [
    { title: 'Hello!', mood: 'happy', action: () => shot('full'),
      text: () => `Hi${session?.name ? ' ' + session.name.split(' ')[0] : ''}! I'm Tapu, your FitIQ stylist. That's ${product?.short_name || 'it'} on stage in ${rec ? `your size, ${rec.recommended}` : 'a standard size'}, on a body graded to that size - the real fabric, as it sits.` },
    { title: 'Your size', target: '.sr-rec', action: () => setPanelOpen(true),
      text: () => rec ? `Your best size here is ${rec.recommended} - ${pct(rec.p_good)} likely to fit well. Tap any size and the fit map shows how it fits you, zone by zone.` : 'Create your Fit Profile and I will tell you your exact size.' },
    { title: 'Fit map', target: '.sr-view', mood: 'wow', action: () => { if (rec) { setMode('fitmap'); shot('detail') } },
      text: 'Fit map colours every zone: green fits well, amber is close to tight, blue is close to loose. The labels show the exact room in cm.' },
    { title: 'Why this size', target: '.sr-link', action: () => setWhyOpen(true),
      text: 'Curious why not the next size? I explain it in plain words - including how sure we are about your measurements.' },
    { title: 'Camera', target: '.sr-shots', action: () => {},
      text: 'Drag sideways or use the arrows to look along the shelves on either side, or jump to a close-up. The camera icon saves this look as a picture.' },
    { title: 'Swap & compare', mood: 'wow', action: () => shot('full'),
      text: 'See the two looks behind you? Hover or tap either one and it swaps onto your body, in your size.' },
    { title: 'Wardrobes', target: '.sr-wd-btn', action: () => {},
      text: 'Open the Wardrobe to browse everything else on the shelves - tap any piece to try it on.' },
    { title: 'Get it', target: '.sr-buy', mood: 'wow', action: () => shot('full'),
      text: 'Love it? Reserve your size at the nearest Pantaloons store or buy online. Tap me anytime to ask a question - I can check sizes, stock and fabrics, or replay this tour!' },
  ]


  const reserve = async (loc) => {
    if (!profile) { notify('Sign in as a customer to order'); return }
    const r = await api.reserve(profile.id, { product_id: product.id, size: sel, location: loc })
    notify(r.ok ? (r.channel === 'online' ? `Ordered size ${sel} online` : `Reserved size ${sel} at ${r.location_name}`) : r.reason)
    const fresh = await api.product(product.id, profile.id, profile.city); setD(fresh); refreshProfile()
  }

  const st = d?.stock?.[sel]
  const nearest = st?.nearest_in_stock
  const selSize = rec?.sizes?.find((s) => s.label === sel)

  return (
    <div className={`showroom preset-${preset}`}>
      <div ref={mount} className="sr-canvas" />
      {!S.current.entered && !product && <div className="sr-loading"><div className="spinner" /> Setting the stage…</div>}
      {product && (still.status === 'rendering' || still.status === 'pending') && (
        <div className="sr-putting glass"><div className="spinner" /> {still.provisional
          ? `Showing size ${still.shownSize} · finishing size ${sourceSize}…`
          : `Putting ${product.short_name} on the stage…`}</div>
      )}

      {wdOpen && wdTip && (() => {
        const it = catalog?.find((p) => p.id === wdTip.id)
        const root = mount.current?.getBoundingClientRect() || { left: 0, top: 0 }
        return (
          <div className="sr-wd-tip glass" style={{ left: wdTip.x - root.left + 16, top: wdTip.y - root.top + 16 }}>
            {it ? <>
              <b>{it.short_name}</b>
              <span>{it.brand} · ₹{it.price} · {it.fit_type} fit</span>
              <span>{it.fabric_composition}</span>
              {it.fit?.size && <em>Your size {it.fit.size} · {Math.round(it.fit.p_good * 100)}% likely to fit</em>}
              <span className="sr-wd-code">
                <img src={api.qrUrl(`/scan/${it.id}`)} width="74" height="74" alt="In-store QR" />
                <span><b>In-store QR</b>{it.barcode && <i>Barcode {it.barcode}</i>}<i>{it.id}</i></span>
              </span>
              <small>Click to try it on</small>
            </> : null}
          </div>
        )
      })()}
      {wdOpen && !wardrobe && (
        <div className="sr-wd-hint glass">
          Tap a garment to try it on
          <span className="sr-wd-sw">
            <button className={wdOpen === 1 ? 'on' : ''} onClick={() => S.current.openWardrobe?.(0)}>Left</button>
            <button className={wdOpen === 2 ? 'on' : ''} onClick={() => S.current.openWardrobe?.(1)}>Right</button>
          </span>
          <button onClick={() => setWardrobe({ focus: null })}>See all</button>
        </div>
      )}
      {wardrobe && (
        <Wardrobe items={sameGender.filter((p) => p.id !== product?.id)} focus={wardrobe.focus}
          onPick={(id) => { swap(id); shot('full') }} onClose={() => setWardrobe(null)} />
      )}

      {/* overlay UI: a grid so nothing overlaps (left controls | stage | product panel / bottom bar) */}
      <div className="sr-ui">
        {product && (
          <div className={`sr-panel glass ${panelOpen ? '' : 'closed'}`}>
            <button className="sr-toggle" onClick={() => setPanelOpen(!panelOpen)}>{panelOpen ? <X size={16} /> : <Sparkles size={16} />}</button>
            <div className="sr-title">
              <a href={product ? `#/product/${product.id}` : '#/shop'} className="sr-back"><ArrowLeft size={14} /> {product ? 'Product page' : 'Shop'}</a>
              <div className="sr-eyebrow"><Sparkles size={13} /> FitIQ Designer Showroom</div>
              {product && <>
                <h1 className="sr-name">{product.short_name}</h1>
                <div className="sr-sub">{product.brand} · ₹{product.price} · {product.fabric_composition}</div>
                <div className="sr-wd-code sr-qr">
                  <img src={api.qrUrl(`/scan/${product.id}`)} width="64" height="64" alt="In-store QR" />
                  <span><b>In-store QR</b>{product.barcode && <i>Barcode {product.barcode}</i>}<i>{product.id}</i><small>Scan in store to see your size</small></span>
                </div>
                {product.vision?.photo && (
                  <details className="sr-photo" open>
                    <summary>Original AW-26 product photo</summary>
                    <img src={product.vision.photo} alt={product.name} referrerPolicy="no-referrer" />
                  </details>
                )}
              </>}
            </div>
            {rec ? (
              <div className="sr-rec">
                <div className="sr-big">{rec.recommended}</div>
                <div><b>Your size</b><div className="sr-note">{pct(rec.p_good)} likely to fit well</div></div>
              </div>
            ) : <div className="sr-note">{role === 'customer' ? 'Create your Fit Profile to see your size.' : 'Showing a standard mannequin (no customer profile).'}</div>}

            <div className="sr-h">Size {sel && selSize ? `· ${sel} fits ${pct(selSize.p_good)}` : ''}</div>
            <div className="sr-sizes">
              {(rec?.sizes || product.sizes).map((s) => (
                <button key={s.label} className={`sr-size ${sel === s.label ? 'on' : ''} ${rec?.recommended === s.label ? 'best' : ''}`} onClick={() => pickSize(s.label)}>
                  <b>{s.label}</b>{s.p_good != null && <span>{pct(s.p_good)}</span>}
                </button>
              ))}
            </div>
            {rec?.why_not?.length > 0 && (
              <>
                <button className="sr-link" onClick={() => setWhyOpen(!whyOpen)}><Info size={13} /> Why {rec.recommended}, not {rec.why_not.map((w) => w.size).join(' / ')}?</button>
                {whyOpen && rec.why_not.map((w) => <p key={w.size} className="sr-why" onClick={() => setSel(w.size)}><b>{w.size}:</b> {w.text}</p>)}
              </>
            )}

            {looks.length > 0 && (
            <>
              <div className="sr-h">More looks that fit you</div>
              <div className="sr-looks-p">
                {looks.slice(0, 6).map((p) => (
                  <button key={p.id} className="sr-look-p" onClick={() => swap(p.id)} title={`Try ${p.short_name}`}>
                    <i style={{ background: p.colour_hex }} />
                    <span><b>{p.short_name}</b><small>{p.fit?.size ? `Your size ${p.fit.size} · ${Math.round(p.fit.p_good * 100)}%` : p.brand}</small></span>
                  </button>
                ))}
              </div>
            </>
          )}

          <div className="sr-h">View</div>
            <div className="sr-seg sr-view">
              <button className={mode === 'garment' ? 'on' : ''} onClick={() => setMode('garment')}>Garment</button>
              <button className={mode === 'fitmap' ? 'on' : ''} onClick={() => setMode('fitmap')} disabled={!rec}>Fit map</button>
            </div>

            <div className="sr-outfit">
            {false && partners.length > 0 && (
              <>
                <div className="sr-h">Complete the look</div>
                <select className="sr-select" value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
                  <option value="">Plain {product.group === 'bottom' ? 'tee' : 'trousers'}</option>
                  {partners.map((p) => <option key={p.id} value={p.id}>{p.short_name} · ₹{p.price}{p.fit?.size ? ` · your size ${p.fit.size}` : ''}</option>)}
                </select>
                {partner?.recommendation && <div className="sr-note">Paired in your size {partner.recommendation.recommended} ({pct(partner.recommendation.p_good)} fit)</div>}
              </>
            )}

            </div>
            {st && (
              <div className="sr-buy">
                {nearest && <button className="sr-btn" onClick={() => reserve(nearest.store_id)}><PackageCheck size={15} /> Reserve {sel} at {nearest.name || nearest.store_id}</button>}
                {st.online_qty > 0 && <button className="sr-btn alt" onClick={() => reserve('WH-ONLINE')}><Truck size={15} /> Buy online · {st.online_delivery_days} days</button>}
                {!nearest && !(st.online_qty > 0) && <div className="sr-note">Size {sel} is out of stock.</div>}
              </div>
            )}
          </div>
        )}
        <div className="sr-bottom">
          <div className="sr-tour-slot">
            {product && (
              <TourGuide steps={tourSteps} reaction={reaction} onAgentAction={onAgentAction} productId={product.id} productName={product.short_name} autoStart={!localStorage.getItem('fitiq.tour.done')}
                onDone={() => localStorage.setItem('fitiq.tour.done', '1')} />
            )}
          </div>
          <div className="sr-center">
            <div className="sr-dock glass">
            <div className="sr-shots">
              <button onClick={() => slideTo((S.current.pan || 0) - 0.5, 700)} title="Look left, along the shelves"><ChevronLeft size={15} /></button>
              {[['full', 'Full look'], ['detail', 'Close-up']].map(([k, l]) => (
                <button key={k} onClick={() => shot(k)}>{l}</button>
              ))}
              <button onClick={() => slideTo((S.current.pan || 0) + 0.5, 700)} title="Look right, along the shelves"><ChevronRight size={15} /></button>
              <span className="sr-sep" />
              <button onClick={capture} title="Save this look"><Camera size={15} /></button>
              <button className={`sr-wd-btn ${wdOpen ? 'on' : ''}`} onClick={() => (wdOpen ? S.current.openWardrobe?.(wdOpen - 1) : S.current.openWardrobe?.(0))} title="Open the wardrobes"><DoorOpen size={15} /> {wdOpen ? 'Close' : 'Wardrobe'}</button>
            </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
