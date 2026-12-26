import { ActionMenu } from "@/components/business/action-menu"
import { useEffect, useState } from "react"
import { createDailyRecordsApi } from "../daily-records/daily-records-api"
import { DailyRecordsPage } from "../daily-records/daily-records-page"
import { LedgerSourceChanges, VoidPayment, sourceLabels, type SourceRow } from "../daily-records/payment-changes"
import type { DailyRecordItem } from "../daily-records/types"
import { ListPage } from "../list"
import { Button } from "../ui/button"
import type { LedgerCard } from "./types"
import { apiRequest } from "@/lib/api/client"

export interface ChangeTarget {
  id: string
  voiding: boolean
}

export function ChangeButtons({ id, apply, children }: {
  id: string
  apply: (target: ChangeTarget) => void
  children?: React.ReactNode
}) {
  return (
    <ActionMenu>
      {children}
      <Button size="xs" variant="outline" className="text-primary" onClick={() => apply({ id, voiding: false })}>申请更正</Button>
      <Button size="xs" variant="outline" className="text-destructive" onClick={() => apply({ id, voiding: true })}>申请作废</Button>
    </ActionMenu>
  )
}

function loadSources(projectId: string, code: string, signal: AbortSignal, id?: string) {
  const query = new URLSearchParams({ code })
  if (id) query.set("id", id)
  return apiRequest<{ items: SourceRow[] }>(`/projects/${projectId}/payment-changes/sources?${query}`, { signal })
}

/** 文件索引和项目天气独立于已归档的 Excel 和施工环境记录。 */
export function SourceDetails({ projectId, card, from, to, apply }: {
  projectId: string
  card: LedgerCard
  from: string
  to: string
  apply: (target: ChangeTarget) => void
}) {
  const { code, latestUpdatedAt, fileCount } = card
  const [rows, setRows] = useState<SourceRow[]>([])
  const [page, setPage] = useState(1)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError("")
    void loadSources(projectId, code, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setRows(result.data.items)
      else setError(result.error.message)
      setLoading(false)
    })
    return () => controller.abort()
  }, [projectId, code, latestUpdatedAt, fileCount, reload])

  const filtered = rows.filter(row => (!from || row.recordDate >= from) && (!to || row.recordDate <= to))
  const fields = code === "weather" ? ["weather", "windPower", "maximumTemperature", "minimumTemperature"] : ["title", "remark"]
  const pageSize = 20
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)))
  return (
    <section className="space-y-3">
      <h3 className="ly-body font-medium">{code === "weather" ? "每日天气" : "文件索引"}（可申请变更）</h3>
      <ListPage<SourceRow>
        loadState={loading ? "loading" : error ? "error" : filtered.length ? "ready" : "empty"}
        errorDescription={error}
        onRetry={() => setReload(value => value + 1)}
        columns={[
          { id: "date", header: "日期", className: "ly-num ly-r text-right", render: row => row.recordDate },
          ...fields.map(field => ({
            id: field,
            header: sourceLabels[field] ?? field,
            render: (row: SourceRow) => (
              <span className="line-clamp-2" title={row.content[field]}>{row.content[field] || "—"}</span>
            ),
          })),
          { id: "actions", header: "操作", className: "sticky right-0 w-20 bg-card",
            render: row => <ChangeButtons id={row.id} apply={apply} /> },
        ]}
        rows={filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)}
        pagination={{ page: currentPage, pageSize, total: filtered.length, onPageChange: setPage }}
        emptyTitle="暂无可申请的记录"
        emptyDescription={code === "weather"
          ? "当前日期范围内没有可申请变更的天气记录。"
          : "当前账号没有可申请变更的文件索引。已归档的 Excel 可在下方预览或下载。"}
      />
    </section>
  )
}

export function LedgerChangeDialog({ projectId, code, daily, permissions, target, close }: {
  projectId: string
  code: string
  daily: boolean
  permissions: ReadonlySet<string>
  target: ChangeTarget
  close: (submitted: boolean) => void
}) {
  const [record, setRecord] = useState<DailyRecordItem>()
  const [source, setSource] = useState<SourceRow>()
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const dailyApi = createDailyRecordsApi()
      if (daily && dailyApi.get) {
        const result = await dailyApi.get(projectId, target.id)
        if (controller.signal.aborted) return
        if (!result.ok) setError(result.error.message)
        else if (result.data.id !== target.id || result.data.status !== "approved"
          || (!result.data.createdByMe && !permissions.has("project.approval.decide"))) {
          setError("原记录状态或权限已变化，请刷新台账")
        } else setRecord(result.data)
      } else {
        const result = await loadSources(projectId, code, controller.signal, target.id)
        if (controller.signal.aborted) return
        if (!result.ok) setError(result.error.message)
        else {
          const row = result.data.items.find(item => item.id === target.id)
          if (row) setSource(row)
          else setError("当前记录不可申请，请刷新台账")
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [projectId, code, target, daily, permissions])

  if (source) return <LedgerSourceChanges projectId={projectId} code={code} row={source}
    voiding={target.voiding} close={() => close(false)} />
  if (record) {
    if (target.voiding) return <VoidPayment projectId={projectId} row={record} close={close} />
    return <DailyRecordsPage projectId={projectId} permissions={permissions}
      ledgerCorrection={{ row: record, close }} />
  }
  return (
    <div className="flex items-center gap-2">
      {error ? <p role="alert" className="text-destructive">{error}</p> : <p role="status">正在读取原记录…</p>}
      <Button variant="outline" size="sm" onClick={() => close(false)}>{error ? "关闭" : "取消"}</Button>
    </div>
  )
}
