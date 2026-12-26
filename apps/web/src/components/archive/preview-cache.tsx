import { ActionMenu } from "@/components/business/action-menu"
import { useEffect, useState } from "react"
import { HardDrive, RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { List, ListHead, ListRow, SearchField, Select, Toolbar } from "@lanyun/ui"
import { apiRequest } from "@/lib/api/client"

const labels = {
  queued: "等待中",
  running: "处理中",
  ready: "已缓存",
  memory: "仅内存",
  missing: "未预热",
  failed: "失败",
}
const reasons = { unavailable: "转换服务不可用", invalid: "原件损坏或加密", missing: "找不到原件" }

interface Item {
  id: string
  name: string
  state: keyof typeof labels
  failure?: keyof typeof reasons
  bytes: number
}
interface Snapshot {
  enabled: boolean
  items: Item[]
}

function busy(item: Item) {
  return item.state === "queued" || item.state === "running"
}

function diskUsage(bytes: number) {
  if (!bytes) return "0 KB"
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1048576).toFixed(1) + " MB"
}

export function PreviewCache({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <HardDrive aria-hidden="true" />预览管理
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <CachePanel key={projectId} projectId={projectId} />}
      </Dialog>
    </>
  )
}

function CachePanel({ projectId }: { projectId: string }) {
  const path = "/projects/" + encodeURIComponent(projectId) + "/archive/preview-cache"
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [revision, setRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [filter, setFilter] = useState("")
  const [search, setSearch] = useState("")
  const [target, setTarget] = useState<Item | "all">()
  const items = snapshot?.items ?? []
  const ready = items.filter(item => item.state === "ready").length
  const running = items.filter(item => item.state === "running").length
  const waiting = items.filter(item => item.state === "queued").length
  const failed = items.filter(item => item.state === "failed").length
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0)
  const visible = items.filter(item => (!filter || item.state === filter) && item.name.includes(search.trim()))

  useEffect(() => {
    if (saving) return
    const controller = new AbortController()
    let timer: number | undefined
    async function load() {
      const result = await apiRequest<Snapshot>(path, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setSnapshot(result.data)
      if (result.data.items.some(busy)) timer = window.setTimeout(load, 1500)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, revision, saving])

  async function execute(action: "warm" | "retry" | "clear", fileId?: string) {
    setSaving(true)
    setTarget(undefined)
    setMessage("")
    setError("")
    const result = await apiRequest<{ count: number; skipped: number }>(path, {
      method: "POST", body: { action, fileId },
    })
    if (!result.ok) setError(result.error.message)
    else if (action === "clear") {
      setMessage(result.data.skipped ? `有 ${result.data.skipped} 份正在处理或未能清理，请刷新查看。` : "已清理预览缓存，归档原件不受影响。")
    } else {
      setMessage(`已加入 ${result.data.count} 份资料，关闭窗口后继续处理。`)
    }
    setSaving(false)
  }

  return (
    <DialogContent kind="large-form" className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>预览管理</DialogTitle>
        <DialogDescription>每天北京时间 02:00 自动清理过期缓存并预热，服务重启后续跑。批量操作覆盖本项目全部可见目录，搜索仅用于查找。</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto font-medium">已缓存 {ready} / {items.length} · {diskUsage(totalBytes)}</span>
        <ActionMenu>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => {
            setError("")
            setRevision(value => value + 1)
          }}><RefreshCw aria-hidden="true" />刷新</Button>
          <Button type="button" size="sm" variant="outline" disabled={saving || !snapshot?.enabled || !failed}
            onClick={() => void execute("retry")}>重试失败项</Button>
          <Button type="button" size="sm" disabled={saving || !snapshot?.enabled || !items.length || running + waiting > 0}
            onClick={() => void execute("warm")}>全部预热</Button>
        </ActionMenu>
      </div>
      <progress className="h-1.5 w-full accent-primary" aria-label="磁盘缓存进度" value={ready} max={items.length || 1} />
      <div className="flex flex-wrap gap-4 ly-body text-muted-foreground" aria-live="polite">
        <span>等待 {waiting}</span><span>处理中 {running}</span><span>失败 {failed}</span>
        {snapshot && !snapshot.enabled && <span>ONLYOFFICE 未启用</span>}
        {message && <span>{message}</span>}
      </div>
      {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
      <Toolbar className="page-toolbar">
        <SearchField aria-label="搜索预览文件" placeholder="搜索文件名" value={search} onChange={event => setSearch(event.target.value)} />
        <Select
          inline
          label="转换状态"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "", label: "全部状态" },
            ...Object.entries(labels).map(([value, label]) => ({ value, label })),
          ]}
        />
      </Toolbar>
      <div role="region" aria-label="预览管理列表" tabIndex={0} className="max-h-[42dvh] overflow-auto rounded-xl border">
        {!visible.length && <p className="p-6 text-center ly-body text-muted-foreground">
          {snapshot ? "没有匹配的资料" : error ? "暂时无法加载" : "正在读取缓存状态…"}
        </p>}
        {visible.length > 0 && (
          <List className="cspms-data" label="预览转换任务" columns="minmax(0, 1fr) 76px">
            <ListHead columns={[{ key: "file", label: "文件及转换状态" }, { key: "actions", label: "操作" }]} />
            {visible.map(item => (
              <ListRow key={item.id}>
                <div role="cell">
                  <p className="truncate" title={item.name}>{item.name}</p>
                  <p className={item.failure ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                    {labels[item.state]} {item.failure && reasons[item.failure]} {item.bytes > 0 && diskUsage(item.bytes)}
                  </p>
                </div>
                <div role="cell" className="flex flex-wrap gap-1">
                  <ActionMenu>
                    {!busy(item) && (item.state === "ready" || item.state === "memory") && (
                      <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setTarget(item)}>清理</Button>
                    )}
                    {!busy(item) && item.state !== "ready" && (
                      <Button type="button" size="sm" variant="outline" disabled={saving || !snapshot?.enabled}
                        onClick={() => void execute("warm", item.id)}>{item.failure ? "重试" : "预热"}</Button>
                    )}
                  </ActionMenu>
                </div>
              </ListRow>
            ))}
          </List>
        )}
      </div>
      <DialogFooter>
        {target ? (
          <>
            <span className="mr-auto ly-body break-all">确认清理{target === "all" ? "本项目全部可见资料" : "「" + target.name + "」"}的预览缓存？原件将保留。</span>
            <Button type="button" variant="outline" onClick={() => setTarget(undefined)}>取消</Button>
            <Button type="button" variant="destructive" onClick={() => void execute("clear", target === "all" ? undefined : target.id)}>确认清理</Button>
          </>
        ) : (
          <Button type="button" variant="destructive" disabled={saving || !!(running + waiting) || !items.some(item => item.bytes || item.state === "memory")}
            onClick={() => setTarget("all")}>清理本项目缓存</Button>
        )}
      </DialogFooter>
    </DialogContent>
  )
}
