import { useState } from 'react'
import { Pencil, Check } from 'lucide-react'
import { UnitToggle, fromUnit, toUnit, useUnit } from '../units.jsx'

const ORDER = ['chest', 'waist', 'hip', 'shoulder', 'sleeve', 'inseam', 'neck', 'thigh']
const LABEL = { chest: 'Chest / Bust', waist: 'Waist', hip: 'Hip / Seat', shoulder: 'Shoulder width', sleeve: 'Sleeve length', inseam: 'Inseam', neck: 'Neck', thigh: 'Thigh' }

export function confPill(c) {
  if (c >= 0.75) return <span className="pill good">high</span>
  if (c >= 0.5) return <span className="pill warn">medium</span>
  return <span className="pill bad">low</span>
}

export default function MeasurementTable({ profile, onSave, editable = true }) {
  const [unit, setUnit] = useUnit()
  const [edit, setEdit] = useState({})            // values typed by the user, in the unit they were typed in
  const [editUnit, setEditUnit] = useState(unit)
  const ms = profile?.measurements || {}
  const fused = profile?.fused || {}
  const dirty = Object.keys(edit).length > 0
  const show = (cm) => toUnit(cm, unit).toFixed(1)

  const changeUnit = (u) => {
    // convert any half-typed edits so nothing is lost when switching
    if (dirty) setEdit(Object.fromEntries(Object.entries(edit).map(([k, v]) => [k, v === '' ? '' : toUnit(fromUnit(v, editUnit), u).toFixed(1)])))
    setEditUnit(u); setUnit(u)
  }
  const startEdit = (k) => { setEditUnit(unit); setEdit({ ...edit, [k]: show(ms[k].value) }) }
  const save = async () => {
    const cm = {}
    for (const [k, v] of Object.entries(edit)) {
      const val = fromUnit(v, editUnit)
      if (val != null && !Number.isNaN(val)) cm[k] = Math.round(val * 10) / 10
    }
    await onSave(cm)
    setEdit({})
  }

  return (
    <div>
      <div className="row between wrap" style={{ marginBottom: 6 }}>
        <span className="tiny muted">Show and enter measurements in</span>
        <UnitToggle unit={unit} setUnit={changeUnit} />
      </div>
      <table className="tbl">
        <thead><tr><th>Measurement</th><th>Estimate ({unit})</th><th>80% range</th><th>Confidence</th><th>Source</th>{editable && <th></th>}</tr></thead>
        <tbody>
          {ORDER.filter((k) => ms[k]).map((k) => {
            const m = ms[k]
            const f = fused[k]
            return (
              <tr key={k} className={edit[k] !== undefined ? 'hl' : ''}>
                <td><b>{LABEL[k]}</b></td>
                <td className="mono">
                  {edit[k] !== undefined ? (
                    <div className="row" style={{ gap: 6 }}>
                      <input className="input" style={{ width: 90, padding: '5px 8px' }} type="number" step={unit === 'in' ? 0.25 : 0.5} value={edit[k]}
                        onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} autoFocus />
                      <span className="small">{unit}</span>
                      {edit[k] !== '' && <span className="tiny muted">= {unit === 'in' ? `${fromUnit(edit[k], 'in').toFixed(1)} cm` : `${toUnit(parseFloat(edit[k]), 'in').toFixed(1)} in`}</span>}
                    </div>
                  ) : (
                    <>
                      {show(m.value)} {unit}
                      <div className="tiny muted">{unit === 'in' ? `${m.value.toFixed(1)} cm` : `${toUnit(m.value, 'in').toFixed(1)} in`}</div>
                      {f && <div className="tiny muted">→ {show(f.value)} {unit} with usual size</div>}
                    </>
                  )}
                </td>
                <td className="mono small muted">{toUnit(m.low, unit).toFixed(unit === 'in' ? 1 : 0)}–{toUnit(m.high, unit).toFixed(unit === 'in' ? 1 : 0)}</td>
                <td>{confPill(m.confidence)}</td>
                <td className="small">{m.source === 'user' ? <span className="pill blue">you</span> : m.source === 'photo' ? <span className="pill">photos</span> : <span className="pill">height/weight</span>}</td>
                {editable && (
                  <td>{edit[k] === undefined && <button className="btn ghost sm" onClick={() => startEdit(k)} title={`Enter in ${unit}`}><Pencil size={14} /></button>}</td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
      {editable && dirty && (
        <div className="row wrap" style={{ marginTop: 10 }}>
          <button className="btn accent sm" onClick={save}><Check size={14} /> Confirm changes</button>
          <button className="btn secondary sm" onClick={() => setEdit({})}>Cancel</button>
          <span className="tiny muted">Enter values in {unit === 'in' ? 'inches' : 'centimetres'} - they're converted and saved in cm. Tape-measured values are treated as ground truth and never overwritten by photos.</span>
        </div>
      )}
    </div>
  )
}
