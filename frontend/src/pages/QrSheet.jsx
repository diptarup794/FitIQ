import { useEffect, useState } from 'react'
import { Download, Printer, ScanLine, Smartphone, Tablet, Wifi } from 'lucide-react'
import { api } from '../api'
import { go, useApp } from '../App.jsx'
import { ScanButton, decodeQrFile, parseFitiqCode } from '../components/QrScanner.jsx'
import ProfileQR, { fetchProfileQr } from '../components/ProfileQR.jsx'
import Barcode, { barcodeBlob } from '../components/Barcode.jsx'

// QR Demo Kit: dummy shelf tags + customer profile cards, each scannable or "simulate scan".
const HERO = ['PF-MSH-001', 'PF-MSH-003', 'PF-WKU-001', 'PF-MJN-001', 'PF-WKU-003', 'PF-MCH-003']
const CUSTOMERS = [
  { code: 'FIT-DEMO1', who: 'Aarav Sen - menswear', note: 'Kolkata · 172 cm · regular fit' },
  { code: 'FIT-DEMO2', who: 'Meera Iyer - womenswear', note: 'Mumbai · 160 cm · relaxed fit' },
  { code: 'FIT-DEMO3', who: 'Rohan Das - Fit-ID look-up off', note: 'QR / name + mobile still work' },
  { code: 'FIT-DEMO4', who: 'Priya Nair - no photos', note: 'Pune · height/weight estimate' },
  { code: 'FIT-NOPE0', who: 'Unknown code (error demo)', note: 'Shows "profile not found"' },
]

function Tag({ path, title, sub, children, signedPid }) {
  const url = api.qrUrl(path)
  return (
    <div className="card flat col" style={{ alignItems: 'center', gap: 6, textAlign: 'center' }}>
      {signedPid ? <ProfileQR pid={signedPid} size={150} /> : <img src={url} width="150" height="150" alt={title} />}
      <b className="small">{title}</b>
      <span className="tiny muted">{sub}</span>
      <div className="row noprint" style={{ gap: 4 }}>
        {children}
        <a className="btn ghost sm" href={url} download={`${title}.png`} title="Download PNG"><Download size={13} /></a>
      </div>
    </div>
  )
}

export default function QrSheet() {
  const { notify } = useApp()
  const [items, setItems] = useState([])
  const [info, setInfo] = useState(null)
  const [last, setLast] = useState(null)
  useEffect(() => {
    api.catalog().then((r) => setItems(r.products))
    fetch('/api/qr/info').then((r) => r.json()).then(setInfo).catch(() => {})
  }, [])
  const hero = HERO.map((id) => items.find((p) => p.id === id)).filter(Boolean)
  const rest = items.filter((p) => !HERO.includes(p.id))
  // decode the real (signed) QR image - exactly what a camera scan would read
  const simulateCard = async (code) => {
    if (code === 'FIT-NOPE0') return go(`/store/lookup?code=${code}`)
    try {
      const raw = await decodeQrFile(await fetchProfileQr(code))
      const r = parseFitiqCode(raw)
      go(`/store/lookup?code=${r.profileCode}${r.sig ? `&sig=${r.sig}` : ''}`)
    } catch (e) { notify(e.message) }
  }
  // render the real EAN-13 barcode, decode it like the camera would, open the product in store mode
  const simulateBarcode = async (p) => {
    const raw = await decodeQrFile(await barcodeBlob(p.barcode))
    const r = parseFitiqCode(raw)
    const hit = items.find((x) => x.barcode === r.barcode || (x.eans || []).includes(r.barcode))
    notify(hit ? `Scanned barcode ${r.barcode}` : `Barcode not recognised (${raw})`)
    if (hit) go(`/store?product=${hit.id}`)
  }
  const onScan = (raw) => {
    const r = parseFitiqCode(raw)
    setLast(r)
    if (r.barcode) { const hit = items.find((x) => x.barcode === r.barcode || (x.eans || []).includes(r.barcode)); if (hit) return go(`/store?product=${hit.id}`); return notify(`Barcode ${r.barcode} isn't in the catalog`) }
    if (r.productId && !r.profileCode) go(`/scan/${r.productId}`)
    else if (r.profileCode) go(`/store/lookup?code=${r.profileCode}${r.sig ? `&sig=${r.sig}` : ''}`)
    else notify('Not a FitIQ QR code')
  }

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="row between wrap noprint">
        <div><span className="kicker">Omnichannel demo</span><h1 style={{ marginTop: 6 }}>QR Demo Kit</h1></div>
        <div className="row"><ScanButton onResult={onScan} label="Test-scan a code" /><button className="btn" onClick={() => window.print()}><Printer size={16} /> Print kit</button></div>
      </div>

      <div className="grid g3 noprint">
        <div className="card col"><b className="row" style={{ gap: 6 }}><Smartphone size={16} /> Customer phone</b><span className="small muted">Scan a <b>shelf tag</b> with the phone camera → the phone opens the product with the customer's size. First time it offers a demo profile.</span></div>
        <div className="card col"><b className="row" style={{ gap: 6 }}><Tablet size={16} /> Associate tablet</b><span className="small muted">In <a href="#/store">Store mode</a>, press <b>Scan QR</b>: scan a <b>customer card</b> to load the profile, then a <b>shelf tag</b> to load the product. No camera? Use <b>Upload QR image</b> with a downloaded PNG.</span></div>
        <div className="card col"><b className="row" style={{ gap: 6 }}><Wifi size={16} /> Phone needs the laptop</b><span className="small muted">Codes point to <b className="mono">{info?.base_url || '…'}</b>. Keep the phone on the same Wi-Fi. If it can't open, set <span className="mono">FITIQ_PUBLIC_URL</span> (e.g. an ngrok URL) and restart.</span></div>
      </div>
      {last && <div className="banner info small noprint"><ScanLine size={15} /> Last scan: <span className="mono">{last.raw}</span></div>}

      <div className="section-title"><span className="kicker">Customer profile cards</span><span className="tiny muted">(scan with the associate tablet)</span></div>
      <div className="qrgrid">
        {CUSTOMERS.map((c) => (
          <Tag key={c.code} path={`/store/lookup?code=${c.code}`} title={c.code} sub={`${c.who} · ${c.note}`} signedPid={c.code === 'FIT-NOPE0' ? null : c.code}>
            <button className="btn secondary sm" onClick={() => simulateCard(c.code)}>Simulate scan</button>
          </Tag>
        ))}
      </div>

      <div className="section-title"><span className="kicker">Demo shelf tags</span><span className="tiny muted">(story products: out-of-stock, alternatives, cold start)</span></div>
      <div className="qrgrid">
        {hero.map((p) => (
          <Tag key={p.id} path={`/scan/${p.id}`} title={p.short_name} sub={`${p.brand} · ${p.id}`}>
            <button className="btn secondary sm" onClick={() => go(`/scan/${p.id}`)}>Customer scan</button>
            <button className="btn ghost sm" onClick={() => go(`/store?product=${p.id}`)}>Associate</button>
          </Tag>
        ))}
      </div>

      <div className="section-title"><span className="kicker">Product barcode labels</span><span className="tiny muted">(EAN-13 · real AW-26 barcodes · scan in Store mode with "Scan product")</span></div>
      <div className="qrgrid">
        {items.map((p) => (
          <div key={p.id} className="card flat label-tag">
            <span className="tiny muted">{p.brand}</span>
            <b className="small" style={{ textAlign: 'center' }}>{p.short_name}</b>
            <Barcode value={p.barcode} height={50} width={1.5} fontSize={12} />
            <div className="row between" style={{ width: '100%' }}><span className="tiny mono muted">{p.id}</span><b>₹{p.price.toLocaleString('en-IN')}</b></div>
            <button className="btn secondary sm noprint" onClick={() => simulateBarcode(p)}>Simulate barcode scan</button>
          </div>
        ))}
      </div>

      <div className="section-title"><span className="kicker">All shelf tags</span></div>
      <div className="qrgrid">
        {rest.map((p) => (
          <Tag key={p.id} path={`/scan/${p.id}`} title={p.short_name} sub={`${p.brand} · ${p.id}`}>
            <button className="btn secondary sm" onClick={() => go(`/scan/${p.id}`)}>Simulate scan</button>
          </Tag>
        ))}
      </div>
    </div>
  )
}
