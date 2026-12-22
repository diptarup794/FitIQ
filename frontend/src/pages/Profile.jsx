import { useEffect, useState } from 'react'
import { Camera, LogOut, ShieldCheck, Trash2 } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'
import Avatar3D from '../components/Avatar3D.jsx'
import BrandSizes from '../components/BrandSizes.jsx'
import MeasurementTable from '../components/MeasurementTable.jsx'
import ProfileQR from '../components/ProfileQR.jsx'
import { ftIn, useUnit } from '../units.jsx'

const PREFS = ['slim', 'regular', 'relaxed', 'oversized']

function Offset({ label, o }) {
  if (!o) return <div className="row between small"><span>{label}</span><span className="muted">no feedback yet</span></div>
  const sd = Math.sqrt(o.var)
  const pos = Math.max(0, Math.min(100, ((o.mean + 6) / 12) * 100))
  return (
    <div className="col" style={{ gap: 4 }}>
      <div className="row between small"><span>{label}</span><b className="mono">{o.mean > 0 ? '+' : ''}{o.mean} cm ± {sd.toFixed(1)}</b></div>
      <div style={{ position: 'relative', height: 8, background: 'linear-gradient(90deg,#d6e1f3,#f4efe8 50%,#f7d9b5)', borderRadius: 5 }}>
        <div style={{ position: 'absolute', left: `${pos}%`, top: -4, width: 4, height: 16, background: '#16130f', borderRadius: 2 }} />
      </div>
      <div className="row between tiny muted"><span>prefers closer fit</span><span>{o.n} feedback{o.n === 1 ? '' : 's'}</span><span>prefers more room</span></div>
    </div>
  )
}

export default function Profile() {
  const { profile, setProfile, signOut, notify, meta } = useApp()
  const [audit, setAudit] = useState([])
  const [unit] = useUnit()
  useEffect(() => { if (profile) api.audit(profile.id).then((r) => setAudit(r.events)) }, [profile?.updated])
  if (!profile) return (
    <div className="card col" style={{ alignItems: 'flex-start' }}>
      <h2>No Fit Profile on this device</h2>
      <p className="muted">Create one in about a minute, or load a demo profile from the home page.</p>
      <button className="btn accent" onClick={() => go('/onboard')}>Create Fit Profile</button>
    </div>
  )
  const m = Object.fromEntries(Object.entries(profile.measurements).map(([k, v]) => [k, v.value]))
  const save = async (patch) => { const p = await api.patchProfile(profile.id, patch); setProfile(p) }
  const del = async () => {
    if (!confirm('Delete your Fit Profile, measurements and feedback permanently?')) return
    await api.deleteProfile(profile.id); signOut(); notify('Profile deleted'); go('/')
  }

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="row between wrap">
        <div><span className="kicker">My Fit Profile</span><h1 style={{ marginTop: 6 }}>{profile.account?.name || profile.nickname}</h1>
          <span className="small muted">Fit ID <b className="mono">{profile.id}</b> · mobile {profile.account?.phone_masked} · sign in anytime with your name + mobile</span></div>
        <div className="row"><button className="btn secondary sm" onClick={() => go('/onboard')}><Camera size={15} /> Retake photos</button><button className="btn ghost sm" onClick={signOut}><LogOut size={15} /> Sign out</button></div>
      </div>
      <div className="grid" style={{ gridTemplateColumns: '340px minmax(0,1fr)', alignItems: 'start' }}>
        <div className="col" style={{ gap: 14 }}>
          <div className="card"><Avatar3D measurements={m} height={profile.height} gender={profile.gender} /></div>
          <div className="card row" style={{ gap: 14 }}>
            <ProfileQR pid={profile.id} size={96} />
            <div className="col small" style={{ gap: 4 }}><b>Show this in store</b><span className="muted">An associate scans it to see your sizes for this visit - or just tell them your name and mobile number.</span></div>
          </div>
        </div>
        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="row between"><h3>Measurements</h3><span className="small muted">{unit === 'in' ? ftIn(profile.height) : `${profile.height} cm`}{profile.weight ? ` · ${profile.weight} kg` : ''} · overall confidence {pct(profile.measurement_confidence)}</span></div>
            <MeasurementTable profile={profile} onSave={async (c) => { await save({ corrections: c }); notify('Measurements confirmed') }} />
          </div>
          <div className="card col">
            <div className="row between"><h3>Brands you wear</h3><span className="small muted">add, change or remove any time</span></div>
            <BrandSizes profile={profile} meta={meta} save={async (b) => { await save(b); notify('Brand sizes updated') }} />
          </div>
          <div className="grid g2">
            <div className="card col">
              <h3>Fit preference</h3>
              <div className="seg">{PREFS.map((p) => <button key={p} className={profile.preference === p ? 'on' : ''} onClick={() => save({ preference: p })}>{p}</button>)}</div>
            </div>
            <div className="card col">
              <h3>What FitIQ has learned about you</h3>
              <Offset label="Upper body (chest, shoulders)" o={profile.offsets?.upper} />
              <Offset label="Lower body (waist, hips, thighs)" o={profile.offsets?.lower} />
              <span className="tiny muted">Personal comfort offsets, updated by Bayesian inference from your fit feedback. They shift the ideal room FitIQ aims for in every product.</span>
            </div>
          </div>
          <div className="grid g2">
            <div className="card">
              <h3>Fit feedback & purchases</h3>
              {(profile.feedback || []).length === 0 && (profile.history || []).length === 0 && <p className="small muted">Nothing yet. After you try or buy something, tell FitIQ how it fitted.</p>}
              {(profile.feedback || []).slice().reverse().map((f, i) => (
                <div key={i} className="row between small" style={{ padding: '5px 0', borderBottom: '1px solid #e6eeec' }}>
                  <span><a href={`#/product/${f.product_id}`}>{f.product_id}</a> · size {f.size} · <span className="muted">{f.channel}</span></span>
                  <span className={`pill ${f.overall === 'good' ? 'good' : 'warn'}`}>{f.overall.replace('_', ' ')}{Object.keys(f.regions || {}).length ? ` (${Object.entries(f.regions).map(([r, v]) => `${r} ${v}`).join(', ')})` : ''}</span>
                </div>
              ))}
              {(profile.history || []).slice().reverse().map((h, i) => (
                <div key={`h${i}`} className="row between small" style={{ padding: '5px 0', borderBottom: '1px solid #e6eeec' }}>
                  <span><a href={`#/product/${h.product_id}`}>{h.product_id}</a> · size {h.size}</span><span className="pill">{h.channel === 'online' ? 'ordered online' : 'reserved in store'}</span>
                </div>
              ))}
            </div>
            <div className="card col">
              <h3 className="row" style={{ gap: 8 }}><ShieldCheck size={18} color="#1f8a5b" /> Privacy & consent</h3>
              <label className="check"><input type="checkbox" checked readOnly disabled /><span>Measurements processing (required). Raw photos are never stored.</span></label>
              <label className="check"><input type="checkbox" checked={profile.consent.store_access} onChange={(e) => save({ consent_store_access: e.target.checked })} /><span>Also let associates look me up by Fit ID alone (without my QR or phone number)</span></label>
              <label className="check"><input type="checkbox" checked={profile.consent.training} onChange={(e) => save({ consent_training: e.target.checked })} /><span>Use my fit feedback to improve FitIQ</span></label>
              <button className="btn danger sm" style={{ alignSelf: 'flex-start' }} onClick={del}><Trash2 size={14} /> Delete my Fit Profile</button>
              <details className="small"><summary className="muted" style={{ cursor: 'pointer' }}>Access & change log ({audit.length})</summary>
                {audit.map((a) => <div key={a.id} className="tiny mono" style={{ padding: '3px 0' }}>{new Date(a.created * 1000).toLocaleString()} · {a.event}</div>)}
              </details>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
