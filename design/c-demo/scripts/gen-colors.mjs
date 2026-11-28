// UI Colors（uicolors.app）式：给定主色，生成 50–950 十一档色阶（OKLCH 插值，600 档 = 主色）
import { parse, converter, formatHex, clampChroma } from 'culori'
const oklch = converter('oklch')
const steps = [50,100,200,300,400,500,600,700,800,900,950]
const cf = [0.12,0.24,0.45,0.7,0.9,1,1,0.92,0.8,0.66,0.52]
function scale(hex, lMax = 0.975, lMin = 0.2) {
  const b = oklch(parse(hex))
  const i600 = 6
  return steps.map((s, i) => {
    let L
    // 浅端按 uicolors 的非线性节奏分布（50/100 更接近白，避免 100 档跳变）
    const frac = [0, 0.07, 0.19, 0.37, 0.6, 0.82, 1]
    if (i <= i600) L = lMax + (b.l - lMax) * frac[i]
    else L = b.l + (lMin - b.l) * ((i - i600) / (steps.length - 1 - i600))
    const c = clampChroma({ mode: 'oklch', l: L, c: (b.c || 0) * cf[i], h: b.h }, 'oklch')
    return [s, i === i600 ? hex.toLowerCase() : formatHex(c)]
  })
}
const themes = {
  A: { p: '#1f5fc4', n: '#64748b' },   // 政企蓝；中性：偏冷蓝灰
  B: { p: '#0d9488', n: '#71717a' },   // 青绿；中性：锌灰（Vercel 式纯中性）
  C: { p: '#e8590c', n: '#5b6573' },   // 工地橙；中性：石板灰
}
let css = '/* 由 scripts/gen-colors.mjs 生成：UI Colors 式 50–950 色阶 */\n'
const out = {}
for (const [k, v] of Object.entries(themes)) {
  const p = scale(v.p), n = scale(v.n, 0.985, 0.18)
  out[k] = { primary: Object.fromEntries(p), slate: Object.fromEntries(n) }
  css += `[data-theme="${k}"] {\n` + p.map(([s,h]) => `  --p-${s}: ${h};`).join('\n') + '\n' + n.map(([s,h]) => `  --n-${s}: ${h};`).join('\n') + '\n}\n'
}
import { writeFileSync } from 'node:fs'
writeFileSync('src/colors.css', css)
writeFileSync('scripts/palettes.json', JSON.stringify(out, null, 2))
console.log(JSON.stringify(out.A.primary), JSON.stringify(out.B.primary), JSON.stringify(out.C.primary))
