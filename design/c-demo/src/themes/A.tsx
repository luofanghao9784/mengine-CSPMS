// 风格 A：稳重政企蓝 —— 深色侧栏、高密度（参照 Linear / shadcn dashboard-01 / tasks 示例）
import { useState } from 'react'
import {
  LayoutDashboard, UserCog, FolderKanban, Landmark, Building2, HardHat, Users, Library, House, NotebookPen, ShieldCheck,
  TriangleAlert, Bell, Upload, Archive, Search, BookOpenCheck, Scale, Plus, Lock, Phone, ChevronRight, ChevronsUpDown,
  CalendarDays, CirclePlus, X, Settings2, MoreHorizontal, ArrowUpRight, TrendingUp, TrendingDown, Download, CircleHelp,
  FileText, ClipboardList, CalendarRange, Menu, LogOut, Trash2, ArrowRight,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Kbd } from '@/components/ui/kbd'
import { cn } from '@/lib/utils'
import { projects, overview, groups, records, directors, groupCounts } from '@/data'
import { StatusBadge, RecordBadge, Pager, RecordDialog, EmptyState, TableSkeleton, Initials, go, type Page, type ViewState } from '@/shared'

type Item = { n: string; I: React.ElementType; p?: Page; count?: number }
const companyMenu: Item[] = [
  { n: '首页', I: LayoutDashboard, p: 'home' }, { n: '项目管理', I: FolderKanban, p: 'projects', count: 65 }, { n: '公司用户管理', I: UserCog },
  { n: '主管部门管理', I: Landmark }, { n: '建设单位管理', I: Building2 }, { n: '施工单位管理', I: HardHat }, { n: '施工人员管理', I: Users },
]
const projectMenu: Item[] = [
  { n: '首页', I: House }, { n: '每日记录', I: NotebookPen }, { n: '总监审批', I: ShieldCheck, count: 5 }, { n: '危大管理', I: TriangleAlert },
  { n: '事件提醒', I: Bell, count: 3 }, { n: '资料上传', I: Upload }, { n: '资料归档', I: Archive },
]
const projectMenu2: Item[] = [{ n: '全域搜索', I: Search }, { n: '台账查询', I: BookOpenCheck }, { n: '规范查询', I: Scale }]

function NavItem({ it, active }: { it: Item; active: boolean }) {
  return (
    <button onClick={() => it.p && go('A', it.p)} className={cn('group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-zinc-400 transition-colors hover:bg-white/5 hover:text-zinc-100', active && 'bg-white/[0.08] font-medium text-white')}>
      <it.I className={cn('size-4 text-zinc-500 group-hover:text-zinc-300', active && 'text-p-400 group-hover:text-p-400')} />
      <span className="flex-1 truncate">{it.n}</span>
      {it.count != null && <span className={cn('tnum text-[11px] text-zinc-500', active && 'text-zinc-300')}>{it.count}</span>}
    </button>
  )
}

function Shell({ level, active, crumbs, children }: { level: 'company' | 'project'; active: string; crumbs: string[]; children: React.ReactNode }) {
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background">
      <aside className="hidden w-[232px] shrink-0 flex-col bg-sidebar text-sidebar-foreground lg:flex">
        <div className="p-3">
          <button className="flex w-full items-center gap-2.5 rounded-md p-1.5 text-left hover:bg-white/5">
            <span className="flex size-7 items-center justify-center rounded-md bg-p-600 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.2)]"><ShieldCheck className="size-4" /></span>
            <span className="flex-1 leading-tight"><span className="block text-[13px] font-semibold text-white">{level === 'company' ? '演示监理有限公司' : '测试项目A'}</span><span className="block text-[11px] text-zinc-500">{level === 'company' ? '公司级 · 管理端' : '项目级 · 作业端'}</span></span>
            <ChevronsUpDown className="size-3.5 text-zinc-500" />
          </button>
          <button className="mt-3 flex h-8 w-full items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 text-[13px] text-zinc-500">
            <Search className="size-3.5" /><span className="flex-1 text-left">搜索…</span><Kbd className="bg-white/10 text-zinc-400">⌘K</Kbd>
          </button>
        </div>
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-3">
          <div className="space-y-0.5">
            <div className="px-2.5 pb-1.5 text-[11px] font-medium text-zinc-500">{level === 'company' ? '工作台' : '项目作业'}</div>
            {(level === 'company' ? companyMenu : projectMenu).map((it) => <NavItem key={it.n} it={it} active={it.n === active} />)}
          </div>
          <div className="space-y-0.5">
            <div className="px-2.5 pb-1.5 text-[11px] font-medium text-zinc-500">{level === 'company' ? '知识' : '查询'}</div>
            {(level === 'company' ? [{ n: '公司知识管理库', I: Library }] : projectMenu2).map((it) => <NavItem key={it.n} it={it} active={it.n === active} />)}
          </div>
        </nav>
        <div className="flex items-center gap-2.5 border-t border-white/[0.06] p-3">
          <span className="flex size-7 items-center justify-center rounded-full bg-zinc-700 text-[11px] font-medium text-zinc-200">张</span>
          <div className="flex-1 leading-tight"><div className="text-[13px] text-zinc-200">张三（演示）</div><div className="text-[11px] text-zinc-500">公司管理员</div></div>
          <LogOut className="size-4 text-zinc-500" />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b bg-card px-6">
          <Button variant="ghost" size="icon-sm" className="-ml-2 lg:hidden"><Menu /></Button>
          <nav className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
            {crumbs.map((c, i) => (<span key={c} className="flex items-center gap-1.5">{i > 0 && <ChevronRight className="size-3.5 text-n-300" />}<span className={cn(i === crumbs.length - 1 && 'font-medium text-foreground')}>{c}</span></span>))}
          </nav>
          <div className="ml-auto flex items-center gap-1 text-muted-foreground">
            <Button variant="ghost" size="icon-sm"><CircleHelp /></Button>
            <Button variant="ghost" size="icon-sm" className="relative"><Bell /><span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-rose-500 ring-2 ring-card" /></Button>
            <span className="mx-2 h-4 w-px bg-border" /><span className="tnum text-xs">2026-11-28 周六</span>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  )
}

function PageHead({ title, desc, children }: { title: string; desc: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-lg leading-7 font-semibold tracking-tight">{title}</h1><p className="text-xs text-muted-foreground">{desc}</p></div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  )
}

export function Login() {
  return (
    <div className="flex h-screen w-screen bg-card">
      <div className="relative hidden w-[52%] flex-col justify-between overflow-hidden bg-sidebar p-12 text-white lg:flex">
        <div className="absolute inset-0 [background-image:linear-gradient(rgb(255_255_255/0.04)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255/0.04)_1px,transparent_1px)] [background-size:32px_32px] [mask-image:radial-gradient(ellipse_at_30%_40%,black,transparent_75%)]" />
        <div className="absolute top-1/3 -left-24 size-96 rounded-full bg-p-600/25 blur-[100px]" />
        <div className="relative flex items-center gap-2.5"><span className="flex size-8 items-center justify-center rounded-md bg-p-600"><ShieldCheck className="size-4.5" /></span><span className="text-[15px] font-semibold">监理管理系统</span></div>
        <div className="relative max-w-md">
          <h1 className="text-[32px] leading-[1.3] font-semibold tracking-tight">把每一次巡视、旁站与审批，<br />留在同一个地方。</h1>
          <div className="mt-8 space-y-4">
            {[[ClipboardList, '12 类每日记录', '施工、巡视、旁站、报验等表单统一留痕'], [ShieldCheck, '总监审批闭环', '退回、通过与通知单即时审批'], [FileText, '资料自动归档', '记录与附件按类别沉淀到项目档案']].map(([I, t, d]) => {
              const Ico = I as React.ElementType
              return (<div key={t as string} className="flex gap-3"><span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5"><Ico className="size-3.5 text-p-300" /></span><div><div className="text-sm font-medium">{t as string}</div><div className="text-[13px] text-zinc-400">{d as string}</div></div></div>)
            })}
          </div>
        </div>
        <div className="relative text-xs text-zinc-500">© 2026 监理管理系统 · 演示版本</div>
      </div>
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-[340px]">
          <h2 className="text-xl font-semibold tracking-tight">登录账号</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">使用公司分配的电话号与密码</p>
          <div className="mt-8 space-y-4">
            <div className="space-y-1.5"><Label className="text-[13px]">电话号</Label><div className="relative"><Phone className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" /><Input className="tnum h-9 pl-8" defaultValue="138 0000 0000" /></div></div>
            <div className="space-y-1.5"><div className="flex justify-between"><Label className="text-[13px]">密码</Label><a className="text-xs text-p-600">忘记密码？</a></div><div className="relative"><Lock className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" /><Input type="password" className="h-9 pl-8" defaultValue="demo1234" /></div></div>
            <div className="space-y-1.5"><Label className="text-[13px]">登录系统</Label>
              <Select defaultValue="公司级"><SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="平台级">平台级</SelectItem><SelectItem value="公司级">公司级</SelectItem></SelectContent></Select>
            </div>
            <label className="flex items-center gap-2 text-[13px] text-muted-foreground"><Checkbox /> 记住密码</label>
            <Button className="h-9 w-full" onClick={() => go('A', 'home')}>登录</Button>
            <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />或<span className="h-px flex-1 bg-border" /></div>
            <Button variant="outline" className="h-9 w-full">切换到项目级监理系统<ArrowRight /></Button>
          </div>
          <p className="mt-8 text-center text-xs text-muted-foreground">登录即表示同意《使用条款》 · <a className="text-foreground">修改密码</a></p>
        </div>
      </div>
    </div>
  )
}

export function Home() {
  const kpi = [
    { k: '进行中项目', v: '38', d: '+3', up: true, f: '本月新增 3 个' },
    { k: '本月监理日志', v: '1,286', d: '+12.5%', up: true, f: '填报率 86%' },
    { k: '危大工程', v: '24', d: '2 项超危大', up: false, f: '其中 6 项进行中' },
    { k: '待处理事件', v: '9', d: '-4', up: false, f: '较上周减少 4 件' },
  ]
  return (
    <Shell level="company" active="首页" crumbs={['工作台', '项目监理总览']}>
      <div className="space-y-6 p-6">
        <PageHead title="项目监理总览" desc="演示监理有限公司 · 数据更新于 今天 10:30">
          <Tabs defaultValue="进行中"><TabsList className="h-8">{['全部', '进行中', '商议中', '结束申请中'].map((t) => <TabsTrigger key={t} value={t} className="px-2.5 text-xs">{t}</TabsTrigger>)}</TabsList></Tabs>
          <Button variant="outline" size="sm"><Download />导出</Button>
        </PageHead>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {kpi.map((c) => (
            <div key={c.k} className="rounded-lg border bg-card p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-muted-foreground">{c.k}
                <span className="inline-flex h-5 items-center gap-1 rounded-[5px] border px-1.5 text-[11px] text-foreground/70">{c.up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}{c.d}</span></div>
              <div className="tnum mt-1.5 text-2xl font-semibold tracking-tight">{c.v}</div>
              <div className="mt-1 text-xs text-muted-foreground">{c.f}</div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {overview.map((p) => {
            const pending = p.event[1] - p.event[0]
            return (
              <div key={p.name} className="group rounded-lg border bg-card shadow-xs transition hover:border-n-300 hover:shadow-sm">
                <div className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0"><div className="truncate text-sm font-semibold">{p.name}</div><div className="mt-0.5 truncate text-xs text-muted-foreground">{p.place} · 总监 {p.people[0][1]}</div></div>
                    <StatusBadge s={p.status} />
                  </div>
                  <div className="mt-4 flex items-baseline justify-between"><span className="text-xs text-muted-foreground">建设进度</span><span className="tnum text-sm font-semibold">{p.build}%</span></div>
                  <Progress value={p.build} className="mt-1.5" />
                  <div className="mt-4 grid grid-cols-3 divide-x text-xs">
                    <div className="pr-3"><div className="text-muted-foreground">日志填报</div><div className="tnum mt-0.5 font-medium">{p.diary[0]}<span className="text-muted-foreground">/{p.diary[1]}</span></div></div>
                    <div className="px-3"><div className="text-muted-foreground">危大工程</div><div className="tnum mt-0.5 font-medium">{p.danger[1]}</div></div>
                    <div className="pl-3"><div className="text-muted-foreground">待处理事件</div><div className={cn('tnum mt-0.5 font-medium', pending > 0 && 'text-amber-600')}>{pending}</div></div>
                  </div>
                </div>
                <div className="flex items-center justify-between border-t px-4 py-2.5">
                  <div className="flex items-center"><div className="flex -space-x-1.5">{p.people.map(([, n]) => <Initials key={String(n)} name={String(n)} className="size-5 text-[10px]" />)}</div><span className="ml-2 text-xs text-muted-foreground">现场 {p.people.length} 人</span></div>
                  <a className="flex items-center gap-0.5 text-xs font-medium text-p-600 opacity-80 group-hover:opacity-100">进入项目<ArrowUpRight className="size-3.5" /></a>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </Shell>
  )
}

function Facet({ label, values }: { label: string; values?: string[] }) {
  return (
    <Button variant="outline" size="sm" className="border-dashed font-normal">
      <CirclePlus className="text-muted-foreground" />{label}
      {values && values.length > 0 && <><span className="mx-0.5 h-4 w-px bg-border" />{values.map((v) => <span key={v} className="rounded-[4px] bg-muted px-1 text-xs">{v}</span>)}</>}
    </Button>
  )
}

export function Projects() {
  return (
    <Shell level="company" active="项目管理" crumbs={['工作台', '项目管理']}>
      <div className="space-y-4 p-6">
        <PageHead title="项目管理" desc="管理公司全部监理项目，仅已结束的项目可删除">
          <Button variant="outline" size="sm">结束项目</Button><Button size="sm"><Plus />添加项目</Button>
        </PageHead>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative"><Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" /><Input className="h-8 w-60 pl-8" placeholder="搜索项目名称或编号" /></div>
          <Facet label="项目状态" values={['进行中', '待审批']} /><Facet label="开始时间" />
          <Button variant="ghost" size="sm" className="text-muted-foreground">重置<X /></Button>
          <Button variant="outline" size="sm" className="ml-auto"><Settings2 />显示列</Button>
        </div>
        <div className="overflow-hidden rounded-lg border bg-card shadow-xs">
          <Table>
            <TableHeader><TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="w-10 pl-4"><Checkbox /></TableHead>
              {[['项目编号', ''], ['项目名称', ''], ['负责人（总监）', ''], ['项目人数', 'text-right'], ['施工人数', 'text-right'], ['开始时间', ''], ['状态', ''], ['', 'w-24']].map(([h, c]) => <TableHead key={h} className={cn('h-9 text-xs font-medium text-muted-foreground', c)}>{h}</TableHead>)}
            </TableRow></TableHeader>
            <TableBody>
              {projects.map((p, i) => (
                <TableRow key={p.id} data-state={i === 1 ? 'selected' : undefined} className="h-11 data-[state=selected]:bg-p-50/50">
                  <TableCell className="pl-4"><Checkbox defaultChecked={i === 1} /></TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{p.id}</TableCell>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell><span className="flex items-center gap-2"><Initials name={directors[i]} className="size-5 text-[10px]" />{directors[i]}</span></TableCell>
                  <TableCell className="tnum text-right">{p.people}</TableCell><TableCell className="tnum text-right">{p.workers}</TableCell>
                  <TableCell className="tnum text-muted-foreground">{p.start}</TableCell>
                  <TableCell><StatusBadge s={p.status} /></TableCell>
                  <TableCell><div className="flex justify-end gap-0.5 pr-2">{p.status === '已结束' && <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-rose-600"><Trash2 /></Button>}<Button variant="ghost" size="sm" className="text-xs">编辑</Button><Button variant="ghost" size="icon-sm" className="text-muted-foreground"><MoreHorizontal /></Button></div></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t px-4 py-2.5"><span className="text-xs text-muted-foreground">已选 1 项</span><Pager className="gap-4" /></div>
        </div>
      </div>
    </Shell>
  )
}

export function Records({ dialog, state }: { dialog: boolean; state: ViewState }) {
  const [open, setOpen] = useState(dialog)
  return (
    <Shell level="project" active="每日记录" crumbs={['测试项目A', '每日记录', '巡视检查']}>
      <div className="flex h-full">
        <div className="hidden w-56 shrink-0 overflow-y-auto border-r bg-card p-3 xl:block">
          <div className="px-2 pb-1.5 text-[11px] font-medium text-muted-foreground">报表</div>
          {[['每日记录', NotebookPen], ['监理周报', CalendarDays], ['监理月报', CalendarRange], ['监理期报', FileText]].map(([n, I], i) => { const Ico = I as React.ElementType; return <button key={n as string} className={cn('flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted', i === 0 && 'font-medium text-foreground')}><Ico className="size-4" />{n as string}</button> })}
          <div className="mt-4 px-2 pb-1.5 text-[11px] font-medium text-muted-foreground">记录分组</div>
          {groups.map((g) => (
            <button key={g} className={cn('relative flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-[13px] text-foreground/75 hover:bg-muted', g === '巡视检查' && 'bg-muted font-medium text-foreground')}>
              {g === '巡视检查' && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-p-600" />}
              <span className="truncate">{g}</span><span className="tnum text-[11px] text-muted-foreground">{groupCounts[g]}</span>
            </button>
          ))}
        </div>
        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto p-6">
          <PageHead title="巡视检查" desc="记录现场巡视情况，保存后进入总监审批">
            <Button variant="outline" size="sm"><ShieldCheck />安全验证</Button><Button size="sm" onClick={() => setOpen(true)}><Plus />添加记录</Button>
          </PageHead>
          <div className="rounded-lg border bg-card shadow-xs">
            <div className="border-b px-4"><Tabs defaultValue="质量"><TabsList variant="line" className="h-10 gap-4">{[['质量', 36], ['安全', 12], ['危大', 4]].map(([t, c]) => <TabsTrigger key={t} value={String(t)} className="px-0 text-[13px]">巡视检查（{t}）<span className="tnum rounded bg-muted px-1 text-[11px] text-muted-foreground">{c}</span></TabsTrigger>)}</TabsList></Tabs></div>
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <Button variant="outline" size="sm" className="tnum font-normal"><CalendarDays className="text-muted-foreground" />2026-11-01 — 2026-11-28</Button>
              <Facet label="状态" /><Facet label="报告等级" />
              <div className="relative ml-auto"><Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" /><Input className="h-8 w-52 pl-8" placeholder="搜索填写内容" /></div>
            </div>
            {state === 'loading' ? <div className="border-t"><TableSkeleton rowClass="h-11" /></div> : state === 'empty' ? <div className="border-t"><EmptyState onAdd={() => setOpen(true)} /></div> : (
              <Table>
                <TableHeader><TableRow className="bg-muted/40 hover:bg-muted/40"><TableHead className="w-10 pl-4"><Checkbox /></TableHead>{[['ID', 'w-16'], ['上传人员', ''], ['上传时间', ''], ['填写内容', ''], ['状态', ''], ['报告等级', ''], ['', 'w-20']].map(([h, c]) => <TableHead key={h} className={cn('h-9 text-xs font-medium text-muted-foreground', c)}>{h}</TableHead>)}</TableRow></TableHeader>
                <TableBody>
                  {records.map((r) => (<TableRow key={r.id} className="h-11">
                    <TableCell className="pl-4"><Checkbox /></TableCell><TableCell className="tnum font-mono text-xs text-muted-foreground">#{r.id}</TableCell>
                    <TableCell><span className="flex items-center gap-2"><Initials name={r.who} className="size-5 text-[10px]" />{r.who}</span></TableCell>
                    <TableCell className="tnum text-muted-foreground">{r.at}</TableCell><TableCell className="max-w-[360px] truncate">{r.content}</TableCell>
                    <TableCell><RecordBadge s={r.status} /></TableCell>
                    <TableCell><span className={cn('text-[13px]', r.level === '较重' ? 'font-medium text-amber-700' : 'text-muted-foreground')}>{r.level}</span></TableCell>
                    <TableCell><div className="flex justify-end pr-2"><Button variant="ghost" size="sm" className="text-xs">查看</Button><Button variant="ghost" size="icon-sm" className="text-muted-foreground"><MoreHorizontal /></Button></div></TableCell>
                  </TableRow>))}
                </TableBody>
              </Table>
            )}
            <div className="border-t px-4 py-2.5"><Pager total={state === 'data' ? 36 : state === 'loading' ? -1 : 0} /></div>
          </div>
        </div>
      </div>
      <RecordDialog open={open} onOpenChange={setOpen} v="A" />
    </Shell>
  )
}
