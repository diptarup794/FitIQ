import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useState } from 'react'
import { BarChart3, LayoutDashboard, LogIn, LogOut, MessageCircle, QrCode, Ruler, ShoppingBag, Sparkles, Store, UserRound } from 'lucide-react'
import { api } from './api'
import Chat from './components/Chat.jsx'
import Home from './pages/Home.jsx'
import Login from './pages/Login.jsx'
import Onboard from './pages/Onboard.jsx'
import Shop from './pages/Shop.jsx'
import Product from './pages/Product.jsx'
import Profile from './pages/Profile.jsx'
import StoreMode from './pages/StoreMode.jsx'
import Insights from './pages/Insights.jsx'
import Admin from './pages/Admin.jsx'
import QrSheet from './pages/QrSheet.jsx'
import Scan from './pages/Scan.jsx'
import Studio from './pages/Studio.jsx'
const Showroom = lazy(() => import('./pages/Showroom.jsx'))
import './designer.css'

const Ctx = createContext(null)
export const useApp = () => useContext(Ctx)

function parseHash() {
  const h = window.location.hash.replace(/^#/, '') || '/'
  const [path, qs] = h.split('?')
  return { path, parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs || '')) }
}
export function go(path) { window.location.hash = path }

// Which pages each role may open, and where they land after sign-in.
const ACCESS = {
  guest: ['', 'login', 'onboard', 'scan', 'studio'],
  customer: ['', 'shop', 'product', 'profile', 'onboard', 'scan', 'studio', 'showroom'],
  staff: ['store', 'qr', 'login', 'studio'],
  admin: ['admin', 'insights', 'store', 'qr', 'shop', 'product', 'login', '', 'studio', 'showroom'],
}
export const HOME = { guest: '/', customer: '/shop', staff: '/store', admin: '/admin' }
const NAV = {
  guest: [],
  customer: [['/shop', 'Shop', ShoppingBag], ['/profile', 'My Fit Profile', Ruler]],
  staff: [['/store', 'Store mode', Store], ['/qr', 'Shelf QR codes', QrCode]],
  admin: [['/admin', 'Dashboard', LayoutDashboard], ['/insights', 'Model insights', BarChart3], ['/store', 'Store mode', Store], ['/qr', 'QR kit', QrCode], ['/shop', 'Catalog', ShoppingBag]],
}

export default function App() {
  const [route, setRoute] = useState(parseHash())
  const [meta, setMeta] = useState(null)
  const [session, setSession] = useState(null)
  const [ready, setReady] = useState(false)
  const [profile, setProfile] = useState(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [chatProduct, setChatProduct] = useState(null)
  const [toast, setToast] = useState(null)
  const [designer, setDesigner] = useState(() => localStorage.getItem('fitiq.designer') === '1')
  useEffect(() => {
    document.documentElement.dataset.theme = designer ? 'designer' : ''
    localStorage.setItem('fitiq.designer', designer ? '1' : '0')
  }, [designer])

  const notify = (msg) => { setToast(msg); setTimeout(() => setToast(null), 2600) }
  const role = session?.role || 'guest'

  useEffect(() => {
    const on = () => { setRoute(parseHash()); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', on)
    const expired = () => { localStorage.removeItem('fitiq_token'); setSession(null); setProfile(null) }
    window.addEventListener('fitiq-session-expired', expired)
    return () => { window.removeEventListener('hashchange', on); window.removeEventListener('fitiq-session-expired', expired) }
  }, [])
  useEffect(() => { api.meta().then(setMeta).catch(() => {}) }, [])
  useEffect(() => {
    if (!localStorage.getItem('fitiq_token')) { setReady(true); return }
    api.me().then(setSession).catch(() => localStorage.removeItem('fitiq_token')).finally(() => setReady(true))
  }, [])

  const refreshProfile = useCallback(async () => {
    if (session?.role !== 'customer') { setProfile(null); return null }
    try { const p = await api.profile(session.subject); setProfile(p); return p } catch { setProfile(null); return null }
  }, [session])
  useEffect(() => { refreshProfile() }, [session])

  const signIn = (s, { redirect = true } = {}) => {
    localStorage.setItem('fitiq_token', s.token)
    localStorage.removeItem('fitiq_profile')
    setSession({ role: s.role, subject: s.subject, name: s.name, store_id: s.store_id })
    if (redirect) go(HOME[s.role])
  }
  const signOut = async () => {
    try { await api.logout() } catch { /* already gone */ }
    localStorage.removeItem('fitiq_token')
    setSession(null); setProfile(null); setChatOpen(false)
    go('/')
  }
  const openChat = (productId = null) => { setChatProduct(productId); setChatOpen(true) }

  const { parts, query } = route
  const section = parts[0] || ''
  const allowed = ACCESS[role].includes(section)
  useEffect(() => {
    if (!ready) return
    if (!allowed) {
      if (role === 'guest' && ['shop', 'product', 'profile', 'store', 'qr', 'admin', 'insights', 'showroom'].includes(section)) {
        notify('Please sign in to continue'); go(`/login?next=${encodeURIComponent(route.path)}&as=${['store', 'qr'].includes(section) ? 'staff' : ['admin', 'insights'].includes(section) ? 'admin' : 'customer'}`)
      } else go(HOME[role])
    }
  }, [ready, allowed, role, section])

  let page = null
  if (ready && allowed) {
    switch (section) {
      case '': page = <Home />; break
      case 'login': page = <Login query={query} />; break
      case 'onboard': page = <Onboard />; break
      case 'shop': page = <Shop query={query} />; break
      case 'product': page = <Product id={parts[1]} query={query} />; break
      case 'profile': page = <Profile />; break
      case 'store': page = <StoreMode query={query} parts={parts} />; break
      case 'insights': page = <Insights />; break
      case 'admin': page = <Admin />; break
      case 'qr': page = <QrSheet />; break
      case 'scan': page = <Scan id={parts[1]} />; break
      case 'studio': page = <Studio />; break
      case 'showroom': page = <Suspense fallback={<div className="row"><div className="spinner" /> Opening the showroom…</div>}><Showroom id={parts[1]} /></Suspense>; break
      default: page = <Home />
    }
  }
  const storeBar = role === 'staff' || section === 'store'
  const canShowroom = ACCESS[role].includes('showroom')
  const toggleDesigner = () => {
    const on = !designer
    setDesigner(on)
    if (on && canShowroom) go(section === 'product' && parts[1] ? `/showroom/${parts[1]}` : section === 'showroom' ? route.path : '/showroom')
    const live = window.location.hash.replace(/^#/, '').split('?')[0].split('/').filter(Boolean)
    if (!on && live[0] === 'showroom') go(live[1] ? `/product/${live[1]}` : '/shop')
  }
  const storeName = meta?.stores?.find((s) => s.id === session?.store_id)?.name

  return (
    <Ctx.Provider value={{ meta, session, role, profile, setProfile, refreshProfile, signIn, signOut, notify, openChat, route, designer, toggleDesigner, setDesigner }}>
      <div className={`topbar ${storeBar ? 'storebar' : ''} ${section === 'showroom' ? 'sr-topbar' : ''}`}>
        <div className="topbar-inner">
          <a href={`#${HOME[role]}`} className="brand"><span className="brand-stack"><small>pantaloons</small><b>Fit<em>IQ</em><i className="spark" /></b></span>{role === 'staff' && <span className="pill" style={{ marginLeft: 6 }}>Store</span>}{role === 'admin' && <span className="pill dark" style={{ marginLeft: 6 }}>Admin</span>}</a>
          <nav className="nav">
            {NAV[role].map(([to, label, Icon]) => (
              <a key={to} href={`#${to}`} className={route.path.startsWith(to) ? 'active' : ''}>
                <Icon size={14} style={{ verticalAlign: -2, marginRight: 5 }} />{label}
              </a>
            ))}
          </nav>
          {canShowroom && (
            <button className={`designer-btn ${designer ? 'on' : ''}`} onClick={toggleDesigner} title={designer ? 'Back to the classic look' : 'Open the Designer Showroom'}>
              <Sparkles size={14} /> <span>Designer</span><i className="designer-knob" />
            </button>
          )}
          {session ? (
            <div className="row" style={{ gap: 8 }}>
              <span className="profile-chip" style={storeBar ? { color: '#16130f' } : undefined}>
                <UserRound size={15} /> <b>{session.name}</b>
                <span className="tiny muted mono">{role === 'customer' ? session.subject : role === 'staff' ? `${session.subject} · ${storeName || ''}` : session.subject}</span>
              </span>
              <button className={`btn sm ${storeBar ? 'secondary' : 'ghost'}`} onClick={signOut} title="Sign out"><LogOut size={15} /></button>
            </div>
          ) : (
            <div className="row" style={{ gap: 8 }}>
              <a href="#/login" className="btn sm secondary"><LogIn size={15} /> Sign in</a>
              <a href="#/onboard" className="btn sm accent">Create Fit Profile</a>
            </div>
          )}
        </div>
      </div>
      <main className="page" key={route.path + JSON.stringify(route.query)}>{page || <div className="row"><div className="spinner" /></div>}</main>
      {role === 'customer' && !chatOpen && section !== 'showroom' && (
        <button className="btn accent chat-fab noprint" onClick={() => openChat(section === 'product' ? parts[1] : null)}>
          <MessageCircle size={18} /> Ask FitIQ
        </button>
      )}
      {role === 'customer' && chatOpen && section !== 'showroom' && <Chat onClose={() => setChatOpen(false)} productId={chatProduct ?? (section === 'product' ? parts[1] : null)} />}
      {toast && <div className="toast">{toast}</div>}
    </Ctx.Provider>
  )
}
