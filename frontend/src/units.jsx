import { useEffect, useState } from 'react'

// All values are stored and sent to the API in centimetres; inches are display/input only.
export const CM_PER_IN = 2.54
export const toUnit = (cm, unit) => (cm == null ? null : unit === 'in' ? cm / CM_PER_IN : cm)
export const fromUnit = (v, unit) => (v == null || v === '' ? null : unit === 'in' ? parseFloat(v) * CM_PER_IN : parseFloat(v))
export const fmt = (cm, unit, digits = 1) => (cm == null ? '–' : `${toUnit(cm, unit).toFixed(digits)} ${unit}`)
export const ftIn = (cm) => {
  const total = cm / CM_PER_IN
  let ft = Math.floor(total / 12)
  let inch = Math.round(total - ft * 12)
  if (inch === 12) { ft += 1; inch = 0 }
  return `${ft}′ ${inch}″`
}

// Shared, remembered unit preference ('cm' | 'in') kept in sync across components.
export function useUnit() {
  const [unit, setUnitState] = useState(localStorage.getItem('fitiq_unit') || 'cm')
  useEffect(() => {
    const on = () => setUnitState(localStorage.getItem('fitiq_unit') || 'cm')
    window.addEventListener('fitiq-unit', on)
    return () => window.removeEventListener('fitiq-unit', on)
  }, [])
  const setUnit = (u) => { localStorage.setItem('fitiq_unit', u); window.dispatchEvent(new Event('fitiq-unit')) }
  return [unit, setUnit]
}

export function UnitToggle({ unit, setUnit, labels = { cm: 'cm', in: 'inches' } }) {
  return (
    <div className="seg" role="group" aria-label="Measurement unit">
      {['cm', 'in'].map((u) => <button key={u} type="button" className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{labels[u]}</button>)}
    </div>
  )
}
