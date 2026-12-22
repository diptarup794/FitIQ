// Walk through Tapu's showroom tour and screenshot each step. Usage: node scripts/tour_check.mjs <outdir>
import { chromium } from 'playwright'
const out = process.argv[2] || '.'
const base = process.env.FITIQ_URL || 'http://localhost:8000'
const { token } = await (await fetch(`${base}/api/auth/customer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Aarav Sen', phone: '9000000001' }) })).json()
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
await page.goto(base + '/')
await page.evaluate((t) => { localStorage.setItem('fitiq_token', t); localStorage.setItem('fitiq.showroom.tier', 'medium'); localStorage.removeItem('fitiq.tour.done') }, token)
await page.goto(`${base}/#/showroom/PF-MTS-001`); await page.reload()
await page.waitForSelector('.tour-bubble', { timeout: 30000 })
await page.waitForTimeout(3500)
await page.screenshot({ path: `${out}/tour-1.png` })
for (const n of [2, 3, 4, 5, 6, 7, 8]) {
  await page.getByRole('button', { name: 'Next' }).click()
  await page.waitForTimeout(n === 3 || n === 5 || n === 6 ? 3200 : 2200)
  if ([2, 3, 5, 6, 8].includes(n)) await page.screenshot({ path: `${out}/tour-${n}.png` })
}
await page.getByRole('button', { name: "Let's shop!" }).click(); await page.waitForTimeout(600)
console.log('tour done flag:', await page.evaluate(() => localStorage.getItem('fitiq.tour.done')))
await page.getByRole('button', { name: 'Runway' }).click(); await page.waitForTimeout(1500)
await page.screenshot({ path: `${out}/tour-reaction.png` })
console.log(errors.length ? errors.join('\n') : 'no errors')
await browser.close()
