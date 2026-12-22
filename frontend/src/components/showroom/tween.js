// Tiny tween engine for the showroom (no external animation library needed).
export const ease = {
  linear: (t) => t,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outExpo: (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  outBack: (t) => { const c = 1.4; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2) },
}

export class Tweens {
  constructor() { this.list = []; this.reduced = false }
  // fn(k) is called with eased progress 0..1; returns a cancel function
  add(ms, fn, { easing = ease.inOutCubic, done, key } = {}) {
    if (key) this.list = this.list.filter((t) => t.key !== key)
    const t = { start: performance.now(), ms: this.reduced ? 1 : ms, fn, easing, done, key }
    this.list.push(t)
    return () => { this.list = this.list.filter((x) => x !== t) }
  }
  cancel(key) { this.list = this.list.filter((t) => t.key !== key) }
  update(now = performance.now()) {
    const cur = this.list
    this.list = []                       // done() / fn() may add new tweens while we iterate
    for (const t of cur) {
      const p = Math.min(1, Math.max(0, (now - t.start) / t.ms))
      t.fn(t.easing(p))
      if (p < 1) this.list.push(t)
      else t.done?.()
    }
  }
}
