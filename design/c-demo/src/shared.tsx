import { useEffect, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Inbox, Plus, UploadCloud } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { statusTone, toneClass, toneDot, recordTone, type ProjectStatus, type Tone } from './data'

export type Page = 'login' | 'home' | 'projects' | 'records'
export type ViewState = 'data' | 'empty' | 'loading'
export const pageNames: Record<Page, string> = { login: '登录', home: '首页', projects: '项目管理', records: '每日记录' }

/** 读取 hash：#/A/records?dialog=1&state=empty */
export function useRoute() {
  const parse = () => {
    const [path, q] = window.location.hash.replace(/^#\/?/, '').split('?')
    const [theme, page] = path.split('/')
    const sp = new URLSearchParams(q)
    return { theme: theme || '', page: (page || 'login') as Page, dialog: sp.get('dialog') === '1', state: (sp.get('state') || 'data') as ViewState }
  }
  const [r, setR] = useState(parse)
  useEffect(() => {
    const f = () => setR(parse())
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  return r
}
export const go = (theme: string, page: Page) => { window.location.hash = `#/${theme}/${page}` }

/** 统一状态标签：高 20px、12px 字、圆点 6px；shape 区分版本（方角 / 胶囊） */
export function Pill({ tone, children, shape = 'md', className }: { tone: Tone; children: React.ReactNode; shape?: 'md' | 'full'; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1.5 px-1.5 text-xs leading-none font-medium whitespace-nowrap ring-1 ring-inset', shape === 'full' ? 'rounded-full px-2' : 'rounded-[5px]', toneClass[tone], className)}>
      <span className={cn('size-1.5 rounded-full', toneDot[tone])} />{children}
    </span>
  )
}
export const StatusBadge = ({ s, shape, className }: { s: ProjectStatus; shape?: 'md' | 'full'; className?: string }) => <Pill tone={statusTone[s]} shape={shape} className={className}>{s}</Pill>
export const RecordBadge = ({ s, shape }: { s: string; shape?: 'md' | 'full' }) => <Pill tone={recordTone[s]} shape={shape}>{s}</Pill>

export function Pager({ total = 65, className, shape = 'md' }: { total?: number; className?: string; shape?: 'md' | 'full' }) {
  const pages = Math.max(1, Math.ceil(total / 10))
  const r = shape === 'full' ? 'rounded-full' : ''
  return (
    <div className={cn('flex items-center justify-between text-xs text-muted-foreground', className)}>
      <span className="tnum">{total < 0 ? '加载中…' : total > 0 ? `第 1–${Math.min(10, total)} 条，共 ${total} 条` : '共 0 条'}</span>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon-sm" className={r} disabled><ChevronLeft /></Button>
        {Array.from({ length: Math.min(pages, 5) }, (_, i) => i + 1).map((n) => (
          <Button key={n} size="icon-sm" variant={n === 1 ? 'outline' : 'ghost'} className={cn('tnum text-xs', r, n === 1 && 'bg-card font-semibold text-foreground shadow-xs')}>{n}</Button>
        ))}
        {pages > 5 && <><span className="px-1">…</span><Button size="icon-sm" variant="ghost" className={cn('tnum text-xs', r)}>{pages}</Button></>}
        <Button variant="ghost" size="icon-sm" className={r}><ChevronRight /></Button>
      </div>
    </div>
  )
}

export function Initials({ name, className }: { name: string; className?: string }) {
  return <span className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground ring-2 ring-card', className)}>{name.slice(0, 1)}</span>
}

export function EmptyState({ onAdd, className }: { onAdd?: () => void; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-16 text-center', className)}>
      <div className="flex size-12 items-center justify-center rounded-xl border border-dashed bg-muted/50 text-muted-foreground"><Inbox className="size-5" /></div>
      <div className="mt-4 text-sm font-medium text-foreground">还没有巡视检查记录</div>
      <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">所选时间段内没有记录。可以调整查询时间，或添加今天的第一条记录。</p>
      <div className="mt-5 flex gap-2"><Button variant="outline" size="sm">清除筛选</Button><Button size="sm" onClick={onAdd}><Plus />添加记录</Button></div>
    </div>
  )
}

export function TableSkeleton({ rows = 6, cols = [40, 64, 120, 140, 320, 64, 48, 72], rowClass = 'h-11' }: { rows?: number; cols?: number[]; rowClass?: string }) {
  return (
    <div className="divide-y">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className={cn('flex items-center gap-6 px-4', rowClass)}>
          {cols.map((w, c) => <Skeleton key={c} className="h-3.5 rounded" style={{ width: c === 4 ? `${w - r * 18}px` : w }} />)}
        </div>
      ))}
    </div>
  )
}

/* ---------- 「添加记录」弹窗：分组表单 ---------- */
type DV = 'A' | 'B' | 'C'
function F({ label, req, hint, v, children, span }: { label: string; req?: boolean; hint?: string; v: DV; children: React.ReactNode; span?: boolean }) {
  if (v === 'A') {
    // A：左侧标签 88px 右对齐，高密度
    return (
      <div className={cn('grid grid-cols-[72px_1fr] items-start gap-3', span && 'col-span-2')}>
        <Label className="justify-end pt-2 text-right text-[13px] font-normal text-muted-foreground">{req && <span className="text-rose-500">*</span>}{label}</Label>
        <div>{children}{hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}</div>
      </div>
    )
  }
  return (
    <div className={cn('space-y-1.5', span && 'col-span-2')}>
      <Label className="text-[13px] font-medium text-foreground/80">{label}{req && <span className="text-rose-500">*</span>}</Label>
      {children}{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
function Section({ n, title, desc, v, children }: { n: number; title: string; desc?: string; v: DV; children: React.ReactNode }) {
  return (
    <section className={cn(v === 'B' ? 'grid grid-cols-[180px_1fr] gap-8 py-5' : 'py-4')}>
      <div className={cn(v !== 'B' && 'mb-3 flex items-center gap-2')}>
        {v === 'C' && <span className="tnum flex size-5 items-center justify-center rounded-full bg-p-50 text-[11px] font-semibold text-p-700 ring-1 ring-p-200">{n}</span>}
        <h3 className={cn('text-[13px] font-semibold text-foreground', v === 'A' && 'text-xs tracking-wide text-muted-foreground')}>{title}</h3>
        {desc && v === 'B' && <p className="mt-1 text-xs leading-5 text-muted-foreground">{desc}</p>}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">{children}</div>
    </section>
  )
}
function Drop({ text }: { text: string }) {
  return <div className="flex h-16 flex-col items-center justify-center gap-1 rounded-md border border-dashed bg-muted/30 text-xs text-muted-foreground"><UploadCloud className="size-4" /><span>{text}</span></div>
}
function Toggle({ title, desc, on }: { title: string; desc: string; on?: boolean }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5">
      <div><div className="text-[13px] font-medium">{title}</div><div className="text-xs text-muted-foreground">{desc}</div></div>
      <Switch defaultChecked={on} />
    </label>
  )
}

export function RecordDialog({ open, onOpenChange, v }: { open: boolean; onOpenChange: (o: boolean) => void; v: DV }) {
  const ih = v === 'B' ? 'h-9' : 'h-8'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('max-h-[calc(100vh-48px)] gap-0 overflow-hidden p-0 shadow-2xl', v === 'A' && 'sm:max-w-[760px]', v === 'B' && 'rounded-2xl sm:max-w-[820px]', v === 'C' && 'sm:max-w-[720px] duration-200 ease-out-ui data-open:zoom-in-[0.98] data-closed:zoom-out-[0.98]')}>
        <DialogHeader className={cn('gap-1 border-b px-6 py-4 pr-12', v === 'C' && 'relative overflow-hidden')}>
          {v === 'C' && <div className="accent-line absolute inset-x-0 top-0 h-0.5" />}
          <DialogTitle className="text-base font-semibold">添加记录</DialogTitle>
          <DialogDescription className="text-xs">巡视检查（质量）· 测试项目A · 填写人 张三（演示）</DialogDescription>
        </DialogHeader>
        <div className={cn('overflow-y-auto px-6', 'max-h-[calc(100vh-190px)] divide-y py-1')}>
          <Section n={1} v={v} title="基本信息" desc="巡查的位置与对应的施工工作。">
            <F v={v} label="巡查部位" req><Input className={ih} defaultValue="A 区 3 层梁板" /></F>
            <F v={v} label="施工工作" req><Input className={ih} defaultValue="钢筋绑扎" /></F>
          </Section>
          <Section n={2} v={v} title="巡查情况" desc="写清发现的问题和整改要求，保存后进入总监审批。">
            <F v={v} label="巡查内容" req span><Textarea rows={2} className="min-h-14 resize-none" defaultValue="抽查钢筋间距、保护层厚度与箍筋加密区，共 12 点（演示数据）" /></F>
            <F v={v} label="问题及处理" span><Textarea rows={2} className="min-h-14 resize-none" placeholder="未发现问题可留空" /></F>
            <F v={v} label="整改要求"><Input className={ih} placeholder="例如：48 小时内完成" /></F>
            <F v={v} label="提醒时间"><div className="relative"><CalendarDays className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" /><Input className={cn(ih, 'tnum pr-8')} defaultValue="2026-12-01 09:00" /></div></F>
          </Section>
          <Section n={3} v={v} title="联动与附件" desc="可自动生成联系单 / 通知单，并附上现场照片。">
            <Toggle title="生成工作联系单" desc="发给施工单位" />
            <Toggle title="生成通知单" desc="进入总监即时审批" on />
            <F v={v} label="现场照片" span={v !== 'A'}><Drop text="拖拽或点击上传 · JPG/PNG ≤ 10MB" /></F>
            {v === 'A' && <F v={v} label="附件"><Drop text="拖拽或点击上传 · PDF/DOC" /></F>}
          </Section>
        </div>
        <DialogFooter className="m-0 flex-row items-center justify-between rounded-none border-t bg-muted/40 px-6 py-3 sm:justify-between">
          <span className="text-xs text-muted-foreground"><span className="text-rose-500">*</span> 为必填　·　暂存不会进入审批</span>
          <div className="flex gap-2">
            <DialogClose render={<Button variant="ghost" size={v === 'B' ? 'lg' : 'default'}>取消</Button>} />
            <Button variant="outline" size={v === 'B' ? 'lg' : 'default'} className="bg-card">暂存</Button>
            <Button size={v === 'B' ? 'lg' : 'default'} className="px-4">保存</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
