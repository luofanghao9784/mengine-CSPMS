// 用法：node scripts/shoot.mjs A B C   （需先启动 vite，默认 5173）
import puppeteer from 'puppeteer-core'
import { mkdirSync } from 'node:fs'
const out = process.env.OUT || '/workspace/jianli-demo-shots'
mkdirSync(out, { recursive: true })
const themes = process.argv.slice(2).length ? process.argv.slice(2) : ['A', 'B', 'C']
const base = process.env.BASE || 'http://localhost:5173/'
const pages = [
  ['登录', 'login'], ['首页', 'home'], ['项目管理', 'projects'], ['每日记录', 'records?dialog=1'],
  ['每日记录-列表', 'records'], ['每日记录-空状态', 'records?state=empty'], ['每日记录-加载', 'records?state=loading'],
]
const extra = { C: [['首页-侧栏折叠', 'home?collapsed=1'], ['命令面板', 'home?cmdk=1']] }
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-device-scale-factor=1', '--lang=zh-CN', '--font-render-hinting=none'] })
for (const t of themes) {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  for (const [name, route] of [...pages, ...(extra[t] || [])]) {
    await page.goto(`${base}#/${t}/${route}`, { waitUntil: 'networkidle0' })
    await page.reload({ waitUntil: 'networkidle0' })
    await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur())
    await new Promise((r) => setTimeout(r, 1800))
    await page.screenshot({ path: `${out}/${t}-${name}.png` })
  }
  await page.setViewport({ width: 820, height: 1180 })
  await page.goto(`${base}#/${t}/home`, { waitUntil: 'networkidle0' }); await page.reload({ waitUntil: 'networkidle0' })
  await new Promise((r) => setTimeout(r, 1800))
  await page.screenshot({ path: `${out}/${t}-首页-窄屏.png` })
  await page.close()
}
await browser.close()
