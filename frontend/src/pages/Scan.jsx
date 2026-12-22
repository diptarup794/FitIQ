import { useEffect, useState } from 'react'
import { ArrowRight, MapPin, ScanLine } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'
import ProductArt from '../components/ProductArt.jsx'
import { ScanButton, parseFitiqCode } from '../components/QrScanner.jsx'
import { CustomerLoginForm } from './Login.jsx'

// Customer-facing landing page after scanning a shelf QR tag with their own phone.
export default function Scan({ id }) {
  const { profile, notify } = useApp()
  const [d, setD] = useState(null)
  const [err, setErr] = useState(null)

  useEffect(() => {
    setD(null); setErr(null)
    if (!id) return
    api.product(id, profile?.id, profile?.city).then(setD).catch((e) => setErr(e.message))
  }, [id, profile?.id])

  const onScan = (raw) => {
    const r = parseFitiqCode(raw)
    if (r.productId) go(`/scan/${r.productId}`)
    else notify('That QR is not a FitIQ code')
  }

  if (!id) return (
    <div className="card col" style={{ alignItems: 'flex-start', maxWidth: 560 }}>
      <h2>Scan a shelf tag</h2>
      <p className="small muted">Scan the FitIQ QR on any product tag to see your size instantly.</p>
      <ScanButton onResult={onScan} label="Scan shelf QR" />
    </div>
  )
  if (err) return <div className="banner bad">{err}</div>
  if (!d) return <div className="row"><div className="spinner" /> loading…</div>
  const { product: p, recommendation: rec, stock } = d
  const st = rec ? stock[rec.recommended] : null
  const nearest = st?.stores?.[0]

  return (
    <div className="col" style={{ gap: 14, maxWidth: 560, margin: '0 auto' }}>
      <div className="row small muted"><ScanLine size={15} /> Scanned in store · {p.id}</div>
      <div className="card row" style={{ gap: 14 }}>
        <div style={{ background: '#edf5f3', borderRadius: 12 }}><ProductArt product={p} size={100} /></div>
        <div className="col" style={{ gap: 4 }}>
          <span className="tiny muted">{p.brand} · {p.fit_type} fit</span>
          <h2 style={{ fontSize: 19 }}>{p.short_name}</h2>
          <b>₹{p.price.toLocaleString('en-IN')}</b>
        </div>
      </div>

      {rec ? (
        <>
          <div className="card" style={{ background: '#16130f', color: '#fff', textAlign: 'center' }}>
            <div className="tiny" style={{ opacity: .7 }}>YOUR SIZE ({profile.id})</div>
            <div style={{ fontSize: 56, fontWeight: 800, lineHeight: 1.1 }}>{rec.recommended}</div>
            <div>{pct(rec.p_good)} likely to fit well · {rec.confidence} confidence</div>
            {rec.alternate && <div className="small" style={{ opacity: .8, marginTop: 4 }}>Between sizes? Try {rec.alternate.label} too ({pct(rec.alternate.p_good)})</div>}
          </div>
          <div className="card">
            <p className="small">{rec.summary}</p>
            {nearest && (
              <div className="banner small" style={{ marginTop: 10, background: nearest.qty ? '#e2f3ea' : '#fbf0d7' }}>
                <MapPin size={15} /> {nearest.qty ? `${nearest.qty} in size ${rec.recommended} at ${nearest.name}` : `Size ${rec.recommended} is sold out at ${nearest.name}`}
                {!nearest.qty && st.nearest_in_stock ? ` - available at ${st.nearest_in_stock.name}` : ''}{!nearest.qty && st.online_qty ? `, ${st.online_qty} online` : ''} (simulated stock)
              </div>
            )}
          </div>
          <div className="row wrap">
            <button className="btn accent" onClick={() => go(`/product/${p.id}`)}>Full fit details <ArrowRight size={15} /></button>
            <ScanButton onResult={onScan} label="Scan another tag" />
          </div>
        </>
      ) : (
        <div className="card col">
          <h3>See your size for this product</h3>
          <p className="small muted">Sign in with your name and mobile number - no Fit ID needed.</p>
          <CustomerLoginForm compact onDone={() => notify('Signed in')} />
          <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => go('/onboard')}>New here? Create a Fit Profile</button>
        </div>
      )}
    </div>
  )
}
