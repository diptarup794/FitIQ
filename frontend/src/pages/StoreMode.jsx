import { useEffect, useState } from 'react'
import { AlertTriangle, Camera, MapPin, ScanLine, Search, Shirt, UserRound, X } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'
import ProductArt from '../components/ProductArt.jsx'
import { Stacked } from '../components/charts.jsx'
import { RegionRow } from './Product.jsx'
import { ScanButton, parseFitiqCode } from '../components/QrScanner.jsx'
import ProductPicker from '../components/ProductPicker.jsx'

export default function StoreMode({ query, parts }) {
  const { meta, session, notify } = useApp()
  const isStaff = session?.role === 'staff'
  const [storeId, setStoreId] = useState(isStaff ? session.store_id : (localStorage.getItem('fitiq_store') || 'ST-KOL-01'))
  const [how, setHow] = useState('fit_id')
  const [code, setCode] = useState(query.code || '')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [productId, setProductId] = useState(query.product || '')
  const [catalog, setCatalog] = useState([])
  const [data, setData] = useState(null)
  const [err, setErr] = useState(null)
  const [sel, setSel] = useState(null)
  const [fbDone, setFbDone] = useState(null)

  useEffect(() => { api.catalog().then((r) => setCatalog(r.products)) }, [])
  useEffect(() => { if (!isStaff) localStorage.setItem('fitiq_store', storeId) }, [storeId])
  useEffect(() => { if (code && (parts[1] === 'lookup' || query.code)) lookup(code, productId, 'qr', query.sig) }, [])

  const show = (r) => { setData(r); setSel(r.recommendation?.recommended || null) }
  const lookup = async (c = code, pid = productId, method = 'fit_id', sig = undefined) => {
    setErr(null); setData(null); setFbDone(null)
    if (!c) return setErr('Enter or scan the customer\'s Fit ID.')
    try { show(await api.storeLookup(c.trim().toUpperCase(), pid || undefined, storeId, method, sig)) } catch (e) { setErr(e.message) }
  }
  const findByPhone = async (n = name, ph = phone, pid = productId) => {
    setErr(null); setData(null); setFbDone(null)
    if (!n || !ph) return setErr('Enter the customer\'s name and mobile number.')
    try { const r = await api.storeFind({ name: n, phone: ph, product_id: pid || undefined, store_id: storeId }); show(r); setCode(r.profile.id) } catch (e) { setErr(e.message) }
  }
  const reload = (pid = productId) => data?.profile && lookup(data.profile.id, pid, 'fit_id')
  const onScan = (raw) => {
    const r = parseFitiqCode(raw)
    if (r.profileCode) { setCode(r.profileCode); setHow('fit_id'); lookup(r.profileCode, r.productId || productId, 'qr', r.sig || undefined) }
    else if (r.productId || r.barcode) {
      const prod2 = r.productId ? catalog.find((x) => x.id === r.productId) : catalog.find((x) => x.barcode === r.barcode || (x.eans || []).includes(r.barcode))
      if (!prod2) { setErr(r.barcode ? `Barcode ${r.barcode} isn't in the FitIQ catalog.` : `Unknown product ${r.productId}.`); return }
      setErr(null)
      setProductId(prod2.id)
      notify(`Scanned: ${prod2.name}`)
      if (data?.profile) reload(prod2.id)
    } else setErr('That code is not a FitIQ QR code or product barcode.')
  }
  const trial = async (overall) => {
    const r = await api.feedback(data.profile.id, { product_id: productId, size: sel, overall, channel: 'store' })
    setFbDone(r); notify('Trial feedback saved to the customer\'s profile'); reload()
  }

  const store = meta?.stores?.find((s) => s.id === storeId)
  const rec = data?.recommendation
  const prof = data?.profile
  const prod = catalog.find((p) => p.id === productId)
  const stockSel = data?.stock?.[sel]
  const here = stockSel?.stores.find((s) => s.store_id === storeId)

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row between wrap">
        <div><span className="kicker">Store associate · {isStaff ? session.subject : 'admin view'}</span><h1 style={{ marginTop: 6 }}>Store mode</h1></div>
        <div className="row"><MapPin size={16} />
          {isStaff ? <b>{store?.name} · {store?.city}</b> : (
            <select className="input" style={{ width: 280 }} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              {(meta?.stores || []).map((s) => <option key={s.id} value={s.id}>{s.name} · {s.city}</option>)}
            </select>
          )}
        </div>
      </div>
      <div className="card col" style={{ gap: 12 }}>
        <div className="row between wrap">
          <div className="seg">
            <button className={how === 'fit_id' ? 'on' : ''} onClick={() => setHow('fit_id')}>Fit ID</button>
            <button className={how === 'name_phone' ? 'on' : ''} onClick={() => setHow('name_phone')}>Name + phone</button>
          </div>
          <ScanButton onResult={onScan} label="Scan customer QR / product" />
        </div>
        <div className="grid" style={{ gridTemplateColumns: how === 'fit_id' ? '1fr 1.7fr auto' : '1fr 1fr 1.7fr auto', alignItems: 'end' }}>
          {how === 'fit_id' ? (
            <div className="field"><label><UserRound size={13} /> Customer Fit ID</label><input className="input mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="FIT-XXXXX" /></div>
          ) : (
            <>
              <div className="field"><label><UserRound size={13} /> Customer name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="first name is enough" /></div>
              <div className="field"><label>Mobile number</label><input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit mobile" /></div>
            </>
          )}
          <div className="field"><label><Shirt size={13} /> Product - search, or scan its barcode / shelf QR</label>
            <div className="row wrap" style={{ gap: 6 }}>
              <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                <ProductPicker products={catalog.filter((p) => !prof || p.gender === prof.gender)} value={productId}
                  onChange={(id) => { setProductId(id); if (data?.profile) reload(id) }} />
              </div>
              <ScanButton onResult={onScan} mode="product" label="Scan product" />
            </div>
          </div>
          <button className="btn accent" onClick={() => (how === 'fit_id' ? lookup() : findByPhone())}><Search size={16} /> Find customer</button>
        </div>
        <div className="row wrap small">
          <span className="muted">Demo customers:</span>
          <button className="btn ghost sm" onClick={() => { setHow('name_phone'); setName('Aarav'); setPhone('9000000001'); setProductId('PF-MSH-001'); findByPhone('Aarav', '9000000001', 'PF-MSH-001') }}>Aarav · 9000000001 · slim shirt</button>
          <button className="btn ghost sm" onClick={() => { setHow('name_phone'); setName('Meera'); setPhone('9000000002'); setProductId('PF-WKU-001'); findByPhone('Meera', '9000000002', 'PF-WKU-001') }}>Meera · 9000000002 · kurta</button>
          <button className="btn ghost sm" onClick={() => { setHow('name_phone'); setName('Rohan'); setPhone('9000000003'); findByPhone('Rohan', '9000000003', '') }}>Rohan · 9000000003 (Fit-ID look-up off)</button>
          <button className="btn ghost sm" onClick={() => { setHow('fit_id'); setCode('FIT-DEMO4'); lookup('FIT-DEMO4', productId) }}>FIT-DEMO4</button>
        </div>
        <span className="tiny muted">Scanning the customer's Fit Profile QR, or entering the name + mobile they tell you, gives you access for this visit. A typed Fit ID only works if the customer has enabled look-up by Fit ID. Every lookup is recorded against your employee ID in the customer's access log.</span>
      </div>
      {err && <div className="banner bad"><AlertTriangle size={18} />{err}</div>}

      {prof && (
        <div className="grid" style={{ gridTemplateColumns: '300px minmax(0,1fr)', alignItems: 'start' }}>
          <div className="card col">
            <div className="row between"><b className="mono">{prof.id}</b><span className="pill good" title={data?.access?.basis}>{data?.access?.method === 'qr' ? 'QR shown' : data?.access?.method === 'name_phone' ? 'name + mobile given' : 'access allowed'}</span></div>
            <span><b>{prof.account?.name || prof.nickname}</b> <span className="tiny muted mono">{prof.account?.phone_masked}</span></span>
            <span className="small muted">{prof.height} cm · prefers <b>{prof.preference}</b> fit · {prof.capture?.variant === 'basic' ? 'height/weight estimate' : 'photo measurements'}</span>
            <table className="tbl">
              <tbody>{['chest', 'waist', 'hip', 'shoulder', 'inseam'].filter((k) => prof.measurements[k]).map((k) => (
                <tr key={k}><td style={{ textTransform: 'capitalize' }}>{k}</td><td className="mono">{prof.measurements[k].value.toFixed(1)} cm</td><td className="tiny muted">±{(prof.measurements[k].high - prof.measurements[k].value).toFixed(1)}</td></tr>
              ))}</tbody>
            </table>
            {(prof.offsets?.upper || prof.offsets?.lower) && <span className="tiny muted">Learned comfort: upper {prof.offsets?.upper?.mean ?? 0} cm, lower {prof.offsets?.lower?.mean ?? 0} cm extra room</span>}
            <span className="tiny muted">{data?.access?.basis}{data?.access?.valid_hours ? ` · access for this visit (${data.access.valid_hours} h)` : ''}. Logged to the customer's access log.</span>
          </div>
          <div className="col" style={{ gap: 14 }}>
            {!rec && <div className="card small muted">Choose or scan a product to see the customer's size.</div>}
            {rec && prod && (
              <div className="card">
                <div className="row" style={{ gap: 16, alignItems: 'flex-start' }}>
                  <div style={{ background: '#edf5f3', borderRadius: 12 }}><ProductArt product={prod} size={110} /></div>
                  <div className="col" style={{ flex: 1, gap: 6 }}>
                    <span className="tiny muted">{prod.brand} · {prod.id} · <span className="mono">{prod.barcode}</span></span>
                    <h2>{prod.short_name}</h2>
                    <div className="row wrap"><span className="pill dark" style={{ fontSize: 15, padding: '6px 12px' }}>Bring size {rec.recommended}</span><span className={`pill ${rec.confidence === 'high' ? 'good' : 'warn'}`}>{pct(rec.p_good)} fit · {rec.confidence}</span>
                      {rec.alternate && <span className="pill blue">also try {rec.alternate.label} ({pct(rec.alternate.p_good)})</span>}</div>
                    <p className="small">{rec.summary}</p>
                  </div>
                </div>
                <div className="divider" />
                <div className="grid g2">
                  <div className="col" style={{ gap: 2 }}>
                    {rec.sizes.map((s) => {
                      const q = data.stock[s.label]?.stores.find((x) => x.store_id === storeId)?.qty ?? 0
                      return (
                        <div key={s.label} className={`sizebar ${sel === s.label ? 'sel' : ''}`} style={{ gridTemplateColumns: '40px 1fr 46px 74px' }} onClick={() => setSel(s.label)}>
                          <span className="lbl">{s.label}</span><Stacked small={s.p_too_small} good={s.p_good} large={s.p_too_large} />
                          <span className="mono small">{pct(s.p_good)}</span>
                          <span className={`pill ${q ? 'good' : 'bad'}`}>{q ? `${q} here` : 'none here'}</span>
                        </div>
                      )
                    })}
                  </div>
                  <div>{(rec.regions_by_size[sel] || []).map((r) => <RegionRow key={r.region} r={r} />)}</div>
                </div>
              </div>
            )}
            {rec && stockSel && (
              <div className="card">
                <h3>Size {sel} - stock</h3>
                {here?.qty > 0 ? <div className="banner good small">In stock in this store ({here.qty}) - bring it to the trial room.</div>
                  : <div className="banner warn small"><AlertTriangle size={16} /> Not in this store. {stockSel.nearest_in_stock ? `Nearest: ${stockSel.nearest_in_stock.name} (${stockSel.nearest_in_stock.qty}). ` : ''}{stockSel.online_qty ? `${stockSel.online_qty} online - offer home delivery.` : ''}</div>}
                <div className="row wrap" style={{ marginTop: 8 }}>
                  {stockSel.stores.slice(0, 4).map((s) => <span key={s.store_id} className={`pill ${s.qty ? 'good' : 'bad'}`}>{s.name.replace('Pantaloons ', '')}: {s.qty}</span>)}
                  <span className={`pill ${stockSel.online_qty ? 'good' : 'bad'}`}>Online: {stockSel.online_qty}</span>
                  <span className="pill">simulated</span>
                </div>
              </div>
            )}
            {rec && (
              <div className="card">
                <h3>Trial-room feedback (size {sel})</h3>
                <div className="row wrap">
                  <button className="btn secondary sm" onClick={() => trial('too_small')}>Too small</button>
                  <button className="btn secondary sm" onClick={() => trial('good')}>Fits well</button>
                  <button className="btn secondary sm" onClick={() => trial('too_large')}>Too large</button>
                  <span className="tiny muted">Saved to the customer's single profile - online recommendations improve immediately (store → online).</span>
                </div>
                {fbDone && <div className="banner good small" style={{ marginTop: 8 }}>Updated: {fbDone.before.size} ({pct(fbDone.before.p_good)}) → {fbDone.after.size} ({pct(fbDone.after.p_good)})</div>}
              </div>
            )}
          </div>
        </div>
      )}
      {!prof && !err && (
        <div className="card row" style={{ gap: 16 }}><ScanLine size={32} color="#009b90" /><div className="small muted">Ask the customer to show the QR on their Fit Profile page (or tell you their code). Scan a product's shelf QR to load it. If the customer is scanning the shelf QR with their own phone, their saved profile is used automatically.</div>
        </div>
      )}
    </div>
  )
}
