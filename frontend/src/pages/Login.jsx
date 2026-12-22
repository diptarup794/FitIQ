import { useEffect, useState } from 'react'
import { AlertTriangle, KeyRound, LogIn, ShieldCheck, Store, UserRound } from 'lucide-react'
import { api } from '../api'
import { go, useApp } from '../App.jsx'

export function CustomerLoginForm({ onDone, compact = false }) {
  const { signIn } = useApp()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e, n = name, ph = phone) => {
    e?.preventDefault(); setErr(null); setBusy(true)
    try { const s = await api.loginCustomer(n, ph); signIn(s, { redirect: !onDone }); onDone?.(s) } catch (x) { setErr(x.message) } finally { setBusy(false) }
  }
  CustomerLoginForm.fill = (n, ph) => { setName(n); setPhone(ph); submit(null, n, ph) }
  return (
    <form className="col" style={{ gap: 10 }} onSubmit={submit}>
      <div className="field"><label>Your name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="as on your Fit Profile" autoComplete="name" /></div>
      <div className="field"><label>Mobile number</label><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit mobile" inputMode="tel" autoComplete="tel" /></div>
      {err && <div className="banner bad small"><AlertTriangle size={15} />{err}</div>}
      <button className="btn accent" disabled={busy || !name || !phone}>{busy ? <div className="spinner" /> : <><LogIn size={15} /> Sign in</>}</button>
      {!compact && <span className="tiny muted">No Fit ID needed - we find your profile from your name and number. (In production this step also sends an OTP to your phone.)</span>}
    </form>
  )
}

function SecretForm({ kind }) {
  const { signIn } = useApp()
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e, i = id, sc = secret) => {
    e?.preventDefault(); setErr(null); setBusy(true)
    try { signIn(kind === 'staff' ? await api.loginStaff(i, sc) : await api.loginAdmin(i, sc)) } catch (x) { setErr(x.message) } finally { setBusy(false) }
  }
  SecretForm[kind] = (i, sc) => { setId(i); setSecret(sc); submit(null, i, sc) }
  return (
    <form className="col" style={{ gap: 10 }} onSubmit={submit}>
      <div className="field"><label>{kind === 'staff' ? 'Employee ID' : 'Admin ID'}</label><input className="input mono" value={id} onChange={(e) => setId(e.target.value)} placeholder={kind === 'staff' ? 'EMP1001' : 'ADMIN01'} /></div>
      <div className="field"><label>{kind === 'staff' ? 'PIN' : 'Password'}</label><input className="input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} /></div>
      {err && <div className="banner bad small"><AlertTriangle size={15} />{err}</div>}
      <button className="btn accent" disabled={busy || !id || !secret}>{busy ? <div className="spinner" /> : <><LogIn size={15} /> Sign in</>}</button>
    </form>
  )
}

export default function Login({ query }) {
  const [tab, setTab] = useState(query.as || 'customer')
  const [demo, setDemo] = useState(null)
  useEffect(() => { api.demoAccounts().then(setDemo).catch(() => {}) }, [])
  const tabs = [['customer', 'Customer', UserRound], ['staff', 'Store staff', Store], ['admin', 'Admin', ShieldCheck]]

  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 440px) minmax(0, 1fr)', alignItems: 'start' }}>
      <div className="card col" style={{ gap: 16 }}>
        <div><span className="kicker">Pantaloons FitIQ</span><h2 style={{ marginTop: 6 }}>Sign in</h2></div>
        <div className="seg">{tabs.map(([k, l, Icon]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><Icon size={14} style={{ verticalAlign: -2, marginRight: 4 }} />{l}</button>)}</div>
        {tab === 'customer' && <CustomerLoginForm />}
        {tab === 'staff' && <SecretForm kind="staff" key="staff" />}
        {tab === 'admin' && <SecretForm kind="admin" key="admin" />}
        {tab === 'customer' && <div className="small">New to FitIQ? <a href="#/onboard"><b>Create your Fit Profile</b></a></div>}
      </div>

      <div className="card col" style={{ gap: 12 }}>
        <div className="row"><KeyRound size={18} /><h3 style={{ margin: 0 }}>Demo accounts</h3><span className="pill">dummy data</span></div>
        <p className="small muted">Fictitious people and numbers for testing. Click any row to sign in.</p>
        {demo && tab === 'customer' && (
          <table className="tbl">
            <thead><tr><th>Name</th><th>Mobile</th><th>Fit ID</th><th>Scenario</th></tr></thead>
            <tbody>{demo.customers.map((c, i) => (
              <tr key={c.phone} style={{ cursor: 'pointer' }} onClick={() => CustomerLoginForm.fill?.(c.name, c.phone)}>
                <td><b>{c.name}</b></td><td className="mono">{c.phone}</td><td className="mono small">{c.profile_id}</td>
                <td className="tiny muted">{['Menswear · Kolkata · photos', 'Womenswear · Mumbai · photos', 'Store access OFF (consent demo)', 'No photos · height/weight only'][i]}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {demo && tab === 'staff' && (
          <table className="tbl">
            <thead><tr><th>Employee ID</th><th>PIN</th><th>Store</th></tr></thead>
            <tbody>{demo.staff.map((s) => (
              <tr key={s.emp_id} style={{ cursor: 'pointer' }} onClick={() => SecretForm.staff?.(s.emp_id, s.pin)}>
                <td className="mono"><b>{s.emp_id}</b></td><td className="mono">{s.pin}</td><td className="small">{s.store}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {demo && tab === 'admin' && (
          <table className="tbl">
            <thead><tr><th>Admin ID</th><th>Password</th></tr></thead>
            <tbody>{demo.admins.map((a) => (
              <tr key={a.admin_id} style={{ cursor: 'pointer' }} onClick={() => SecretForm.admin?.(a.admin_id, a.password)}>
                <td className="mono"><b>{a.admin_id}</b></td><td className="mono">{a.password}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        <div className="divider" />
        <div className="grid g3 small">
          <div><b>Customer</b><div className="muted tiny">Shop with your size, Fit Profile, assistant.</div></div>
          <div><b>Store staff</b><div className="muted tiny">Store mode for your store: find customers by Fit ID, name + phone, or QR.</div></div>
          <div><b>Admin</b><div className="muted tiny">Usage, efficiency and model performance dashboards.</div></div>
        </div>
      </div>
    </div>
  )
}
