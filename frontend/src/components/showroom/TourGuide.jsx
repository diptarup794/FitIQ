import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, MessageCircle, Mic, MicOff, Play, Send, Shirt, Volume2, VolumeX, X } from 'lucide-react'
import { api } from '../../api'
import { go, useApp } from '../../App.jsx'
import { Bold, Cards, Trace } from '../Chat.jsx'

/*
  "Tapu" - FitIQ's original showroom mascot: a little round stylist with a measuring-tape scarf.
  Pure SVG + CSS (no assets). Gives a guided tour: each step highlights a control, says what it does
  and can demonstrate it (switch lighting, open the fit map, move the camera...).
*/
export function Tapu({ talking, mood = 'happy', size = 92 }) {
  // Tapu: a glossy vinyl-toy style 3D figure (round head, body, little hands, no legs), lit with a soft rim glow.
  return (
    <svg className={`tapu ${talking ? 'talking' : ''} ${mood === 'wow' ? 'wow' : ''}`} width={size} height={size * 1.15} viewBox="0 0 120 138" aria-hidden="true">
      <defs>
        <radialGradient id="tpHead" cx="36%" cy="30%" r="78%"><stop offset="0" stopColor="#c9fff8" /><stop offset=".28" stopColor="#3fe0cf" /><stop offset=".7" stopColor="#0c9e92" /><stop offset="1" stopColor="#04443f" /></radialGradient>
        <radialGradient id="tpBody" cx="38%" cy="22%" r="85%"><stop offset="0" stopColor="#b5f7ef" /><stop offset=".35" stopColor="#22c6b6" /><stop offset=".8" stopColor="#08776d" /><stop offset="1" stopColor="#033a35" /></radialGradient>
        <radialGradient id="tpHand" cx="35%" cy="30%" r="75%"><stop offset="0" stopColor="#d6fffb" /><stop offset=".45" stopColor="#2fd3c3" /><stop offset="1" stopColor="#06635b" /></radialGradient>
        <radialGradient id="tpEye" cx="40%" cy="35%" r="70%"><stop offset="0" stopColor="#3b4a66" /><stop offset=".6" stopColor="#0d1424" /><stop offset="1" stopColor="#03060c" /></radialGradient>
        <radialGradient id="tpGlow" cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="rgba(25,227,210,.55)" /><stop offset="1" stopColor="rgba(25,227,210,0)" /></radialGradient>
        <linearGradient id="tpTape" x1="0" x2="1"><stop offset="0" stopColor="#ffe7a8" /><stop offset=".5" stopColor="#ffc24a" /><stop offset="1" stopColor="#d48f12" /></linearGradient>
        <linearGradient id="tpRim" x1="1" x2="0" y1="0" y2="0"><stop offset="0" stopColor="rgba(255,46,136,.75)" /><stop offset=".35" stopColor="rgba(255,46,136,0)" /></linearGradient>
        <filter id="tpSoft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.2" /></filter>
      </defs>
      <ellipse className="tapu-glow" cx="60" cy="70" rx="58" ry="62" fill="url(#tpGlow)" />
      <ellipse className="tapu-shadow" cx="60" cy="131" rx="24" ry="4.5" fill="rgba(0,0,0,.45)" filter="url(#tpSoft)" />
      <g className="tapu-bob">
        {/* body: a rounded bean, no legs */}
        <path d="M30 92 C 30 72, 90 72, 90 92 C 90 112, 78 122, 60 122 C 42 122, 30 112, 30 92 Z" fill="url(#tpBody)" />
        <path d="M30 92 C 30 72, 90 72, 90 92 C 90 112, 78 122, 60 122 C 42 122, 30 112, 30 92 Z" fill="url(#tpRim)" />
        <ellipse cx="46" cy="88" rx="9" ry="5" fill="rgba(255,255,255,.35)" transform="rotate(-25 46 88)" />
        {/* tape-measure scarf */}
        <path d="M33 84 Q60 98 87 84 L88 91 Q60 106 32 91 Z" fill="url(#tpTape)" />
        <path d="M33 84 Q60 98 87 84" fill="none" stroke="rgba(255,255,255,.6)" strokeWidth="1" />
        {[40, 46, 52, 58, 64, 70, 76, 82].map((x, i) => <line key={x} x1={x} y1={88 + (x < 60 ? (60 - x) * -0.1 : (x - 60) * -0.1) + 1.5} x2={x} y2={88 + (x < 60 ? (60 - x) * -0.1 : (x - 60) * -0.1) + (i % 2 ? 4.5 : 6)} stroke="#8a5a06" strokeWidth=".9" />)}
        <path d="M78 90 l8 18 l-7 1.5 z" fill="url(#tpTape)" />
        {/* little hands */}
        <g className="tapu-hand-l"><circle cx="27" cy="101" r="7.5" fill="url(#tpHand)" /><ellipse cx="25" cy="98.5" rx="2.6" ry="1.6" fill="rgba(255,255,255,.55)" /></g>
        <g className="tapu-hand-r"><circle cx="95" cy="99" r="7.5" fill="url(#tpHand)" /><ellipse cx="93" cy="96.5" rx="2.6" ry="1.6" fill="rgba(255,255,255,.55)" /></g>
        {/* round head */}
        <g className="tapu-head">
          <ellipse cx="60" cy="79" rx="22" ry="4" fill="rgba(0,0,0,.25)" filter="url(#tpSoft)" />
          <circle cx="60" cy="46" r="33" fill="url(#tpHead)" />
          <circle cx="60" cy="46" r="33" fill="url(#tpRim)" />
          <ellipse cx="45" cy="28" rx="12" ry="7" fill="rgba(255,255,255,.55)" transform="rotate(-30 45 28)" />
          <circle cx="40" cy="22" r="2.2" fill="rgba(255,255,255,.9)" />
          {/* eyes */}
          <g className="tapu-eyes">
            <ellipse cx="48" cy="48" rx="6.4" ry="8" fill="url(#tpEye)" /><ellipse cx="72" cy="48" rx="6.4" ry="8" fill="url(#tpEye)" />
            <circle cx="50.3" cy="44.5" r="2.4" fill="#fff" /><circle cx="74.3" cy="44.5" r="2.4" fill="#fff" />
            <circle cx="46.5" cy="51.5" r="1" fill="rgba(255,255,255,.7)" /><circle cx="70.5" cy="51.5" r="1" fill="rgba(255,255,255,.7)" />
          </g>
          <ellipse cx="40" cy="60" rx="5" ry="3" fill="#ff7eb0" opacity=".45" /><ellipse cx="80" cy="60" rx="5" ry="3" fill="#ff7eb0" opacity=".45" />
          {mood === 'wow'
            ? <ellipse className="tapu-mouth" cx="60" cy="63" rx="3.6" ry="4.2" fill="#0d1424" />
            : <path className="tapu-mouth" d="M53 61 q7 7 14 0" stroke="#0d1424" strokeWidth="2.6" strokeLinecap="round" fill="#7a1f3a" />}
        </g>
      </g>
    </svg>
  )
}

export default function TourGuide({ steps, autoStart, onDone, reaction, productId, productName, onAgentAction }) {
  const [i, setI] = useState(-1)
  const [typed, setTyped] = useState('')
  const [bubble, setBubble] = useState(null)       // short reactive line when not touring
  const prev = useRef(null)
  const touring = i >= 0
  const step = touring ? steps[i] : null
  const text = step ? (typeof step.text === 'function' ? step.text() : step.text) : bubble

  // first visit: start after the entrance animation
  useEffect(() => { if (!autoStart) return; const t = setTimeout(() => setI((x) => (x < 0 ? 0 : x)), 3400); return () => clearTimeout(t) }, [])

  // run the step's demo action + highlight its target
  useEffect(() => {
    document.querySelectorAll('.tour-focus').forEach((e) => e.classList.remove('tour-focus'))
    if (!step) return
    step.action?.()
    const t = setTimeout(() => {
      const el = step.target && document.querySelector(step.target)
      if (el) { el.classList.add('tour-focus'); el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }) }
    }, 250)
    return () => clearTimeout(t)
  }, [i])
  useEffect(() => () => document.querySelectorAll('.tour-focus').forEach((e) => e.classList.remove('tour-focus')), [])

  // typewriter
  useEffect(() => {
    if (!text) { setTyped(''); return }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setTyped(text); return }
    let k = 0
    setTyped('')
    const id = setInterval(() => { k += 2; setTyped(text.slice(0, k)); if (k >= text.length) clearInterval(id) }, 18)
    return () => clearInterval(id)
  }, [text])

  // short reactions (preset / size changes) when not touring
  useEffect(() => {
    if (touring || !reaction || reaction === prev.current) return
    prev.current = reaction
    setBubble(reaction)
    const t = setTimeout(() => setBubble(null), 4200)
    return () => clearTimeout(t)
  }, [reaction])

  // ---- chat: Tapu answers questions using the FitIQ agent (same backend as "Ask FitIQ")
  const { profile, refreshProfile } = useApp()
  const [chatOpen, setChatOpen] = useState(false)
  const [msgs, setMsgs] = useState([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [city, setCity] = useState(profile?.city)
  const listRef = useRef(null)
  const thread = useRef(Math.random().toString(36).slice(2))      // short-term memory: follow-ups like "what about L?"
  useEffect(() => { listRef.current?.scrollTo({ top: 1e6, behavior: 'smooth' }) }, [msgs, busy])

  // ---- voice: speak to Tapu (Web Speech API, en-IN / hi-IN) and Tapu speaks back once you've used the mic
  const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)
  const [listening, setListening] = useState(false)
  const [lang, setLang] = useState('en-IN')
  const [voiceOut, setVoiceOut] = useState(() => localStorage.getItem('fitiq.tapu.voice') === '1')
  const recRef = useRef(null)
  useEffect(() => { localStorage.setItem('fitiq.tapu.voice', voiceOut ? '1' : '0'); if (!voiceOut) window.speechSynthesis?.cancel() }, [voiceOut])
  const speak = (text) => {
    if (!voiceOut || !window.speechSynthesis) return
    const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, '').replace(/[•→]/g, ' ').slice(0, 420))
    u.lang = lang; u.rate = 1.03; u.pitch = 1.15
    const v = window.speechSynthesis.getVoices().find((x) => x.lang === lang) || window.speechSynthesis.getVoices().find((x) => x.lang?.startsWith('en-IN'))
    if (v) u.voice = v
    window.speechSynthesis.cancel(); window.speechSynthesis.speak(u)
  }
  const listen = () => {
    if (!SR) return
    if (listening) { recRef.current?.stop(); return }
    const r = new SR(); recRef.current = r
    r.lang = lang; r.interimResults = true; r.maxAlternatives = 1
    let finalText = ''
    r.onresult = (e) => {
      const t = Array.from(e.results).map((x) => x[0].transcript).join(' ')
      setQ(t); if (e.results[e.results.length - 1].isFinal) finalText = t
    }
    r.onend = () => { setListening(false); if (finalText.trim()) { setVoiceOut(true); ask(finalText) } }
    r.onerror = () => setListening(false)
    setListening(true); r.start()
  }

  // ---- the agent's hands: run the actions it returned, pointing at each control as it changes it
  const pointAt = (sel) => {
    const el = sel && document.querySelector(sel)
    if (!el) return
    el.classList.add('tour-focus'); el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    setTimeout(() => el.classList.remove('tour-focus'), 2600)
  }
  const runActions = (actions = []) => {
    const TARGET = { set_size: '.sr-sizes', show_fitmap: '.sr-view', camera: '.sr-shots' }
    actions.filter((a) => a.type !== 'offer_swap').forEach((a, k) => setTimeout(() => {
      onAgentAction?.(a); pointAt(TARGET[a.type])
    }, 350 + k * 650))
  }
  const ask = async (m) => {
    const message = (m ?? q).trim()
    if (!message || busy) return
    setQ(''); setMsgs((x) => [...x, { role: 'user', text: message }]); setBusy(true)
    try {
      const r = await api.chat({ message, profile_id: profile?.id, product_id: productId, city, thread_id: thread.current })
      if (r.city) setCity(r.city)
      const swap = (r.actions || []).find((a) => a.type === 'offer_swap')
      setMsgs((x) => [...x, { role: 'bot', text: r.response, cards: r.cards, trace: r.trace, ms: r.ms, swap: swap?.items }])
      runActions(r.actions)
      speak(r.response)
      if (r.intent === 'feedback') refreshProfile()
    } catch (e) { setMsgs((x) => [...x, { role: 'bot', text: `Oops - ${e.message}` }]) } finally { setBusy(false) }
  }
  const onAction = (a, msg) => {
    if (a === 'reserved') { setMsgs((x) => [...x, { role: 'bot', text: `Done! ${msg}. I'll keep it for you.` }]); return }
    if (a === 'create_profile' || a === 'add_photos') go('/onboard')
    else if (a === 'review_measurements') go('/profile')
    else if (a === 'confirmed') setMsgs((x) => [...x, { role: 'bot', text: 'Done! Your profile is updated.' }])
    else if (a === 'cancelled') setMsgs((x) => [...x, { role: 'bot', text: 'No problem - nothing changed.' }])
  }
  const suggestions = ['What size should I get and is it in a store near me?', 'Why this size?', 'What about the next size up?', 'Show me the back', 'Show me alternatives', 'Reserve it for me']

  // ---- Tapu flies to whatever the tour step is about (desktop/tablet; on phones it stays in its corner)
  const home = useRef(null)
  const [fly, setFly] = useState(null)             // { x, y, flip } in viewport px, or null = at home
  const [moving, setMoving] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const canFly = () => window.innerWidth > 900
  const homePos = () => { const r = home.current?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, flip: false } : null }
  const flyRef = useRef(null)
  flyRef.current = fly
  const moveTo = (p) => {
    if (!p) return
    const f = flyRef.current
    if (f && Math.abs(f.x - p.x) < 2 && Math.abs(f.y - p.y) < 2) { if (f.flip !== p.flip) setFly(p); return }
    setMoving(true); setFly(p)
    clearTimeout(moveTo.t); moveTo.t = setTimeout(() => setMoving(false), 1000)   // fallback if transitionend is missed
  }
  const place = () => {
    if (!step || !canFly()) return null
    const vw = window.innerWidth, vh = window.innerHeight
    const W = 92, H = 106, BUB = 300, clamp = (v, a, b) => Math.max(a, Math.min(b, v))
    const panel = document.querySelector('.sr-panel')?.getBoundingClientRect()
    const stageR = panel ? panel.left - 12 : vw - 360
    const el = step.target && document.querySelector(step.target)
    const r = el?.getBoundingClientRect()
    if (r && r.width && r.left > vw * 0.55) {          // right panel: stand just left of it, talk towards the stage
      return { x: r.left - W - 16, y: clamp(r.top + r.height / 2 - H / 2, 72, vh - H - 12), flip: true }
    }
    if (r && r.width) {                                  // dock / bottom controls: hop on top of the control
      return { x: clamp(r.left + r.width / 2 - W / 2, 12, stageR - W - BUB - 20), y: clamp(r.top - H - 6, 72, vh - H - 12), flip: false }
    }
    const cx = stageR / 2                                // no target: stand on the stage beside the model
    const x = clamp(cx - 250, 12, stageR - W - 12)
    return { x, y: clamp(vh * 0.56, 72, vh - H - 140), flip: x - BUB - 20 > 0 }
  }
  useEffect(() => {
    if (!touring || leaving) return
    const t = setTimeout(() => moveTo(place()), 420)     // after the step's action + scrollIntoView settle
    const onR = () => moveTo(place())
    window.addEventListener('resize', onR)
    return () => { clearTimeout(t); window.removeEventListener('resize', onR) }
  }, [i, touring, leaving])
  // when the tour starts, take off from the home corner
  useLayoutEffect(() => { if (touring && !fly && canFly()) setFly(homePos()) }, [touring])

  const end = () => {
    if (!fly) { setI(-1); onDone?.(); return }
    setLeaving(true); moveTo(homePos())                  // fly back home, then dock
    setTimeout(() => { setFly(null); setLeaving(false); setMoving(false); setI(-1); onDone?.() }, 950)
  }
  const startTour = () => { setChatOpen(false); setI(0) }
  const talking = busy || moving || (!!text && typed.length < (text?.length || 0))

  const body = (
    <div className={`tour ${touring ? 'on' : ''} ${fly ? 'flying' : ''} ${fly?.flip ? 'flip' : ''} ${moving ? 'moving' : ''} ${leaving ? 'leaving' : ''}`}
      style={fly ? { left: fly.x, top: fly.y } : undefined}
      onTransitionEnd={(e) => { if (e.target === e.currentTarget) setMoving(false) }}>
      {chatOpen && !touring && (
        <div className="tour-bubble tapu-chat">
          <div className="tapu-chat-head">
            <b>Ask Tapu</b><span className="tour-step">{productName ? `about ${productName}` : 'your FitIQ stylist'}</span>
            <span style={{ flex: 1 }} />
            {SR && <button className="tapu-x tapu-lang" onClick={() => setLang(lang === 'en-IN' ? 'hi-IN' : 'en-IN')} title="Voice language">{lang === 'en-IN' ? 'EN' : 'हि'}</button>}
            {window.speechSynthesis && <button className="tapu-x" onClick={() => setVoiceOut(!voiceOut)} title={voiceOut ? 'Mute Tapu' : 'Let Tapu speak'}>{voiceOut ? <Volume2 size={13} /> : <VolumeX size={13} />}</button>}
            <button className="tapu-x" onClick={() => setChatOpen(false)} title="Close"><X size={14} /></button>
          </div>
          <div className="tapu-msgs" ref={listRef}>
            <div className="tapu-msg bot">Hi! Ask me which size to buy, why, whether it's in a store near you, or tell me how something fitted.</div>
            {msgs.map((m, k) => (
              <div key={k} className={`tapu-msg ${m.role}`}>
                <span><Bold text={m.text || ''} /></span>
                {m.cards?.length > 0 && <div className="tapu-cards"><Cards cards={m.cards.filter((c) => !(m.swap && c.type === 'alternatives'))} onAction={onAction} /></div>}
                {m.swap?.length > 0 && (
                  <div className="tapu-swaps">
                    {m.swap.map((it) => (
                      <button key={it.id} onClick={() => onAgentAction?.({ type: 'swap_product', id: it.id })}>
                        <Shirt size={13} /> <span><b>{it.name}</b><small>Your size {it.size} · {Math.round(it.p_good * 100)}% fit</small></span><em>Try on</em>
                      </button>
                    ))}
                  </div>
                )}
                {m.trace?.length > 0 && <div className="tapu-trace"><Trace trace={m.trace} ms={m.ms} /></div>}
              </div>
            ))}
            {busy && (
              <div className="tapu-msg bot">
                <span className="tapu-dots"><i /><i /><i /></span>
              </div>
            )}
          </div>
          <div className="tapu-sugg">
            <button className="tapu-tour" onClick={startTour}><Play size={11} /> Take the tour</button>
            {suggestions.map((t) => <button key={t} onClick={() => ask(t)}>{t}</button>)}
          </div>
          <form className="tapu-input" onSubmit={(e) => { e.preventDefault(); ask() }}>
            {SR && <button type="button" className={`tapu-mic ${listening ? 'on' : ''}`} onClick={listen} title={listening ? 'Stop listening' : 'Speak to Tapu'}>{listening ? <MicOff size={14} /> : <Mic size={14} />}</button>}
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={listening ? 'Listening…' : 'Ask Tapu anything…'} />
            <button type="submit" disabled={busy || !q.trim()}><Send size={14} /></button>
          </form>
        </div>
      )}
      {text && !(chatOpen && !touring) && (
        <div className="tour-bubble" key={touring ? `s${i}` : bubble}>
          {touring && <div className="tour-step">{i + 1} / {steps.length}{step.title ? ` · ${step.title}` : ''}</div>}
          <p>{typed}<span className="tour-caret" /></p>
          {touring && (
            <div className="tour-nav">
              <button onClick={end} className="tour-skip"><X size={13} /> {i === steps.length - 1 ? 'Close' : 'Skip'}</button>
              <span style={{ flex: 1 }} />
              {i > 0 && <button onClick={() => setI(i - 1)}><ChevronLeft size={14} /></button>}
              {i < steps.length - 1
                ? <button className="tour-next" onClick={() => setI(i + 1)}>Next <ChevronRight size={14} /></button>
                : <button className="tour-next" onClick={end}>Let's shop!</button>}
            </div>
          )}
        </div>
      )}
      <button className="tour-buddy" onClick={() => (touring ? null : setChatOpen(!chatOpen))} title={touring ? 'Tapu, your FitIQ stylist' : 'Ask Tapu or take the tour'}>
        <Tapu talking={talking} mood={busy ? 'wow' : step?.mood} />
        {!touring && !chatOpen && !text && <span className="tour-hint"><MessageCircle size={10} /> Ask me</span>}
      </button>
    </div>
  )
  // while flying Tapu lives in a fixed layer above the whole showroom; its corner keeps a placeholder
  return fly
    ? <><div ref={home} className="tour-home" />{createPortal(body, document.body)}</>
    : <div ref={home} className="tour-home">{body}</div>
}
