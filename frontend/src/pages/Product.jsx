import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowDown, Box, ChevronRight, Image as ImageIcon, Info, MapPin, MessageCircle, PackageCheck, Sparkles, Star, Truck, QrCode, ThumbsUp } from 'lucide-react'
import { api, pct, rangeText, roomText } from '../api'
import { go, useApp } from '../App.jsx'
import Avatar3D, { garmentLength } from '../components/Avatar3D.jsx'
import ProductArt from '../components/ProductArt.jsx'
import StaticLook from '../components/StaticLook.jsx'
import { printFromVision } from '../components/showroom/fabric.js'
import { Stacked } from '../components/charts.jsx'

const STATUS = { good: ['good', 'good fit'], snug: ['warn', 'close to tight'], roomy: ['blue', 'close to loose'], tight: ['bad', 'tight'], loose: ['blue', 'loose'], short: ['warn', 'short'], long: ['blue', 'long'] }
const LEGEND = [['#1f9d63', 'good fit'], ['#d9a514', 'close to tight'], ['#e8742c', 'tight'], ['#79a9e0', 'close to loose'], ['#4a7fd0', 'loose'], ['#9a6fd0', 'short / long']]

export function RegionRow({ r }) {
  const st = r.display || r.status
  const [cls, word] = r.flare ? ['good', 'flared'] : STATUS[st] || ['', st]
  const lo = r.window[0], hi = r.window[1], span = hi - lo
  const min = lo - span * 0.75, max = hi + span * 0.75
  const pos = Math.max(0, Math.min(100, ((r.ease + r.stretch_room / 2 - min) / (max - min)) * 100))
  return (
    <div className="region-row">
      <div className="row between">
        <span className="small"><b>{r.label}</b> <span className="tiny muted">· you {r.body} cm · garment {r.garment} cm</span></span>
        <span className={`pill ${cls}`}>{word}</span>
      </div>
      {!r.flare && <div className="row" style={{ gap: 8, marginTop: 6 }}>
        <span className="tiny muted">tight</span>
        <div className="gauge" style={{ flex: 1 }}><div className="mark" style={{ left: `${pos}%` }} /></div>
        <span className="tiny muted">loose</span>
      </div>}
      <div className="tiny muted" style={{ marginTop: 3, textAlign: 'center' }}>
        {r.flare ? <><b style={{ color: 'var(--ink)' }}>A-line panel</b> · flares from the bust and hangs free, so it does not limit the fit</> : <><b style={{ color: 'var(--ink)' }}>{r.ease < 0 && !['inseam', 'length', 'sleeve'].includes(r.region) ? `${roomText(r.ease, r.region)} than you` : roomText(r.ease, r.region)}</b>{r.stretch_room > 0.2 ? ` · fabric stretches ~${r.stretch_room} cm` : ''} · comfortable: {rangeText(lo, hi, r.region)}</>}
      </div>
      {(r.p_tight >= 0.1 || r.p_loose >= 0.1) && (
        <div className="tiny" style={{ marginTop: 2, textAlign: 'center', color: '#8a5d00' }}>
          Your {r.label.toLowerCase()} estimate is ±{Math.round(r.body_sigma)} cm, so there is a {Math.round(Math.max(r.p_tight, r.p_loose) * 100)}% chance it feels {r.p_tight >= r.p_loose ? 'tight' : 'loose'} here
        </div>
      )}
    </div>
  )
}

function ProductPhoto({ p }) {
  const src = p.vision?.photo || (p.image ? `/api/products/${p.id}/photo` : null)
  const [ok, setOk] = useState(Boolean(src))
  if (!src || !ok) return <div className="pdp-photo art"><ProductArt product={p} size={300} /></div>
  return <div className="pdp-photo"><img src={src} alt={p.name} referrerPolicy="no-referrer" onError={() => setOk(false)} /></div>
}

const scrollTo = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

export default function Product({ id }) {
  const { profile, refreshProfile, notify, openChat } = useApp()
  const [d, setD] = useState(null)
  const [sel, setSel] = useState(null)
  const [alts, setAlts] = useState(null)
  const [media, setMedia] = useState(null)          // 'tryon' | 'photo'
  const [showFit, setShowFit] = useState(true)
  const [viewMode, setViewMode] = useState('garment')
  const [fb, setFb] = useState({ overall: 'good', regions: {} })
  const [fbRes, setFbRes] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const r = await api.product(id, profile?.id, profile?.city)
    setD(r)
    setSel((s) => s || r.recommendation?.recommended || r.product.sizes[Math.floor(r.product.sizes.length / 2)].label)
  }
  useEffect(() => { setD(null); setSel(null); setAlts(null); setFbRes(null); load() }, [id, profile?.id])

  if (!d) return <div className="row"><div className="spinner" /> loading…</div>
  const { product: p, recommendation: rec, stock, standard: std } = d
  const view = profile ? (media || 'tryon') : 'photo'
  const pick = (s) => { setSel(s); setFbRes(null) }
  const st = stock[sel]
  const selSize = rec?.sizes.find((s) => s.label === sel)
  const regions = rec?.regions_by_size?.[sel] || []
  const viewRegions = (profile && profile.gender !== p.gender ? std?.regions_by_size?.[sel] : regions) || []
  const nearbyOk = st?.in_stock_nearby
  const nearest = st?.stores.find((s) => s.qty > 0)
  const m = profile ? Object.fromEntries(Object.entries(profile.measurements).map(([k, v]) => [k, profile.fused?.[k]?.value ?? v.value])) : null
  // the mannequin is always the shopper's own body - unless the garment is for the other gender, then a standard form
  const own = !profile || profile.gender === p.gender
  const body = own || !std ? { m, height: profile?.height, gender: profile?.gender } : std
  const regionsFor = (label) => (profile && profile.gender !== p.gender ? std?.regions_by_size?.[label] : rec?.regions_by_size?.[label]) || []
  const garmentFor = (label) => ({ group: p.group, category: p.category, colour: p.vision?.colour_hex || p.colour_hex, print: printFromVision(p.vision), vision: p.vision, fit_type: p.fit_type, length: garmentLength(p, label), regions: Object.fromEntries(regionsFor(label).map((r) => [r.region, { status: r.display || r.status, ease: r.ease, flare: r.flare }])) })
  const garmentAll = garmentFor(sel)
  const garment = showFit ? garmentAll : null
  const sizes = rec ? rec.sizes : p.sizes.map((s) => ({ label: s.label }))
  // the try-on model paints the product once, in this size; every other size is derived from that picture
  const sourceSize = (own && rec?.recommended) || sizes[Math.floor(sizes.length / 2)]?.label

  const reserve = async (loc) => {
    const r = await api.reserve(profile.id, { product_id: p.id, size: sel, location: loc })
    notify(r.ok ? (r.channel === 'online' ? `Ordered size ${sel} online` : `Reserved size ${sel} at ${r.location_name}`) : r.reason)
    await load(); await refreshProfile()
  }
  const findAlts = async () => { setAlts('loading'); const r = await api.alternatives(p.id, profile.id, profile.city); setAlts(r.items) }
  const sendFb = async () => {
    setBusy(true)
    try {
      const r = await api.feedback(profile.id, { product_id: p.id, size: sel, overall: fb.overall, regions: fb.regions, channel: 'online' })
      setFbRes(r); await refreshProfile(); await load(); notify('Thanks! Your Fit Profile learned from this.')
    } finally { setBusy(false) }
  }

  return (
    <div className="pdp">
      <nav className="pdp-crumbs small">
        <a href="#/shop">Shop</a><ChevronRight size={13} /><span>{p.category_label}</span><ChevronRight size={13} /><span className="muted">{p.short_name}</span>
      </nav>

      {/* ------------------------------------------------------------ hero: media + buy box */}
      <section className="pdp-top">
        <div className="pdp-media card">
          <div className="pdp-thumbs">
            <button className={view === 'photo' ? 'on' : ''} onClick={() => setMedia('photo')} title="Product photo">
              <ProductArt product={p} size={52} /><span><ImageIcon size={11} /> Photo</span>
            </button>
            {profile && (
              <button className={view === 'tryon' ? 'on' : ''} onClick={() => setMedia('tryon')} title="How it fits on your body">
                <div className="pdp-thumb-3d"><Sparkles size={22} /></div><span><Sparkles size={11} /> On you</span>
              </button>
            )}
          </div>

          <div className="pdp-stage">
            {view === 'photo' ? <ProductPhoto p={p} /> : (
              <>
                <div className="pdp-stage-head">
                  <b className="small">{own ? `How size ${sel} fits you` : `How size ${sel} fits a standard ${p.gender === 'female' ? "women's" : "men's"} size-M form`}</b>
                </div>
                <StaticLook productId={p.id} size={sel} sourceSize={sourceSize} forms={d.forms} gender={p.gender} garmentFor={garmentFor} regions={viewRegions} standard={!own} />
                {!own && <div className="tiny muted pdp-std-note">Standard form: {body.label}. The labels show how each size fits this form.</div>}
                <div className="legend pdp-legend">{LEGEND.map(([c, l]) => <span key={l}><i style={{ background: c }} />{l}</span>)}</div>
              </>
            )}
            <button className="showroom-cta" onClick={() => go(`/showroom/${p.id}`)}><Sparkles size={15} /> Try it on in the Designer Showroom</button>
          </div>
        </div>

        <aside className="pdp-buy card">
          <span className="pdp-eyebrow">{p.brand} · {p.category_label}</span>
          <h1 className="pdp-title">{p.short_name}</h1>
          <div className="row wrap" style={{ gap: 8 }}>
            <b className="pdp-price">₹{p.price.toLocaleString('en-IN')}</b>
            {p.new_arrival && <span className="pill accent">New arrival</span>}
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="pill" title={p.fit_type_inferred ? 'Fit type inferred from the AW-26 garment vs size-chart measurements' : undefined}>{p.fit_type} fit</span>
            <span className="pill" title={p.fabric_inferred ? 'Fabric is not in the AW-26 measurement file - assumed from category and garment room' : undefined}>{p.fabric_composition}{p.fabric_inferred ? ' (assumed)' : ''}</span>
            {p.stretch >= 0.03 && <span className="pill blue">{Math.round(p.stretch * 100)}% stretch</span>}
          </div>

          {!profile && (
            <div className="banner info"><Sparkles size={18} /><span>Create a Fit Profile to see which size will fit you and why.</span><span className="spacer" /><button className="btn sm accent" onClick={() => go('/onboard')}>Create Fit Profile</button></div>
          )}

          {rec && (
            <div className="pdp-rec">
              <div className="pdp-rec-size"><span>YOUR SIZE</span><b>{rec.recommended}</b></div>
              <div className="col" style={{ gap: 6, minWidth: 0 }}>
                <b className="pdp-rec-head">{pct(rec.p_good)} likely to fit well</b>
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className={`pill ${rec.confidence === 'high' ? 'good' : rec.confidence === 'medium' ? 'warn' : 'bad'}`}>{rec.confidence} confidence</span>
                  <span className="pill">{rec.tendency === 'true_to_size' ? 'true to size for you' : rec.tendency === 'snug' ? 'may feel snug' : 'may feel roomy'}</span>
                  {rec.cold_start && <span className="pill accent">cold start: garment physics only</span>}
                  {rec.engine !== 'ml' && <span className="pill bad">rules fallback</span>}
                </div>
              </div>
            </div>
          )}
          {rec && <p className="small pdp-summary">{rec.summary}</p>}
          {rec?.confidence === 'low' && <div className="banner warn small"><AlertTriangle size={16} /> Low confidence - please confirm your chest/waist on the <a href="#/profile">Fit Profile</a> or add photos.</div>}

          <div>
            <div className="row between" style={{ marginBottom: 8 }}>
              <b className="small">Select size</b>
              {rec && <button className="linkish tiny muted" onClick={() => scrollTo('pdp-fit')}>How each size fits you <ArrowDown size={11} /></button>}
            </div>
            <div className="pdp-sizes">
              {sizes.map((s) => (
                <button key={s.label} className={`pdp-size ${sel === s.label ? 'sel' : ''} ${rec && s.label === rec.recommended ? 'rec' : ''}`} onClick={() => pick(s.label)}>
                  {rec && s.label === rec.recommended && <Star className="pdp-size-star" size={12} fill="currentColor" />}
                  <b>{s.label}</b>
                  {rec && <><span className="tiny">{pct(s.p_good)} fit</span><Stacked small={s.p_too_small} good={s.p_good} large={s.p_too_large} /></>}
                </button>
              ))}
            </div>
          </div>

          {selSize && sel !== rec.recommended && selSize.return_risk != null && (
            <div className={`banner ${selSize.return_risk > 0.3 ? 'bad' : 'warn'} small`}>
              <AlertTriangle size={16} /> <span>Size {sel}: predicted return risk <b>{pct(selSize.return_risk)}</b> vs {pct(rec.sizes.find((s) => s.label === rec.recommended)?.return_risk)} for {rec.recommended}. {selSize.p_too_small > selSize.p_too_large ? 'Most likely issue: too small.' : 'Most likely issue: too large.'}</span>
            </div>
          )}
          {rec?.alternate && <div className="banner info small"><Info size={16} /> <span>Between sizes? <b>{rec.alternate.label}</b> ({pct(rec.alternate.p_good)}) - {rec.alternate.reason}.</span></div>}

          {st && (
            <div className="pdp-actions">
              <div className="pdp-stockline small">
                <span className="row" style={{ gap: 6 }}><Truck size={14} /> Online · {st.online_delivery_days} day delivery</span>
                <span className={`pill ${st.online_qty > 0 ? 'good' : 'bad'}`}>{st.online_qty > 0 ? `${st.online_qty} available` : 'out of stock'}</span>
              </div>
              <div className="pdp-stockline small">
                <span className="row" style={{ gap: 6 }}><MapPin size={14} /> {nearest ? <>{nearest.name} <span className="muted">· {nearest.distance_km != null ? `${nearest.distance_km} km` : nearest.city}</span></> : `Not in stock near ${d.city || 'you'}`}</span>
                {nearest && <span className="pill good">{nearest.qty} in stock</span>}
              </div>
              {profile && (
                <div className="pdp-cta-row">
                  <button className="btn" disabled={!(st.online_qty > 0)} onClick={() => reserve('WH-ONLINE')}>Buy size {sel} online</button>
                  <button className="btn secondary" disabled={!nearest} onClick={() => reserve(nearest.store_id)}><PackageCheck size={15} /> Reserve in store</button>
                </div>
              )}
              <div className="row between">
                <button className="linkish tiny muted" onClick={() => scrollTo('pdp-stock')}>All stores and alternatives <ArrowDown size={11} /></button>
                {rec && <button className="btn ghost sm" onClick={() => openChat(p.id)}><MessageCircle size={15} /> Ask FitIQ about this</button>}
              </div>
            </div>
          )}
        </aside>
      </section>

      {/* ------------------------------------------------------------ fit details */}
      {rec && (
        <section id="pdp-fit" className="pdp-section">
          <h2 className="pdp-h2">How size {sel} fits you</h2>
          <div className="pdp-fit-grid">
            <div className="col" style={{ gap: 18 }}>
            <div className="card">
              <h3>Region by region</h3>
              {regions.map((r) => <RegionRow key={r.region} r={r} />)}
              <p className="tiny muted" style={{ marginTop: 8 }}>Room = garment measurement − your body measurement. "Smaller" means a stretch fit: the garment is smaller than you and the fabric gives. Ideal ranges depend on the cut, your fit preference ({profile.preference}) and what you've told us after past purchases.</p>
            </div>
              <div className="card">
                <div className="row between wrap" style={{ marginBottom: 6 }}>
                  <h3 style={{ margin: 0 }}>Every size, scored for you</h3>
                  <div className="legend"><span><i className="s-small" />too small</span><span><i className="s-good" />good fit</span><span><i className="s-large" />too large</span></div>
                </div>
                <div className="col" style={{ gap: 2 }}>
                  {rec.sizes.map((s) => (
                    <div key={s.label} className={`sizebar ${sel === s.label ? 'sel' : ''}`} onClick={() => pick(s.label)}>
                      <span className="lbl">{s.label}{s.label === rec.recommended && <span style={{ color: 'var(--accent)' }}> ★</span>}</span>
                      <Stacked small={s.p_too_small} good={s.p_good} large={s.p_too_large} />
                      <span className="mono small" style={{ textAlign: 'right' }}>{pct(s.p_good)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="col" style={{ gap: 18 }}>
              <div className="card">
                <h3>Why {rec.recommended}?</h3>
                {rec.why_not?.length > 0 && (
                  <div className="col" style={{ gap: 6, marginBottom: 12 }}>
                    {rec.why_not.map((w) => (
                      <div key={w.size} className="banner info small" style={{ cursor: 'pointer' }} onClick={() => pick(w.size)}>
                        <Info size={16} style={{ flexShrink: 0 }} /><span><b>Not {w.size}:</b> {w.text}</span>
                      </div>
                    ))}
                  </div>
                )}
                <b className="tiny muted pdp-sublabel">Top model drivers</b>
                {(rec.drivers || []).filter((x) => x.feature !== 'size_index').slice(0, 5).map((x) => (
                  <div key={x.feature} className="row between small pdp-driver">
                    <span>{x.label.charAt(0).toUpperCase() + x.label.slice(1)}{x.value != null && x.feature.startsWith('region:') ? ` (${roomText(x.value, x.feature.slice(7))})` : ''}</span>
                    <span className={`pill ${x.direction === 'tighter' ? 'warn' : 'blue'}`}>pushes {x.direction}</span>
                  </div>
                ))}
                <p className="tiny muted" style={{ marginTop: 8 }}>The factors that most shaped this recommendation. More room in a garment never makes a size count as "too small".</p>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ availability + details */}
      <section className="pdp-section pdp-two">
        <div id="pdp-stock" className="card">
          <div className="row between wrap"><h3 style={{ margin: 0 }}>Availability · size {sel}</h3><span className="pill">simulated inventory</span></div>
          {st && (
            <div className="col" style={{ gap: 6, marginTop: 10 }}>
              {!nearbyOk && <div className="banner warn small"><AlertTriangle size={16} /> Size {sel} isn't in stock at stores near {d.city || 'you'}.{st.online_qty ? ` ${st.online_qty} available online.` : ''}</div>}
              {st.stores.slice(0, 4).map((s) => (
                <div key={s.store_id} className="row between small pdp-store">
                  <span className="row" style={{ gap: 6, minWidth: 0 }}><MapPin size={14} style={{ flex: 'none' }} /> <span>{s.name} <span className="muted">· {s.city}{s.distance_km != null ? ` · ${s.distance_km} km` : ''}</span></span></span>
                  <span className="row" style={{ gap: 8, flex: 'none' }}>
                    <span className={`pill ${s.qty > 0 ? 'good' : 'bad'}`}>{s.qty > 0 ? `${s.qty} in stock` : 'out of stock'}</span>
                    {profile && s.qty > 0 && <button className="btn secondary sm" onClick={() => reserve(s.store_id)}><PackageCheck size={14} /> Reserve</button>}
                  </span>
                </div>
              ))}
              <div className="row between small pdp-store" style={{ borderBottom: 0 }}>
                <span className="row" style={{ gap: 6 }}><Truck size={14} /> Online · {st.online_delivery_days} day delivery</span>
                <span className="row" style={{ gap: 8 }}>
                  <span className={`pill ${st.online_qty > 0 ? 'good' : 'bad'}`}>{st.online_qty > 0 ? `${st.online_qty} available` : 'out of stock'}</span>
                  {profile && st.online_qty > 0 && <button className="btn sm" onClick={() => reserve('WH-ONLINE')}>Buy online</button>}
                </span>
              </div>
              {profile && <button className="btn secondary sm" style={{ alignSelf: 'flex-start' }} onClick={findAlts}><Sparkles size={14} /> Find alternatives that fit me</button>}
              {alts === 'loading' && <div className="row small"><div className="spinner" /> Alternative Finder Agent searching…</div>}
              {Array.isArray(alts) && (
                <div className="grid g3" style={{ marginTop: 6 }}>
                  {alts.map((a) => (
                    <a key={a.product.id} href={`#/product/${a.product.id}`} className="pcard" style={{ padding: 10 }}>
                      <div style={{ display: 'grid', placeItems: 'center', background: '#edf5f3', borderRadius: 10 }}><ProductArt product={a.product} size={90} /></div>
                      <b className="small" style={{ marginTop: 6 }}>{a.product.name}</b>
                      <span className="pill good" style={{ alignSelf: 'flex-start', marginTop: 4 }}>{a.size} · {pct(a.p_good)} fit</span>
                      <span className="tiny muted" style={{ marginTop: 4 }}>{a.why.join(' · ')}</span>
                    </a>
                  ))}
                  {alts.length === 0 && <span className="small muted">No close alternatives in stock.</span>}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="card">
          <h3>Product details</h3>
          <p className="small" style={{ lineHeight: 1.6, color: 'var(--ink-2)' }}>{p.description}</p>
          <dl className="pdp-spec small">
            <dt>Brand</dt><dd>{p.brand}</dd>
            <dt>Fit</dt><dd>{p.fit_type}{p.fit_type_inferred ? ' (inferred)' : ''}</dd>
            <dt>Fabric</dt><dd>{p.fabric_composition}{p.fabric_inferred ? ' (assumed)' : ''}</dd>
            <dt>Style ID</dt><dd className="mono">{p.id}</dd>
            {p.aw26_id && <><dt>AW-26</dt><dd className="mono">{p.aw26_id}</dd></>}
          </dl>
          <div className="pdp-qr">
            <img src={api.qrUrl(`/scan/${p.id}`)} width="84" height="84" alt="Store QR" />
            <div className="col small" style={{ gap: 4 }}><b className="row" style={{ gap: 6 }}><QrCode size={15} /> In-store QR</b>{p.barcode && <span className="tiny mono muted">Barcode {p.barcode}</span>}<span className="muted">Shelf tag for this product. Scan it with a phone to see your size in store, or try it in the <a href="#/qr">QR kit</a>.</span></div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------ feedback */}
      {profile && (
        <section className="pdp-section card">
          <h3 className="row" style={{ gap: 8 }}><ThumbsUp size={17} /> Tried it on or bought it? Tell FitIQ how size {sel} fitted</h3>
          <div className="row wrap" style={{ marginTop: 6 }}>
            <div className="seg">{[['too_small', 'Too small'], ['good', 'Good fit'], ['too_large', 'Too large']].map(([v, l]) => <button key={v} className={fb.overall === v ? 'on' : ''} onClick={() => setFb({ ...fb, overall: v })}>{l}</button>)}</div>
          </div>
          <div className="row wrap" style={{ marginTop: 10, gap: 8 }}>
            {p.regions.filter((r) => r !== 'inseam').map((r) => (
              <div key={r} className="row pdp-fb-region">
                <span className="small" style={{ textTransform: 'capitalize' }}>{r}</span>
                {['tight', 'good', 'loose'].map((v) => (
                  <button key={v} className={`btn sm ${fb.regions[r] === v ? '' : 'ghost'}`} style={{ padding: '3px 8px' }}
                    onClick={() => setFb({ ...fb, regions: { ...fb.regions, [r]: fb.regions[r] === v ? undefined : v } })}>{v}</button>
                ))}
              </div>
            ))}
          </div>
          <div className="row wrap" style={{ marginTop: 12 }}>
            <button className="btn accent sm" disabled={busy} onClick={sendFb}>Submit fit feedback</button>
            <span className="tiny muted">Updates your personal comfort model (Bayesian) {profile.consent?.training ? 'and is logged, with consent, for model retraining.' : '(not used for training - consent off).'}</span>
          </div>
          {fbRes && (
            <div className="banner good small" style={{ marginTop: 12, display: 'block' }}>
              <b>Profile updated.</b> {Object.entries(fbRes.updates).map(([k, u]) => `${k}-body comfort ${u.from > 0 ? '+' : ''}${u.from} → ${u.to > 0 ? '+' : ''}${u.to} cm`).join(' · ')}<br />
              Recommendation for this product: <b>{fbRes.before.size} ({pct(fbRes.before.p_good)})</b> → <b>{fbRes.after.size} ({pct(fbRes.after.p_good)})</b>. Every other product's recommendation is updated too.
            </div>
          )}
        </section>
      )}
    </div>
  )
}
