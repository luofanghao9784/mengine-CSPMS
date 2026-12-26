import { Section } from "@lanyun/ui"
import { OptionSelect } from "@/components/ui/select"
import { useEffect, useState } from "react"
import { Button, buttonVariants } from "@/components/ui/button"
import { DateInput } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { apiRequest } from "@/lib/api/client"
import { formatEventDateTime } from "./event-time"
import type { ContractorNotice, ProjectEventDetail, RectificationReply } from "./types"

export function ReplyHistory({ replies }: { replies: readonly RectificationReply[] }) {
  return (
    <section aria-label="整改回复记录" className="space-y-3 ly-body">
      {replies.map((reply, index) => (
        <div key={reply.id} className="space-y-1 border-l-2 border-primary/40 pl-3">
          <p className="font-medium">第 {replies.length - index} 次回复　{reply.author}
            <span className="ml-2 ly-footnote text-muted-foreground">{formatEventDateTime(reply.at)}</span>
          </p>
          <p className="whitespace-pre-wrap break-words">{reply.content}</p>
          {reply.passed === null ? <p className="text-muted-foreground">待监理复查</p> : (
            <div className="rounded-md bg-muted/60 p-2">
              <p className={reply.passed ? "text-tone-emerald-fg" : "text-destructive"}>
                {reply.passed ? "复查通过" : "退回整改"}　{reply.reviewer}　{formatEventDateTime(reply.reviewedAt)}
              </p>
              <p className="whitespace-pre-wrap break-words">{reply.review}</p>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}

export function NoticeAssignment({ projectId, detail, busy, setBusy, reviewChanged, onAssigned }: {
  projectId: string
  detail: ProjectEventDetail
  busy: boolean
  setBusy: (value: boolean) => void
  reviewChanged: boolean
  onAssigned: () => void
}) {
  const [contractorId, setContractorId] = useState("")
  const [dueDate, setDueDate] = useState("")
  const [error, setError] = useState("")
  if (!detail.recipients) return null
  const assign = async () => {
    setError("")
    setBusy(true)
    try {
      const result = await apiRequest(`/projects/${projectId}/events/${detail.id}/assign`, {
        method: "POST", body: { contractorId, dueDate },
      })
      if (result.ok) onAssigned()
      else setError(result.error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section title="下发整改">
      {detail.recipients.length === 0 ? <p>尚无可接收整改的施工单位。请先为本项目施工单位开通可访问首页的账号。</p> : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-40 flex-1 gap-1">整改单位
              <OptionSelect
                className="w-full" aria-label="整改单位" value={contractorId}
                disabled={busy} onValueChange={setContractorId}
                options={[
                  { value: "", label: "请选择施工单位" },
                  ...detail.recipients.map((item) => ({ value: item.id, label: item.name })),
                ]}
              />
            </label>
            <label className="grid min-w-40 flex-1 gap-1">整改截止日
              <DateInput value={dueDate} disabled={busy} min={formatEventDateTime(new Date().toISOString()).slice(0, 10)}
                onValueChange={setDueDate} />
            </label>
            <Button onClick={assign} disabled={busy || reviewChanged || !contractorId || !dueDate}>下发整改</Button>
          </div>
          <p className="mt-2 ly-footnote text-muted-foreground">
            {reviewChanged ? "现场复查有未保存的内容，请先返回现场直接复查处理。"
              : detail.draftConclusion ? "下发后将清除现场复查草稿，待施工单位回复后重新复查。"
              : "施工单位在项目首页回复后，即可复查。"}
          </p>
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </>
      )}
    </Section>
  )
}

function ContractorTask({ notice, projectId, canReply, onSaved }: {
  canReply: boolean
  notice: ContractorNotice
  projectId: string
  onSaved: () => void
}) {
  const [content, setContent] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const pending = notice.replies.some((r) => r.passed === null)
  const submit = async () => {
    setBusy(true)
    setError("")
    try {
      const result = await apiRequest(`/projects/${projectId}/rectifications/${notice.id}/reply`, {
        method: "POST", body: { content: content.trim() },
      })
      if (result.ok) {
        setContent("")
        onSaved()
      } else setError(result.error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="border-t py-3 ly-body">
      <summary className="cursor-pointer">
        <span className="font-medium">{notice.reason}</span>
        <span className="ml-3">{notice.status === 1 ? "已完成" : pending ? "待监理复查" : notice.status === 2 ? "退回整改" : "待回复"}</span>
        <span className={notice.overdue ? "ml-3 text-destructive" : "ml-3 text-muted-foreground"}>
          {notice.overdue && "已逾期 · "}{formatEventDateTime(notice.dueAt).slice(0, 10)} 截止
        </span>
      </summary>
      <div className="mt-3 space-y-3 pl-4">
        <div className="flex flex-wrap gap-x-5 gap-y-1 ly-footnote text-muted-foreground">
          <span>下发人 {notice.assignedBy || "未记录"}</span>
          <span>下发时间 {formatEventDateTime(notice.assignedAt)}</span>
          {notice.status !== 1 && <span>{pending ? "等待监理复查" : "由本单位整改并回复"}</span>}
        </div>
        <p className="whitespace-pre-wrap">{notice.content}</p>
        <ReplyHistory replies={notice.replies} />
        {canReply && !pending && notice.status !== 1 && (
          <>
            <Textarea aria-label="整改回复" placeholder="填写已采取的措施和整改结果" maxLength={2000} value={content}
              disabled={busy} onChange={(event) => setContent(event.target.value)} />
            <Button disabled={busy || !content.trim()} onClick={submit}>提交整改回复</Button>
            {error && <p role="alert" className="text-destructive">{error}</p>}
          </>
        )}
      </div>
    </details>
  )
}

export function ContractorInbox({ projectId, notices, canReply, onSaved }: {
  canReply: boolean
  projectId: string
  notices: readonly ContractorNotice[]
  onSaved: () => void
}) {
  const open = notices.filter((item) => item.status !== 1)
  const filter = new URLSearchParams(window.location.search).get("replies")
  const filtered = filter === "waiting" || filter === "overdue"
  const visible = filtered ? open.filter((notice) =>
    !notice.replies.some((reply) => reply.passed === null) && (filter !== "overdue" || notice.overdue),
  ) : notices
  useEffect(() => {
    if (window.location.hash === "#replies") document.getElementById("replies")?.scrollIntoView?.({ block: "start" })
  }, [])
  return (
    <section id="replies" className="scroll-mt-4 rounded-xl border bg-card px-5 py-3">
      <h3 className="mb-3 font-semibold">我的整改
        <span className="ml-3 ly-body font-normal text-muted-foreground">未闭环 {open.length}　已逾期 {open.filter((item) => item.overdue).length}</span>
      </h3>
      {filtered && (
        <p className="mb-2 ly-body">{filter === "overdue" ? "逾期待回复" : "待回复"} {visible.length} 项
          <a className={buttonVariants({ variant: "outline", size: "xs", className: "ml-3" })} href={`/projects/${projectId}/home#replies`}>查看全部整改</a>
        </p>
      )}
      {visible.map((notice) => <ContractorTask key={notice.id} projectId={projectId} notice={notice} canReply={canReply} onSaved={onSaved} />)}
    </section>
  )
}
