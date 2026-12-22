import { useEffect, useRef } from 'react'
import JsBarcode from 'jsbarcode'

// EAN-13 product barcode rendered as crisp SVG (also usable to draw onto a canvas for simulated scans).
export default function Barcode({ value, height = 56, width = 1.6, fontSize = 13, displayValue = true }) {
  const ref = useRef(null)
  useEffect(() => {
    if (!ref.current || !value) return
    try { JsBarcode(ref.current, value, { format: 'EAN13', height, width, fontSize, margin: 6, displayValue, background: '#ffffff', lineColor: '#16130f' }) } catch { /* invalid */ }
  }, [value, height, width, fontSize, displayValue])
  return <svg ref={ref} aria-label={`Barcode ${value}`} />
}

export function barcodeBlob(value) {
  const canvas = document.createElement('canvas')
  JsBarcode(canvas, value, { format: 'EAN13', height: 90, width: 3, margin: 20, background: '#ffffff' })
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}
