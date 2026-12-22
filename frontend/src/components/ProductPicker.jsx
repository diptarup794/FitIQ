import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'

// Searchable product picker: type a name, brand, product ID or barcode digits.
export default function ProductPicker({ products, value, onChange, placeholder = 'Search product, ID or barcode…' }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const box = useRef(null)
  const selected = products.find((p) => p.id === value)
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return products.slice(0, 50)
    return products.filter((p) => `${p.name} ${p.brand} ${p.id} ${p.barcode} ${p.category_label} ${p.colour}`.toLowerCase().includes(t)).slice(0, 50)
  }, [q, products])
  useEffect(() => {
    const off = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', off)
    return () => document.removeEventListener('pointerdown', off)
  }, [])
  useEffect(() => {  // a full barcode typed / pasted selects immediately
    const t = q.trim()
    if (/^\d{8,14}$/.test(t)) { const m = products.find((p) => p.barcode === t); if (m) { pick(m) } }
  }, [q])
  const pick = (p) => { onChange(p ? p.id : ''); setQ(''); setOpen(false) }
  const key = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, list.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
    else if (e.key === 'Enter' && open && list[hi]) { e.preventDefault(); pick(list[hi]) }
    else if (e.key === 'Escape') setOpen(false)
  }
  return (
    <div className="picker" ref={box}>
      <div className="picker-input">
        <Search size={15} />
        <input value={open ? q : selected ? `${selected.short_name} · ${selected.brand}` : q} placeholder={selected ? '' : placeholder}
          onFocus={() => { setOpen(true); setQ(''); setHi(0) }} onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0) }} onKeyDown={key} />
        {selected && !open && <button type="button" className="btn ghost sm" onClick={() => pick(null)} title="Clear"><X size={14} /></button>}
      </div>
      {open && (
        <div className="picker-list">
          <div className="picker-item muted" onPointerDown={(e) => { e.preventDefault(); pick(null) }}>— profile overview only —</div>
          {list.map((p, i) => (
            <div key={p.id} className={`picker-item ${i === hi ? 'hi' : ''} ${p.id === value ? 'sel' : ''}`} onPointerDown={(e) => { e.preventDefault(); pick(p) }} onMouseEnter={() => setHi(i)}>
              <span className="swatch" style={{ background: p.colour_hex }} />
              <span className="col" style={{ gap: 0, minWidth: 0 }}><b className="small">{p.short_name}</b><span className="tiny muted">{p.brand} · {p.id} · <span className="mono">{p.barcode}</span></span></span>
            </div>
          ))}
          {list.length === 0 && <div className="picker-item muted">No products match "{q}"</div>}
        </div>
      )}
    </div>
  )
}
