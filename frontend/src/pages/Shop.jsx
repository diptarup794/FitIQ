import { useEffect, useMemo, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { api, pct } from '../api'
import { go, useApp } from '../App.jsx'
import ProductArt from '../components/ProductArt.jsx'

export default function Shop() {
  const { profile } = useApp()
  const [items, setItems] = useState(null)
  const [gender, setGender] = useState(profile?.gender || 'male')
  const [cat, setCat] = useState('all')
  const [sort, setSort] = useState('fit')
  useEffect(() => { if (profile?.gender) setGender(profile.gender) }, [profile?.gender])
  useEffect(() => { api.catalog(profile?.id).then((r) => setItems(r.products)) }, [profile?.id, profile?.preference, JSON.stringify(profile?.offsets), JSON.stringify(profile?.usual_sizes)])

  const cats = useMemo(() => [...new Set((items || []).filter((p) => p.gender === gender).map((p) => p.category_label))], [items, gender])
  let list = (items || []).filter((p) => p.gender === gender && (cat === 'all' || p.category_label === cat))
  if (sort === 'fit' && profile) list = [...list].sort((a, b) => (b.fit?.p_good ?? 0) - (a.fit?.p_good ?? 0))
  if (sort === 'price') list = [...list].sort((a, b) => a.price - b.price)

  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="row between wrap">
        <div><span className="kicker">Pantaloons · sample catalog</span><h1 style={{ marginTop: 6 }}>{profile ? 'Shop with your fit' : 'Shop'}</h1></div>
        <div className="row wrap">
          <div className="seg">{[['male', 'Men'], ['female', 'Women']].map(([v, l]) => <button key={v} className={gender === v ? 'on' : ''} onClick={() => { setGender(v); setCat('all') }}>{l}</button>)}</div>
          <select className="input" style={{ width: 170 }} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="fit">Sort: best fit for me</option><option value="price">Sort: price</option><option value="none">Sort: featured</option>
          </select>
        </div>
      </div>
      {!profile && (
        <div className="banner info"><Sparkles size={18} /><span><b>See your size on every product.</b> Create a Fit Profile (or load a demo profile from the home page) and FitIQ will rank every size for you.</span>
          <span className="spacer" /><button className="btn sm accent" onClick={() => go('/onboard')}>Create Fit Profile</button></div>
      )}
      <div className="seg" style={{ alignSelf: 'flex-start' }}>
        <button className={cat === 'all' ? 'on' : ''} onClick={() => setCat('all')}>All</button>
        {cats.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
      </div>
      {!items ? <div className="row"><div className="spinner" /> loading catalog…</div> : (
        <div className="pgrid">
          {list.map((p) => (
            <a key={p.id} href={`#/product/${p.id}`} className="pcard">
              <div className="art">
                <ProductArt product={p} size={170} />
                {p.new_arrival && <span className="pill accent newtag">New arrival</span>}
                {p.fit && (
                  <div className="fitbadge">
                    Your size <b>{p.fit.size}</b> · <span style={{ color: p.fit.p_good >= 0.7 ? '#1f8a5b' : p.fit.p_good >= 0.5 ? '#8a5d00' : '#c2362b', fontWeight: 700 }}>{pct(p.fit.p_good)} fit</span>
                  </div>
                )}
              </div>
              <div className="body">
                <span className="tiny muted">{p.brand} · {p.fit_type} fit</span>
                <b style={{ fontSize: 14.5 }}>{p.short_name}</b>
                <div className="row between"><span>₹{p.price.toLocaleString('en-IN')}</span><span className="tiny muted">{p.colour}</span></div>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}
