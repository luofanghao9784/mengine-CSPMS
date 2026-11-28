import { useState } from "react"
import { CalendarDays, Search, Trash2 } from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { EmptyState } from "@/components/business/empty-state"
import { Pagination } from "@/components/business/pagination"
import { TableSkeleton } from "@/components/business/skeletons"
import { StatusTag } from "@/components/business/status-tag"
import { APPROVAL_STATUSES, PROJECT_STATUSES } from "@/lib/status-tones"
import { CommandPaletteGallerySection } from "./command-palette-gallery-section"
import { ListGallerySection } from "./list-gallery-section"
import { RoutingGallerySection } from "./routing-gallery-section"
import { LoginGallerySection } from "./login-gallery-section"
import { MotionGallerySection } from "./motion-gallery-section"
import { ShellGallerySection } from "./shell-gallery-section"

/* 色阶用字面量类名列出：Tailwind 只扫描源码里的完整类名，拼接出来的类名不会生成样式。 */
const brandSwatches = [
  ["50", "bg-brand-50"],
  ["100", "bg-brand-100"],
  ["200", "bg-brand-200"],
  ["300", "bg-brand-300"],
  ["400", "bg-brand-400"],
  ["500", "bg-brand-500"],
  ["600", "bg-brand-600"],
  ["700", "bg-brand-700"],
  ["800", "bg-brand-800"],
  ["900", "bg-brand-900"],
  ["950", "bg-brand-950"],
] as const

const inkSwatches = [
  ["50", "bg-ink-50"],
  ["100", "bg-ink-100"],
  ["200", "bg-ink-200"],
  ["300", "bg-ink-300"],
  ["400", "bg-ink-400"],
  ["500", "bg-ink-500"],
  ["600", "bg-ink-600"],
  ["700", "bg-ink-700"],
  ["800", "bg-ink-800"],
  ["900", "bg-ink-900"],
  ["950", "bg-ink-950"],
] as const

function Swatches({ label, items }: { label: string; items: readonly (readonly [string, string])[] }) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.map(([step, className]) => (
          <div key={step} className="text-center">
            <div className={`size-12 rounded-md ring-1 ring-foreground/10 ${className}`} />
            <span className="tnum mt-1 block text-[11px] text-muted-foreground">{step}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 全部为编造的演示数据。 */
const demoRows = [
  { id: "P-0001", name: "测试项目A（演示）", owner: "张三（演示）", status: "进行中" },
  { id: "P-0002", name: "测试项目B（演示）", owner: "李四（演示）", status: "待审批" },
  { id: "P-0003", name: "测试项目C（演示）", owner: "王五（演示）", status: "已结束" },
]

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl bg-card p-6 ring-1 ring-foreground/10">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      <div className="mt-5">{children}</div>
    </section>
  )
}

/** 开发用组件示例页：只在 dev 下从 main.tsx 动态载入，生产构建里不会出现。 */
export function ComponentsGallery() {
  const [page, setPage] = useState(2)
  const [agree, setAgree] = useState(true)

  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b bg-card px-6 py-4">
        <h1 className="text-lg font-semibold text-foreground">组件示例（开发用，演示）</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          F-06 基础组件与主题色 · 仅开发环境可访问，生产构建不含本页
        </p>
      </header>

      <main className="mx-auto grid max-w-[1080px] gap-5 px-6 py-6">
        <Section title="主题色阶" hint="工地橙 brand-50…950（600 档为主色）；石板灰 ink-50…950。">
          <div className="grid gap-3">
            <Swatches label="工地橙 brand" items={brandSwatches} />
            <Swatches label="石板灰 ink" items={inkSwatches} />
          </div>
        </Section>

        <Section title="状态标签" hint="项目状态五种、审批状态两种；未收录的状态显示为中性灰。">
          <div className="flex flex-wrap items-center gap-2">
            {PROJECT_STATUSES.map((status) => (
              <StatusTag key={status} status={status} />
            ))}
            {APPROVAL_STATUSES.map((status) => (
              <StatusTag key={status} status={status} shape="full" />
            ))}
            <StatusTag status="未知状态（演示）" />
          </div>
        </Section>

        <Section title="按钮与徽标" hint="主色按钮白字对比度不低于 WCAG AA；禁用态不可操作。">
          <div className="flex flex-wrap items-center gap-2">
            <Button>保存</Button>
            <Button variant="outline">取消</Button>
            <Button variant="secondary">暂存</Button>
            <Button variant="ghost">更多</Button>
            <Button variant="destructive">
              <Trash2 />
              删除
            </Button>
            <Button disabled>禁用</Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Badge>进行中</Badge>
            <Badge variant="secondary">次要</Badge>
            <Badge variant="outline">描边</Badge>
            <Badge variant="destructive">超期</Badge>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              快捷键 <Kbd>Ctrl</Kbd> <Kbd>K</Kbd>
            </span>
          </div>
        </Section>

        <Section title="表单控件" hint="每个控件都用 label 关联（label 的 for 指向控件 id，控件再用 aria-labelledby 指回 label）。">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label id="demo-name-label" htmlFor="demo-name">
                项目名称
              </Label>
              <Input id="demo-name" aria-labelledby="demo-name-label" placeholder="测试项目A（演示）" />
            </div>
            <div className="space-y-1.5">
              <Label id="demo-date-label" htmlFor="demo-date">
                开始时间
              </Label>
              <div className="relative">
                <CalendarDays aria-hidden="true" className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="demo-date"
                  aria-labelledby="demo-date-label"
                  className="tnum pr-8"
                  defaultValue="2026-03-02"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label id="demo-status-label" htmlFor="demo-status">
                项目状态
              </Label>
              <Select defaultValue="进行中">
                <SelectTrigger id="demo-status" aria-labelledby="demo-status-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {status}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label id="demo-search-label" htmlFor="demo-search">
                搜索
              </Label>
              <div className="relative">
                <Search aria-hidden="true" className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="demo-search"
                  aria-labelledby="demo-search-label"
                  className="pl-8"
                  placeholder="项目名称或编号"
                />
              </div>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label id="demo-note-label" htmlFor="demo-note">
                巡查内容
              </Label>
              <Textarea
                id="demo-note"
                aria-labelledby="demo-note-label"
                rows={3}
                placeholder="填写现场发现的问题（演示）"
              />
            </div>
            <div className="space-y-1.5">
              <Label id="demo-remember-label" htmlFor="demo-remember">
                记住登录
              </Label>
              <div className="flex items-center gap-2">
                <Checkbox id="demo-remember" aria-labelledby="demo-remember-label" defaultChecked />
                <span className="text-xs text-muted-foreground">下次自动填充（演示）</span>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label id="demo-notify-label" htmlFor="demo-notify">
                事件提醒
              </Label>
              <div className="flex items-center gap-2">
                <Switch
                  id="demo-notify"
                  aria-labelledby="demo-notify-label"
                  checked={agree}
                  onCheckedChange={setAgree}
                />
                <span className="text-xs text-muted-foreground">{agree ? "已开启" : "已关闭"}</span>
              </div>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label id="demo-level-label">报告等级</Label>
              <RadioGroup defaultValue="一般" aria-labelledby="demo-level-label" className="flex gap-5">
                {["一般", "较重", "严重"].map((level) => (
                  <div key={level} className="flex items-center gap-2">
                    <RadioGroupItem
                      id={`demo-level-${level}`}
                      aria-labelledby={`demo-level-${level}-label`}
                      value={level}
                    />
                    <Label
                      id={`demo-level-${level}-label`}
                      htmlFor={`demo-level-${level}`}
                      className="text-[13px] font-normal"
                    >
                      {level}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            </div>
          </div>
        </Section>

        <Section title="标签页与表格" hint="Tabs 用 Tab 进入、左右方向键切换；表格含头像、状态标签。">
          <Tabs defaultValue="quality">
            <TabsList>
              <TabsTrigger value="quality">质量</TabsTrigger>
              <TabsTrigger value="safety">安全</TabsTrigger>
              <TabsTrigger value="danger">危大</TabsTrigger>
            </TabsList>
            <TabsContent value="quality">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>编号</TableHead>
                    <TableHead>项目名称</TableHead>
                    <TableHead>负责人</TableHead>
                    <TableHead>状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {demoRows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="font-mono text-xs text-muted-foreground">{row.id}</TableCell>
                      <TableCell className="font-medium">{row.name}</TableCell>
                      <TableCell>
                        <span className="flex items-center gap-2">
                          <Avatar size="sm">
                            <AvatarFallback>{row.owner.slice(0, 1)}</AvatarFallback>
                          </Avatar>
                          {row.owner}
                        </span>
                      </TableCell>
                      <TableCell>
                        <StatusTag status={row.status} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TabsContent>
            <TabsContent value="safety">
              <p className="text-xs text-muted-foreground">安全记录占位（演示）。</p>
            </TabsContent>
            <TabsContent value="danger">
              <p className="text-xs text-muted-foreground">危大工程记录占位（演示）。</p>
            </TabsContent>
          </Tabs>
          <Separator className="my-4" />
          <Pagination total={65} page={page} onPageChange={setPage} />
        </Section>

        <Section title="卡片与进度" hint="进度条读取主色；卡片分头部、正文与页脚。">
          <div className="grid gap-3 sm:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>测试项目A（演示）</CardTitle>
                <CardDescription>建设进度与人员到岗情况（演示）</CardDescription>
              </CardHeader>
              <CardContent>
                <Progress value={36}>
                  <ProgressLabel>建设进度</ProgressLabel>
                  <ProgressValue />
                </Progress>
              </CardContent>
              <CardFooter className="justify-between text-xs text-muted-foreground">
                <span>现场 3 人</span>
                <StatusTag status="进行中" />
              </CardFooter>
            </Card>
            <Card size="sm">
              <CardHeader>
                <CardTitle>本日概况（演示）</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs text-muted-foreground">
                <p>巡视 6 次 · 旁站 2 次 · 事件 1 条</p>
                <Progress value={72}>
                  <ProgressLabel>填报率</ProgressLabel>
                  <ProgressValue />
                </Progress>
              </CardContent>
            </Card>
          </div>
        </Section>

        <Section title="空状态与骨架" hint="空状态用 role=status 朗读；骨架带 aria-hidden，不干扰读屏。">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-dashed">
              <EmptyState
                title="还没有巡视检查记录"
                description="所选时间段内没有记录。可以调整查询时间，或添加今天的第一条记录。"
                secondaryLabel="清除筛选"
                actionLabel="添加记录"
              />
            </div>
            <div className="rounded-lg border">
              <TableSkeleton rows={5} columnWidths={[40, 64, 140, 220, 96]} />
            </div>
          </div>
          <div className="mt-4 flex items-center gap-3 text-xs text-muted-foreground">
            <Skeleton className="size-8 rounded-full" />
            <Skeleton className="h-3 w-40" />
          </div>
        </Section>

        <Section title="对话框" hint="Esc 关闭；焦点被限制在弹窗内，关闭后回到触发按钮。">
          <Dialog>
            <DialogTrigger render={<Button variant="outline" />}>打开对话框</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>添加记录（演示）</DialogTitle>
                <DialogDescription>确认后进入总监审批（演示数据）。</DialogDescription>
              </DialogHeader>
              <div className="space-y-1.5">
                <Label id="demo-dialog-note-label" htmlFor="demo-dialog-note">
                  备注
                </Label>
                <Input
                  id="demo-dialog-note"
                  aria-labelledby="demo-dialog-note-label"
                  placeholder="可留空（演示）"
                />
              </div>
              <DialogFooter>
                <DialogClose render={<Button variant="ghost" />}>取消</DialogClose>
                <DialogClose render={<Button />}>保存</DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Section>

        {/* F-07 动效组件区块：id="motion"，可用 /components#motion 直接定位 */}
        <MotionGallerySection />

        {/* F-08 应用外壳区块：id="shell"，可用 /components#shell 直接定位 */}
        <ShellGallerySection />

        {/* F-09 命令面板区块：id="cmdk"，可用 /components#cmdk 直接定位 */}
        <CommandPaletteGallerySection />

        {/* F-10 登录页区块：id="login"，可用 /components#login 直接定位 */}
        <LoginGallerySection />

        {/* F-11 列表页模板：id="list-templates"，可用 /components#list-templates 直接定位 */}
        <ListGallerySection />

        {/* F-30a 工作区与路由：id="routing"，可用 /components#routing 直接定位 */}
        <RoutingGallerySection />
      </main>
    </div>
  )
}

export default ComponentsGallery
