import { useEffect, useRef, useState } from 'react'
import { Camera, CheckCircle2, AlertTriangle, Images, ShieldCheck, ArrowRight, SkipForward, Eye } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'
import Avatar3D from '../components/Avatar3D.jsx'
import BrandSizes from '../components/BrandSizes.jsx'
import MeasurementTable from '../components/MeasurementTable.jsx'
import { CM_PER_IN, UnitToggle, ftIn, useUnit } from '../units.jsx'

const VIEWS = [
  { key: 'front', label: 'Front', tip: 'Face the camera, arms slightly out (A-pose)' },
  { key: 'side', label: 'Side', tip: 'Turn 90°, arms relaxed by your sides' },
  { key: 'back', label: 'Back', tip: 'Back to the camera, A-pose' },
  { key: 'angle45', label: '45°', tip: 'Turn halfway between front and side' },
]
const PREFS = ['slim', 'regular', 'relaxed', 'oversized']

function Step({ n, label, active, done }) {
  return (
    <div className="row" style={{ opacity: active || done ? 1 : 0.45 }}>
      <div className="step-num" style={{ background: done ? '#1f8a5b' : active ? '#009b90' : '#16130f' }}>{done ? '✓' : n}</div>
      <b className="small">{label}</b>
    </div>
  )
}

export default function Onboard() {
  const { meta, profile, signIn, setProfile, refreshProfile, notify } = useApp()
  const [step, setStep] = useState(profile ? 1 : 0)
  const [f, setF] = useState({ name: '', phone: '', nickname: '', gender: 'male', height: '', weight: '', city: 'Kolkata', preference: 'regular', consent_processing: false, consent_store_access: true, consent_training: true, brand_sizes: [] })
  const [slots, setSlots] = useState({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [showOverlay, setShowOverlay] = useState(true)
  const inputs = useRef({})
  const [unit, setUnit] = useUnit()
  const [hFt, setHFt] = useState('')
  const [hIn, setHIn] = useState('')
  const setHeightFtIn = (ft, inch) => {
    setHFt(ft); setHIn(inch)
    const total = (parseFloat(ft) || 0) * 12 + (parseFloat(inch) || 0)
    setF((x) => ({ ...x, height: total > 0 ? (total * CM_PER_IN).toFixed(1) : '' }))
  }
  useEffect(() => { if (profile && step === 0) setStep(1) }, [profile])
  const bulk = useRef(null)

  const create = async () => {
    setErr(null)
    if (!f.consent_processing) return setErr('Please give consent to process your measurements - FitIQ cannot work without it.')
    if (!f.name.trim()) return setErr('Please enter your name - you will sign in with your name and mobile number.')
    if (f.phone.replace(/\D/g, '').length < 10) return setErr('Please enter a 10-digit mobile number.')
    if (!f.height || f.height < 120 || f.height > 220) return setErr('Please enter your height (120-220 cm, or about 4′ to 7′ 2″). It is needed to scale your photos.')
    setBusy(true)
    try {
      const p = await api.createProfile({ ...f, height: parseFloat(f.height), weight: f.weight ? parseFloat(f.weight) : null })
      signIn(p.session, { redirect: false }); setProfile(p); setStep(1); notify(`Welcome, ${f.name.split(' ')[0]}! Your Fit ID is ${p.id}`)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  const check = async (file, view) => {
    const url = URL.createObjectURL(file)
    setSlots((s) => ({ ...s, [view]: { url, busy: true } }))
    try {
      const r = await api.cvCheck(file, profile.height, profile.gender, view === 'extra' ? null : view)
      setSlots((s) => ({ ...s, [view]: { url, busy: false, res: r } }))
      return r
    } catch (e) {
      setSlots((s) => ({ ...s, [view]: { url, busy: false, res: { quality: { ok: false, issues: ['error'], tips: [e.message] } } } }))
    }
  }

  const onBulk = async (files) => {
    const list = Array.from(files).slice(0, 6)
    for (const file of list) {
      const url = URL.createObjectURL(file)
      const r = await api.cvCheck(file, profile.height, profile.gender, null).catch(() => null)
      const v = r?.quality?.view
      setSlots((s) => {
        const key = v && !s[v]?.res?.quality?.ok ? v : v ? `${v}_${Object.keys(s).length}` : `extra_${Object.keys(s).length}`
        return { ...s, [key]: { url, busy: false, res: r || { quality: { ok: false, issues: ['error'], tips: ['Upload failed'] } } } }
      })
    }
  }

  const okResults = Object.values(slots).filter((s) => s.res?.quality?.ok).map((s) => ({ quality: s.res.quality, measurement: s.res.measurement }))
  const analyze = async () => {
    setBusy(true); setErr(null)
    try { const p = await api.measure(profile.id, okResults); setProfile(p); setStep(2) } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const skip = async () => { setBusy(true); try { const p = await api.estimateBasic(profile.id); setProfile(p); setStep(2) } finally { setBusy(false) } }
  const save = async (patch) => { const p = await api.patchProfile(profile.id, patch); setProfile(p); return p }

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="row between wrap">
        <div><span className="kicker">Fit Profile</span><h1 style={{ marginTop: 6 }}>Build your Fit Profile</h1></div>
        <div className="row wrap" style={{ gap: 18 }}>
          <Step n={1} label="Consent & basics" active={step === 0} done={step > 0} />
          <Step n={2} label="Photos" active={step === 1} done={step > 1} />
          <Step n={3} label="Review & personalise" active={step === 2} />
        </div>
      </div>
      {err && <div className="banner bad"><AlertTriangle size={18} />{err}</div>}

      {step === 0 && (
        <div className="grid g2">
          <div className="card col" style={{ gap: 14 }}>
            <h3>About you</h3>
            <div className="grid g2">
              <div className="field"><label>Your name *</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="used to sign in" /></div>
              <div className="field"><label>Mobile number *</label><input className="input" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="10-digit mobile" /></div>
            </div>
            <span className="tiny muted" style={{ marginTop: -6 }}>You'll sign in with your name and number - no need to remember a Fit ID. We store only a masked version of your number.</span>
            <div className="field"><label>I shop for</label>
              <div className="seg">{[['male', 'Menswear'], ['female', 'Womenswear']].map(([v, l]) => <button key={v} className={f.gender === v ? 'on' : ''} onClick={() => setF({ ...f, gender: v, brand_sizes: f.gender === v ? f.brand_sizes : [] })}>{l}</button>)}</div>
            </div>
            <div className="grid g2">
              <div className="field">
                <div className="row between"><label>Height *</label><UnitToggle unit={unit} setUnit={setUnit} labels={{ cm: 'cm', in: 'ft / in' }} /></div>
                {unit === 'cm' ? (
                  <input className="input" type="number" value={f.height} onChange={(e) => setF({ ...f, height: e.target.value })} placeholder="e.g. 172" />
                ) : (
                  <div className="row" style={{ gap: 6 }}>
                    <input className="input" type="number" min="3" max="7" value={hFt} onChange={(e) => setHeightFtIn(e.target.value, hIn)} placeholder="5" style={{ width: 70 }} /><span className="small">ft</span>
                    <input className="input" type="number" min="0" max="11.5" step="0.5" value={hIn} onChange={(e) => setHeightFtIn(hFt, e.target.value)} placeholder="8" style={{ width: 70 }} /><span className="small">in</span>
                  </div>
                )}
                {f.height ? <span className="tiny muted">{unit === 'cm' ? `= ${ftIn(parseFloat(f.height))}` : `= ${parseFloat(f.height).toFixed(1)} cm`}</span> : null}
              </div>
              <div className="field"><label>Weight (kg) <span className="muted">optional</span></label><input className="input" type="number" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} placeholder="improves accuracy" /></div>
            </div>
            <div className="grid g2">
              <div className="field"><label>City</label><select className="input" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })}>{(meta?.cities || ['Kolkata']).map((c) => <option key={c}>{c}</option>)}</select></div>
              <div className="field"><label>Already have a profile?</label><a className="btn secondary" href="#/login">Sign in instead</a></div>
            </div>
            <div className="field"><label>How do you like clothes to fit?</label>
              <div className="seg">{PREFS.map((p) => <button key={p} className={f.preference === p ? 'on' : ''} onClick={() => setF({ ...f, preference: p })}>{p}</button>)}</div>
            </div>
            <div className="field"><label>Brands you wear <span className="muted">optional - sharpens your sizes from day one</span></label>
              <BrandSizes gender={f.gender} meta={meta} value={f.brand_sizes} onChange={(b) => setF((cur) => ({ ...cur, brand_sizes: b }))} />
            </div>
          </div>
          <div className="card col" style={{ gap: 10 }}>
            <div className="row"><ShieldCheck color="#1f8a5b" /><h3 style={{ margin: 0 }}>Your consent</h3></div>
            <label className="check"><input type="checkbox" checked={f.consent_processing} onChange={(e) => setF({ ...f, consent_processing: e.target.checked })} />
              <span><b>Process my photos and save derived measurements</b> (required). Photos are analysed in memory and deleted immediately - only measurements are kept.</span></label>
            <label className="check"><input type="checkbox" checked={f.consent_store_access} onChange={(e) => setF({ ...f, consent_store_access: e.target.checked })} />
              <span><b>Let associates look me up by Fit ID alone.</b> Showing your profile QR or telling them your name + mobile always works.</span></label>
            <label className="check"><input type="checkbox" checked={f.consent_training} onChange={(e) => setF({ ...f, consent_training: e.target.checked })} />
              <span><b>Use my fit feedback to improve FitIQ models.</b> Body data is never used for marketing or unrelated profiling.</span></label>
            <p className="tiny muted">You can change these, correct measurements, or delete your profile at any time from the Fit Profile page.</p>
            <div className="spacer" />
            <button className="btn accent" onClick={create} disabled={busy}>{busy ? <div className="spinner" /> : <>Continue <ArrowRight size={16} /></>}</button>
          </div>
        </div>
      )}

      {step === 1 && profile && (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) 320px' }}>
          <div className="card col" style={{ gap: 14 }}>
            <div className="row between wrap">
              <h3 style={{ margin: 0 }}>Add 2–4 photos (front + side recommended)</h3>
              <div className="row">
                <button className="btn secondary sm" onClick={() => bulk.current.click()}><Images size={15} /> Upload from gallery</button>
                <button className="btn ghost sm" onClick={() => setShowOverlay(!showOverlay)}><Eye size={15} /> {showOverlay ? 'Show photo' : 'Show silhouette'}</button>
              </div>
              <input ref={bulk} type="file" accept="image/*" multiple hidden onChange={(e) => onBulk(e.target.files)} />
            </div>
            <div className="grid g4">
              {[...VIEWS, ...Object.keys(slots).filter((k) => !VIEWS.find((v) => v.key === k)).map((k) => ({ key: k, label: k.split('_')[0].replace('angle45', '45°'), tip: 'additional photo' }))].map((v) => {
                const s = slots[v.key]
                const q = s?.res?.quality
                return (
                  <div key={v.key} className={`slot ${q ? (q.ok ? 'ok' : 'fail') : ''}`} onClick={() => inputs.current[v.key]?.click()}>
                    {s?.url && <img src={showOverlay && s.res?.overlay ? s.res.overlay : s.url} alt={v.label} />}
                    {!s && <><Camera size={26} color="#8a8279" /><b>{v.label}</b><span className="tiny muted">{v.tip}</span></>}
                    {s?.busy && <div className="status row" style={{ justifyContent: 'center', background: '#fff', borderRadius: 8, padding: 6 }}><div className="spinner" /> checking…</div>}
                    {q && (
                      <div className="status" style={{ background: 'rgba(255,255,255,.95)', borderRadius: 8, padding: 6, textAlign: 'left' }}>
                        {q.ok ? <div className="row small" style={{ color: '#1f8a5b', gap: 5 }}><CheckCircle2 size={14} /> {q.view?.replace('angle45', '45°')} view · quality {pct(q.score)}</div>
                          : <div className="col tiny" style={{ gap: 3, color: '#842119' }}><b className="row" style={{ gap: 4 }}><AlertTriangle size={13} /> Retake needed</b>{(q.tips || []).slice(0, 2).map((t) => <span key={t}>{t}</span>)}</div>}
                        {q.ok && q.tips?.length > 0 && <div className="tiny" style={{ color: '#8a5d00' }}>{q.tips[0]}</div>}
                      </div>
                    )}
                    {VIEWS.find((x) => x.key === v.key) && <input ref={(el) => (inputs.current[v.key] = el)} type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files[0] && check(e.target.files[0], v.key)} />}
                  </div>
                )
              })}
            </div>
            <div className="row wrap">
              <button className="btn accent" disabled={busy || okResults.length === 0} onClick={analyze}>{busy ? <div className="spinner" /> : <>Estimate my measurements ({okResults.length} photo{okResults.length === 1 ? '' : 's'})</>}</button>
              <button className="btn ghost" onClick={skip} disabled={busy}><SkipForward size={15} /> Skip photos - estimate from height{profile.weight ? ' & weight' : ''}</button>
            </div>
            <p className="tiny muted">Photos are sent to the FitIQ service, analysed in memory and discarded. Only the silhouette preview you see is returned - no photo is stored.</p>
          </div>
          <div className="card col" style={{ gap: 10 }}>
            <h3>Photo guide</h3>
            {['Plain background, good even light', 'Fitted clothes (gym wear is ideal); no jackets', 'Phone at waist height, 2–3 m away (or use a timer)', 'Whole body visible: head to feet', 'Feet hip-width apart, arms slightly out', `Your height (${profile.height} cm) sets the scale`].map((t, i) => (
              <div key={t} className="row small"><div className="step-num" style={{ width: 22, height: 22, fontSize: 11 }}>{i + 1}</div>{t}</div>
            ))}
            <div className="divider" />
            <div className="banner info small">More views = tighter measurement ranges. The 45° view is cross-checked against front + side for consistency.</div>
          </div>
        </div>
      )}

      {step === 2 && profile && <Review profile={profile} save={save} refresh={refreshProfile} notify={notify} meta={meta} />}
    </div>
  )
}

function Review({ profile, save, notify, meta }) {
  const m = Object.fromEntries(Object.entries(profile.measurements).map(([k, v]) => [k, v.value]))
  const cap = profile.capture || {}
  return (
    <div className="grid" style={{ gridTemplateColumns: '360px minmax(0,1fr)' }}>
      <div className="card col">
        <Avatar3D measurements={m} height={profile.height} gender={profile.gender} />
        <div className="row wrap small">
          <span className="pill dark">{cap.variant === 'photo_fs' ? 'Front + side photos' : cap.variant === 'photo_f' ? 'Front photo' : 'Height / weight estimate'}</span>
          {cap.views_used?.length > 0 && <span className="pill">{cap.views_used.length} views: {cap.views_used.join(', ').replace('angle45', '45°')}</span>}
          {cap.quality != null && <span className="pill">capture quality {pct(cap.quality)}</span>}
          {cap.consistency?.mean_pct_error != null && <span className="pill blue">multi-view consistency ±{cap.consistency.mean_pct_error}%</span>}
        </div>
      </div>
      <div className="col" style={{ gap: 16 }}>
        <div className="card">
          <div className="row between"><h3>Your measurements</h3><span className="tiny muted">80% of people's true value falls inside the range</span></div>
          {cap.variant === 'basic' && <div className="banner warn small" style={{ marginBottom: 10 }}><AlertTriangle size={16} />Estimated from height{profile.weight ? ' and weight' : ''} only - ranges are wide. Add photos, your usual size, or tape-measure your chest & waist for sharper recommendations.</div>}
          <MeasurementTable profile={profile} onSave={async (c) => { await save({ corrections: c }); notify('Measurements confirmed') }} />
        </div>
        <div className="grid g2">
          <div className="card col">
            <h3>Brands you wear <span className="muted small">optional, sharpens recommendations</span></h3>
            <BrandSizes profile={profile} meta={meta} save={save} />
          </div>
          <div className="card col">
            <h3>Fit preference</h3>
            <div className="seg">{PREFS.map((p) => <button key={p} className={profile.preference === p ? 'on' : ''} onClick={() => save({ preference: p })}>{p}</button>)}</div>
            <span className="tiny muted">Shifts the comfort range FitIQ aims for. Your feedback after purchases fine-tunes it further per body region.</span>
          </div>
        </div>
        <div className="row"><button className="btn accent" onClick={() => go('/shop')}>Start shopping with my fit <ArrowRight size={16} /></button><span className="small muted">Profile code <b className="mono">{profile.id}</b> - use it in any store.</span></div>
      </div>
    </div>
  )
}
