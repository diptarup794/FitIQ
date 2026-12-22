import { useState, useEffect } from 'react'
import Avatar3D from './Avatar3D.jsx'
import { useRealLook } from './realLook.js'

/* The one "On you" view: the 3D mannequin in the selected size, wearing the real AW-26 garment. The try-on model
   paints the product once (source size, ~30 s the first time, cached afterwards); every size is then derived from
   that one picture in the browser, so switching sizes is instant. */
export default function TryOnView({ productId, sourceSize, body, garment, garmentFor, mode }) {
  const look = useRealLook({ productId, sourceSize, body, garmentFor, enabled: !!garment })
  const [applied, setApplied] = useState(false)
  const ready = look.status === 'ready'
  useEffect(() => { setApplied(false) }, [look.url])
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    if (look.status !== 'pending' && look.status !== 'rendering') return
    const t0 = look.started || Date.now()
    setSecs(0)
    const iv = setInterval(() => setSecs(Math.round((Date.now() - t0) / 1000)), 1000)
    return () => clearInterval(iv)
  }, [look.status, look.started])
  const busy = garment && mode === 'garment' && (look.status === 'rendering' || look.status === 'pending' || (ready && !applied))
  return (
    <div className={`tryon-view${busy ? ' tryon-wait' : ''}`}>
      <Avatar3D measurements={body.m} height={body.height} gender={body.gender} garment={garment} mode={mode}
        look={ready && mode === 'garment' ? { url: look.url, seg: look.seg, views: look.views } : null} lookGarment={sourceSize ? garmentFor(sourceSize) : null}
        onLook={setApplied} photoFront={false} />
      {busy && (
        <div className="tryon-badge small">
          <span className="spinner" />
          <span><b>Preparing the real look</b><br />{look.status === 'pending' && look.queue > 1 ? 'starting next…' : `about 15 s the first time${secs ? ` · ${secs}s` : ''} - then every size is instant`}</span>
        </div>
      )}
    </div>
  )
}
