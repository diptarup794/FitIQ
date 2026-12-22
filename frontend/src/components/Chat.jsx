import { useEffect, useRef, useState } from 'react'
import { Bot, ChevronDown, ChevronRight, Send, X, Workflow } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'

export function Bold({ text }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((p, i) => (p.startsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p}</span>))
}

export function Cards({ cards, onAction }) {
  const { profile, refreshProfile, notify } = useApp()
  return cards.map((c, i) => {
    if (c.type === 'cta') return <button key={i} className="btn sm accent" onClick={() => onAction(c.action)}>{c.label}</button>
    if (c.type === 'recommendation') {
      const r = c.rec
      return (
        <div key={i} className="card flat" style={{ padding: 10 }}>
          <div className="row between"><b>Recommended: {r.recommended}</b><span className={`pill ${r.confidence === 'high' ? 'good' : r.confidence === 'medium' ? 'warn' : 'bad'}`}>{r.confidence} confidence</span></div>
          <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
            {r.sizes.map((s) => <span key={s.label} className={`pill ${s.label === r.recommended ? 'dark' : ''}`}>{s.label} {pct(s.p_good)}</span>)}
          </div>
        </div>
      )
    }
    if (c.type === 'stock') {
      const s = c.stock
      return (
        <div key={i} className="card flat" style={{ padding: 10 }}>
          <div className="row between"><b>Availability · size {s.size}</b><span className="pill">simulated inventory</span></div>
          {s.stores.slice(0, 3).map((st) => (
            <div key={st.store_id} className="row between small" style={{ marginTop: 4 }}>
              <span>{st.name} <span className="muted">{st.distance_km != null ? `${st.distance_km} km` : st.city}</span></span>
              <span className={`pill ${st.qty > 0 ? 'good' : 'bad'}`}>{st.qty > 0 ? `${st.qty} in stock` : 'out of stock'}</span>
            </div>
          ))}
          <div className="row between small" style={{ marginTop: 4 }}><span>Online · {s.online_delivery_days} days</span><span className={`pill ${s.online_qty ? 'good' : 'bad'}`}>{s.online_qty || 'none'}</span></div>
        </div>
      )
    }
    if (c.type === 'alternatives' || c.type === 'picks') {
      return (
        <div key={i} className="col" style={{ gap: 6 }}>
          {c.items.map((a) => (
            <a key={a.product.id} href={`#/product/${a.product.id}`} className="card flat row between" style={{ padding: 10, textDecoration: 'none' }}>
              <span className="small"><b>{a.product.name}</b><br /><span className="muted">₹{a.product.price} · {a.why ? a.why.slice(-1)[0] : a.product.fit_type}</span></span>
              <span className="pill good">{a.size} · {pct(a.p_good)}</span>
            </a>
          ))}
        </div>
      )
    }
    if (c.type === 'confirm_reserve') return <ConfirmReserve key={i} c={c} onAction={onAction} />
    if (c.type === 'confirm_measurement') {
      return (
        <div key={i} className="row wrap">
          <button className="btn sm accent" onClick={async () => { await api.patchProfile(profile.id, { corrections: c.corrections }); await refreshProfile(); notify('Measurements updated'); onAction('confirmed') }}>Confirm update</button>
          <button className="btn sm secondary" onClick={() => onAction('cancelled')}>Cancel</button>
        </div>
      )
    }
    if (c.type === 'feedback_update') {
      return (
        <div key={i} className="banner good small">Profile updated · recommendation {c.before.size} ({pct(c.before.p_good)}) → <b>{c.after.size} ({pct(c.after.p_good)})</b></div>
      )
    }
    if (c.type === 'sources') {
      return <div key={i} className="tiny muted">Sources: {c.items.map((s) => s.title).join(' · ')}</div>
    }
    return null
  })
}

export default function Chat({ onClose, productId }) {
  const { profile, meta, refreshProfile } = useApp()
  const [msgs, setMsgs] = useState([{ role: 'bot', text: "Hi! I'm FitIQ. Ask me which size to buy, why, whether it's in a store near you, or tell me how something fitted." }])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [city, setCity] = useState(profile?.city || 'Kolkata')
  const [showTrace, setShowTrace] = useState(true)
  const body = useRef(null)
  useEffect(() => { body.current?.scrollTo(0, body.current.scrollHeight) }, [msgs])
  useEffect(() => { if (profile?.city) setCity(profile.city) }, [profile?.city])

  const thread = useRef(Math.random().toString(36).slice(2))     // short-term conversation memory on the server
  const send = async (m) => {
    const message = (m ?? text).trim()
    if (!message || busy) return
    setText('')
    setMsgs((x) => [...x, { role: 'user', text: message }])
    setBusy(true)
    try {
      const r = await api.chat({ message, profile_id: profile?.id, product_id: productId, city, thread_id: thread.current })
      if (r.city && r.city !== city) setCity(r.city)
      setMsgs((x) => [...x, { role: 'bot', text: r.response, cards: r.cards, trace: r.trace, ms: r.ms, intent: r.intent }])
      if (r.intent === 'feedback') refreshProfile()
    } catch (e) {
      setMsgs((x) => [...x, { role: 'bot', text: `Sorry, something went wrong: ${e.message}` }])
    } finally { setBusy(false) }
  }
  const onAction = (a) => {
    if (a === 'create_profile' || a === 'add_photos') { onClose(); go('/onboard') }
    else if (a === 'review_measurements') { onClose(); go('/profile') }
    else if (a === 'confirmed') setMsgs((x) => [...x, { role: 'bot', text: 'Done - your profile is updated and every recommendation now uses the new value.' }])
    else if (a === 'cancelled') setMsgs((x) => [...x, { role: 'bot', text: 'No problem - nothing was changed.' }])
  }
  const suggestions = productId
    ? ['What size should I get?', 'Why this size?', 'Can I get this in a store near me?', 'What is the fabric?', 'The M was slightly tight around the chest', 'Show me alternatives']
    : ['What should I buy?', 'How do I take photos?', 'How is my body data protected?', 'My waist is 84 cm']

  return (
    <div className="chat-panel">
      <div className="chat-head">
        <Bot size={20} />
        <div style={{ flex: 1 }}>
          <b>FitIQ Assistant</b>
          <div className="tiny muted">{productId ? `Context: ${productId}` : 'General'} · LangGraph multi-agent</div>
        </div>
        <select className="input" style={{ width: 120, padding: '5px 8px' }} value={city} onChange={(e) => setCity(e.target.value)}>
          {(meta?.cities || []).map((c) => <option key={c}>{c}</option>)}
        </select>
        <button className="btn ghost sm" title="Toggle agent trace" onClick={() => setShowTrace((s) => !s)}><Workflow size={16} /></button>
        <button className="btn ghost sm" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="chat-body" ref={body}>
        {msgs.map((m, i) => (
          <div key={i} className="col" style={{ gap: 6, alignItems: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
            <div className={`msg ${m.role}`}><Bold text={m.text} /></div>
            {m.cards?.length > 0 && <div className="col" style={{ gap: 6, width: '92%' }}><Cards cards={m.cards} onAction={onAction} /></div>}
            {showTrace && m.trace && <Trace trace={m.trace} ms={m.ms} />}
          </div>
        ))}
        {busy && <div className="row small muted"><div className="spinner" /> agents working…</div>}
      </div>
      <div className="suggest">{suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send() }}>
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about size, fit, stock…" />
        <button className="btn accent" disabled={busy}><Send size={16} /></button>
      </form>
    </div>
  )
}

export function Trace({ trace, ms }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="trace" style={{ width: '92%' }}>
      <div style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} agent trace · {trace.length} steps · {ms} ms
      </div>
      {open && trace.map((t, i) => (
        <div key={i} style={{ marginTop: 4 }}>
          <span className="ag">{t.agent}</span> → <span className="tl">{t.tool}</span> <span style={{ opacity: .6 }}>({t.ms} ms)</span>
          <div style={{ opacity: .85, paddingLeft: 10 }}>{t.summary}</div>
        </div>
      ))}
    </div>
  )
}

// Human-in-the-loop: the agent proposes a reservation, the customer picks where and confirms.
function ConfirmReserve({ c, onAction }) {
  const { profile, notify, refreshProfile } = useApp()
  const [loc, setLoc] = useState(c.options[0]?.location)
  const [state, setState] = useState('ask')       // ask | busy | done | cancelled
  const confirm = async () => {
    setState('busy')
    try {
      const r = await api.reserve(profile.id, { product_id: c.product_id, size: c.size, location: loc })
      if (!r.ok) { notify(r.reason || 'Could not reserve'); setState('ask'); return }
      setState('done'); refreshProfile()
      const msg = r.channel === 'online' ? `Ordered size ${c.size} online` : `Reserved size ${c.size} at ${r.location_name}`
      notify(msg); onAction?.('reserved', msg)
    } catch (e) { notify(e.message); setState('ask') }
  }
  if (state === 'done') return <div className="card flat small" style={{ padding: 10 }}>✓ Done - you'll find it under My Fit Profile.</div>
  if (state === 'cancelled') return <div className="card flat small muted" style={{ padding: 10 }}>Cancelled - nothing was reserved.</div>
  return (
    <div className="card flat confirm-reserve" style={{ padding: 10 }}>
      <b className="small">Reserve size {c.size}</b>
      <div className="col" style={{ gap: 4, marginTop: 6 }}>
        {c.options.map((o) => (
          <label key={o.location} className="row small" style={{ gap: 6, cursor: 'pointer' }}>
            <input type="radio" name={`rsv-${c.product_id}`} checked={loc === o.location} onChange={() => setLoc(o.location)} /> {o.label} <span className="muted">· {o.qty} left</span>
          </label>
        ))}
      </div>
      <div className="row wrap" style={{ marginTop: 8, gap: 6 }}>
        <button className="btn sm accent" disabled={state === 'busy'} onClick={confirm}>{state === 'busy' ? 'Reserving…' : 'Confirm'}</button>
        <button className="btn sm secondary" onClick={() => { setState('cancelled'); onAction?.('cancelled') }}>Cancel</button>
      </div>
    </div>
  )
}
