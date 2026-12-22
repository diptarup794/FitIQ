import { useEffect, useState } from 'react'
import { Activity, BarChart3, Gauge, RefreshCcw, Server, Users } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'
import { HBars } from '../components/charts.jsx'

const KIND_COLORS = { recommendation: '#16130f', chat: '#009b90', store_lookup: '#2f5fa7', order: '#1f8a5b', feedback: '#c98a12' }

function DailyChart({ daily }) {
  if (!daily?.length) return null
  const kinds = Object.keys(KIND_COLORS)
  const totals = daily.map((d) => kinds.reduce((a, k) => a + (d[k] || 0), 0))
  const max = Math.max(...totals, 1)
  const W = 720, H = 200, bw = W / daily.length
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H + 22}`} style={{ width: '100%' }}>
        {daily.map((d, i) => {
          let y = H
          return (
            <g key={d.day}>
              {kinds.map((k) => {
                const h = ((d[k] || 0) / max) * (H - 10)
                y -= h
                return <rect key={k} x={i * bw + 3} y={y} width={bw - 6} height={h} fill={KIND_COLORS[k]} rx="2" />
              })}
              {i % 2 === 0 && <text x={i * bw + bw / 2} y={H + 15} fontSize="10" textAnchor="middle" fill="#8a8279">{d.day.slice(5)}</text>}
            </g>
          )
        })}
      </svg>
      <div className="legend" style={{ flexWrap: 'wrap' }}>{Object.entries(KIND_COLORS).map(([k, c]) => <span key={k}><i style={{ background: c }} />{k.replace('_', ' ')}</span>)}</div>
    </div>
  )
}

export default function Admin() {
  const { notify, meta } = useApp()
  const [u, setU] = useState(null)
  const [sim, setSim] = useState(true)
  const load = () => api.usage(sim).then(setU).catch((e) => notify(e.message))
  useEffect(() => { load() }, [sim])
  useEffect(() => { const t = setInterval(load, 15000); return () => clearInterval(t) }, [sim])
  if (!u) return <div className="row"><div className="spinner" /> loading dashboard…</div>
  const t = u.totals
  const storeName = (id) => meta?.stores?.find((s) => s.id === id)?.name?.replace('Pantaloons ', '') || id
  const followed = u.orders ? u.orders_following_recommendation / u.orders : 0
  const fbTotal = Object.values(u.feedback).reduce((a, b) => a + b, 0)
  const reset = async () => { if (!confirm('Reset demo customers, inventory and feedback?')) return; await api.demoReset(); notify('Demo scenario reset'); load() }
  const refresh = async () => { const r = await api.refresh(); notify(`Product fit intelligence refreshed (${r.products_updated} products)`) }

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="row between wrap">
        <div><span className="kicker">Admin</span><h1 style={{ marginTop: 6 }}>Usage & performance dashboard</h1></div>
        <div className="row wrap">
          <label className="check" style={{ padding: '6px 10px' }}><input type="checkbox" checked={sim} onChange={(e) => setSim(e.target.checked)} /><span className="small">Include simulated demo activity</span></label>
          <button className="btn secondary sm" onClick={() => go('/insights')}><BarChart3 size={14} /> Model insights</button>
          <button className="btn secondary sm" onClick={refresh}><RefreshCcw size={14} /> Refresh fit intelligence</button>
          <button className="btn danger sm" onClick={reset}>Reset demo data</button>
        </div>
      </div>
      {sim && <div className="banner info small"><Activity size={16} /> Includes 14 days of simulated background activity so the charts aren't empty. {u.live_events} events are real activity from this demo session. Untick to see live activity only.</div>}

      <div className="grid g4">
        <div className="card kpi"><span className="small muted row" style={{ gap: 6 }}><Users size={14} /> Active customers (7 days)</span><b>{u.customers_active_7d}</b><span className="tiny muted">{t.login || 0} sign-ins · {t.profile_created || 0} profiles created</span></div>
        <div className="card kpi"><span className="small muted">Size recommendations served</span><b>{(t.recommendation || 0).toLocaleString()}</b><span className="tiny muted">{t.chat || 0} assistant conversations</span></div>
        <div className="card kpi"><span className="small muted">Orders following FitIQ's size</span><b>{pct(followed)}</b><span className="tiny muted">{u.orders_following_recommendation} of {u.orders} orders / reservations</span></div>
        <div className="card kpi"><span className="small muted">Store lookups</span><b>{t.store_lookup || 0}</b><span className="tiny muted">{Object.entries(u.lookup_methods).map(([k, v]) => `${k.replace('_', ' + ')} ${v}`).join(' · ')}</span></div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)' }}>
        <div className="card"><h3>Daily activity</h3><DailyChart daily={u.daily} /></div>
        <div className="card">
          <h3>Store lookups by store</h3>
          <HBars format={(v) => v} data={Object.entries(u.store_lookups).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: storeName(k), value: v }))} />
          <div className="divider" />
          <h3>How customers built profiles</h3>
          <HBars format={(v) => v} height={18} data={Object.entries(u.capture_modes).map(([k, v]) => ({ label: { photo_fs: 'Front + side photos', photo_f: 'Front photo', basic: 'Height / weight only' }[k] || k, value: v }))} />
        </div>
      </div>

      <div className="grid g2">
        <div className="card">
          <h3>Fit feedback received ({fbTotal})</h3>
          <HBars format={(v) => `${v} (${pct(fbTotal ? v / fbTotal : 0)})`} data={['good', 'too_small', 'too_large'].map((k) => ({ label: k.replace('_', ' '), value: u.feedback[k] || 0, color: k === 'good' ? '#1f8a5b' : k === 'too_small' ? '#e8742c' : '#4a7fd0' }))} />
          <p className="tiny muted" style={{ marginTop: 8 }}>Consented outcomes flow into product fit intelligence and future retraining (see Model insights).</p>
        </div>
        <div className="card col">
          <h3 className="row" style={{ gap: 8 }}><Server size={17} /> System & model health</h3>
          <div className="row wrap">
            <span className={`pill ${u.model.fit_engine === 'ml' ? 'good' : 'bad'}`}>fit model: {u.model.fit_engine}</span>
            <span className={`pill ${u.model.return_model ? 'good' : 'bad'}`}>return-risk model {u.model.return_model ? 'loaded' : 'missing'}</span>
            <span className="pill">{u.model.llm_configured ? 'Azure OpenAI phrasing on' : 'LLM off (grounded templates)'}</span>
            <span className="pill">{u.model.catalog_products} products</span>
          </div>
          <div className="row wrap small">
            <span>Active sessions:</span>
            {['customer', 'staff', 'admin'].map((r) => <span key={r} className="pill blue">{r} {u.active_sessions[r] || 0}</span>)}
          </div>
          <div className="small muted">Profiles {u.counts.profiles} · consented fit outcomes {u.counts.fit_outcomes} · orders {u.counts.orders}</div>
        </div>
      </div>

      <div className="card">
        <h3 className="row" style={{ gap: 8 }}><Gauge size={17} /> API efficiency (since server start)</h3>
        <table className="tbl">
          <thead><tr><th>Endpoint</th><th>Requests</th><th>p50</th><th>p95</th><th>Slowest</th><th>Errors</th></tr></thead>
          <tbody>{Object.entries(u.latency).slice(0, 14).map(([route, v]) => (
            <tr key={route}>
              <td className="mono small">{route}</td><td className="mono">{v.requests}</td>
              <td className="mono">{v.p50_ms} ms</td>
              <td className="mono" style={{ color: v.p95_ms > 1000 ? '#c2362b' : v.p95_ms > 300 ? '#8a5d00' : '#1f8a5b', fontWeight: 700 }}>{v.p95_ms} ms</td>
              <td className="mono muted">{v.max_ms} ms</td><td className="mono">{v.errors}</td>
            </tr>
          ))}</tbody>
        </table>
        <p className="tiny muted" style={{ marginTop: 8 }}>Size recommendations (product page) run the fit model for every size, SHAP explanations and return risk; photo analysis (cv/check) runs pose + segmentation and is the slowest step by design.</p>
      </div>
    </div>
  )
}
