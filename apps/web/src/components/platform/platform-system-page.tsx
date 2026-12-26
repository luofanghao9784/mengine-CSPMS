import { useEffect, useState } from "react"
import { RefreshCw } from "lucide-react"
import {
  Button, Cell, CellGroup, Empty, IconButton, KeyValue, List, ListHead, ListRow, Page, SearchField,
  Section, Segmented, Select, Stack, Tag, formatDate, formatNumber,
} from "@lanyun/ui"

import { platformRoles } from "@/app/platform-roles"
import { Pagination } from "@/components/business/pagination"
import { DashboardLoading } from "@/components/business/skeletons"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { clampListPage } from "@/components/list"
import { apiRequest } from "@/lib/api/client"
import { PlatformHealth, type Health } from "./platform-health"
import { OperatorDialog, type Operator } from "./platform-operator-dialog"
import { PlatformStatsError } from "./platform-stats-shared"

const tabs = [
  { value: "health", label: "运行情况" }, { value: "storage", label: "资源用量" },
  { value: "audit", label: "操作日志" }, { value: "operators", label: "平台权限" },
]
const results = { success: "成功", denied: "无权限", failed: "失败" }

interface Log {
  id: number
  actor: string
  action: string
  target: string
  at: string
  detail: string | null
  result: keyof typeof results
}

interface Storage {
  bytes: number
  recent: number
  files: number
  free: number | null
  capacity: number | null
  items: { id: string | null; name: string; bytes: number; files: number; recent: number; prior: number; growth: boolean }[]
}

function size(bytes: number) {
  if (bytes === 0) return "0 B"
  const index = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** index
  return `${formatNumber(value, { decimals: Number.isInteger(value) ? 0 : 2 })} ${["B", "KB", "MB", "GB", "TB"][index]}`
}

function Resources({ data, compact }: { data: Storage; compact: boolean }) {
  const [expanded, setExpanded] = useState<string>()
  return (
    <Stack gap="lg">
      <Section title="已登记文件">
        <KeyValue columns={compact ? 2 : 4} items={[
          { label: "文件用量", value: size(data.bytes) },
          { label: "文件数量", value: formatNumber(data.files) },
          { label: "近 7 天新增", value: size(data.recent) },
          { label: "存储盘可用 / 总容量", value: data.free == null || !data.capacity ? "未获取" : `${size(data.free)} / ${size(data.capacity)}` },
        ]} />
      </Section>
      <Section flush>
        {!data.items.length ? <Empty title="未找到公司" /> : compact ? (
          <CellGroup>
            {data.items.map((row) => {
              const id = row.id ?? "platform"
              return (
                <Cell key={id} title={row.name} value={size(row.bytes)}
                  status={row.growth && <Tag tone="amber">增长较快</Tag>}
                  open={expanded === id} onClick={() => setExpanded(expanded === id ? undefined : id)}
                  detail={`${formatNumber(row.files)} 份 · 近 7 天新增 ${size(row.recent)}`} />
              )
            })}
          </CellGroup>
        ) : (
          <List label="文件用量" columns="minmax(0,2fr) 1fr 1fr 1fr 1fr">
            <ListHead columns={[
              { key: "name", label: "文件归属" }, { key: "bytes", label: "文件用量", align: "end" },
              { key: "files", label: "文件数量", align: "end" }, { key: "recent", label: "近 7 天新增", align: "end" },
              { key: "prior", label: "前 7 天新增", align: "end" },
            ]} />
            {data.items.map((row) => (
              <ListRow key={row.id ?? "platform"}>
                <Stack direction="row" gap="sm">
                  <span className="truncate" title={row.name}>{row.name}</span>
                  {row.growth && <Tag tone="amber">增长较快</Tag>}
                </Stack>
                <span className="ly-num ly-r">{size(row.bytes)}</span>
                <span className="ly-num ly-r">{formatNumber(row.files)}</span>
                <span className="ly-num ly-r">{size(row.recent)}</span>
                <span className="ly-num ly-r">{size(row.prior)}</span>
              </ListRow>
            ))}
          </List>
        )}
      </Section>
    </Stack>
  )
}

function Logs({ items, compact }: { items: Log[]; compact: boolean }) {
  const [expanded, setExpanded] = useState<number>()
  const tag = (row: Log) => <Tag tone={row.result === "success" ? "green" : row.result === "failed" ? "red" : "amber"}>{results[row.result]}</Tag>
  if (!items.length) return <Empty title="暂无操作记录" />
  if (compact) return (
    <CellGroup>
      {items.map((row) => (
        <Cell key={row.id} title={row.action} value={tag(row)} open={expanded === row.id}
          onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}
          detail={<div className="wrap-anywhere">
            <div>{row.actor} · {formatDate(row.at, "datetime")}</div>
            {row.target}
            {row.detail && <div>{row.detail}</div>}
          </div>} />
      ))}
    </CellGroup>
  )
  return (
    <List label="操作日志" columns="1.2fr 1fr 1.15fr minmax(0,2fr) .65fr">
      <ListHead columns={[
        { key: "at", label: "操作时间" }, { key: "actor", label: "操作人" },
        { key: "action", label: "操作" }, { key: "target", label: "对象与变更" }, { key: "result", label: "结果", align: "end" },
      ]} />
      {items.map((row) => (
        <ListRow key={row.id}>
          <span className="ly-num">{formatDate(row.at, "datetime")}</span>
          <span className="truncate" title={row.actor}>{row.actor}</span>
          <span>{row.action}</span>
          {row.detail ? (
            <details className="min-w-0 wrap-anywhere">
              <summary className="cursor-pointer truncate" title={row.target}>{row.target || "查看变更"}</summary>
              <div className="mt-1 whitespace-normal">{row.detail}</div>
            </details>
          ) : <span className="truncate" title={row.target}>{row.target || "—"}</span>}
          <span className="ly-r">{tag(row)}</span>
        </ListRow>
      ))}
    </List>
  )
}

function Operators({ items, compact, onEdit }: { items: Operator[]; compact: boolean; onEdit: (row: Operator) => void }) {
  const [expanded, setExpanded] = useState<string>()
  function status(row: Operator) {
    if (!row.active) return <Tag>已停用</Tag>
    if (row.pending) return <Tag tone="amber">待改密</Tag>
    return <Tag tone="green">启用</Tag>
  }
  function manage(row: Operator) {
    return row.self ? <span>本人</span>
      : <Button variant="plain" size="sm" onClick={() => onEdit(row)}>管理</Button>
  }
  if (compact) return (
    <CellGroup>
      {items.map((row) => (
        <Cell key={row.id} title={row.name} status={status(row)} actions={manage(row)}
          open={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? undefined : row.id)}
          detail={`${platformRoles[row.role]} · ${row.phoneMasked}`} />
      ))}
    </CellGroup>
  )
  return (
    <List label="平台权限" columns="1.3fr 1.2fr 1fr .7fr 1.2fr .6fr">
      <ListHead columns={[
        { key: "name", label: "姓名" }, { key: "account", label: "登录账号" }, { key: "role", label: "岗位" },
        { key: "status", label: "状态" }, { key: "last", label: "最近登录" }, { key: "action", label: "操作", align: "end" },
      ]} />
      {items.map((row) => (
        <ListRow key={row.id}>
          <span className="truncate" title={row.name}>{row.name}</span>
          <span>{row.phoneMasked}</span>
          <span>{platformRoles[row.role]}</span>
          <span>{status(row)}</span>
          <span className="ly-num">{formatDate(row.lastLogin, "datetime")}</span>
          <div className="ly-r">{manage(row)}</div>
        </ListRow>
      ))}
    </List>
  )
}

export function PlatformSystemPage({ admin }: { admin: boolean }) {
  const [tab, setTab] = useState("health")
  const [page, setPage] = useState(1)
  const [version, setVersion] = useState(0)
  const [state, setState] = useState("open")
  const [result, setResult] = useState("")
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [account, setAccount] = useState<Operator | null>()
  const [data, setData] = useState<{ total: number } & (Health | Storage | { items: Operator[] } | { items: Log[] })>()
  const [error, setError] = useState("")
  const compact = useCompactDetail(true, 1000)
  const phone = useCompactDetail(true, 480)
  const refresh = () => setVersion((current) => current + 1)
  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(search.trim()); setPage(1) }, 300)
    return () => window.clearTimeout(timer)
  }, [search])
  useEffect(() => {
    if (tab !== "health") return
    const update = () => {
      if (document.visibilityState === "visible" && !document.querySelector('[role="dialog"]')) refresh()
    }
    const timer = window.setInterval(update, 60_000)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", update)
    }
  }, [tab])
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ page: String(page) })
    if (tab === "health") params.set("state", state)
    if (tab === "audit" && result) params.set("result", result)
    if (query) params.set("q", query)
    setError("")
    void apiRequest<NonNullable<typeof data>>(`/platform/system/${tab}?${params}`, { signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return
      if (!response.ok) {
        setError(response.error.message)
        setData(undefined)
        return
      }
      const current = clampListPage(page, response.data.total, 10)
      if (page !== current) return setPage(current)
      setData(response.data)
    })
    return () => controller.abort()
  }, [tab, page, state, result, query, version])
  const searchLabel = tab === "storage" ? "公司名称" : "操作人、操作或对象"
  return (
    <Page className="platform-page" bg="paper" width="full" layout="flow">
      <Stack gap="lg">
        <Stack direction="row" justify="between" wrap gap="sm">
          <Segmented label="系统管理" role="tabs" size={phone ? "sm" : "md"} value={tab}
            items={(admin ? tabs : tabs.slice(0, 2)).map((item) => phone ? { ...item, label: item.value === "health" ? "运行" : item.label.slice(-2) } : item)}
            onChange={(next) => {
              if (next === tab) return
              setData(undefined)
              setTab(next)
              setPage(1)
              setState("open")
              setResult("")
              setSearch("")
              setQuery("")
            }} />
          <Stack direction="row" gap="sm">
            {tab === "operators" && <Button size="sm" variant="primary" onClick={() => setAccount(null)}>新增账号</Button>}
            <IconButton label="刷新" onClick={refresh}><RefreshCw size={16} /></IconButton>
          </Stack>
        </Stack>
        {(tab === "storage" || tab === "audit") && <Stack direction="row" gap="sm" wrap>
          <SearchField className="w-56 max-w-full" aria-label={searchLabel} placeholder={searchLabel} value={search}
            maxLength={100} onChange={(event) => setSearch(event.target.value)} />
          {tab === "audit" && <Select label="操作结果" value={result}
            options={[{ value: "", label: "全部结果" }, ...Object.entries(results).map(([value, label]) => ({ value, label }))]}
            onChange={(next) => { setPage(1); setResult(next) }} />}
        </Stack>}
        {error ? <PlatformStatsError message={error} onRetry={refresh} /> : !data ? (
          <DashboardLoading title={tabs.find((item) => item.value === tab)?.label} />
        ) : <>
          {tab === "health" && <PlatformHealth data={data as Health} compact={compact} state={state}
            onState={(next) => { setState(next); setPage(1) }} reload={refresh} />}
          {tab === "storage" && <Resources data={data as Storage} compact={compact} />}
          {tab === "audit" && <Section flush><Logs items={data.items as Log[]} compact={compact} /></Section>}
          {tab === "operators" && <Section flush><Operators items={data.items as Operator[]} compact={compact} onEdit={setAccount} /></Section>}
          {data.total > 10 && <Pagination page={page} pageSize={10} total={data.total} onPageChange={setPage} />}
        </>}
      </Stack>
      {account !== undefined && <OperatorDialog account={account} onClose={(reload) => {
        setAccount(undefined)
        if (reload) {
          if (!account) setPage(1)
          refresh()
        }
      }} />}
    </Page>
  )
}
