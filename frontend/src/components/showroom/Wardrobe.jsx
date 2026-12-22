import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import ProductArt from '../ProductArt.jsx'

/*
  Showroom wardrobe: the cupboard doors swing open (CSS 3D), a warm light comes on inside and the rest
  of the catalogue hangs on a rail. Pick a garment and the doors close as it is tried on the model.
*/
export default function Wardrobe({ items, focus, onPick, onClose }) {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const cats = useMemo(() => ['All', ...Array.from(new Set(items.map((p) => p.category_label)))], [items])
  const [cat, setCat] = useState(() => (focus && items.find((p) => p.id === focus)?.category_label) || 'All')
  const list = items.filter((p) => cat === 'All' || p.category_label === cat)
  useEffect(() => { const t = setTimeout(() => setOpen(true), 60); return () => clearTimeout(t) }, [])
  const close = (then) => { setClosing(true); setOpen(false); setTimeout(() => { then?.(); onClose() }, 900) }
  useEffect(() => { const k = (e) => e.key === 'Escape' && close(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [])

  return (
    <div className={`wd-overlay ${closing ? 'out' : ''}`} onClick={(e) => e.target === e.currentTarget && close()}>
      <div className={`wd-cabinet ${open ? 'open' : ''}`}>
        <div className="wd-crown"><span>pantaloons</span> wardrobe</div>
        <div className="wd-inside">
          <div className="wd-light" />
          <div className="wd-tabs">
            {cats.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
          </div>
          <div className="wd-rail" />
          <div className="wd-items">
            {list.map((p, i) => (
              <button key={p.id} className={`wd-item ${p.id === focus ? 'focus' : ''}`} style={{ animationDelay: `${0.5 + i * 0.04}s` }}
                onClick={() => close(() => onPick(p.id))} title={`Try ${p.short_name} on`}>
                <span className="wd-hook" />
                <span className="wd-art"><ProductArt product={p} size={110} /></span>
                <b>{p.short_name}</b>
                <small>{p.fit?.size ? `Your size ${p.fit.size} · ${Math.round(p.fit.p_good * 100)}% fit` : p.brand}</small>
                <em>Try on</em>
              </button>
            ))}
          </div>
        </div>
        <div className="wd-door left"><i /></div>
        <div className="wd-door right"><i /></div>
        <button className="wd-close" onClick={() => close()} title="Close the wardrobe"><X size={16} /></button>
      </div>
    </div>
  )
}
