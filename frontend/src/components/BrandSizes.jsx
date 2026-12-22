import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'

const FEEL_LABEL = { snug: 'snug', right: 'just right', roomy: 'roomy' }
const OTHER = 'Any other brand'

// "Brands you wear": the sizes a customer already buys in Pantaloons brands (or any brand). FitIQ turns each one
// into body measurements using that brand's own size chart and how roomy it cuts, and fuses them with the photo /
// height-weight estimate - so a new customer gets sharper sizes from the first visit.
// Two modes: on a saved profile (profile + save), or inside the sign-up form before the profile exists
// (gender + value + onChange; the list is sent with the new profile).
export default function BrandSizes({ profile, meta, save, gender, value, onChange, compact = false }) {
  const g = profile?.gender || gender || 'male'
  const opts = meta?.brand_options?.[g] || []
  const byBrand = Object.fromEntries(opts.map((o) => [o.brand, o]))
  const initial = () => {
    if (!profile) return value || []
    if (profile.brand_sizes?.length) return profile.brand_sizes
    return Object.entries(profile.usual_sizes || {}).filter(([, s]) => s).map(([part, size]) => ({ brand: OTHER, part, size, feel: 'right' }))
  }
  const [rows, setRows] = useState(initial)
  useEffect(() => { setRows(initial()) }, [profile?.id, g])      // eslint-disable-line react-hooks/exhaustive-deps

  const commit = async (next) => {
    setRows(next)
    const done = next.filter((r) => r.brand && r.part && r.size)
    if (onChange) onChange(done)
    else await save({ brand_sizes: done, usual_sizes: {} })
  }
  const update = (i, patch) => {
    const next = rows.map((r, j) => (j === i ? { ...r, ...patch } : r))
    const r = next[i], o = byBrand[r.brand]
    if (o && r.size && !(o[r.part] || []).includes(r.size)) next[i] = { ...r, size: '' }     // size not offered for this brand / part
    commit(next)
  }
  const add = () => {
    const used = new Set(rows.map((r) => `${r.brand}|${r.part}`))
    const part = rows.some((r) => r.part === 'top') && !rows.some((r) => r.part === 'bottom') ? 'bottom' : 'top'
    const brand = opts.find((o) => !used.has(`${o.brand}|${part}`) && (o[part] || []).length)?.brand || OTHER
    setRows([...rows, { brand, part, size: '', feel: 'right' }])
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      {!compact && <span className="small muted">Tell us a size you already wear - in any Pantaloons brand, or any other brand. Each brand cuts a little differently; FitIQ knows how, and uses it with your measurements.</span>}
      {rows.length === 0 && <span className="small muted">No brands added yet.</span>}
      {rows.map((r, i) => {
        const sizes = byBrand[r.brand]?.[r.part] || []
        return (
          <div key={i} className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
            <select className="input" style={{ flex: '1 1 110px' }} value={r.brand} onChange={(e) => update(i, { brand: e.target.value })} aria-label="Brand">
              {opts.map((o) => <option key={o.brand} value={o.brand}>{o.brand}</option>)}
            </select>
            <div className="seg" role="group" aria-label="Tops or bottoms">
              {['top', 'bottom'].map((p) => (
                <button key={p} className={r.part === p ? 'on' : ''} disabled={!(byBrand[r.brand]?.[p] || []).length} onClick={() => update(i, { part: p })}>{p === 'top' ? 'Tops' : 'Bottoms'}</button>
              ))}
            </div>
            <select className="input" style={{ flex: '0 1 76px' }} value={r.size} onChange={(e) => update(i, { size: e.target.value })} aria-label="Size">
              <option value="">size</option>{sizes.map((s) => <option key={s}>{s}</option>)}
            </select>
            <select className="input" style={{ flex: '0 1 125px' }} value={r.feel || 'right'} onChange={(e) => update(i, { feel: e.target.value })} aria-label="How it fits">
              {Object.entries(FEEL_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button className="btn ghost sm" onClick={() => commit(rows.filter((_, j) => j !== i))} aria-label="Remove"><X size={14} /></button>
          </div>
        )
      })}
      {rows.length < 8 && <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={add}><Plus size={14} /> Add a brand</button>}
    </div>
  )
}
