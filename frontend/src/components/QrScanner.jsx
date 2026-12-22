import { useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader } from '@zxing/library'
import { HTMLCanvasElementLuminanceSource } from '@zxing/browser'
import { Camera, ImageUp, ScanBarcode, X } from 'lucide-react'

/**
 * Understands every FitIQ code plus retail product barcodes:
 *   .../#/scan/PF-MSH-001                          shelf QR tag
 *   .../#/store/lookup?code=FIT-DEMO1&sig=...      signed customer profile QR
 *   8907020000015                                  EAN-13 / UPC / Code-128 product barcode
 *   FIT-DEMO1  or  PF-MSH-001                      typed codes
 */
export function parseFitiqCode(raw) {
  const s = String(raw || '').trim()
  const pid = s.match(/PF-[A-Z]{3}-\d{3}/i)
  const code = s.match(/FIT-[A-Z0-9]{4,6}/i)
  const sig = s.match(/[?&]sig=([0-9a-f]{8,64})/i)
  const barcode = /^\d{8,14}$/.test(s) ? s : null
  return { productId: pid ? pid[0].toUpperCase() : null, profileCode: code ? code[0].toUpperCase() : null, sig: sig ? sig[1] : null, barcode, raw: s }
}

// ---------------------------------------------------------------- decoders
const ZX_FORMATS = [BarcodeFormat.QR_CODE, BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39]
const zx = new MultiFormatReader()
zx.setHints(new Map([[DecodeHintType.POSSIBLE_FORMATS, ZX_FORMATS], [DecodeHintType.TRY_HARDER, true]]))

function zxing(canvas) {
  try { return zx.decodeWithState(new BinaryBitmap(new HybridBinarizer(new HTMLCanvasElementLuminanceSource(canvas)))).getText() } catch { return null }
}

let nativeDetector = null
async function getNative() {
  if (nativeDetector !== null) return nativeDetector
  nativeDetector = false
  if ('BarcodeDetector' in window) {
    try {
      const wanted = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39']
      const supported = await window.BarcodeDetector.getSupportedFormats()
      const formats = wanted.filter((f) => supported.includes(f))
      if (formats.length) nativeDetector = new window.BarcodeDetector({ formats })
    } catch { /* unsupported */ }
  }
  return nativeDetector
}

function rotated(canvas) {
  const c = document.createElement('canvas')
  c.width = canvas.height; c.height = canvas.width
  const ctx = c.getContext('2d')
  ctx.translate(c.width / 2, c.height / 2); ctx.rotate(Math.PI / 2); ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2)
  return c
}

async function decodeCanvas(canvas, { tryRotate = true } = {}) {
  const native = await getNative()
  if (native) {
    try { const r = await native.detect(canvas); if (r[0]?.rawValue) return r[0].rawValue } catch { /* fall through */ }
  }
  const z = zxing(canvas) || (tryRotate ? zxing(rotated(canvas)) : null)
  if (z) return z
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height)
  return jsQR(d.data, d.width, d.height, { inversionAttempts: 'attemptBoth' })?.data || null
}

function imageToCanvas(img, maxSide = 1400) {
  const canvas = document.createElement('canvas')
  const sc = Math.min(1, maxSide / Math.max(img.width, img.height))
  canvas.width = Math.round(img.width * sc); canvas.height = Math.round(img.height * sc)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas
}

// Decode a QR code OR barcode from an image File/Blob.
export function decodeQrFile(file) {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = async () => { resolve(await decodeCanvas(imageToCanvas(img))); URL.revokeObjectURL(img.src) }
    img.onerror = () => resolve(null)
    img.src = URL.createObjectURL(file)
  })
}

// ---------------------------------------------------------------- live scanner
export default function QrScanner({ onResult, onClose, mode = 'any' }) {
  const video = useRef(null)
  const fileRef = useRef(null)
  const hint = mode === 'product' ? 'Point the camera at the product barcode or shelf QR' : 'Point the camera at a QR code or product barcode'
  const [msg, setMsg] = useState('Starting camera…')
  const [camOk, setCamOk] = useState(true)
  const [secureUrl, setSecureUrl] = useState(null)

  useEffect(() => {
    let stream, timer, stopped = false
    const canvas = document.createElement('canvas')
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCamOk(false)
      setMsg('Live camera needs the secure (https) link. Open it below, or use "Upload photo" - that opens your camera too.')
      fetch('/api/qr/info').then((r) => r.json()).then((i) => { if (i.https && i.base_url.startsWith('https')) setSecureUrl(`${i.base_url}/${window.location.hash}`) }).catch(() => {})
      return
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }).then((s) => {
      stream = s
      video.current.srcObject = s
      video.current.play()
      setMsg(hint)
      const tick = async () => {
        if (stopped) return
        const v = video.current
        if (v && v.readyState >= 2 && v.videoWidth) {
          canvas.width = v.videoWidth; canvas.height = v.videoHeight
          canvas.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0)
          const val = await decodeCanvas(canvas, { tryRotate: false })
          if (val) { navigator.vibrate?.(60); onResult(val); return }
        }
        timer = setTimeout(tick, 220)
      }
      tick()
    }).catch((e) => { setCamOk(false); setMsg(e?.name === 'NotAllowedError' ? 'Camera permission was denied - allow camera for this site in your browser settings, or use "Upload photo".' : 'Camera unavailable. Use "Upload photo" instead.') })
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()) }
  }, [])

  const onFile = async (f) => {
    if (!f) return
    setMsg('Reading code from photo…')
    const val = await decodeQrFile(f)
    if (val) onResult(val)
    else setMsg('No QR code or barcode found - try a sharper, closer photo with the barcode held straight.')
  }

  return (
    <div className="card col" style={{ alignItems: 'center' }}>
      {camOk && (
        <div className="scan-viewport">
          <video ref={video} muted playsInline />
          <div className={`scan-frame ${mode === 'product' ? 'wide' : ''}`}><span className="scan-laser" /></div>
        </div>
      )}
      <div className="row wrap" style={{ justifyContent: 'center' }}>
        <span className="small muted">{msg}</span>
        {secureUrl && <a className="btn accent sm" href={secureUrl}>Open secure link</a>}
        <button className="btn secondary sm" onClick={() => fileRef.current.click()}><ImageUp size={14} /> Upload photo</button>
        {onClose && <button className="btn ghost sm" onClick={onClose}><X size={14} /> close</button>}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onFile(e.target.files[0])} />
      </div>
    </div>
  )
}

export function ScanButton({ onResult, label = 'Scan QR', mode = 'any', className = 'btn secondary' }) {
  const [open, setOpen] = useState(false)
  const Icon = mode === 'product' ? ScanBarcode : Camera
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}><Icon size={16} /> {label}</button>
      {open && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', zIndex: 80, display: 'grid', placeItems: 'center', padding: 16 }} onClick={() => setOpen(false)}>
          <div style={{ width: 'min(520px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <QrScanner mode={mode} onResult={(v) => { setOpen(false); onResult(v) }} onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  )
}
