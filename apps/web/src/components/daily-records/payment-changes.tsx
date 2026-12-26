import { AttachmentPhotos, isPhotoName } from "@/components/business/attachment-photos"
import { ActionMenu } from "@/components/business/action-menu"
import { StatusTag } from "@/components/business/status-tag"
import { DateInput } from "@/components/ui/input"
import { Field, Section, Select as FormSelect, TextArea, formatDate } from "@lanyun/ui"
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react"
import { clampListPage, ListPage } from "@/components/list"
import { useProjectTaskRefresh } from "@/components/project-home/project-tasks"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"

import { ArchivePreview, AttachmentActions } from "@/components/archive/archive-preview"
import { archiveDisplayName, defaultArchiveApi } from "@/components/archive/archive-api"
import { saveBlob } from "@/components/archive/archive-page"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiRequest } from "@/lib/api/client"

import { findRecordSubType, recordUploadFields } from "./catalog"
import { displayCell, displayFieldValue } from "./record-content-view"
import { RichText, type Formatting } from "./rich-field"
import { createDailyRecordsApi, previewRecordAttachment } from "./daily-records-api"
import type { DailyRecordItem } from "./types"

export const sourceLabels: Record<string,string> = {
  title: "索引名称", remark: "备注", reason: "事由", recipient: "收件人", cc: "抄送",
  content: "内容", processingTime: "处理日期", weather: "天气", windPower: "风力（级）",
  maximumTemperature: "最高气温（℃）", minimumTemperature: "最低气温（℃）",
  name: "姓名", position: "岗位", certName: "证书名称", certNo: "证书编号",
  validUntil: "有效期至", leaveTime: "离场日期",
}
const states = { pending: "待审批", approved: "已通过", rejected: "已驳回" }
interface Payment {
  group?: string
  subtype?: string
  title?: string
  kind?: string
  recordDate: string
  content: Record<string, unknown>
  formatting?: Formatting | null
  contractName?: string
  attachments: { id: string; name: string; field?: string | null }[]
}
interface Change {
  id: string
  kind: "correct" | "void"
  status: keyof typeof states
  reason: string
  applicant: string
  requestedAt: string
  reviewer: string | null
  decidedAt: string | null
  decisionNote: string | null
  previous: Payment
  proposed: Payment | null
  versions: { range: string; fileId: string; total: number; previousIds: string[] }[]
}

export function requestChange(projectId: string, row: DailyRecordItem, reason: string, proposed: object | null) {
  return apiRequest<{ id: string }>(`/projects/${projectId}/payment-changes`, {
    method: "POST", body: { recordId: row.id, updatedAt: row.updatedAt, reason, proposed },
  })
}

export function ChangeReason({ label, value, onChange, disabled, voiding = false }: {
  label: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
  voiding?: boolean
}) {
  return (
    <div className="cspms-form-section change-reason">
      <label className="block ly-body font-medium">
        {label}
        <TextArea required disabled={disabled} maxLength={500} value={value}
          placeholder={voiding ? "请说明该记录需要作废的原因" : "请说明更正了哪些内容及原因"}
          onChange={event => onChange(event.target.value)} />
      </label>
      <span className="ly-footnote text-muted-foreground">{value.length} / 500</span>
    </div>
  )
}

export function VoidPayment({ projectId, row, close }: {
  projectId: string; row: DailyRecordItem; close: (submitted: boolean) => void
}) {
  const refreshTasks = useProjectTaskRefresh()
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: reason.length > 0, busy, onClose: () => close(false),
  })
  async function submit() {
    if (busy || !reason.trim()) return
    setBusy(true)
    const result = await requestChange(projectId, row, reason, null)
    setBusy(false)
    if (result.ok) {
      refreshTasks?.()
      close(true)
    } else setError(result.error.message)
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) requestClose() }}>
      <DialogContent kind="form" className="change-dialog">
        <DialogHeader>
          <DialogTitle>申请作废记录</DialogTitle>
          <DialogDescription>记录日期　{row.recordDate}</DialogDescription>
        </DialogHeader>
        <div className="cspms-form-section ly-body">
          <p className="mb-1 ly-footnote text-muted-foreground">待作废记录</p>
          <p className="whitespace-pre-wrap">{row.summary || "—"}</p>
        </div>
        <p className="ly-body">总监审批通过后，记录将标记为已作废，保留原件和审批历史。有关联台账时同步更新。</p>
        <ChangeReason label="作废原因（必填）" value={reason} onChange={setReason} disabled={busy} voiding />
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={requestClose}>取消</Button>
          <Button variant="destructive" disabled={busy || !reason.trim()} onClick={() => void submit()}>提交作废申请</Button>
        </DialogFooter>
      </DialogContent>
      {discardDialog}
    </Dialog>
  )
}

function changeStatus(status: Change["status"]) {
  const tone = status === "pending" ? "amber" : status === "approved" ? "emerald" : "rose"
  return <StatusTag status={states[status]} tone={tone} />
}

const CHANGE_PAGE_SIZE = 10

export function PaymentChanges({ projectId, review = false, permissions }: {
  projectId: string
  review?: boolean
  permissions: ReadonlySet<string>
}) {
  const path = `/projects/${projectId}/payment-changes`
  const refreshTasks = useProjectTaskRefresh()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Change[]>([])
  const [page, setPage] = useState(1)
  const currentPage = clampListPage(page, items.length, CHANGE_PAGE_SIZE)
  const [selected, setSelected] = useState("")
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [confirmVoid, setConfirmVoid] = useState(false)
  const note = notes[selected] ?? ""
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(review)
  const item = items.find(entry => entry.id === selected)
  const before = item?.previous
  const after = item?.proposed
  const definition = before && !before.kind
    ? findRecordSubType(before.group ?? "payment_claim", before.subtype ?? "construction_payment")
    : undefined
  const pending = review && item?.status === "pending"
  const { requestClose, discardDialog } = useFormDismiss({
    open, busy, dirty: Object.values(notes).some(value => value.trim().length > 0),
    onClose: () => setOpen(false),
  })

  const load = useCallback(async (id?: string, signal?: AbortSignal) => {
    setBusy(true)
    setError("")
    setConfirmVoid(false)
    const result = await apiRequest<{ items: Change[] }>(path, { signal })
    if (signal?.aborted) return
    setBusy(false)
    if (result.ok) {
      setItems(result.data.items)
      setSelected(id ?? result.data.items[0]?.id ?? "")
    } else {
      setItems([])
      setError(result.error.message)
    }
  }, [path])

  useEffect(() => {
    if (!review) return
    const controller = new AbortController()
    void load(undefined, controller.signal)
    return () => controller.abort()
  }, [load, review])

  function openChange(change?: Change) {
    setNotes({})
    setMessage("")
    setError("")
    setConfirmVoid(false)
    if (change) {
      setSelected(change.id)
    } else {
      setItems([])
      void load()
    }
    setOpen(true)
  }

  async function decide(approve: boolean) {
    if (!pending || busy || (!approve && !note.trim())) return
    setBusy(true)
    setError("")
    setMessage("")
    const result = await apiRequest<{ generated: number }>(path + "/decision", {
      method: "POST", body: { id: selected, approve, note }, timeoutMs: 120000,
    })
    if (!result.ok) {
      setBusy(false)
      setError(result.error.message)
      return
    }
    refreshTasks?.()
    setNotes(previous => ({ ...previous, [selected]: "" }))
    await load(selected)
    if (!approve) setMessage("已驳回，原记录保持不变。")
    else if (result.data.generated) setMessage(`已通过，生成 ${result.data.generated} 份新版台账。`)
    else setMessage(after ? "更正已生效。" : "记录已作废。")
  }

  async function download(id: string, fileName?: string) {
    const result = fileName
      ? await createDailyRecordsApi().downloadRecordAttachment?.(projectId, id)
      : await defaultArchiveApi.download(projectId, id)
    if (result?.ok) saveBlob(result.blob, fileName ?? "台账.xlsx")
    else setError(result?.error.message ?? "下载失败")
  }
  function attachments(payment: Payment) {
    if (!payment.attachments.length) return "—"
    const files = payment.attachments.map(file => ({ ...file, name: archiveDisplayName(file.name) }))
    if (!permissions.has("project.record.view")) {
      return files.map(file => <span key={file.id}>{file.name}</span>)
    }
    const fields = recordUploadFields(findRecordSubType(payment.group ?? "", payment.subtype ?? ""))
    const photos = files.filter(file => isPhotoName(file.name))
    return (
      <>
        <AttachmentPhotos projectId={projectId} photos={photos.map(file => ({
          id: file.id,
          label: fields.find(field => field.code === file.field)?.label.replace(/^上传/u, ""),
          download: () => void download(file.id, file.name),
        }))} />
        {files.filter(file => !isPhotoName(file.name)).map(file => (
          <div key={file.id} className="flex min-w-0 items-center gap-1">
            <span className="min-w-0 flex-1 break-all">{file.name}</span>
            <AttachmentActions id={file.id} fileName={file.name} load={id => previewRecordAttachment(projectId, id)}>
              <Button size="xs" variant="outline" type="button" aria-label={`下载 ${file.name}`}
                onClick={() => void download(file.id, file.name)}>下载</Button>
            </AttachmentActions>
          </div>
        ))}
      </>
    )
  }

  function comparison(previous: Payment, proposed: Payment | null) {
    const changes: ReactNode[] = []
    const original: ReactNode[] = []
    function row(label: string, left: ReactNode, right?: ReactNode, changed = left !== right) {
      const modified = proposed && changed
      const rows = modified ? changes : original
      rows.push(
        <div className="review-line" key={label}>
          <dt>{label}</dt>
          <dd>{modified && <span className="review-side ly-footnote">更正前</span>}{left}</dd>
          {modified && <dd className="review-new"><span className="review-side ly-footnote">更正后</span>{right}</dd>}
        </div>,
      )
    }
    row("填写日期", previous.recordDate, proposed?.recordDate)
    if (!definition) {
      const keys = new Set([...Object.keys(previous.content), ...Object.keys(proposed?.content ?? {})])
      for (const key of keys) {
        row(sourceLabels[key] ?? key, String(previous.content[key] ?? "") || "—", String(proposed?.content[key] ?? "") || "—")
      }
    } else {
      for (const field of definition.fields) {
        const left = previous.content[field.id]
        const right = proposed?.content[field.id]
        if (field.type === "checklist") {
          field.items.forEach((entry, index) => {
            row(`${index + 1}. ${entry.title}`, Array.isArray(left) ? left[index] || "—" : "—",
              Array.isArray(right) ? right[index] || "—" : "—")
          })
        } else if (field.type === "table") {
          const oldRows = Array.isArray(left) ? left : []
          const newRows = Array.isArray(right) ? right : []
          const count = Math.max(oldRows.length, newRows.length)
          if (!count) row(field.label, "—", "—")
          for (let i = 0; i < count; i++) {
            for (const col of field.columns) {
              row(`${field.label} · 第 ${i + 1} 行 · ${col.label}`,
                displayCell(col, oldRows[i]?.[col.id]), displayCell(col, newRows[i]?.[col.id]))
            }
          }
        } else if (field.id === "contractFileId") {
          row(field.label, previous.contractName ?? "未关联", proposed?.contractName ?? "未关联", left !== right)
        } else if (field.type === "hazard") {
          row(field.label, String(previous.content.hazardLabel ?? "—"), String(proposed?.content.hazardLabel ?? "—"), left !== right)
        } else {
          const oldRanges = previous.formatting?.[field.id]
          const newRanges = proposed?.formatting?.[field.id]
          row(field.label,
            <RichText value={displayFieldValue(field, left)} ranges={oldRanges} />,
            <RichText value={displayFieldValue(field, right)} ranges={newRanges} />,
            left !== right || JSON.stringify(oldRanges ?? []) !== JSON.stringify(newRanges ?? []))
        }
      }
    }
    row("附件", attachments(previous), proposed && attachments(proposed),
      JSON.stringify(previous.attachments) !== JSON.stringify(proposed?.attachments))
    if (!proposed) return <dl className="review-grid" aria-label="待作废记录">{original}</dl>
    return (
      <>
        <h3 className="font-semibold">更正内容（{changes.length} 项）</h3>
        <div className="review-grid" aria-label="记录变更对比">
          <div className="review-head"><span>项目</span><span>更正前</span><span>更正后</span></div>
          <dl>{changes}</dl>
        </div>
        <details key={selected} className="review-unmodified">
          <summary>查看未变更内容（{original.length} 项）</summary>
          <dl className="review-grid">{original}</dl>
        </details>
      </>
    )
  }

  return (
    <>
      {review ? (
        <ListPage
          primaryColumn="name"
          loadState={busy && !items.length ? "loading" : error && !items.length ? "error" : "ready"}
          errorTitle="更正与作废申请加载失败"
          errorDescription={error}
          onRetry={() => void load()}
          emptyTitle="暂无更正或作废申请"
          emptyDescription="提交更正或作废申请后，可在这里核对并审批。"
          rows={items.slice((currentPage - 1) * CHANGE_PAGE_SIZE, currentPage * CHANGE_PAGE_SIZE)}
          pagination={{ page: currentPage, pageSize: CHANGE_PAGE_SIZE, total: items.length, onPageChange: setPage }}
          onRowOpen={openChange}
          columns={[
            {
              id: "name", header: "申请内容",
              render: row => (
                <span className="whitespace-normal wrap-anywhere">
                  {row.kind === "void" ? "作废" : "更正"} · {row.previous.title ?? "施工款项支付情况"}
                </span>
              ),
            },
            { id: "status", header: "审批状态", render: row => changeStatus(row.status) },
            { id: "summary", header: "申请原因", render: row => <span className="line-clamp-2 whitespace-normal wrap-anywhere" title={row.reason}>{row.reason}</span> },
            { id: "recordDate", header: "记录日期", className: "ly-num ly-r text-right", render: row => row.previous.recordDate },
            { id: "applicant", header: "申请人", render: row => row.applicant },
            { id: "submittedAt", header: "申请时间", className: "ly-num ly-r text-right", render: row => formatDate(row.requestedAt, "datetime") },
            {
              id: "actions", header: "操作", className: "w-20",
              render: row => (
                <Button size="xs" variant="outline" onClick={() => openChange(row)}>
                  {row.status === "pending" ? "审批" : "查看"}
                </Button>
              ),
            },
          ]}
        />
      ) : (
        <Button type="button" variant="outline" onClick={() => openChange()}>更正与作废记录</Button>
      )}
      <Dialog open={open} onOpenChange={next => { if (!next) requestClose() }}>
        <DialogContent kind="detail" className="ledger-review" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{review ? "更正与作废审批" : "更正与作废记录"}</DialogTitle>
            <DialogDescription>待审批 {items.filter(entry => entry.status === "pending").length} 项 · 共 {items.length} 项</DialogDescription>
          </DialogHeader>
          {message && <p role="status" className="ly-body">{message}</p>}
          {error && !pending && <p role="alert" className="ly-body text-destructive">{error}</p>}
          {items.length ? (
            <FormSelect
              inline
              variant="field"
              label="选择申请"
              value={selected}
              disabled={busy}
              onChange={(id) => {
                setSelected(id)
                setConfirmVoid(false)
                setError("")
                setMessage("")
              }}
              options={items.map(change => ({
                value: change.id,
                label: [
                  states[change.status], change.kind === "void" ? "作废" : "更正",
                  change.previous.recordDate, change.previous.title ?? "施工款项支付情况",
                  change.applicant, formatDate(change.requestedAt, "datetime"),
                ].join(" · "),
              }))}
            />
          ) : !error && <p>{busy ? "正在读取申请…" : "暂无申请"}</p>}
          {item && before && (
            <>
              <Section
                title={`${after ? "申请更正" : "申请作废"} · ${before.title ?? "施工款项支付情况"}`}
                actions={changeStatus(item.status)}
              >
                <p className="mb-3 ly-footnote text-muted-foreground">
                  申请人 {item.applicant} · {formatDate(item.requestedAt, "datetime")}
                </p>
                <div className={after ? "review-reason" : "review-reason review-void"}>
                  <h4 className="font-semibold">{after ? "更正原因" : "作废原因"}</h4>
                  <p className="whitespace-pre-wrap">{item.reason}</p>
                  {!after && pending && <p className="ly-footnote text-muted-foreground">通过后此记录将移出有效台账，相关期间将重新计算。历史版本保留。</p>}
                </div>
              </Section>
              {comparison(before, item.proposed)}
              {item.decidedAt && (
                <Section title="审批结果" meta={states[item.status]}>
                  <p className="ly-footnote text-muted-foreground">{item.reviewer} · {formatDate(item.decidedAt, "datetime")}</p>
                  {item.decisionNote && <p className="mt-1 whitespace-pre-wrap ly-body">{item.decisionNote}</p>}
                </Section>
              )}
              {permissions.has("project.archive.view") && item.versions.map(version => (
                <div key={version.fileId} className="flex flex-wrap items-center gap-2 ly-body">
                  <span>{version.range} · {version.total} 条</span>
                  <ActionMenu keepMounted>
                    <ArchivePreview projectId={projectId} buttonLabel="预览本次版本"
                      file={{ id: version.fileId, fileName: "本次版本", extension: "xlsx" }} />
                    <Button size="sm" variant="outline" onClick={() => void download(version.fileId)}>下载本次版本</Button>
                    {version.previousIds.map((id, i) => (
                      <Fragment key={id}>
                        <ArchivePreview projectId={projectId} buttonLabel={`预览历史版本 ${i + 1}`}
                          file={{ id, fileName: "历史版本 " + (i + 1), extension: "xlsx" }} />
                        <Button size="sm" variant="outline" onClick={() => void download(id)}>下载历史版本 {i + 1}</Button>
                      </Fragment>
                    ))}
                  </ActionMenu>
                </div>
              ))}
            </>
          )}
          {pending && (
            <DialogFooter className="review-footer">
              {error && <p role="alert" className="basis-full text-destructive">{error}</p>}
              {confirmVoid ? (
                <>
                  <p className="mr-auto font-medium">确认作废 {before?.recordDate} 的「{before?.title ?? "施工款项支付情况"}」？</p>
                  <Button variant="outline" disabled={busy} onClick={() => setConfirmVoid(false)}>返回核对</Button>
                  <Button variant="destructive" disabled={busy} onClick={() => void decide(true)}>
                    {busy ? "处理中…" : "确认作废"}
                  </Button>
                </>
              ) : (
                <>
                  <label>审批意见（驳回必填）
                    <TextArea disabled={busy} value={note} maxLength={500} placeholder="通过可不填，驳回请说明原因"
                      onChange={event => setNotes({ ...notes, [selected]: event.target.value })} />
                  </label>
                  <Button variant="outline" disabled={busy || !note.trim()} onClick={() => void decide(false)}>驳回申请</Button>
                  {after ? (
                    <Button disabled={busy} onClick={() => void decide(true)}>{busy ? "处理中…" : "确认更正并重算"}</Button>
                  ) : (
                    <Button variant="destructive" disabled={busy} onClick={() => setConfirmVoid(true)}>通过作废申请</Button>
                  )}
                </>
              )}
            </DialogFooter>
          )}
        </DialogContent>
        {discardDialog}
      </Dialog>
    </>
  )
}

export interface SourceRow {
  id: string
  kind: string
  title: string
  updatedAt: string
  recordDate: string
  content: Record<string,string>
}

export function LedgerSourceChanges({ projectId, code, row, voiding, close }: {
  projectId: string
  code: string
  row: SourceRow
  voiding: boolean
  close: () => void
}) {
  const path = `/projects/${projectId}/payment-changes/sources`
  const refreshTasks = useProjectTaskRefresh()
  const [busy, setBusy] = useState(false)
  const [content, setContent] = useState(row.content)
  const [reason, setReason] = useState("")
  const [error, setError] = useState("")
  const [sent, setSent] = useState(false)
  const changed = Object.keys(content).some(key => content[key] !== row.content[key])
  const { requestClose, discardDialog } = useFormDismiss({
    open: true, dirty: !sent && (changed || reason.length > 0), busy, onClose: close,
  })

  async function submit() {
    if (busy || !reason.trim()) return
    setBusy(true)
    setError("")
    const result = await apiRequest(path, {method:"POST", body:{
      code, id:row.id, updatedAt:row.updatedAt, reason, content:voiding ? null : content,
    }})
    if (result.ok) {
      refreshTasks?.()
      setSent(true)
    } else setError(result.error.message)
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={next => { if (!next) requestClose() }}>
      <DialogContent kind={voiding ? "form" : "large-form"} className="change-dialog">
        <DialogHeader>
          <DialogTitle>{voiding ? "申请作废" : "申请更正"} · {row.title}</DialogTitle>
          <DialogDescription>记录日期　{row.recordDate}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {sent ? <p role="status">已提交总监审批，可在「更正与作废记录」跟踪进度。</p> : (
          <>
            {voiding ? (
              <dl className="cspms-form-section change-original">
                {Object.entries(row.content).map(([key, original]) => (
                  <div key={key}>
                    <dt className="text-muted-foreground">{sourceLabels[key]}</dt>
                    <dd className="whitespace-pre-wrap">{original || "—"}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <div className="cspms-form-section change-fields">
                {Object.keys(row.content).map(key => {
                  const multiline = ["reason", "content", "remark"].includes(key)
                  const update = (value: string) => setContent(previous => ({ ...previous, [key]: value }))
                  const value = content[key] ?? ""
                  return (
                    <label key={key} className={multiline || key === "title" ? "col-span-full" : undefined}>
                      {sourceLabels[key]}
                      {["processingTime", "validUntil", "leaveTime"].includes(key) ? (
                        <DateInput disabled={busy} value={value} onValueChange={update} />
                      ) : multiline ? (
                        <TextArea disabled={busy} value={value} maxLength={key === "remark" ? 500 : 2000}
                          onChange={event => update(event.target.value)} />
                      ) : (
                        <Field disabled={busy} value={value} onChange={event => update(event.target.value)} />
                      )}
                    </label>
                  )
                })}
              </div>
            )}
            <p className="ly-body">
              {row.kind === "file"
                ? (voiding ? "总监通过后只移出台账，保留文件原件及合同关联。" : "仅更正索引名称和备注，保留文件原件及合同关联。")
                : (voiding ? "总监通过后，此记录将移出有效台账，保留历史版本。" : "总监审批通过后更新相关台账，保留历史版本。")}
            </p>
            <ChangeReason label="申请原因（必填）" value={reason} onChange={setReason} disabled={busy} voiding={voiding} />
          </>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={requestClose}>{sent ? "完成" : "取消"}</Button>
          {!sent && <Button variant={voiding ? "destructive" : "default"}
            disabled={busy || !reason.trim() || (!voiding && !changed)}
            onClick={() => void submit()}>{voiding ? "提交作废申请" : "提交更正申请"}</Button>}
        </DialogFooter>
      </DialogContent>
      {discardDialog}
    </Dialog>
  )
}
