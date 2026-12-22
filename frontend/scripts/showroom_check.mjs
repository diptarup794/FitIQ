// Visual check of the Designer Showroom: signs in as demo customer FIT-DEMO1, opens the showroom,
// screenshots each light preset / size / fit map, and reports console errors.
// Usage: node scripts/showroom_check.mjs <outdir> [productId] [tier]
import { chromium } from 'playwright'
const out = process.argv[2] || '.'
const pid = process.argv[3] || 'PF-MTS-001'
const tier = process.argv[4] || 'medium'
const base = process.env.FITIQ_URL || 'http://localhost:8000'
const r = await fetch(`${base}/api/auth/customer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Aarav Sen', phone: '9000000001' }) })
const { token } = await r.json()
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`) })
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
await page.goto(base + '/')
await page.evaluate(([t, q]) => { localStorage.setItem('fitiq_token', t); localStorage.setItem('fitiq.showroom.tier', q); localStorage.setItem('fitiq.designer', '1') }, [token, tier])
await page.goto(`${base}/#/showroom/${pid}`); await page.reload()
try { await page.waitForSelector('.sr-name', { timeout: 30000 }) } catch (e) { await page.screenshot({ path: `${out}/00-fail.png` }); console.log(errors.join('\n')); console.log(await page.evaluate(() => location.hash + ' ' + document.body.innerText.slice(0, 300))); process.exit(1) }
await page.waitForTimeout(5000)
await page.screenshot({ path: `${out}/01-entrance-studio.png` })
for (const [i, label] of [['02', 'Runway'], ['03', 'Golden hour'], ['04', 'Neon night']]) {
  await page.getByRole('button', { name: label }).click(); await page.waitForTimeout(2200)
  await page.screenshot({ path: `${out}/${i}-${label.replace(' ', '-').toLowerCase()}.png` })
}
await page.getByRole('button', { name: 'Studio' }).click(); await page.waitForTimeout(1500)
await page.getByRole('button', { name: 'Fit map' }).click(); await page.waitForTimeout(1500)
await page.getByRole('button', { name: 'Close-up' }).click(); await page.waitForTimeout(2000)
await page.screenshot({ path: `${out}/05-fitmap-closeup.png` })
await page.locator('.sr-size b', { hasText: /^M$/ }).click(); await page.waitForTimeout(1500)
await page.screenshot({ path: `${out}/06-size-M.png` })
await page.getByRole('button', { name: 'Garment' }).click()
await page.getByRole('button', { name: 'Side' }).click(); await page.waitForTimeout(2000)
await page.screenshot({ path: `${out}/07-side.png` })
const fps = await page.locator('.sr-left .sr-note').last().textContent()
console.log('fps label:', fps)
console.log(errors.length ? errors.slice(0, 15).join('\n') : 'no console errors')
await browser.close()
