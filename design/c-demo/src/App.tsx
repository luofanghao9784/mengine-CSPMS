import { useEffect } from 'react'
import * as A from './themes/A'
import * as B from './themes/B'
import * as C from './themes/C'
import { useRoute, go, pageNames, type Page } from './shared'

const themes = { A, B, C } as const
const info = {
  A: ['稳重政企蓝', '深色侧栏 · 信息密度高'],
  B: ['浅色简洁', '白底留白 · 卡片式 · 青绿主色'],
  C: ['工地橙 · 石板灰', '顶部导航 · 细微动效'],
} as const

export default function App() {
  const { theme, page, dialog, state } = useRoute()
  useEffect(() => { document.documentElement.dataset.theme = theme in themes ? theme : 'A' }, [theme])
  if (!(theme in themes)) {
    return (
      <div className="mx-auto max-w-3xl p-10">
        <h1 className="text-2xl font-semibold">监理管理系统 · 前端风格 demo</h1>
        <p className="mt-1 text-sm text-muted-foreground">三版风格，各含 4 个页面（假数据）</p>
        <div className="mt-6 space-y-4">
          {(Object.keys(themes) as (keyof typeof themes)[]).map((t) => (
            <div key={t} className="rounded-lg border p-4">
              <div className="font-medium">风格 {t}：{info[t][0]} <span className="text-xs text-muted-foreground">{info[t][1]}</span></div>
              <div className="mt-2 flex gap-3 text-sm">
                {(Object.keys(pageNames) as Page[]).map((p) => <a key={p} className="text-blue-600 underline" href={`#/${t}/${p}`}>{pageNames[p]}</a>)}
                <a className="text-blue-600 underline" href={`#/${t}/records?dialog=1`}>添加记录弹窗</a>
              </div>
            </div>
          ))}
        </div>
      </div>
    )
  }
  const T = themes[theme as keyof typeof themes]
  void go
  return (
    <>
      {page === 'login' && <T.Login />}
      {page === 'home' && <T.Home />}
      {page === 'projects' && <T.Projects />}
      {page === "records" && <T.Records key={String(dialog) + state} dialog={dialog} state={state} />}
    </>
  )
}
