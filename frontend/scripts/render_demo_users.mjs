// Renders synthetic phone-style photos for every demo user in demo/users/*/profile.json.
// Needs the FitIQ server running (./run.sh). Usage:  node frontend/scripts/render_demo_users.mjs [base_url]
import { chromium } from 'playwright'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const USERS = path.join(ROOT, 'demo', 'synthetic_renders')
const BASE = process.argv[2] || 'http://127.0.0.1:8000'
const VIEWS = { front: 0, angle45: 45, side: 90, back: 180 }

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await (await browser.newContext({ viewport: { width: 800, height: 1400 } })).newPage()
page.on('pageerror', (e) => console.error('page error:', e.message))
await page.goto(`${BASE}/#/studio`, { waitUntil: 'networkidle' })
await page.waitForFunction(() => window.__studio?.ready)

for (const dir of fs.readdirSync(USERS).sort()) {
  const pf = path.join(USERS, dir, 'profile.json')
  if (!fs.existsSync(pf)) continue
  const p = JSON.parse(fs.readFileSync(pf, 'utf8'))
  await page.evaluate((cfg) => window.__studio.setup(cfg), {
    height: p.height_cm, gender: p.gender, measurements: p.true_measurements_cm, ...p.look,
  })
  for (const [view, yaw] of Object.entries(VIEWS)) {
    const dataUrl = await page.evaluate((y) => window.__studio.shot(y), yaw)
    fs.writeFileSync(path.join(USERS, dir, `${view}.jpg`), Buffer.from(dataUrl.split(',')[1], 'base64'))
  }
  console.log(`rendered ${p.name} -> demo/users/${dir}/{front,side,back,angle45}.jpg`)
}
await browser.close()
