// 风格 B：浅色简洁 —— 白底、留白、卡片式（参照 Vercel Dashboard / Stripe Dashboard / shadcn dashboard-01）
import { useState } from 'react'
import {
  LayoutDashboard, UserCog, FolderKanban, Landmark, Building2, HardHat, Users, Library, Search, Plus, Sprout, ChevronsUpDown,
  ArrowRight, ArrowUpRight, MapPin, TrendingUp, TrendingDown, Download, SlidersHorizontal, MoreHorizontal, Bell, ShieldCheck, CalendarDays, Slash, Menu,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Kbd } from '@/components/ui/kbd'
import { cn } from '@/lib/utils'
import { projects, overview, groups, records, statusList, statusCounts, directors, groupCounts } from '@/data'
import { StatusBadge, RecordBadge, Pager, RecordDialog, EmptyState, TableSkeleton, Initials, go, type Page, type ViewState } from '@/shared'

const companyMenu: [string, React.ElementType, Page | null][] = [
  ['首页', LayoutDashboard, 'home'], ['项目管理', FolderKanban, 'projects'], ['公司用户管理', UserCog, null], ['主管部门管理', Landmark, null],
  ['建设单位管理', Building2, null], ['施工单位管理', HardHat, null], ['施工人员管理', Users, null], ['公司知识管理库', Library, null],
]
const projectTabs = ['首页', '每日记录', '总监审批', '危大管理', '事件提醒', '资料上传', '资料归档', '全域搜索', '台账查询', '规范查询']

const Logo = ({ size = 'size-8' }: { size?: string }) => <span className={cn('flex items-center justify-center rounded-lg bg-p-600 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]', size)}><Sprout className="size-4" /></span>

function CompanyShell({ active, children }: { active: string; children: React.ReactNode }) {
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-card">
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar lg:flex">
        <div className="flex h-16 items-center gap-2.5 px-5"><Logo /><div className="leading-tight"><div className="text-sm font-semibold">监理管理系统</div><div className="text-xs text-muted-foreground">演示监理有限公司</div></div></div>
        <nav className="flex-1 space-y-1 px-3 py-2">
          {companyMenu.map(([n, I, p]) => (
            <button key={n} onClick={() => p && go('B', p)} className={cn('flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-n-600 transition-colors hover:text-n-900', n === active && 'bg-card font-medium text-n-900 shadow-xs ring-1 ring-n-200')}>
              <I className={cn('size-4 text-n-400', n === active && 'text-p-600')} />{n}
            </button>
          ))}
        </nav>
        <div className="m-3 flex items-center gap-3 rounded-lg p-2 hover:bg-card">
          <Initials name="张" className="size-8 bg-p-100 text-xs text-p-700 ring-0" />
          <div className="flex-1 leading-tight"><div className="text-sm font-medium">张三（演示）</div><div className="text-xs text-muted-foreground">公司管理员</div></div><ChevronsUpDown className="size-4 text-n-400" />
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="flex h-14 items-center gap-3 border-b px-6 lg:hidden"><Button variant="ghost" size="icon-sm" className="-ml-2"><Menu /></Button><Logo size="size-7" /><span className="text-sm font-semibold">监理管理系统</span></div>
        {children}</main>
    </div>
  )
}

function PageHead({ title, desc, children }: { title: string; desc: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1><p className="mt-1 text-sm text-muted-foreground">{desc}</p></div>
      <div className="flex gap-2">{children}</div>
    </div>
  )
}

export function Login() {
  return (
    <div className="relative flex h-screen w-screen flex-col items-center justify-center overflow-hidden bg-card px-6">
      <div className="absolute inset-x-0 top-0 h-[480px] bg-[radial-gradient(ellipse_60%_60%_at_50%_0%,var(--p-100),transparent)]" />
      <div className="absolute inset-0 [background-image:radial-gradient(var(--n-200)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_50%_50%_at_50%_30%,black,transparent)]" />
      <div className="relative w-full max-w-[400px]">
        <div className="flex flex-col items-center text-center"><Logo size="size-11" /><h1 className="mt-5 text-2xl font-semibold tracking-tight">登录监理管理系统</h1><p className="mt-1.5 text-sm text-muted-foreground">欢迎回来，请使用公司分配的账号</p></div>
        <div className="mt-8 rounded-2xl border bg-card p-8 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-8px_rgb(0_0_0/0.08)]">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm">{['平台级', '公司级'].map((s) => <button key={s} className={cn('h-8 rounded-md text-muted-foreground', s === '公司级' && 'bg-card font-medium text-foreground shadow-xs')}>{s}</button>)}</div>
          <div className="mt-6 space-y-5">
            <div className="space-y-2"><Label>电话号</Label><Input className="tnum h-10" defaultValue="138 0000 0000" /></div>
            <div className="space-y-2"><div className="flex justify-between"><Label>密码</Label><a className="text-xs text-muted-foreground hover:text-foreground">忘记密码？</a></div><Input type="password" className="h-10" defaultValue="demo1234" /></div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox /> 30 天内记住我</label>
            <Button className="h-10 w-full" onClick={() => go('B', 'home')}>登录<ArrowRight /></Button>
          </div>
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">项目现场人员？<a className="font-medium text-p-700">进入监理系统（项目级）</a></p>
      </div>
    </div>
  )
}

export function Home() {
  const kpi = [
    { k: '进行中项目', v: '38', d: '+3', up: true, f: '本月新增 3 个项目' },
    { k: '本月监理日志', v: '1,286', d: '+12.5%', up: true, f: '应填 1,496 · 填报率 86%' },
    { k: '危大工程', v: '24', d: '2 超危大', up: false, f: '其中 6 项正在施工' },
    { k: '待处理事件', v: '9', d: '-4', up: false, f: '较上周减少 4 件' },
  ]
  return (
    <CompanyShell active="首页">
      <div className="mx-auto max-w-[1160px] space-y-8 px-8 py-8">
        <PageHead title="项目监理总览" desc="周六好，张三（演示）。今天有 3 个项目需要关注。">
          <Button variant="outline" className="h-9"><Download />导出</Button><Button className="h-9"><Plus />添加项目</Button>
        </PageHead>
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          {kpi.map((c) => (
            <div key={c.k} className="rounded-xl border bg-gradient-to-t from-p-50/60 to-card p-5 shadow-xs">
              <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground">{c.k}</span>
                <span className="inline-flex h-5 items-center gap-1 rounded-full border bg-card px-2 text-xs text-n-600">{c.up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}{c.d}</span></div>
              <div className="tnum mt-2 text-[28px] leading-9 font-semibold tracking-tight">{c.v}</div>
              <div className="mt-1 text-xs text-muted-foreground">{c.f}</div>
            </div>
          ))}
        </div>
        <div>
          <div className="mb-4 flex items-center justify-between"><h2 className="text-base font-semibold">在管项目</h2><a className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">全部 65 个<ArrowRight className="size-4" /></a></div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {overview.slice(0, 6).map((p) => {
              const pending = p.event[1] - p.event[0]
              return (
                <div key={p.name} className="group rounded-xl border bg-card p-5 shadow-xs transition hover:shadow-md">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><div className="truncate text-[15px] font-semibold">{p.name}</div><div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3.5" />{p.place}</div></div>
                    <StatusBadge s={p.status} shape="full" />
                  </div>
                  <div className="mt-6 flex items-end justify-between"><div><div className="text-xs text-muted-foreground">建设进度</div><div className="tnum text-2xl font-semibold tracking-tight">{p.build}<span className="text-sm font-normal text-muted-foreground">%</span></div></div>
                    <div className="text-right text-xs text-muted-foreground">日志 <span className="tnum font-medium text-foreground">{p.diary[0]}/{p.diary[1]}</span>{pending > 0 && <div className="mt-0.5 text-amber-600">{pending} 件事件待处理</div>}</div></div>
                  <Progress value={p.build} className="mt-3" />
                  <div className="mt-5 flex items-center justify-between">
                    <div className="flex items-center gap-2"><div className="flex -space-x-2">{p.people.map(([, n]) => <Initials key={String(n)} name={String(n)} className="size-7 text-xs" />)}</div><span className="text-xs text-muted-foreground">总监 {p.people[0][1]}</span></div>
                    <ArrowUpRight className="size-4 text-n-300 transition group-hover:text-p-600" />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </CompanyShell>
  )
}

export function Projects() {
  return (
    <CompanyShell active="项目管理">
      <div className="mx-auto max-w-[1160px] px-8 py-8">
        <PageHead title="项目管理" desc="共 65 个项目。仅已结束的项目可以删除。"><Button variant="outline" className="h-9">结束项目</Button><Button className="h-9"><Plus />添加项目</Button></PageHead>
        <div className="mt-6 flex gap-6 border-b text-sm">
          {['全部', ...statusList].map((s, i) => (<button key={s} className={cn('relative flex items-center gap-1.5 pb-3 text-muted-foreground hover:text-foreground', i === 0 && 'font-medium text-foreground')}>{s}<span className="tnum rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{statusCounts[s]}</span>{i === 0 && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-foreground" />}</button>))}
        </div>
        <div className="mt-5 flex items-center gap-2">
          <div className="relative flex-1"><Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="h-9 max-w-sm pl-9" placeholder="搜索项目名称、编号或总监" /></div>
          <Button variant="outline" className="h-9"><SlidersHorizontal />筛选</Button><Button variant="outline" className="h-9"><Download />导出</Button>
        </div>
        <div className="mt-4 overflow-hidden rounded-xl border shadow-xs">
          <Table>
            <TableHeader><TableRow className="hover:bg-transparent">
              <TableHead className="w-12 pl-5"><Checkbox /></TableHead>
              {[['项目', ''], ['负责人（总监）', ''], ['项目人数', 'text-right'], ['施工人数', 'text-right'], ['开始时间', 'pl-8'], ['状态', ''], ['', 'w-14']].map(([h, c]) => <TableHead key={h} className={cn('h-11 text-xs font-medium text-muted-foreground', c)}>{h}</TableHead>)}
            </TableRow></TableHeader>
            <TableBody>
              {projects.map((p, i) => (
                <TableRow key={p.id} className="h-[52px] hover:bg-n-50">
                  <TableCell className="pl-5"><Checkbox /></TableCell>
                  <TableCell><div className="font-medium">{p.name}</div><div className="font-mono text-xs text-muted-foreground">{p.id}</div></TableCell>
                  <TableCell><span className="flex items-center gap-2.5"><Initials name={directors[i]} className="size-7 text-xs ring-0" />{directors[i]}</span></TableCell>
                  <TableCell className="tnum text-right">{p.people}</TableCell><TableCell className="tnum text-right">{p.workers}</TableCell>
                  <TableCell className="tnum pl-8 text-muted-foreground">{p.start}</TableCell>
                  <TableCell><StatusBadge s={p.status} shape="full" /></TableCell>
                  <TableCell><Button variant="ghost" size="icon-sm" className="text-muted-foreground"><MoreHorizontal /></Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager className="border-t px-5 py-3" shape="full" />
        </div>
      </div>
    </CompanyShell>
  )
}

export function Records({ dialog, state }: { dialog: boolean; state: ViewState }) {
  const [open, setOpen] = useState(dialog)
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-card">
      <header className="shrink-0 border-b bg-card">
        <div className="flex h-14 items-center gap-3 px-6">
          <Logo size="size-7" /><Slash className="size-4 -rotate-12 text-n-300" />
          <button className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium hover:bg-muted">测试项目A<span className="rounded-full bg-muted px-2 text-xs font-normal text-muted-foreground">项目级</span><ChevronsUpDown className="size-3.5 text-muted-foreground" /></button>
          <div className="ml-auto flex items-center gap-2">
            <button className="flex h-8 w-56 items-center gap-2 rounded-lg border px-2.5 text-sm text-muted-foreground"><Search className="size-4" /><span className="flex-1 text-left">搜索…</span><Kbd>⌘K</Kbd></button>
            <Button variant="ghost" size="icon" className="text-muted-foreground"><Bell /></Button><Initials name="张" className="size-8 bg-p-100 text-xs text-p-700 ring-0" />
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-4 text-sm">
          {projectTabs.map((t) => (<button key={t} className={cn('relative px-3 pt-1 pb-3 whitespace-nowrap text-muted-foreground hover:text-foreground', t === '每日记录' && 'font-medium text-foreground')}>{t}{t === '每日记录' && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-foreground" />}</button>))}
        </nav>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto bg-n-50/60">
        <div className="mx-auto flex max-w-[1240px] gap-8 px-8 py-8">
          <aside className="hidden w-52 shrink-0 xl:block">
            <div className="grid grid-cols-4 gap-1 rounded-lg bg-muted p-1 text-xs">{['日志', '周报', '月报', '期报'].map((n, i) => <button key={n} className={cn('h-7 rounded-md text-muted-foreground', i === 0 && 'bg-card font-medium text-foreground shadow-xs')}>{n}</button>)}</div>
            <div className="mt-6 mb-2 px-3 text-xs font-medium text-muted-foreground">记录分组</div>
            <div className="space-y-0.5">{groups.map((g) => (<button key={g} className={cn('flex h-9 w-full items-center justify-between rounded-lg px-3 text-left text-sm text-n-600 hover:text-foreground', g === '巡视检查' && 'bg-card font-medium text-foreground shadow-xs ring-1 ring-n-200')}><span className="truncate">{g}</span><span className="tnum text-xs text-muted-foreground">{groupCounts[g]}</span></button>))}</div>
          </aside>
          <div className="min-w-0 flex-1">
            <PageHead title="巡视检查" desc="记录现场巡视情况，保存后进入总监审批。"><Button variant="outline" className="h-9 bg-card"><ShieldCheck />安全验证</Button><Button className="h-9" onClick={() => setOpen(true)}><Plus />添加记录</Button></PageHead>
            <div className="mt-6 overflow-hidden rounded-xl border bg-card shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
                <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">{[['质量', 36], ['安全', 12], ['危大', 4]].map(([t, c], i) => <button key={t} className={cn('flex h-7 items-center gap-1.5 rounded-md px-3 text-muted-foreground', i === 0 && 'bg-card font-medium text-foreground shadow-xs')}>{t}<span className="tnum text-xs text-muted-foreground">{c}</span></button>)}</div>
                <Button variant="outline" className="tnum h-8 font-normal"><CalendarDays className="text-muted-foreground" />2026-11-01 至 2026-11-28</Button>
              </div>
              {state === 'loading' ? <TableSkeleton rowClass="h-14" /> : state === 'empty' ? <EmptyState onAdd={() => setOpen(true)} className="py-20" /> : (
                <Table>
                  <TableHeader><TableRow className="hover:bg-transparent">{[['上传人员', 'pl-5'], ['填写内容', ''], ['上传时间', ''], ['状态', ''], ['等级', ''], ['', 'w-14']].map(([h, c]) => <TableHead key={h} className={cn('h-11 text-xs font-medium text-muted-foreground', c)}>{h}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>
                    {records.slice(0, 6).map((r) => (<TableRow key={r.id} className="h-14 hover:bg-n-50">
                      <TableCell className="pl-5"><span className="flex items-center gap-2.5"><Initials name={r.who} className="size-7 text-xs ring-0" />{r.who}</span></TableCell>
                      <TableCell className="max-w-[340px]"><div className="truncate">{r.content}</div><div className="tnum font-mono text-xs text-muted-foreground">#{r.id}</div></TableCell>
                      <TableCell className="tnum text-muted-foreground">{r.at}</TableCell>
                      <TableCell><RecordBadge s={r.status} shape="full" /></TableCell>
                      <TableCell className={cn(r.level === '较重' ? 'font-medium text-amber-700' : 'text-muted-foreground')}>{r.level}</TableCell>
                      <TableCell><Button variant="ghost" size="icon-sm" className="text-muted-foreground"><MoreHorizontal /></Button></TableCell>
                    </TableRow>))}
                  </TableBody>
                </Table>
              )}
              <Pager total={state === 'data' ? 36 : state === 'loading' ? -1 : 0} className="border-t px-5 py-3" shape="full" />
            </div>
          </div>
        </div>
      </div>
      <RecordDialog open={open} onOpenChange={setOpen} v="B" />
    </div>
  )
}
