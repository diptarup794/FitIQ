async function req(method, url, body, isForm) {
  const opts = { method, headers: {} }
  const tok = localStorage.getItem('fitiq_token')
  if (tok) opts.headers.Authorization = `Bearer ${tok}`
  if (body !== undefined) {
    if (isForm) opts.body = body
    else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body) }
  }
  const r = await fetch(url, opts)
  const data = await r.json().catch(() => ({}))
  if (r.status === 401 && tok && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('fitiq-session-expired'))
  if (!r.ok) throw new Error(data.detail ? (typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)) : `HTTP ${r.status}`)
  return data
}
const q = (o) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString(); return s ? `?${s}` : '' }

export const api = {
  meta: () => req('GET', '/api/meta'),
  loginCustomer: (name, phone) => req('POST', '/api/auth/customer', { name, phone }),
  loginStaff: (emp_id, pin) => req('POST', '/api/auth/staff', { emp_id, pin }),
  loginAdmin: (admin_id, password) => req('POST', '/api/auth/admin', { admin_id, password }),
  me: () => req('GET', '/api/auth/me'),
  logout: () => req('POST', '/api/auth/logout'),
  demoAccounts: () => req('GET', '/api/auth/demo-accounts'),
  storeFind: (b) => req('POST', '/api/store/find', b),
  usage: (include_simulated = true) => req('GET', `/api/admin/usage${q({ include_simulated })}`),
  health: () => req('GET', '/api/health'),
  catalog: (profile_id) => req('GET', `/api/catalog${q({ profile_id })}`),
  tryon: (blob, product_id, size, sig, prefetch = false, views = null) => {
    const f = new FormData(); f.append('file', blob, 'mannequin.jpg'); f.append('product_id', product_id); f.append('size', size); f.append('sig', sig)
    if (prefetch) f.append('prefetch', 'true')
    if (views?.length === 4) {
      views.forEach((v, i) => { if (i) f.append(`v${i}`, v.shot, `view${i}.jpg`); f.append(`id${i}`, v.ids, `ids${i}.png`) })
      f.append('joints', JSON.stringify(views.map((v) => v.joints || {})))
    }
    return req('POST', '/api/tryon', f, true)
  },
  tryonStatus: (key) => req('GET', `/api/tryon/${key}`),
  tryonLookup: (pid, size) => req('GET', `/api/tryon-lookup/${encodeURIComponent(pid)}/${encodeURIComponent(size)}`),
  product: (id, profile_id, city) => req('GET', `/api/products/${id}${q({ profile_id, city })}`),
  alternatives: (id, profile_id, city) => req('GET', `/api/products/${id}/alternatives${q({ profile_id, city })}`),
  createProfile: (b) => req('POST', '/api/profiles', b),
  profile: (id) => req('GET', `/api/profiles/${id}`),
  patchProfile: (id, b) => req('PATCH', `/api/profiles/${id}`, b),
  deleteProfile: (id) => req('DELETE', `/api/profiles/${id}`),
  audit: (id) => req('GET', `/api/profiles/${id}/audit`),
  cvCheck: (file, height, gender, view) => {
    const f = new FormData(); f.append('file', file); f.append('height', height); f.append('gender', gender)
    if (view) f.append('expected_view', view)
    return req('POST', '/api/cv/check', f, true)
  },
  faceTexture: (file) => { const f = new FormData(); f.append('file', file); return req('POST', '/api/cv/face', f, true) },
  measure: (id, results) => req('POST', `/api/profiles/${id}/measure`, { results }),
  estimateBasic: (id) => req('POST', `/api/profiles/${id}/estimate-basic`),
  feedback: (id, b) => req('POST', `/api/profiles/${id}/feedback`, b),
  reserve: (id, b) => req('POST', `/api/profiles/${id}/reserve`, b),
  chat: (b) => req('POST', '/api/agent/chat', b),
  agentGraph: () => req('GET', '/api/agent/graph'),
  storeLookup: (code, product_id, store_id, method, sig) => req('GET', `/api/store/lookup${q({ code, product_id, store_id, method, sig })}`),
  metrics: () => req('GET', '/api/admin/metrics'),
  refresh: () => req('POST', '/api/admin/refresh-intelligence'),
  demoReset: () => req('POST', '/api/demo/reset'),
  qrUrl: (path) => `/api/qr${q({ path })}`,
}

export const pct = (x) => `${Math.round((x ?? 0) * 100)}%`
export const cm = (x) => (x == null ? '–' : `${Number(x).toFixed(1)} cm`)

// Room = garment - body. Negative room means a stretch fit (garment smaller than you, fabric gives).
const r1 = (x) => { const v = Math.abs(Number(x)); return v < 0.05 ? '0' : v.toFixed(Number.isInteger(v) ? 0 : 1) }
const LENGTHS = ['inseam', 'length', 'sleeve']
// flare: an A-line panel cut to swing free, so its size is not room around the body
export const roomText = (ease, region, flare) => flare ? 'hangs free' : (LENGTHS.includes(region)
  ? (Number(ease) < -0.05 ? `${r1(ease)} cm shorter` : Number(ease) > 0.05 ? `${r1(ease)} cm longer` : 'exact length')
  : Number(ease) < -0.05 ? `${r1(ease)} cm smaller` : `+${r1(ease)} cm room`)
export const rangeText = (lo, hi, region) => LENGTHS.includes(region)
  ? `${lo < 0 ? r1(lo) + ' cm shorter' : r1(lo) + ' cm longer'} to ${hi < 0 ? r1(hi) + ' cm shorter' : r1(hi) + ' cm longer'}`
  : (hi <= 0.05 ? `${r1(hi)} to ${r1(lo)} cm smaller than you`
  : lo >= -0.05 ? `${r1(lo)} to ${r1(hi)} cm room` : `${r1(lo)} cm smaller to ${r1(hi)} cm room`)
