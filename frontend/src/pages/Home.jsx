import { useEffect, useRef } from 'react'
import { ArrowRight, Camera, Check, LayoutDashboard, LogIn, MapPin, MessageCircle, QrCode, ScanLine, ShieldCheck, Shirt, Sparkles, Store, UserRound } from 'lucide-react'
import { go, useApp } from '../App.jsx'
import Avatar3D from '../components/Avatar3D.jsx'
import './landing.css'

// Adds .in to any [data-reveal] element when it scrolls into view (staggered via --d).
function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll('[data-reveal]')
    const io = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) }
    }), { threshold: 0.18, rootMargin: '0px 0px -40px 0px' })
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])
}

function Words({ text, start = 0, className = '' }) {
  return text.split(' ').map((w, i) => (
    <span key={i} className={`word ${className}`} style={{ '--d': `${start + i * 70}ms` }}>{w}&nbsp;</span>
  ))
}

function Device() {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const move = (e) => {
      const r = el.getBoundingClientRect()
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5
      el.style.setProperty('--rx', `${(-y * 6).toFixed(2)}deg`)
      el.style.setProperty('--ry', `${(x * 8).toFixed(2)}deg`)
    }
    const leave = () => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg') }
    window.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => { window.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', leave) }
  }, [])
  return (
    <div className="device-wrap" ref={ref}>
      <div className="device">
        <div className="device-notch" />
        <div className="device-screen">
          <div className="scan-ui">
            <span className="corner tl" /><span className="corner tr" /><span className="corner bl" /><span className="corner br" />
            <div className="scanline" />
          </div>
          <Avatar3D height={172} gender="male" showRings measurements={{ chest: 97.3, waist: 85.1, hip: 95.7, shoulder: 40.2, sleeve: 57.2, inseam: 82.3, neck: 39, thigh: 56 }} />
          <div className="device-status"><ScanLine size={13} /> Building your Fit Profile…</div>
        </div>
      </div>
      <div className="float-card fc1"><span className="dot teal" />Chest <b>97.3 cm</b></div>
      <div className="float-card fc2"><span className="dot amber" />Waist <b>85.1 cm</b></div>
      <div className="float-card fc3 size-card"><small>Your size</small><b>M</b><span>Slim Fit Shirt</span></div>
      <div className="float-card fc4"><MapPin size={13} /> In stock · Salt Lake</div>
    </div>
  )
}

const STEPS = [
  [Camera, 'Snap 2–4 photos', 'Front, side, back and 45°. FitIQ checks each one and guides a retake if needed.'],
  [ScanLine, 'Get your Fit Profile', 'Eight body measurements with honest confidence ranges - correct any of them in cm or inches.'],
  [Shirt, 'See your size everywhere', 'Every product shows your best size and how it fits at the chest, waist, hips and more.'],
  [Store, 'Shop online or in store', 'Scan a shelf tag or tell an associate your name - same profile, same size.'],
]

const BARS = [['XS', 4, 96], ['S', 28, 70], ['M', 72, 26], ['L', 60, 14], ['XL', 16, 4]]

export default function Home() {
  const { role } = useApp()
  useReveal()
  const signedInCustomer = role === 'customer'

  return (
    <div className="landing">
      {/* ------------------------------------------------------------------ hero */}
      <section className="hero-x bleed">
        <div className="mesh"><span className="blob b1" /><span className="blob b2" /><span className="blob b3" /><span className="grid-lines" /></div>
        <div className="hero-inner">
          <div className="hero-copy">
            <span className="eyebrow"><Sparkles size={14} /> New from Pantaloons</span>
            <h1 className="hero-title">
              <Words text="Find your perfect fit." />
              <br />
              <Words text="Every size, every store." start={350} className="grad" />
            </h1>
            <p className="hero-sub" data-reveal style={{ '--d': '700ms' }}>
              FitIQ turns a few phone photos into a personal Fit Profile, then tells you which size of every Pantaloons piece will fit you - and why.
            </p>
            <div className="hero-cta" data-reveal style={{ '--d': '850ms' }}>
              {signedInCustomer ? (
                <button className="btn accent lg" onClick={() => go('/shop')}>Start shopping <ArrowRight size={18} /></button>
              ) : (
                <>
                  <button className="btn accent lg" onClick={() => go('/onboard')}><Camera size={18} /> Create my Fit Profile</button>
                  <button className="btn glass lg" onClick={() => go('/login')}><LogIn size={18} /> Sign in</button>
                </>
              )}
            </div>
            <div className="hero-chips" data-reveal style={{ '--d': '1000ms' }}>
              <span><Check size={14} /> 60-second profile</span>
              <span><Check size={14} /> Online & in store</span>
              <span><Check size={14} /> Photos never stored</span>
            </div>
            {role === 'guest' && (
              <div className="role-links" data-reveal style={{ '--d': '1100ms' }}>
                <span>Sign in as</span>
                <button onClick={() => go('/login?as=customer')}><UserRound size={13} /> Customer</button>
                <button onClick={() => go('/login?as=staff')}><Store size={13} /> Store staff</button>
                <button onClick={() => go('/login?as=admin')}><LayoutDashboard size={13} /> Admin</button>
              </div>
            )}
          </div>
          <Device />
        </div>
      </section>

      {/* ------------------------------------------------------------------ marquee */}
      <section className="marquee bleed" aria-hidden="true">
        <div className="marquee-track">
          {[0, 1].map((k) => (
            <div key={k} className="marquee-row">
              {['Photo-based Fit Profile', 'Your size on every product', 'Tight · loose · just right', 'Ask FitIQ', 'Scan in store', 'One profile, every channel', 'Privacy first', 'cm or inches'].map((t) => <span key={t}>{t}<i /></span>)}
            </div>
          ))}
        </div>
      </section>

      {/* ------------------------------------------------------------------ how it works */}
      <section className="section">
        <div className="section-head" data-reveal>
          <span className="kicker">How it works</span>
          <h2>From photo to perfect fit in four steps</h2>
        </div>
        <div className="steps" data-reveal>
          <div className="steps-line" />
          {STEPS.map(([Icon, t, d], i) => (
            <div className="step" key={t} data-reveal style={{ '--d': `${i * 120}ms` }}>
              <div className="step-icon"><Icon size={22} /><span>{i + 1}</span></div>
              <h3>{t}</h3>
              <p>{d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ------------------------------------------------------------------ features */}
      <section className="section feature" data-reveal>
        <div className="feature-copy">
          <span className="kicker">Personal sizing</span>
          <h2>Every size, scored for <em>you</em></h2>
          <p>No more guessing between M and L. FitIQ compares your body with each garment's real measurements, fabric stretch and cut - and shows where it will feel snug, roomy or just right.</p>
          <ul className="ticks"><li><Check size={15} /> Fit map on a 3D mannequin</li><li><Check size={15} /> Slim, regular or relaxed - you choose</li><li><Check size={15} /> Learns from how things actually fit you</li></ul>
        </div>
        <div className="feature-visual card-glass">
          <div className="fv-head"><Shirt size={16} /> Slim Fit Shirt <span className="pill accent">Your size M</span></div>
          {BARS.map(([lbl, good, small], i) => (
            <div className={`fbar ${lbl === 'M' ? 'best' : ''}`} key={lbl} style={{ '--d': `${300 + i * 110}ms` }}>
              <span className="fl">{lbl}{lbl === 'M' && <i>★</i>}</span>
              <div className="ftrack">
                <div className="fs" style={{ '--w': `${small}%` }} />
                <div className="fg" style={{ '--w': `${good}%` }} />
              </div>
            </div>
          ))}
          <div className="legend" style={{ marginTop: 10 }}><span><i style={{ background: '#e9a23b' }} />too small</span><span><i style={{ background: 'var(--accent)' }} />good fit</span><span><i style={{ background: '#6b8fc7' }} />too large</span></div>
          <span className="tiny muted" style={{ marginTop: 6, display: 'block' }}>Illustration</span>
        </div>
      </section>

      <section className="section feature reverse" data-reveal>
        <div className="feature-copy">
          <span className="kicker">Ask FitIQ</span>
          <h2>A shopping assistant that actually <em>checks</em></h2>
          <p>Ask which size to buy, why, whether it's in a store near you, or what the fabric is. Answers come straight from your Fit Profile, the product data and live stock - never made up.</p>
          <ul className="ticks"><li><Check size={15} /> Explains the fit in plain words</li><li><Check size={15} /> Finds stock and similar styles</li><li><Check size={15} /> Remembers your feedback</li></ul>
        </div>
        <div className="feature-visual card-glass chat-demo">
          <div className="bubble me" style={{ '--d': '200ms' }}>Can I get this in a store near me?</div>
          <div className="bubble bot typing" style={{ '--d': '700ms' }}><span /><span /><span /></div>
          <div className="bubble bot" style={{ '--d': '1500ms' }}>Your size <b>M</b> is sold out at Park Street, but <b>2 are at Salt Lake</b> (5.7 km) for pickup today.</div>
          <div className="bubble me" style={{ '--d': '2300ms' }}>The M felt a bit tight at the chest.</div>
          <div className="bubble bot" style={{ '--d': '3000ms' }}>Noted - I'll give you a little more room in the chest from now on.</div>
        </div>
      </section>

      <section className="section feature" data-reveal>
        <div className="feature-copy">
          <span className="kicker">Omnichannel</span>
          <h2>One profile. <em>Online and in store.</em></h2>
          <p>Scan the FitIQ tag on any shelf to see your size instantly, or just tell a store associate your name and number. What you learn in the trial room improves your recommendations online.</p>
          <ul className="ticks"><li><Check size={15} /> Shelf QR codes</li><li><Check size={15} /> Associate look-up with your consent</li><li><Check size={15} /> No Fit ID to remember</li></ul>
        </div>
        <div className="feature-visual card-glass omni">
          <svg viewBox="0 0 360 170" className="omni-path"><path d="M60 85 C 130 10, 230 160, 300 85" /></svg>
          <div className="omni-node n1"><Sparkles size={20} /><span>Online</span></div>
          <div className="omni-node n2 pulse"><QrCode size={22} /><span>Shelf tag</span></div>
          <div className="omni-node n3"><Store size={20} /><span>Store</span></div>
        </div>
      </section>

      {/* ------------------------------------------------------------------ privacy */}
      <section className="section privacy bleed" data-reveal>
        <div className="privacy-inner">
          <ShieldCheck size={36} />
          <div>
            <h2>Your body data stays yours</h2>
            <p>Photos are analysed and discarded - only measurements are kept, with your consent. You choose whether stores can see your profile, can correct or delete it any time, and it's never used for advertising.</p>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------------ CTA */}
      <section className="cta-band bleed" data-reveal>
        <div className="cta-inner">
          <h2>Ready to stop guessing your size?</h2>
          <p>Create your Fit Profile in about a minute.</p>
          <div className="hero-cta" style={{ justifyContent: 'center' }}>
            {signedInCustomer
              ? <button className="btn light lg" onClick={() => go('/shop')}>Start shopping <ArrowRight size={18} /></button>
              : <><button className="btn light lg" onClick={() => go('/onboard')}><Camera size={18} /> Create my Fit Profile</button>
                <button className="btn outline-light lg" onClick={() => go('/login')}><MessageCircle size={18} /> I already have one</button></>}
          </div>
        </div>
      </section>
      <footer className="foot"><span className="brand-stack"><small>pantaloons</small><b>Fit<em>IQ</em></b></span><span className="tiny muted">Hackathon prototype · sample catalog & simulated store stock</span></footer>
    </div>
  )
}
