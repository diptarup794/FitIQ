import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js'
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js'

// The stage figure is a photograph. It is drawn after the room's tone mapping, ambient-occlusion and bloom, so it keeps
// its true colours and crisp detail (those effects are for the 3D room and would grey, fog and speckle a photo).
export const HERO_LAYER = 1
class HeroPass extends Pass {
  constructor(scene, camera) { super(); this.scene = scene; this.camera = camera; this.needsSwap = false }
  render(renderer, writeBuffer, readBuffer) {
    const mask = this.camera.layers.mask, auto = renderer.autoClear, bg = this.scene.background, env = this.scene.environment
    this.camera.layers.set(HERO_LAYER)
    this.scene.background = null
    renderer.autoClear = false
    renderer.setRenderTarget(readBuffer)
    renderer.clearDepth()
    renderer.render(this.scene, this.camera)
    renderer.autoClear = auto; this.scene.background = bg; this.scene.environment = env
    this.camera.layers.mask = mask
  }
}

// Quality tier from the device: phones get 'low' (no reflections / AO), laptops 'medium', strong desktops 'high'.
export function detectTier() {
  return 'high'                                   // always the best quality
}

export const TIER = {
  low: { dpr: 1.25, shadows: 1024, reflector: false, ao: false, bloom: true, samples: 0 },
  medium: { dpr: 1.5, shadows: 2048, reflector: true, ao: false, bloom: true, samples: 4 },
  high: { dpr: 2, shadows: 2048, reflector: true, ao: true, bloom: true, samples: 4 },
}

export function createPost(renderer, scene, camera, tier) {
  const T = TIER[tier]
  const size = renderer.getSize(new THREE.Vector2())
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: T.samples })
  const composer = new EffectComposer(renderer, rt)
  composer.addPass(new RenderPass(scene, camera))
  let ao = null
  if (T.ao) {
    ao = new GTAOPass(scene, camera, size.x, size.y)
    ao.output = GTAOPass.OUTPUT.Default
    // GTAO renders every mesh into its depth/normal buffer. See-through things (glass panes, light cones,
    // halos, the neon sign) must not occlude, or AO paints dark blocks over whatever is behind them.
    const see = (m) => m && (m.depthWrite === false || (m.transparent && m.opacity < 0.5) || m.blending === THREE.AdditiveBlending)
    const base = ao.overrideVisibility.bind(ao)
    ao.overrideVisibility = function () {
      base()
      scene.traverse((o) => { if (o.isMesh && (o.userData.noAO || [].concat(o.material).some(see))) o.visible = false })
    }
    ao.blendIntensity = 0.75
    ao.updateGtaoMaterial({ radius: 14, distanceExponent: 1.5, thickness: 6, scale: 1, samples: 12 })
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 })
    composer.addPass(ao)
  }
  // safety net: replace any NaN / Inf pixel before bloom. One bad pixel otherwise spreads through the bloom
  // mip chain into large black rectangles (seen on real GPUs, not in software rendering).
  composer.addPass(new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
      void main(){ vec4 c = texture2D(tDiffuse, vUv);
        if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0, 0.0, 0.0, 1.0);
        gl_FragColor = vec4(clamp(c.rgb, 0.0, 64.0), clamp(c.a, 0.0, 1.0)); }`,
  }))
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.4, 0.5, 1.6)
  composer.addPass(bloom)
  composer.addPass(new OutputPass())
  composer.addPass(new HeroPass(scene, camera))
  composer.addPass(new ShaderPass(CopyShader))
  return {
    composer, bloom, ao,
    setSize(w, h) { composer.setSize(w, h); ao?.setSize(w, h) },
    render() { composer.render() },
    dispose() { composer.dispose(); rt.dispose() },
  }
}
