// Prepare the "On you" pictures ahead, so every product shows instantly: each product in each size, on the standard
// body graded to that size (shared by every shopper of that size - see frontend/src/components/StaticLook.jsx).
// Pass 1 queues the size each demo shopper is shown; pass 2 every other size. Jobs go to the BACK of the try-on
// queue: a live shopper's request always goes first. ~20-25 s a picture on an Apple-silicon Mac.
//
//   node scripts/08_precompute_looks.mjs [http://localhost:8000] [rec|all]
import { chromium } from '../frontend/node_modules/playwright/index.mjs'

const base = process.argv[2] || 'http://localhost:8000'
const passes = process.argv[3] === 'rec' ? ['rec'] : process.argv[3] === 'all' ? ['1'] : ['rec', '1']
const demo = await (await fetch(`${base}/api/auth/demo-accounts`)).json()
const shoppers = demo.customers                              // every demo shopper
const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] })
let queued = 0
const library = {}                                          // "PID|size" -> picture key (for review: scripts/review_looks)
for (const pass of passes) {
  for (const c of shoppers) {
    const { token } = await (await fetch(`${base}/api/auth/customer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: c.name, phone: c.phone }) })).json()
    const prof = await (await fetch(`${base}/api/profiles/${c.profile_id}`, { headers: { Authorization: `Bearer ${token}` } })).json()
    const { products } = await (await fetch(`${base}/api/catalog?gender=${prof.gender}`, { headers: { Authorization: `Bearer ${token}` } })).json()
    const page = await b.newPage({ viewport: { width: 1280, height: 900 } })
    page.setDefaultTimeout(120000)
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
    await page.evaluate(([t, v]) => { localStorage.setItem('fitiq_token', t); localStorage.setItem('fitiq.tour.done', '1'); localStorage.setItem('fitiq.prefetchAll', v) }, [token, pass])
    for (const p of products) {
      await page.goto(`${base}/#/product/${p.id}`, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' })
      await page.evaluate(() => { window.__fitiqPrefetched = 0 })
      const ok = await page.waitForFunction(() => (window.__fitiqPrefetched || 0) >= 1, null, { timeout: 120000 }).then(() => true).catch(() => false)
      queued += ok ? 1 : 0
      for (const k of await page.evaluate(() => window.__fitiqKeys || [])) library[`${k.pid}|${k.size}`] = k.key
      await page.evaluate(() => { window.__fitiqKeys = [] })
      console.log(`${pass === 'rec' ? 'shown size' : 'all sizes'} ${prof.gender} ${p.id}: ${ok ? 'queued' : 'NOT queued'}`)
    }
    await page.evaluate(() => localStorage.removeItem('fitiq.prefetchAll'))
    await page.close()
  }
}
await b.close()
const fs = await import('node:fs')
const file = new URL('../runtime/tryon_cache/library.json', import.meta.url)
let old = {}; try { old = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* first run */ }
fs.writeFileSync(file, JSON.stringify({ ...old, ...library }, null, 1))
console.log(`library: ${Object.keys(library).length} pictures listed in runtime/tryon_cache/library.json`)
console.log(`queued ${queued} products; the server prepares the pictures in the background`)
