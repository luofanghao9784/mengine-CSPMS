import { useEffect, useState } from "react"
import { Button, DatePicker, FormGroup, FormRow, MultiSelect, Section, Stack, Tag, TextArea, Timeline } from "@lanyun/ui"

import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { formatKnowledgeDateTime } from "@/components/knowledge/knowledge-page"
import { KNOWLEDGE_ACCEPT_ATTRIBUTE, validateKnowledgeFile } from "@/components/knowledge/knowledge-file-types"
import type { KnowledgeFileItem } from "@/components/knowledge/types"
import { ActionMenu } from "@/components/business/action-menu"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { IssueApi, IssueHistory, IssueRecipient, IssueVersion } from "./platform-knowledge-api"

function VersionReceipts({ version, onDownload, today, company, onFollow }: {
  today: string
  company?: string
  onFollow?: (recipient: IssueRecipient) => void
  version: IssueVersion
  onDownload: (version: IssueVersion) => void
}) {
  const recipients = company
    ? [...version.recipients].sort((a, b) => Number(b.tenantId === company) - Number(a.tenantId === company))
    : version.recipients
  const read = version.recipients.filter((item) => item.readAt).length
  return (
    <Section title={`第 ${version.version} 版`} meta={`已读 ${read} / ${version.recipients.length}`}
      actions={<Button variant="plain" size="sm" onClick={() => onDownload(version)}>下载原件</Button>}>
      <Stack gap="sm">
        <p className="ly-body break-all">{version.originalName}</p>
        <p className="ly-footnote text-muted-foreground">
          {version.issuerName} · {formatKnowledgeDateTime(version.issuedAt)} 发出
          {version.endedAt && <><br />{version.endedByName} · {formatKnowledgeDateTime(version.endedAt)}
            {version.endKind === "withdrawn" ? " 撤回" : " 换版"}</>}
        </p>
        <ul className="divide-y ly-body">
          {recipients.map((item, index) => {
            const overdue = !version.endedAt && item.pending && item.dueOn && item.dueOn < today
            const recent = item.followups[0]
            return (
              <li key={item.tenantId ?? index} className="py-2">
                <Stack gap="xs">
                  <Stack direction="row" gap="sm" justify="between" wrap>
                    <span className={item.tenantId === company ? "font-medium break-all" : "break-all"}>{item.name}</span>
                    {item.readAt ? (
                      <span className="ly-footnote text-muted-foreground">{item.readerName} · {formatKnowledgeDateTime(item.readAt)} 已读</span>
                    ) : (
                      <Stack direction="row" gap="xs">
                        <Tag tone={item.needsFollowup || overdue ? "red" : item.pending ? "amber" : "neutral"}>
                          {overdue ? "已逾期" : item.needsFollowup ? "待跟进" : !version.endedAt && !item.pending ? "已停用" : "未读"}
                        </Tag>
                        {item.pending && onFollow && <Button size="sm" variant="plain" aria-label={`跟进 ${item.name}`}
                          onClick={() => onFollow(item)}>跟进</Button>}
                      </Stack>
                    )}
                  </Stack>
                  {(item.addedAt || item.dueOn || (item.pending && recent)) && (
                    <Stack direction="row" gap="sm" wrap className="ly-footnote text-muted-foreground wrap-anywhere">
                      {item.addedAt && <span>{item.sender} · {formatKnowledgeDateTime(item.addedAt)} 补发</span>}
                      {item.dueOn && <span className="ly-num">{item.dueOn} 截止</span>}
                      {item.pending && recent && <span className="ly-num">{recent.reviewOn} 跟进</span>}
                    </Stack>
                  )}
                  {recent && <details className="ly-footnote">
                    <summary className="cursor-pointer text-muted-foreground">跟进记录 · {item.followups.length}</summary>
                    <Timeline items={item.followups.map((record) => ({
                      title: record.actor, time: formatKnowledgeDateTime(record.at),
                      detail: <span className="wrap-anywhere">{record.note} · 约于 {record.reviewOn} 跟进</span>,
                    }))} />
                  </details>}
                </Stack>
              </li>
            )
          })}
        </ul>
      </Stack>
    </Section>
  )
}

export function PlatformKnowledgeIssueDialog({ api, file, company, onClose, onSaved, saveBlob }: {
  company: string
  api: IssueApi
  file: KnowledgeFileItem
  onClose: () => void
  onSaved: () => void
  saveBlob: (blob: Blob, name: string) => void
}) {
  const [data, setData] = useState<IssueHistory>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<"history" | "publish" | "supplement" | "follow">("history")
  const editing = mode !== "history"
  const supplement = mode === "supplement"
  const [recipient, setRecipient] = useState<IssueRecipient>()
  const [date, setDate] = useState("")
  const [note, setNote] = useState("")
  const [withdrawing, setWithdrawing] = useState(false)
  const [tenantIds, setTenantIds] = useState<string[]>([])
  const [replacement, setReplacement] = useState<File>()
  const latest = data?.versions[0]
  const active = !!latest && !latest.endedAt
  const previous = new Set(latest?.recipients.map((item) => item.tenantId))
  const initialIds = data?.companies.filter((item) => previous.has(item.id)).map((item) => item.id) ?? []
  const available = data?.companies.filter((item) => !previous.has(item.id)) ?? []
  const changed = supplement ? tenantIds.length > 0
    : tenantIds.length !== initialIds.length || tenantIds.some((id) => !previous.has(id))
  const selected = data?.companies.filter((item) => tenantIds.includes(item.id)) ?? []
  const fileError = replacement && validateKnowledgeFile(replacement)
  const needsFile = mode === "publish" && active && latest.matchesFile
  const { requestClose, discardDialog } = useFormDismiss({
    open: true,
    dirty: editing && (Boolean(date || note || replacement) || (mode !== "follow" && changed)),
    busy, onClose: () => {
      if (editing && latest) {
        setError("")
        setReplacement(undefined)
        setMode("history")
      } else onClose()
    },
  })

  useEffect(() => {
    const controller = new AbortController()
    void api.history(file.id, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (!result.ok) return setError(result.error.message)
      setData(result.data)
      setMode(result.data.versions.length === 0 ? "publish" : "history")
    })
    return () => controller.abort()
  }, [api, file.id])

  function begin(next: "publish" | "supplement" | "follow", item?: IssueRecipient) {
    setRecipient(item)
    setDate("")
    setNote("")
    setTenantIds(next === "publish" ? initialIds : [])
    setReplacement(undefined)
    setError("")
    setMode(next)
  }

  async function download(version: IssueVersion) {
    setError("")
    try {
      const response = await api.download(version.id)
      if (!response.ok) return setError(response.error.message)
      saveBlob(response.blob, version.originalName)
    } catch {
      setError("下载失败，请检查网络连接")
    }
  }

  async function submit(history: IssueHistory) {
    if (withdrawing && latest) return api.withdraw(file.id, latest.id)
    if (supplement && latest) {
      return api.delivery(file.id, latest.id, { action: "supplement", tenantIds, dueOn: date || undefined })
    }
    if (mode === "follow" && latest && recipient?.tenantId) {
      return api.delivery(file.id, latest.id, {
        action: "follow", tenantId: recipient.tenantId, reviewOn: date,
        note: note.trim(), revision: recipient.followups[0]?.id ?? null,
      })
    }
    return api.publish(file.id, {
      latestId: latest?.id ?? null, replace: active, tenantIds, revision: history.revision,
      dueOn: date || undefined, recipientCount: active ? latest.recipients.length : undefined,
    }, replacement)
  }

  async function save() {
    if (!data || busy || fileError) return
    setBusy(true)
    setError("")
    try {
      const result = await submit(data)
      if (!result.ok) {
        setWithdrawing(false)
        setError(result.error.message)
        return
      }
      onSaved()
    } catch {
      setWithdrawing(false)
      setError("未能确认发文结果，请重新打开核对")
    } finally {
      setBusy(false)
    }
  }

  const title = mode === "history" ? "发文记录" : mode === "follow" ? "回执跟进"
    : supplement ? "补发文件" : active ? "发布新版" : "定向发文"
  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
      <DialogContent kind={editing ? "form" : "detail"}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="break-all">
            {supplement || mode === "follow" ? `${latest?.originalName} · 第 ${latest?.version} 版`
              : editing && !replacement && !needsFile ? data?.originalName : file.fileName}
          </DialogDescription>
        </DialogHeader>
        {!data && !error && <p role="status">正在读取…</p>}
        {mode === "follow" && data && recipient && (
          <FormGroup>
            <FormRow label="接收公司"><span className="wrap-anywhere">{recipient.name}</span></FormRow>
            {recipient.followups[0] && <FormRow label="上次跟进">
              <span className="wrap-anywhere">{recipient.followups[0].note}</span>
            </FormRow>}
            <FormRow label="跟进情况" required htmlFor="receipt-note">
              <TextArea id="receipt-note" rows={3} maxLength={300} value={note} disabled={busy}
                onChange={(event) => { setNote(event.target.value); setError("") }} />
            </FormRow>
            <FormRow label="下次跟进" required>
              <DatePicker label="下次跟进" today={data.today} value={date || null} min={data.today}
                isDisabled={(day) => day <= data.today} disabled={busy} onChange={(day) => setDate(day ?? "")} />
            </FormRow>
          </FormGroup>
        )}
        {data && (mode === "publish" || supplement) && (
          <Stack gap="md">
            {latest && !supplement && (
              <FormGroup>
                <FormRow label="新版文件" required={needsFile} htmlFor="issue-file">
                  <Input id="issue-file" type="file" accept={KNOWLEDGE_ACCEPT_ATTRIBUTE} disabled={busy}
                    onChange={(event) => { setReplacement(event.currentTarget.files?.[0]); setError("") }} />
                </FormRow>
              </FormGroup>
            )}
            <FormGroup>
              <FormRow label="接收公司" required>
                <MultiSelect label="接收公司" variant="field" searchable values={tenantIds} noun="公司"
                  options={(supplement ? available : data.companies).map((item) => ({ value: item.id, label: item.name }))}
                  onChange={(ids) => { setTenantIds(ids); setError("") }} disabled={busy} placeholder="选择公司" />
              </FormRow>
              <FormRow label="确认截止">
                <DatePicker label="确认截止" today={data.today} min={data.today} value={date || null} disabled={busy}
                  onChange={(day) => { setDate(day ?? ""); setError("") }} />
              </FormRow>
            </FormGroup>
            {selected.length > 1 && (
              <p className="ly-body break-all">{selected.map((item) => item.name).join("、")}</p>
            )}
            {!data.companies.length && <p role="status">暂无启用的公司</p>}
            {active && !supplement && <p className="ly-footnote text-muted-foreground">发布后旧版链接失效，所选公司需重新确认已读。</p>}
          </Stack>
        )}
        {!editing && data && latest && (
          <Stack gap="md">
            <VersionReceipts version={latest} today={data.today} company={company} onDownload={download}
              onFollow={(item) => begin("follow", item)} />
            {data.versions.slice(1).map((version) => (
              <details key={version.id} className="ly-body">
                <summary className="cursor-pointer">
                  第 {version.version} 版 · {formatKnowledgeDateTime(version.issuedAt)} · {version.endKind === "withdrawn" ? "已撤回" : "已换版"}
                </summary>
                <VersionReceipts version={version} today={data.today} onDownload={download} />
              </details>
            ))}
          </Stack>
        )}
        {(fileError || error) && <p className="ly-body text-destructive" role="alert">{fileError || error}</p>}
        {data && (
          <DialogFooter>
            {editing ? (
              <>
                <Button disabled={busy} onClick={requestClose}>取消</Button>
                <Button variant="primary" loading={busy}
                  disabled={mode === "follow" ? !note.trim() || !date : !tenantIds.length || !!fileError || (needsFile && !replacement)}
                  onClick={() => void save()}>
                  {mode === "follow" ? "保存跟进" : supplement ? "确认补发" : active ? "发布新版" : "确认发文"}
                </Button>
              </>
            ) : active ? (
              <>
                <ActionMenu>
                  <Button size="sm" variant="plain" onClick={() => setWithdrawing(true)}>撤回</Button>
                  {available.length > 0 && <Button size="sm" variant="plain" onClick={() => begin("publish")}>换版</Button>}
                </ActionMenu>
                <Button variant="primary" onClick={() => begin(available.length ? "supplement" : "publish")}>
                  {available.length ? "补发" : "换版"}
                </Button>
              </>
            ) : (
              <Button variant="primary" onClick={() => begin("publish")}>重新发文</Button>
            )}
          </DialogFooter>
        )}
        <Dialog open={withdrawing} onOpenChange={(open) => { if (!busy) setWithdrawing(open) }}>
          <DialogContent kind="alert">
            <DialogHeader>
              <DialogTitle>撤回第 {latest?.version} 版？</DialogTitle>
              <DialogDescription>接收公司将无法再打开此版本，已下载的副本不受影响。</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button disabled={busy} onClick={() => setWithdrawing(false)}>取消</Button>
              <Button variant="danger" loading={busy} onClick={() => void save()}>确认撤回</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}
