import { writeFileSync } from 'node:fs'

// 模拟器与电脑端 Vite 代理共用 API_PORT，真机使用显式配置的 HTTPS 网关。
const apiPort = process.env.API_PORT ?? '3100'
const base = new URL(process.env.CSPMS_API_BASE ?? `http://127.0.0.1:${apiPort}`)
const local = base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)
if ((!local && base.protocol !== 'https:') || base.username || base.password || base.search || base.hash) {
  throw new Error('请输入 HTTPS 服务根地址，本机开发可用回环地址')
}
const config = {
  description: '岚云监理 · 每日记录',
  compileType: 'miniprogram',
  projectname: 'cspms-wechat-api',
  appid: process.env.WECHAT_APPID || 'touristappid',
  miniprogramRoot: 'miniprogram/',
  setting: { es6: true, minified: true, urlCheck: true },
}
const address = JSON.stringify(base.href.replace(/\/$/, ''))
const apiBase = local ? `wx.getDeviceInfo().platform === 'devtools' ? ${address} : ''` : address
writeFileSync(new URL('project.config.json', import.meta.url), JSON.stringify(config, null, 2) + '\n')
writeFileSync(new URL('miniprogram/lib/config.js', import.meta.url), `module.exports = { apiBase: ${apiBase} }\n`)
