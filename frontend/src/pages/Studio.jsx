import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { buildBody, buildGarment, loft } from '../components/Avatar3D.jsx'

/*
  Synthetic "phone photo" studio used to create demo users (demo/users/*).
  A batch script calls window.__studio.setup(person) then window.__studio.shot(yawDeg) for each view.
  People are synthetic (no real person's likeness); bodies come from ANSUR II measurements so the
  ground truth is known.
*/
const W = 720, Hpx = 1280

export default function Studio() {
  const mount = useRef(null)
  useEffect(() => {
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1.5)
    renderer.setSize(W, Hpx)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 0.95
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    mount.current.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#e9ece9')
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environmentIntensity = 0.5
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9a9182, 0.55))
    const key = new THREE.DirectionalLight(0xfff6ec, 2.0)
    key.position.set(160, 320, 260); key.castShadow = true
    key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 8
    Object.assign(key.shadow.camera, { left: -150, right: 150, top: 260, bottom: -30, near: 50, far: 900 })
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xe8f0ff, 0.6); fill.position.set(-220, 180, 160); scene.add(fill)
    // room: wall + floor
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(1200, 800), new THREE.MeshStandardMaterial({ color: '#e4e6e2', roughness: 0.95 }))
    wall.position.set(0, 300, -140); wall.receiveShadow = true; scene.add(wall)
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1200, 800), new THREE.MeshStandardMaterial({ color: '#cdbfae', roughness: 0.85 }))
    floor.rotation.x = -Math.PI / 2; floor.position.z = 200; floor.receiveShadow = true; scene.add(floor)
    const skirting = new THREE.Mesh(new THREE.BoxGeometry(1200, 10, 2), new THREE.MeshStandardMaterial({ color: '#f4f4f1' }))
    skirting.position.set(0, 5, -139); scene.add(skirting)
    const camera = new THREE.PerspectiveCamera(42, W / Hpx, 1, 3000)
    const person = new THREE.Group(); scene.add(person)

    const setup = (cfg) => {
      person.children.slice().forEach((c) => { person.remove(c); c.geometry?.dispose?.() })
      const H = cfg.height, female = cfg.gender === 'female'
      const B = buildBody(cfg.measurements, H, female)
      const skin = new THREE.MeshPhysicalMaterial({ color: cfg.skin, roughness: 0.55, sheen: 0.4, sheenColor: new THREE.Color('#ffd9c4'), clearcoat: 0.05 })
      const dark = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 })
      const add = (geo, mat = skin) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true; person.add(m); return m }
      add(loft(B.torsoRings, { sub: 5, capStart: true }))
      add(loft(B.headRings, { sub: 4, capEnd: true }))
      const s = B.sc
      // face: nose, ears, eyes, brows, lips (generic, not any real person)
      const sph = () => new THREE.SphereGeometry(1, 20, 14)
      const nose = add(sph()); nose.scale.set(1.15 * s, 2.0 * s, 1.5 * s); nose.position.set(0, 0.918 * H, 9.6 * s)
      ;[-1, 1].forEach((k) => {
        const ear = add(sph()); ear.scale.set(0.8 * s, 2.7 * s, 1.7 * s); ear.position.set(k * 7.5 * s, 0.925 * H, -0.4 * s)
        const eyeW = add(sph(), dark('#f4f1ea')); eyeW.scale.set(1.35 * s, 0.75 * s, 0.6 * s); eyeW.position.set(k * 3.1 * s, 0.931 * H, 8.75 * s)
        const iris = add(sph(), dark('#2b1d14')); iris.scale.set(0.62 * s, 0.62 * s, 0.4 * s); iris.position.set(k * 3.1 * s, 0.931 * H, 9.25 * s)
        const brow = add(sph(), dark(cfg.hair)); brow.scale.set(1.8 * s, 0.32 * s, 0.5 * s); brow.position.set(k * 3.2 * s, 0.943 * H, 8.95 * s)
      })
      const lips = add(sph(), dark(cfg.lips || '#9c5a4c')); lips.scale.set(2.2 * s, 0.55 * s, 0.7 * s); lips.position.set(0, 0.901 * H, 8.7 * s)
      // hair
      const hairMat = new THREE.MeshStandardMaterial({ color: cfg.hair, roughness: 0.75 })
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24, 0, Math.PI * 2, 0, Math.PI * 0.55), hairMat)
      cap.scale.set(8.3 * s, 7.6 * s, 10.4 * s); cap.position.set(0, 0.952 * H, -0.6 * s); cap.rotation.x = -0.18; cap.castShadow = true; person.add(cap)
      if (cfg.hairStyle === 'long') {
        const back = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), hairMat)
        back.scale.set(8.2 * s, 13 * s, 5.2 * s); back.position.set(0, 0.905 * H, -6 * s); back.castShadow = true; person.add(back)
      }
      if (cfg.hairStyle === 'bun') {
        const bun = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), hairMat)
        bun.scale.setScalar(3.6 * s); bun.position.set(0, 0.975 * H, -8.5 * s); person.add(bun)
      }
      B.arms.forEach((a) => {
        add(loft(a.rings, { sub: 4 })); add(loft(a.hand, { sub: 3, capEnd: true })); add(loft(a.thumb, { sub: 3, capEnd: true }))
        const d = add(new THREE.SphereGeometry(1, 32, 24)); d.scale.setScalar(a.deltoid.r); d.position.copy(a.deltoid.p)
      })
      const shoe = dark(cfg.shoes || '#f2f2f2')
      B.legs.forEach((l) => { add(loft(l.rings, { sub: 4 })); add(loft(l.foot, { sub: 3, capStart: true, capEnd: true }), shoe) })
      // fitted clothes (photo guidance: fitted clothing)
      // fitted tee, as the capture guide asks (about 3 cm room at chest, 2 cm at waist)
      const fitted = { chest: { ease: cfg.topEase ?? 3, status: 'good' }, waist: { ease: (cfg.topEase ?? 3) - 1, status: 'good' }, hip: { ease: 2, status: 'good' } }
      const top = { group: 'top_knit', category: 'base_tshirt', fit_type: 'slim', colour: cfg.top, regions: fitted, hemY: B.yc + 0.035 * H }
      const bottom = { group: 'bottom', category: 'base', fit_type: 'slim', colour: cfg.bottom, regions: {} }
      ;[...buildGarment(B, bottom, 'garment', { base: true, minGap: 0.55, seatExtra: 6 }).meshes, ...buildGarment(B, top, 'garment', { base: true, minGap: 0.6 }).meshes]
        .forEach((m) => { m.castShadow = true; m.receiveShadow = true; person.add(m) })
      person.userData.H = H
      return true
    }

    const shot = (yawDeg) => {
      const H = person.userData.H || 170
      person.rotation.y = THREE.MathUtils.degToRad(yawDeg)
      // phone held at chest height ~2.6 m away, slight downward tilt - like a friend taking the photo
      camera.position.set(0, H * 0.62, 265 + H * 0.35)
      camera.lookAt(0, H * 0.5, 0)
      renderer.render(scene, camera)
      return renderer.domElement.toDataURL('image/jpeg', 0.92)
    }
    window.__studio = { setup, shot, ready: true }
    return () => { delete window.__studio; renderer.dispose(); pmrem.dispose() }
  }, [])
  return <div ref={mount} style={{ width: W, height: Hpx }} />
}
