import { useEffect, useRef, useState } from 'react'
import { api, roomText } from '../api'
import { SHOT_VERSION, mannequinShots } from './mannequinShot.js'

/*
  "On you": one still, photo-real picture of the real AW-26 garment on a mannequin, with the shopper's fit for the
  selected size pinned onto it zone by zone (chest, waist, shoulders ...).

  The picture is the product in the shopper's recommended size X on a standard body graded to size X (the size
  system's measurements). The image try-on model (FASHN VTON, on the server) paints it once from a plain grey render
  and it is shared by every shopper of that size - so it is prepared ahead (scripts/08_precompute_looks.mjs), shows
  instantly and every picture can be checked before a shopper sees it. Switching sizes changes only the labels,
  which come straight from the fit engine for that size and this shopper.
*/

export const FIT_COLOURS = { good: '#1f9d63', snug: '#d9a514', tight: '#e8742c', roomy: '#79a9e0', loose: '#4a7fd0', short: '#9a6fd0', long: '#9a6fd0' }
export const FIT_WORDS = { good: 'good fit', snug: 'close to tight', roomy: 'close to loose', tight: 'tight', loose: 'loose', short: 'short', long: 'long' }
export const LABELS = { chest: 'Chest', waist: 'Waist', hip: 'Hip', shoulder: 'Shoulders', sleeve: 'Sleeve', thigh: 'Thigh', inseam: 'Leg length', length: 'Length' }
// which side of the picture each zone's label goes on, so labels never cross each other
export const SIDE = { shoulder: 'r', chest: 'l', waist: 'r', hip: 'l', sleeve: 'l', thigh: 'r', inseam: 'l', length: 'r' }

const sigOf = (body, g) => JSON.stringify({
  v: SHOT_VERSION, still: 1, form: 1, b: [body.gender, body.height, body.m],
  g: [g.group, g.category, g.fit_type, g.length, g.vision?.sleeve_t ?? null, Object.entries(g.regions || {}).map(([k, v]) => [k, v.ease]).sort()],
})

// the garment of `size` as worn on that size's graded body form (its fit drives the grey shape the model paints)
const formGarment = (garmentFor, form, size) => ({
  ...garmentFor(size),
  regions: Object.fromEntries((form.regions || []).map((r) => [r.region, { status: r.status, ease: r.ease, flare: r.flare }])),
})

export const MIN_LOADING_MS = 1500

export function useStill({ productId, sourceSize, forms, gender, garmentFor }) {
  const [st, setSt] = useState({ status: 'idle' })
  const run = useRef(0)
  const formsKey = JSON.stringify(forms || {})
  useEffect(() => {
    const form = forms?.[sourceSize]
    if (!form) return
    const id = ++run.current
    const alive = () => id === run.current
    let timer = null
    const prefetch = localStorage.getItem('fitiq.prefetchAll')       // batch preparation (scripts/08_precompute_looks.mjs):
    const prefetchOnly = prefetch === '1' || prefetch === 'rec'      // 'rec' = the shown size only, '1' = every size
    setSt({ status: 'rendering' })
    const shoot = async (size) => {
      const f = forms[size], body = { m: f.m, height: f.height, gender }, g = formGarment(garmentFor, f, size)
      const [front] = await mannequinShots({ measurements: body.m, height: body.height, gender, garment: g, yaws: [0] })
      return { front, sig: sigOf(body, g) }
    }
    ;(async () => {
      try {
        if (prefetchOnly) {                              // every size of the product, each on its own graded body
          for (const size of prefetch === 'rec' ? [sourceSize] : Object.keys(forms)) {
            const { front, sig } = await shoot(size)
            const r = await api.tryon(front.shot, productId, size, sig, true)
            ;(window.__fitiqKeys = window.__fitiqKeys || []).push({ pid: productId, size, key: r.key, shown: size === sourceSize })
          }
          window.__fitiqPrefetched = (window.__fitiqPrefetched || 0) + 1
          return
        }
        // instant: the library picture first (no rendering); the label anchors follow from the mannequin shot
        const t0 = Date.now()
        const quick = await api.tryonLookup(productId, sourceSize).catch(() => null)
        if (!alive()) return
        if (quick?.status === 'ready') {
          const shot = shoot(sourceSize)                   // the label anchors, worked out during the loading moment
          // a short "fitting" moment (1.5 s) before the look appears, so it reads as prepared for this shopper
          const img = new Image(); img.src = quick.hd || quick.url      // warm the browser cache meanwhile
          await new Promise((res) => { timer = setTimeout(res, Math.max(0, MIN_LOADING_MS - (Date.now() - t0))) })
          if (!alive()) return
          const { front } = await shot
          if (alive()) setSt({ ...quick, shownSize: quick.size, anchors: front.anchors })
          return
        }
        const { front, sig } = await shoot(sourceSize)
        if (!alive()) return
        let r = await api.tryon(front.shot, productId, sourceSize, sig)
        const started = Date.now()
        while (alive() && r.status === 'pending') {
          // the nearest size already made stands in at once; the exact picture replaces it when it is ready
          const fb = r.fallback
          setSt({ ...r, started, anchors: front.anchors, ...(fb ? { url: fb.url, matte: fb.matte, hd: fb.hd, shownSize: fb.size, provisional: true } : {}) })
          await new Promise((res) => { timer = setTimeout(res, 1000) })
          if (!alive()) return
          r = await api.tryonStatus(r.key)
        }
        if (alive()) setSt({ ...r, anchors: front.anchors, shownSize: r.size || sourceSize })
      } catch (e) {
        if (alive()) setSt({ status: 'failed', error: e.message })
      }
    })()
    return () => { run.current++; clearTimeout(timer) }
  }, [productId, sourceSize, formsKey])                  // eslint-disable-line react-hooks/exhaustive-deps
  return st
}

// SVG units: the picture (2:3) sits in the middle of a 1400 x 1500 board, labels in the margins either side
const W = 1400, H = 1500, IX = 200, IW = 1000, CW = 320, CH = 150

function placeLabels(regions, anchors) {
  const items = regions.filter((r) => anchors?.[r.region]).map((r) => {
    const side = SIDE[r.region] || 'l'
    const { l, r: rr } = anchors[r.region]
    const [fx, fy] = (side === 'l') === (l[0] <= rr[0]) ? l : rr          // the anchor on the label's side of the picture
    return { r, side, ax: IX + fx * IW, ay: fy * H, y: fy * H - CH / 2 }
  })
  for (const side of ['l', 'r']) {                     // keep labels on one side from overlapping
    const col = items.filter((i) => i.side === side).sort((a, b) => a.y - b.y)
    for (let k = 1; k < col.length; k++) col[k].y = Math.max(col[k].y, col[k - 1].y + CH + 14)
    for (let k = col.length - 2; k >= 0; k--) col[k].y = Math.min(col[k].y, col[k + 1].y - CH - 14)
    col.forEach((i) => { i.y = Math.max(8, Math.min(H - CH - 8, i.y)) })
  }
  return items
}

export default function StaticLook({ productId, sourceSize, size, forms, gender, garmentFor, regions, standard }) {
  const look = useStill({ productId, sourceSize, forms, gender, garmentFor })
  const [loaded, setLoaded] = useState(false)
  useEffect(() => { setLoaded(false) }, [look.url])

  const ready = !!look.url && (look.status === 'ready' || look.provisional)
  const items = ready && loaded ? placeLabels(regions || [], look.anchors) : []
  return (
    <div className="still-look">
      <svg viewBox={`0 0 ${W} ${H}`} className="still-svg" role="img" aria-label={`Size ${size} fit, zone by zone`}>
        <rect x="0" y="0" width={W} height={H} fill="#e9efed" />
        {ready && <image href={look.url} x={IX} y="0" width={IW} height={H} onLoad={() => setLoaded(true)} />}
        {items.map(({ r, side, ax, ay, y }) => {
          const status = r.display || r.status, c = FIT_COLOURS[status] || '#888'
          const cx = side === 'l' ? 14 : W - CW - 14, ex = side === 'l' ? cx + CW : cx
          return (
            <g key={r.region} className="still-tag">
              <line x1={ex} y1={y + CH / 2} x2={ax} y2={ay} stroke={c} strokeWidth="4" strokeLinecap="round" opacity="0.9" />
              <circle cx={ax} cy={ay} r="15" fill={c} stroke="#fff" strokeWidth="6" />
              <rect x={cx} y={y} width={CW} height={CH} rx="22" fill="#fff" stroke={c} strokeWidth="4" />
              <circle cx={cx + 32} cy={y + 40} r="12" fill={c} />
              <text x={cx + 56} y={y + 52} className="still-t1">{LABELS[r.region] || r.region}</text>
              <text x={cx + 24} y={y + 96} className="still-t2" fill={c === '#d9a514' ? '#9a7200' : c}>{FIT_WORDS[status] || status}</text>
              <text x={cx + 24} y={y + 134} className="still-t3">{r.flare ? 'hangs free' : roomText(r.ease, r.region)}</text>
            </g>
          )
        })}
      </svg>
      {!ready && (
        <div className="still-wait small">
          {look.status === 'failed' || look.status === 'unavailable'
            ? <span>The picture isn't available right now. The fit for size {size} is listed below.</span>
            : <div className="still-loading">
                <div className="still-loading-fig"><span className="still-loading-scan" /></div>
                <b>Fitting size {size} to your body…</b>
                <div className="still-loading-bar"><span /></div>
              </div>}
        </div>
      )}
      {ready && (
        <div className="still-note tiny">
          {look.provisional
            ? <><span className="spinner tiny-spin" />{` Showing size ${look.shownSize} while size ${sourceSize} is painted · labels show size ${size}`}</>
            : <>{`Size ${look.shownSize} on a size-${look.shownSize} body${standard || look.substitute ? '' : ', the closest to yours'}`}{size !== look.shownSize ? ` · labels show size ${size}` : ''}</>}
        </div>
      )}
    </div>
  )
}
