// 风格 C（第三轮）：工地橙 + 石板灰 · 可折叠侧边栏 · 成熟 SaaS 动效
// 动效原则：150 / 200 / 300ms，统一 ease-out；只做位移 / 透明度 / 缩放；尊重 prefers-reduced-motion
import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, LayoutGroup, MotionConfig, motion, useReducedMotion, type Variants } from 'motion/react'
import {
  House, UserCog, FolderKanban, Landmark, Building2, HardHat, Users, Library, Search, Plus, Bell, ChevronsUpDown, ChevronRight,
  Activity, ClipboardList, TriangleAlert, Siren, ArrowRight, ArrowUpRight, MapPin, Download, MoreHorizontal, ShieldCheck, CalendarDays,
  Phone, Lock, Menu, NotebookPen, Upload, Archive, BookOpenCheck, Scale, PanelLeftClose, PanelLeftOpen, LogOut, Check, CornerDownLeft,
  FileText, Settings, Building, ArrowLeftRight,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Kbd } from '@/components/ui/kbd'
import ShinyText from '@/components/ShinyText'
import CountUp from '@/components/CountUp'
import BlurText from '@/components/BlurText'
import SpotlightCard from '@/components/SpotlightCard'
import Magnet from '@/components/Magnet'
import DotGrid from '@/components/DotGrid'
import { cn } from '@/lib/utils'
import { projects, overview, groups, records, statusList, statusCounts, directors, groupCounts } from '@/data'
import { StatusBadge, RecordBadge, Pager, RecordDialog, EmptyState, TableSkeleton, Initials, go, type Page, type ViewState } from '@/shared'

/* ---------- 动效令牌 ---------- */
const EASE = [0.2, 0.8, 0.2, 1] as const
const T = { fast: { duration: 0.15, ease: EASE }, base: { duration: 0.2, ease: EASE }, slow: { duration: 0.3, ease: EASE } }
const spring = { type: 'spring', stiffness: 520, damping: 40, mass: 0.8 } as const // 选中指示器滑动（约 200ms 收敛）
const list: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.04, delayChildren: 0.05 } } }
const item: Variants = { hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0, transition: T.slow } }
const fadeOnly: Variants = { hidden: { opacity: 0 }, show: { opacity: 1, transition: T.base } }

const hashFlag = (k: string) => new URLSearchParams(window.location.hash.split('?')[1]).get(k) === '1'

/* ---------- 导航数据 ---------- */
type NavItem = { n: string; I: React.ElementType; p?: Page; count?: number }
const companyNav: { g: string; items: NavItem[] }[] = [
  { g: '工作台', items: [{ n: '首页', I: House, p: 'home' }, { n: '项目管理', I: FolderKanban, p: 'projects', count: 65 }] },
  { g: '组织与单位', items: [{ n: '公司用户', I: UserCog }, { n: '主管部门', I: Landmark }, { n: '建设单位', I: Building2 }, { n: '施工单位', I: HardHat }, { n: '施工人员', I: Users }] },
  { g: '知识', items: [{ n: '公司知识库', I: Library }] },
]
const projectNav: { g: string; items: NavItem[] }[] = [
  { g: '现场作业', items: [{ n: '项目首页', I: House }, { n: '每日记录', I: NotebookPen, p: 'records' }, { n: '总监审批', I: ShieldCheck, count: 5 }, { n: '危大管理', I: TriangleAlert }, { n: '事件提醒', I: Bell, count: 3 }] },
  { g: '资料', items: [{ n: '资料上传', I: Upload }, { n: '资料归档', I: Archive }] },
  { g: '查询', items: [{ n: '全域搜索', I: Search }, { n: '台账查询', I: BookOpenCheck }, { n: '规范查询', I: Scale }] },
]

const Logo = ({ className }: { className?: string }) => (
  <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg bg-p-600 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_1px_2px_rgb(0_0_0/0.3)]', className)}><HardHat className="size-4.5" /></span>
)

/* ---------- 侧边栏 ---------- */
function Sidebar({ level, active, collapsed, onSearch }: { level: 'company' | 'project'; active: string; collapsed: boolean; onSearch: () => void }) {
  const nav = level === 'company' ? companyNav : projectNav
  return (
    <motion.aside animate={{ width: collapsed ? 64 : 248 }} transition={T.slow} className="relative hidden shrink-0 flex-col overflow-hidden bg-n-900 text-n-300 lg:flex">
      <div className="accent-line absolute inset-x-0 top-0 h-px opacity-70" />
      {/* 公司 / 项目切换 */}
      <div className="p-3">
        <button title="切换公司 / 项目" className="group flex h-11 w-full items-center gap-2.5 rounded-lg px-1.5 text-left transition-colors duration-150 ease-out-ui hover:bg-white/[0.06]">
          <Logo />
          <AnimatePresence initial={false}>
            {!collapsed && (
              <motion.span initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -4 }} transition={T.fast} className="flex min-w-0 flex-1 items-center gap-2">
                <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-[13px] font-semibold text-white">{level === 'company' ? '演示监理有限公司' : '测试项目A'}</span><span className="block truncate text-[11px] text-n-400">{level === 'company' ? '公司级 · 管理端' : '项目级 · 演示监理有限公司'}</span></span>
                <ChevronsUpDown className="size-3.5 text-n-500 transition-colors group-hover:text-n-300" />
              </motion.span>
            )}
          </AnimatePresence>
        </button>
        <button onClick={onSearch} title="搜索（⌘K）" className={cn('mt-2 flex h-8 w-full items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.03] text-[13px] text-n-400 transition-colors duration-150 ease-out-ui hover:border-white/15 hover:text-n-200', collapsed ? 'justify-center px-0' : 'px-2.5')}>
          <Search className="size-4 shrink-0" />
          {!collapsed && <><span className="flex-1 text-left">搜索或跳转…</span><Kbd className="h-5 bg-white/10 text-[11px] text-n-300">⌘K</Kbd></>}
        </button>
      </div>
      {/* 分组导航 + 滑动选中态 */}
      <LayoutGroup id={`nav-${level}`}>
        <nav className="flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-3 pb-3">
          {nav.map(({ g, items }) => (
            <div key={g}>
              <div className={cn('flex h-6 items-center px-2.5 text-[11px] font-medium text-n-500 transition-opacity duration-200', collapsed && 'justify-center px-0')}>{collapsed ? <span className="h-px w-4 bg-white/10" /> : g}</div>
              <div className="space-y-0.5">
                {items.map((it) => {
                  const on = it.n === active
                  return (
                    <button key={it.n} title={collapsed ? it.n : undefined} onClick={() => it.p && go('C', it.p)} className={cn('group relative flex h-8 w-full items-center gap-2.5 rounded-md text-left text-[13px] transition-colors duration-150 ease-out-ui', collapsed ? 'justify-center' : 'px-2.5', on ? 'text-white' : 'text-n-400 hover:bg-white/[0.04] hover:text-n-100')}>
                      {on && <motion.span layoutId="nav-active" transition={spring} className="absolute inset-0 rounded-md bg-white/[0.08] ring-1 ring-white/[0.06] ring-inset" />}
                      {on && <motion.span layoutId="nav-bar" transition={spring} className="absolute top-1.5 bottom-1.5 -left-3 w-[3px] rounded-r-full bg-p-500" />}
                      <it.I className={cn('relative size-4 shrink-0 transition-colors duration-150', on ? 'text-p-400' : 'text-n-500 group-hover:text-n-300')} />
                      {!collapsed && <span className="relative flex-1 truncate">{it.n}</span>}
                      {!collapsed && it.count != null && <span className={cn('tnum relative rounded px-1 text-[11px]', on ? 'text-n-200' : 'text-n-500')}>{it.count}</span>}
                      {collapsed && it.count != null && <span className="absolute top-1 right-2 size-1.5 rounded-full bg-p-500" />}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>
      </LayoutGroup>
      {/* 底部：切换层级 / 用户 / 折叠 */}
      <div className="space-y-1 border-t border-white/[0.06] p-3">
        <button onClick={() => go('C', level === 'company' ? 'records' : 'home')} title={level === 'company' ? '进入项目级' : '返回公司级'} className={cn('flex h-8 w-full items-center gap-2.5 rounded-md text-[13px] text-n-400 transition-colors duration-150 hover:bg-white/[0.04] hover:text-n-100', collapsed ? 'justify-center' : 'px-2.5')}>
          <ArrowLeftRight className="size-4 shrink-0 text-n-500" />{!collapsed && (level === 'company' ? '进入项目级（测试项目A）' : '返回公司级')}
        </button>
        <div className={cn('flex items-center gap-2.5 rounded-md py-1.5', collapsed ? 'justify-center' : 'px-1.5')}>
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-n-700 text-[11px] font-medium text-n-100 ring-1 ring-white/10">张</span>
          {!collapsed && <><div className="min-w-0 flex-1 leading-tight"><div className="truncate text-[13px] text-n-100">张三（演示）</div><div className="text-[11px] text-n-500">公司管理员</div></div><LogOut className="size-4 text-n-500" /></>}
        </div>
      </div>
    </motion.aside>
  )
}

/* ---------- ⌘K 命令面板 ---------- */
function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const groupsK = [
    { g: '跳转', items: [['项目监理总览', House, 'G H'], ['项目管理', FolderKanban, 'G P'], ['每日记录 · 巡视检查', NotebookPen, 'G R']] },
    { g: '项目', items: [['测试项目A', Building, '进行中'], ['测试项目B', Building, '进行中'], ['测试项目D（演示）', Building, '商议中']] },
    { g: '操作', items: [['添加记录', Plus, 'N'], ['导出本月监理日志', FileText, ''], ['系统设置', Settings, '']] },
  ] as const
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-start justify-center bg-n-950/30 pt-[14vh] backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={T.base} onClick={onClose}>
          <motion.div onClick={(e) => e.stopPropagation()} initial={{ opacity: 0, y: -8, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6, scale: 0.98 }} transition={T.base} className="w-[600px] overflow-hidden rounded-xl border bg-card shadow-2xl">
            <div className="flex h-12 items-center gap-3 border-b px-4"><Search className="size-4 text-muted-foreground" /><input autoFocus className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" placeholder="搜索项目、页面或操作…" defaultValue="" /><Kbd>Esc</Kbd></div>
            <motion.div className="max-h-[360px] overflow-y-auto p-2" variants={list} initial="hidden" animate="show">
              {groupsK.map(({ g, items }, gi) => (
                <div key={g} className="pb-1">
                  <div className="px-2 py-1.5 text-[11px] font-medium text-muted-foreground">{g}</div>
                  {items.map(([n, I, hint], i) => {
                    const on = gi === 0 && i === 0
                    return (
                      <motion.div key={n} variants={item} className={cn('flex h-9 items-center gap-3 rounded-md px-2 text-[13px]', on ? 'bg-muted text-foreground' : 'text-foreground/80')}>
                        <I className={cn('size-4', on ? 'text-p-600' : 'text-muted-foreground')} /><span className="flex-1">{n}</span>
                        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}{on && <CornerDownLeft className="size-3.5 text-muted-foreground" />}
                      </motion.div>
                    )
                  })}
                </div>
              ))}
            </motion.div>
            <div className="flex items-center justify-between border-t bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground"><span className="flex items-center gap-3"><span><Kbd>↑</Kbd> <Kbd>↓</Kbd> 选择</span><span><Kbd>↵</Kbd> 打开</span></span><span>演示数据</span></div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* ---------- 应用外壳 ---------- */
function Shell({ level, active, crumbs, pageKey, children }: { level: 'company' | 'project'; active: string; crumbs: string[]; pageKey: string; children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(() => hashFlag('collapsed'))
  const [cmdk, setCmdk] = useState(() => hashFlag('cmdk'))
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmdk((v) => !v) } if (e.key === 'Escape') setCmdk(false) }
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f)
  }, [])
  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen overflow-hidden bg-background">
        <Sidebar level={level} active={active} collapsed={collapsed} onSearch={() => setCmdk(true)} />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-card/80 px-4 backdrop-blur lg:px-6">
            <Button variant="ghost" size="icon-sm" className="-ml-1 lg:hidden"><Menu /></Button>
            <div className="flex items-center gap-2 lg:hidden"><Logo className="size-7" /><span className="text-sm font-semibold">监理管理系统</span></div>
            <Button variant="ghost" size="icon-sm" onClick={() => setCollapsed((v) => !v)} className="-ml-2 hidden text-muted-foreground lg:inline-flex" title={collapsed ? '展开侧栏' : '折叠侧栏'}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</Button>
            <span className="mx-1 hidden h-4 w-px bg-border lg:block" />
            <nav className="hidden items-center gap-1.5 text-[13px] text-muted-foreground lg:flex">
              {crumbs.map((c, i) => (<span key={c} className="flex items-center gap-1.5">{i > 0 && <ChevronRight className="size-3.5 text-n-300" />}<span className={cn(i === crumbs.length - 1 && 'font-medium text-foreground')}>{c}</span></span>))}
            </nav>
            <div className="ml-auto flex items-center gap-1">
              <button onClick={() => setCmdk(true)} className="mr-1 hidden h-8 items-center gap-2 rounded-md border bg-card px-2.5 text-[13px] text-muted-foreground shadow-xs transition-colors duration-150 hover:text-foreground md:flex"><Search className="size-4" />搜索<Kbd className="ml-4">⌘K</Kbd></button>
              <Button variant="ghost" size="icon-sm" className="relative text-muted-foreground"><Bell /><span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-p-500" /><span className="soft-ping absolute top-1.5 right-1.5 size-1.5 rounded-full bg-p-500" /></Button>
              <span className="tnum ml-2 hidden text-xs text-muted-foreground xl:inline">2026-11-28 周六</span>
            </div>
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto">
            <AnimatePresence mode="wait">
              <motion.div key={pageKey} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={T.base}>{children}</motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      <CommandPalette open={cmdk} onClose={() => setCmdk(false)} />
    </MotionConfig>
  )
}

function PageHead({ title, desc, children }: { title: string; desc: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-xl font-semibold tracking-tight">{title}</h1><p className="mt-0.5 text-[13px] text-muted-foreground">{desc}</p></div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  )
}

/* 滑动选中的分段控件（layoutId） */
function Segmented({ id, items, active, dark = false, counts }: { id: string; items: string[]; active: string; dark?: boolean; counts?: Record<string, number> }) {
  const [cur, setCur] = useState(active)
  return (
    <LayoutGroup id={id}>
      <div className={cn('flex gap-1 rounded-lg p-1', dark ? 'border bg-card shadow-xs' : 'bg-muted')}>
        {items.map((s) => {
          const on = s === cur
          return (
            <button key={s} onClick={() => setCur(s)} className={cn('relative flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] whitespace-nowrap transition-colors duration-150', on ? (dark ? 'font-medium text-white' : 'font-medium text-foreground') : 'text-muted-foreground hover:text-foreground')}>
              {on && <motion.span layoutId="seg" transition={spring} className={cn('absolute inset-0 rounded-md', dark ? 'bg-n-900' : 'bg-card shadow-xs')} />}
              <span className="relative">{s}</span>{counts && <span className={cn('tnum relative text-xs', on && dark ? 'text-n-400' : 'text-n-400')}>{counts[s]}</span>}
            </button>
          )
        })}
      </div>
    </LayoutGroup>
  )
}

/* ---------- 登录 ---------- */
export function Login() {
  const rm = useReducedMotion()
  return (
    <MotionConfig reducedMotion="user">
      <div className="relative flex h-screen w-screen items-center overflow-hidden bg-n-950 px-6">
        {/* React Bits · DotGrid：点阵背景，鼠标靠近时点亮为工地橙 */}
        <div className="absolute inset-0 [mask-image:radial-gradient(ellipse_75%_75%_at_35%_50%,black,transparent)]">
          <DotGrid dotSize={3} gap={22} baseColor="#2c3442" activeColor="#ff8b5d" proximity={150} strength={0.7} swell={0.5} stretch={0.25} glow={0.5} shockStrength={2} />
        </div>
        <div className="pointer-events-none absolute -bottom-48 -left-24 size-[560px] rounded-full bg-p-600/25 blur-[120px]" />
        <div className="accent-line absolute inset-x-0 top-0 h-px" />
        <div className="relative mx-auto flex w-full max-w-[1120px] items-center justify-between gap-16">
          <div className="pointer-events-none max-w-lg text-white">
            <motion.span initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={T.slow} className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs">
              <span className="relative flex size-1.5"><span className="soft-ping absolute inset-0 rounded-full bg-p-500" /><span className="relative size-1.5 rounded-full bg-p-500" /></span>
              <ShinyText text="工程监理 · 数字化作业平台" color="#9aa3b2" shineColor="#ffffff" speed={4} shineWidth={30} disabled={!!rm} />
            </motion.span>
            {/* React Bits · BlurText：标题逐字模糊显现 */}
            <BlurText text="监理管理系统" animateBy="letters" direction="bottom" delay={60} stepDuration={0.3} blur={8} distance={10} trigger="load" className="mt-6 text-5xl leading-tight font-semibold tracking-tight text-white" />
            <motion.p initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ ...T.slow, delay: 0.45 }} className="mt-4 text-base leading-7 text-n-300">现场每一次巡视、旁站与审批都清楚留痕，<br />公司统管多项目，项目级支撑现场作业。</motion.p>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ ...T.slow, delay: 0.6 }} className="mt-10 grid grid-cols-3 gap-8 border-t border-white/10 pt-6">
              {[[12, '类每日记录'], [40, '种记录表单'], [5, '级项目状态']].map(([v, k]) => (<div key={k}><div className="tnum text-2xl font-semibold"><CountUp to={Number(v)} trigger="load" delay={rm ? 0 : 0.6} duration={rm ? 0.01 : 1.1} /></div><div className="mt-0.5 text-xs text-n-400">{k}</div></div>))}
            </motion.div>
          </div>
          <motion.div initial={{ opacity: 0, y: 12, scale: 0.99 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ ...T.slow, delay: 0.15 }} className="w-[380px] shrink-0 rounded-xl bg-card p-8 shadow-2xl ring-1 ring-white/10">
            <h2 className="text-lg font-semibold">登录</h2><p className="mt-0.5 text-[13px] text-muted-foreground">使用公司分配的账号登录</p>
            <div className="mt-6 space-y-4">
              <div className="space-y-1.5"><Label className="text-[13px]">电话号</Label><div className="relative"><Phone className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="tnum h-10 pl-9 transition-shadow duration-150" defaultValue="138 0000 0000" /></div></div>
              <div className="space-y-1.5"><div className="flex justify-between"><Label className="text-[13px]">密码</Label><a className="text-xs text-p-700">忘记密码？</a></div><div className="relative"><Lock className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" /><Input type="password" className="h-10 pl-9" defaultValue="demo1234" /></div></div>
              <div className="space-y-1.5"><Label className="text-[13px]">登录系统</Label><Select defaultValue="公司级"><SelectTrigger className="h-10 w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="平台级">平台级</SelectItem><SelectItem value="公司级">公司级</SelectItem></SelectContent></Select></div>
              <label className="flex items-center gap-2 text-[13px] text-muted-foreground"><Checkbox /> 记住密码</label>
              {/* React Bits · Magnet：主按钮轻微磁吸 */}
              <Magnet padding={40} magnetStrength={6} maxOffset={6} wrapperClassName="block w-full" innerClassName="w-full">
                <Button className="group h-10 w-full" onClick={() => go('C', 'home')}>登录<ArrowRight className="transition-transform duration-200 ease-out-ui group-hover:translate-x-0.5" /></Button>
              </Magnet>
              <p className="text-center text-xs text-muted-foreground">现场人员？<a className="font-medium text-foreground">切换到项目级监理系统</a></p>
            </div>
          </motion.div>
        </div>
      </div>
    </MotionConfig>
  )
}

/* ---------- 首页 ---------- */
export function Home() {
  const rm = useReducedMotion()
  const kpi: [string, number, React.ElementType, string][] = [['进行中项目', 38, Activity, '本月 +3'], ['本月监理日志', 1286, ClipboardList, '填报率 86%'], ['危大工程', 24, TriangleAlert, '2 项超危大'], ['待处理事件', 9, Siren, '较上周 -4']]
  return (
    <Shell level="company" active="首页" crumbs={['工作台', '项目监理总览']} pageKey="home">
      <div className="mx-auto max-w-[1280px] space-y-6 px-8 py-6">
        <PageHead title="项目监理总览" desc="演示监理有限公司 · 2026-11-28 周六">
          <Segmented id="home-filter" items={['全部', '进行中', '商议中', '结束申请中']} active="进行中" />
          <Button variant="outline" size="sm" className="bg-card"><Download />导出</Button>
        </PageHead>
        <motion.div className="grid grid-cols-2 gap-4 xl:grid-cols-4" variants={list} initial="hidden" animate="show">
          {kpi.map(([k, v, I, f]) => (
            <motion.div key={k} variants={item}>
              {/* React Bits · SpotlightCard：鼠标聚光 + 边缘微光 */}
              <SpotlightCard theme="light" spotlightColor="rgba(232,89,12,0.9)" intensity={0.12} spotlightSize={260} borderGlow={0.45} flare={false} className="rounded-xl p-5" style={{ ['--spotlight-card-border' as string]: 'var(--border)', ['--spotlight-card-shadow' as string]: '0 1px 2px rgb(16 24 40 / 0.05)' } as React.CSSProperties}>
                <div className="flex items-start justify-between">
                  <div><div className="text-[13px] text-muted-foreground">{k}</div><div className="tnum mt-1 text-[28px] leading-9 font-semibold tracking-tight"><CountUp to={v} trigger="load" duration={rm ? 0.01 : 1.1} delay={rm ? 0 : 0.15} separator="," /></div><div className="mt-0.5 text-xs text-muted-foreground">{f}</div></div>
                  <span className="flex size-9 items-center justify-center rounded-lg bg-n-50 text-n-500 ring-1 ring-n-200"><I className="size-4" /></span>
                </div>
              </SpotlightCard>
            </motion.div>
          ))}
        </motion.div>
        <div className="flex items-center justify-between"><h2 className="text-[15px] font-semibold">在管项目</h2><a className="group flex items-center gap-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground">全部 65 个<ArrowRight className="size-4 transition-transform duration-200 ease-out-ui group-hover:translate-x-0.5" /></a></div>
        <motion.div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" variants={list} initial="hidden" animate="show">
          {overview.slice(0, 6).map((p, i) => {
            const pending = p.event[1] - p.event[0]
            return (
              <motion.div key={p.name} variants={item} whileHover={{ y: -2 }} transition={T.base} className="group cursor-pointer rounded-xl border bg-card p-5 shadow-xs transition-[border-color,box-shadow] duration-200 ease-out-ui hover:border-n-300 hover:shadow-md">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><div className="truncate text-[15px] font-semibold">{p.name}</div><div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3.5" />{p.place}</div></div>
                  <StatusBadge s={p.status} />
                </div>
                <div className="mt-5 flex items-baseline justify-between text-xs"><span className="text-muted-foreground">建设进度</span><span className="tnum text-sm font-semibold">{p.build}%</span></div>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                  <motion.div className="h-full rounded-full bg-p-600" initial={{ width: 0 }} animate={{ width: `${p.build}%` }} transition={{ ...T.slow, delay: 0.25 + i * 0.04 }} />
                </div>
                <div className="mt-4 flex flex-wrap gap-1.5 text-xs">
                  <span className="tnum rounded-md bg-muted px-2 py-1 text-muted-foreground">日志 <b className="font-medium text-foreground">{p.diary[0]}/{p.diary[1]}</b></span>
                  <span className="tnum rounded-md bg-muted px-2 py-1 text-muted-foreground">危大 <b className="font-medium text-foreground">{p.danger[1]}</b></span>
                  {pending > 0 && <span className="tnum rounded-md bg-amber-50 px-2 py-1 text-amber-700 ring-1 ring-amber-600/15 ring-inset">{pending} 件待处理</span>}
                </div>
                <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs">
                  <span className="flex items-center gap-2 text-muted-foreground"><Initials name={String(p.people[0][1])} className="size-6" />总监 {p.people[0][1]} · 现场 {p.people.length} 人</span>
                  <span className="flex items-center gap-0.5 font-medium text-muted-foreground transition-colors duration-200 group-hover:text-p-700">进入<ArrowUpRight className="size-3.5 transition-transform duration-200 ease-out-ui group-hover:translate-x-0.5 group-hover:-translate-y-0.5" /></span>
                </div>
              </motion.div>
            )
          })}
        </motion.div>
      </div>
    </Shell>
  )
}

/* ---------- 项目管理 ---------- */
export function Projects() {
  const [sel, setSel] = useState<string[]>(['P-0002'])
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  return (
    <Shell level="company" active="项目管理" crumbs={['工作台', '项目管理']} pageKey="projects">
      <div className="mx-auto max-w-[1280px] space-y-4 px-8 py-6">
        <PageHead title="项目管理" desc="共 65 个项目 · 仅已结束的项目可删除"><Button variant="outline" size="sm" className="bg-card">结束项目</Button><Button size="sm"><Plus />添加项目</Button></PageHead>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented id="status" dark items={['全部', ...statusList]} active="全部" counts={statusCounts} />
          <div className="flex items-center gap-2">
            <div className="relative"><Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="h-8 w-60 bg-card pl-8 transition-[width,box-shadow] duration-200 ease-out-ui focus:w-72" placeholder="搜索项目名称或编号" /></div>
            <Select defaultValue="按开始时间"><SelectTrigger className="h-8 w-32 bg-card"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="按开始时间">按开始时间</SelectItem><SelectItem value="按项目编号">按项目编号</SelectItem></SelectContent></Select>
          </div>
        </div>
        <div className="relative overflow-hidden rounded-xl border bg-card shadow-xs">
          <Table>
            <TableHeader><TableRow className="bg-n-50 hover:bg-n-50">
              <TableHead className="w-11 pl-4"><Checkbox /></TableHead>
              {[['编号', ''], ['项目名称', ''], ['负责人（总监）', ''], ['项目人数', 'text-right'], ['施工人数', 'text-right'], ['开始时间', 'pl-8'], ['状态', ''], ['', 'w-24']].map(([h, c]) => <TableHead key={h} className={cn('h-10 text-xs font-medium text-muted-foreground', c)}>{h}</TableHead>)}
            </TableRow></TableHeader>
            <motion.tbody variants={list} initial="hidden" animate="show" className="[&_tr:last-child]:border-0">
              {projects.map((p, i) => {
                const on = sel.includes(p.id)
                return (
                  <motion.tr key={p.id} variants={fadeOnly} data-state={on ? 'selected' : undefined} className="group h-12 border-b transition-[background-color,box-shadow] duration-150 ease-out-ui hover:bg-p-50/30 hover:shadow-[inset_2px_0_0_var(--p-500)] data-[state=selected]:bg-p-50/50 data-[state=selected]:shadow-[inset_2px_0_0_var(--p-500)]">
                    <TableCell className="pl-4"><Checkbox checked={on} onCheckedChange={() => toggle(p.id)} /></TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{p.id}</TableCell>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell><span className="flex items-center gap-2"><Initials name={directors[i]} />{directors[i]}</span></TableCell>
                    <TableCell className="tnum text-right">{p.people}</TableCell><TableCell className="tnum text-right">{p.workers}</TableCell>
                    <TableCell className="tnum pl-8 text-muted-foreground">{p.start}</TableCell>
                    <TableCell><StatusBadge s={p.status} /></TableCell>
                    <TableCell><div className="flex justify-end gap-0.5 pr-2 opacity-60 transition-opacity duration-150 group-hover:opacity-100"><Button variant="ghost" size="sm" className="text-xs">{p.status === '已结束' ? '删除' : '编辑'}</Button><Button variant="ghost" size="icon-sm" className="text-muted-foreground"><MoreHorizontal /></Button></div></TableCell>
                  </motion.tr>
                )
              })}
            </motion.tbody>
          </Table>
          <Pager className="border-t px-4 py-2.5" />
          {/* 批量操作条：选中后从底部滑入 */}
          <AnimatePresence>
            {sel.length > 0 && (
              <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }} transition={T.base} className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-n-900 py-1.5 pr-1.5 pl-3 text-[13px] text-white shadow-lg ring-1 ring-white/10">
                <span className="flex items-center gap-1.5"><Check className="size-4 text-p-400" />已选 <span className="tnum font-medium">{sel.length}</span> 项</span><span className="h-4 w-px bg-white/15" />
                <Button size="sm" variant="ghost" className="h-7 text-white hover:bg-white/10 hover:text-white">导出</Button>
                <Button size="sm" variant="ghost" className="h-7 text-white hover:bg-white/10 hover:text-white">结束项目</Button>
                <Button size="sm" variant="ghost" className="h-7 text-n-400 hover:bg-white/10 hover:text-white" onClick={() => setSel([])}>取消</Button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </Shell>
  )
}

/* ---------- 每日记录 ---------- */
export function Records({ dialog, state }: { dialog: boolean; state: ViewState }) {
  const [open, setOpen] = useState(dialog)
  const [group, setGroup] = useState('巡视检查')
  const [tab, setTab] = useState('质量')
  const rows = useMemo(() => records, [])
  return (
    <Shell level="project" active="每日记录" crumbs={['测试项目A', '每日记录', group]} pageKey="records">
      <div className="border-b bg-card">
        <div className="mx-auto flex max-w-[1280px] items-center gap-4 px-8 py-3">
          <Segmented id="report" items={['每日记录', '监理周报', '监理月报', '监理期报']} active="每日记录" />
          <span className="h-5 w-px shrink-0 bg-border" />
          <LayoutGroup id="groups">
            <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pr-8 [mask-image:linear-gradient(to_right,black_calc(100%-48px),transparent)] [scrollbar-width:none]">
              {groups.map((g) => {
                const on = g === group
                return (
                  <button key={g} onClick={() => setGroup(g)} className={cn('relative flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs whitespace-nowrap transition-colors duration-150 ease-out-ui', on ? 'border-transparent font-medium text-white' : 'text-n-600 hover:border-n-300 hover:text-foreground')}>
                    {on && <motion.span layoutId="group-pill" transition={spring} className="absolute inset-0 rounded-full bg-n-900" />}
                    <span className="relative">{g}</span><span className="tnum relative text-n-400">{groupCounts[g]}</span>
                  </button>
                )
              })}
            </div>
          </LayoutGroup>
        </div>
      </div>
      <div className="mx-auto max-w-[1280px] space-y-4 px-8 py-6">
        <PageHead title={group} desc="记录现场巡视情况，保存后进入总监审批"><Button variant="outline" size="sm" className="bg-card"><ShieldCheck />安全验证</Button><Button size="sm" onClick={() => setOpen(true)}><Plus />添加记录</Button></PageHead>
        <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4">
            <LayoutGroup id="tabs">
              <div className="flex h-11 items-stretch gap-5">
                {[['质量', 36], ['安全', 12], ['危大', 4]].map(([t, c]) => {
                  const on = t === tab
                  return (
                    <button key={t} onClick={() => setTab(String(t))} className={cn('relative flex items-center gap-1.5 text-[13px] transition-colors duration-150', on ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                      巡视检查（{t}）<span className="tnum text-xs text-muted-foreground">{c}</span>
                      {on && <motion.span layoutId="tab-line" transition={spring} className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-p-600" />}
                    </button>
                  )
                })}
              </div>
            </LayoutGroup>
            <div className="flex items-center gap-2 py-2"><Button variant="outline" size="sm" className="tnum font-normal"><CalendarDays className="text-muted-foreground" />2026-11-01 — 2026-11-28</Button><Button variant="ghost" size="sm" className="text-muted-foreground">批量删除</Button></div>
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={state + tab} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={T.fast}>
              {state === 'loading' ? <TableSkeleton rowClass="h-12" /> : state === 'empty' ? (
                <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={T.slow}><EmptyState onAdd={() => setOpen(true)} /></motion.div>
              ) : (
                <Table>
                  <TableHeader><TableRow className="bg-n-50 hover:bg-n-50"><TableHead className="w-11 pl-4"><Checkbox /></TableHead>{[['ID', 'w-20'], ['上传人员', ''], ['上传时间', ''], ['填写内容', ''], ['状态', ''], ['报告等级', ''], ['', 'w-20']].map(([h, c]) => <TableHead key={h} className={cn('h-10 text-xs font-medium text-muted-foreground', c)}>{h}</TableHead>)}</TableRow></TableHeader>
                  <motion.tbody variants={list} initial="hidden" animate="show" className="[&_tr:last-child]:border-0">
                    {rows.map((r) => (<motion.tr key={r.id} variants={fadeOnly} className="group h-12 border-b transition-[background-color,box-shadow] duration-150 ease-out-ui hover:bg-p-50/30 hover:shadow-[inset_2px_0_0_var(--p-500)]">
                      <TableCell className="pl-4"><Checkbox /></TableCell><TableCell className="tnum font-mono text-xs text-muted-foreground">#{r.id}</TableCell>
                      <TableCell><span className="flex items-center gap-2"><Initials name={r.who} />{r.who}</span></TableCell>
                      <TableCell className="tnum text-muted-foreground">{r.at}</TableCell><TableCell className="max-w-[340px] truncate">{r.content}</TableCell>
                      <TableCell><RecordBadge s={r.status} /></TableCell>
                      <TableCell className={cn(r.level === '较重' ? 'font-medium text-amber-700' : 'text-muted-foreground')}>{r.level}</TableCell>
                      <TableCell><div className="flex justify-end pr-2 opacity-60 transition-opacity duration-150 group-hover:opacity-100"><Button variant="ghost" size="sm" className="text-xs">查看</Button><Button variant="ghost" size="icon-sm" className="text-muted-foreground"><MoreHorizontal /></Button></div></TableCell>
                    </motion.tr>))}
                  </motion.tbody>
                </Table>
              )}
            </motion.div>
          </AnimatePresence>
          <Pager total={state === 'data' ? 36 : state === 'loading' ? -1 : 0} className="border-t px-4 py-2.5" />
        </div>
      </div>
      <RecordDialog open={open} onOpenChange={setOpen} v="C" />
    </Shell>
  )
}
