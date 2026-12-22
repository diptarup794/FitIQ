import { useEffect, useState } from 'react'

// Signed Fit Profile QR (fetched with the session token, so it can't be a plain <img src>).
export async function fetchProfileQr(pid) {
  const tok = localStorage.getItem('fitiq_token')
  const r = await fetch(`/api/qr/profile/${pid}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} })
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'QR unavailable')
  return r.blob()
}

export default function ProfileQR({ pid, size = 96, onBlob }) {
  const [url, setUrl] = useState(null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let u
    fetchProfileQr(pid).then((b) => { u = URL.createObjectURL(b); setUrl(u); onBlob?.(b) }).catch((e) => setErr(e.message))
    return () => u && URL.revokeObjectURL(u)
  }, [pid])
  if (err) return <div className="tiny muted" style={{ width: size }}>{err}</div>
  return url ? <img src={url} width={size} height={size} alt={`Fit Profile QR ${pid}`} style={{ borderRadius: 8 }} /> : <div style={{ width: size, height: size }} className="spinner" />
}
