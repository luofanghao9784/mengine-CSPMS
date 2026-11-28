// 录制 C 版登录页与首页的动效（无头 Chrome 录屏 → webm → mp4）
import puppeteer from 'puppeteer-core'
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
const out = '/workspace/jianli-demo-shots'
const base = process.env.BASE || 'http://localhost:5173/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-device-scale-factor=1', '--lang=zh-CN', '--hide-scrollbars'] })
async function glide(page, from, to, steps = 30, ms = 600) {
  for (let i = 1; i <= steps; i++) { const t = i / steps, e = 1 - Math.pow(1 - t, 3); await page.mouse.move(from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e); await sleep(ms / steps) }
}
async function rec(name, route, script) {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(`${base}#/C/home`, { waitUntil: 'networkidle0' }) // 预热（字体 / 模块缓存）
  await page.goto('about:blank')
  // 录屏专用：注入可见光标（无头模式不绘制系统光标）
  await page.evaluateOnNewDocument(() => {
    addEventListener('DOMContentLoaded', () => {
      const c = document.createElement('div')
      c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l14 10.5-6.2 1.1 3.6 7.1-2.6 1.3-3.6-7.2L4 19z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>'
      Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transform: 'translate(-100px,-100px)', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.35))' })
      document.body.appendChild(c)
      addEventListener('mousemove', (e) => { c.style.transform = `translate(${e.clientX - 3}px, ${e.clientY - 2}px)` }, true)
    })
  })
  const webm = `/tmp/${name}.webm`
  const recorder = await page.screencast({ path: webm })
  await page.goto(`${base}#/C/${route}`, { waitUntil: 'domcontentloaded' })
  await script(page)
  await recorder.stop()
  await page.close()
  // 去掉开头 0.4s 空白页，转 H.264 mp4（25fps）
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', '0.4', '-i', webm, '-vf', 'fps=25,scale=1440:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', '20', '-movflags', '+faststart', `${out}/${name}.mp4`])
  rmSync(webm)
}
await rec('C-登录-动效', 'login', async (page) => {
  await page.mouse.move(200, 700)
  await sleep(1900)                                   // 入场：徽标 → 标题逐字显现 → 副标题 → 数字滚动 → 登录卡
  await glide(page, [200, 700], [560, 380], 18, 700)   // 鼠标掠过点阵背景（点亮为橙色）
  await glide(page, [560, 380], [320, 560], 18, 700)
  await glide(page, [320, 560], [1078, 650], 18, 700)  // 靠近登录按钮：磁吸
  await glide(page, [1078, 650], [1092, 608], 8, 300)
  await sleep(600)
})
await rec('C-首页-动效', 'home', async (page) => {
  await page.mouse.move(700, 880)
  await sleep(1700)                                   // 页面过渡 + 卡片交错入场 + 数字滚动 + 进度条
  await glide(page, [700, 880], [420, 210], 12, 350)   // 聚光卡片
  await glide(page, [420, 210], [1180, 210], 20, 700)
  await glide(page, [1180, 210], [520, 430], 12, 350)  // 项目卡悬停
  await page.mouse.click(1211, 111)                   // 分段控件滑动
  await sleep(350)
  await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control') // ⌘K 面板
  await sleep(900)
  await page.keyboard.press('Escape')
  await sleep(300)
  await page.mouse.click(277, 27)                     // 折叠 / 展开侧栏
  await sleep(600)
  await page.mouse.click(93, 27)
  await sleep(500)
})
await browser.close()
