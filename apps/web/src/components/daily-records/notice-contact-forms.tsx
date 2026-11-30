import { useId, useState } from "react"
import { Eye } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"

import { DateField } from "./fields/date-field"
import { TextField } from "./fields/text-field"
import { isValidRecordDate } from "./record-content"
import type {
  NoticeContactFormApprovalStatus,
  NoticeContactFormKind,
  NoticeContactFormRecord,
  NoticeContactFormValues,
} from "./types"

/** 各单据的审批状态；已审批/未通过的单据在表单里只读，保存时不提交。 */
export type NoticeContactFormStatuses = Partial<
  Record<NoticeContactFormKind, NoticeContactFormApprovalStatus>
>

export function isNoticeContactFormDecided(
  status: NoticeContactFormApprovalStatus | undefined,
): boolean {
  return status !== undefined && status !== "pending"
}

function approvalStatusLabel(status: NoticeContactFormApprovalStatus): string {
  return status === "approved" ? "已审批" : status === "rejected" ? "未通过" : "待审批"
}

export const NOTICE_CONTACT_FORM_KINDS: readonly NoticeContactFormKind[] = [
  "contact_form",
  "notice",
]

interface KindMeta {
  readonly title: string
  readonly generateLabel: string
  readonly sectionLabel: string
}

/** 文案逐字照立达 lxtzDanJu / tyDanJu。 */
const KIND_META: Readonly<Record<NoticeContactFormKind, KindMeta>> = {
  contact_form: {
    title: "监理联系单",
    generateLabel: "是否生成工作联系单:",
    sectionLabel: "工作联系单",
  },
  notice: {
    title: "监理通知单",
    generateLabel: "是否生成通知单:",
    sectionLabel: "通知单",
  },
}

export interface NoticeContactFormDraft {
  readonly enabled: boolean
  readonly processingTime: string
  readonly recipient: string
  readonly cc: string
  readonly reason: string
  readonly content: string
  readonly archive: boolean
  readonly isQuality: boolean
  readonly isSafety: boolean
}

export interface NoticeContactFormDrafts {
  readonly contact_form: NoticeContactFormDraft
  readonly notice: NoticeContactFormDraft
}

export function createEmptyNoticeContactFormDraft(): NoticeContactFormDraft {
  return {
    enabled: false,
    processingTime: "",
    recipient: "",
    cc: "",
    reason: "",
    content: "",
    archive: false,
    isQuality: false,
    isSafety: false,
  }
}

export function createEmptyNoticeContactFormDrafts(): NoticeContactFormDrafts {
  return {
    contact_form: createEmptyNoticeContactFormDraft(),
    notice: createEmptyNoticeContactFormDraft(),
  }
}

function draftFromRecord(record: NoticeContactFormRecord | null | undefined): NoticeContactFormDraft {
  if (record === null || record === undefined) return createEmptyNoticeContactFormDraft()
  return {
    enabled: true,
    processingTime: record.processingTime,
    recipient: record.recipient ?? "",
    cc: record.cc ?? "",
    reason: record.reason,
    content: record.content ?? "",
    archive: record.archive,
    isQuality: record.isQuality,
    isSafety: record.isSafety,
  }
}

export function noticeContactFormDraftsFromRecord(record: {
  readonly contactForm?: NoticeContactFormRecord | null
  readonly notice?: NoticeContactFormRecord | null
}): NoticeContactFormDrafts {
  return {
    contact_form: draftFromRecord(record.contactForm),
    notice: draftFromRecord(record.notice),
  }
}

/** 只把选「是」的单据提交给后端；选「否」传 null 表示删除或不生成。 */
export function draftToWriteInput(
  draft: NoticeContactFormDraft,
): NoticeContactFormValues | null {
  if (!draft.enabled) return null
  return {
    processingTime: draft.processingTime,
    recipient: draft.recipient.trim().length === 0 ? null : draft.recipient,
    cc: draft.cc.trim().length === 0 ? null : draft.cc,
    reason: draft.reason,
    content: draft.content.trim().length === 0 ? null : draft.content,
    archive: draft.archive,
    isQuality: draft.isQuality,
    isSafety: draft.isSafety,
  }
}

/** 前端校验与后端一致：选「是」时处理时间、事由必填；已审批单据不再校验。 */
export function validateNoticeContactFormDrafts(
  drafts: NoticeContactFormDrafts,
  statuses?: NoticeContactFormStatuses,
): string | null {
  for (const kind of NOTICE_CONTACT_FORM_KINDS) {
    const draft = drafts[kind]
    if (!draft.enabled) continue
    if (isNoticeContactFormDecided(statuses?.[kind])) continue
    const { sectionLabel } = KIND_META[kind]
    if (!isValidRecordDate(draft.processingTime)) {
      return `${sectionLabel}：请选择合法的处理时间`
    }
    if (draft.reason.trim().length === 0) {
      return `${sectionLabel}：请填写事由`
    }
  }
  return null
}

function formatDate(value: string): string {
  return value.length === 0 ? "—" : value
}

function textOrDash(value: string | null): string {
  return value === null || value.trim().length === 0 ? "—" : value
}

export interface NoticeContactFormPreviewProps {
  readonly kind: NoticeContactFormKind
  readonly value: NoticeContactFormValues
  readonly projectName: string
}

/** 预览弹窗：排版照立达 tyDanJu，只读、不做打印/导出。 */
export function NoticeContactFormPreview({
  kind,
  value,
  projectName,
}: NoticeContactFormPreviewProps) {
  const [open, setOpen] = useState(false)
  const meta = KIND_META[kind]
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Eye className="size-3.5" aria-hidden="true" />
        预览
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>预览</DialogTitle>
            <DialogDescription>{meta.title}</DialogDescription>
          </DialogHeader>
          <article aria-label={meta.title} className="space-y-3 rounded-lg border p-4 text-sm">
            <h3 className="text-center font-heading text-lg font-semibold">{meta.title}</h3>
            <p>工程名称：{projectName.length === 0 ? "—" : projectName}</p>
            <p>致:{textOrDash(value.recipient)}</p>
            <p>抄送:{textOrDash(value.cc)}</p>
            <p className="whitespace-pre-wrap">事由:{textOrDash(value.reason)}</p>
            <p className="whitespace-pre-wrap">内容:{textOrDash(value.content)}</p>
            <div className="space-y-1 text-right">
              <p>项目监理机构(盖章)</p>
              <p>总/专业监理工程师(签字):</p>
            </div>
            <p className="text-right tabular-nums">{formatDate(value.processingTime)}</p>
          </article>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function YesNoRadio({
  label,
  value,
  onChange,
  idPrefix,
  disabled,
}: {
  readonly label: string
  readonly value: boolean
  readonly onChange: (next: boolean) => void
  readonly idPrefix: string
  readonly disabled: boolean
}) {
  return (
    <RadioGroup
      aria-label={label}
      className="flex flex-wrap gap-4"
      value={value ? "yes" : "no"}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next === "yes")
      }}
    >
      {[
        { value: "yes", label: "是" },
        { value: "no", label: "否" },
      ].map((option) => (
        <div key={option.value} className="flex items-center gap-2">
          <RadioGroupItem
            id={`${idPrefix}-${option.value}`}
            value={option.value}
          />
          <Label htmlFor={`${idPrefix}-${option.value}`} className="font-normal">
            {option.label}
          </Label>
        </div>
      ))}
    </RadioGroup>
  )
}

function NoticeContactFormEditor({
  kind,
  draft,
  status,
  onChange,
  unitOptions,
  projectName,
  disabled,
}: {
  readonly kind: NoticeContactFormKind
  readonly draft: NoticeContactFormDraft
  readonly status?: NoticeContactFormApprovalStatus
  readonly onChange: (next: NoticeContactFormDraft) => void
  readonly unitOptions: readonly string[]
  readonly projectName: string
  readonly disabled: boolean
}) {
  const idRoot = useId()
  const meta = KIND_META[kind]
  const update = (patch: Partial<NoticeContactFormDraft>) => onChange({ ...draft, ...patch })
  const fieldId = (name: string) => `${idRoot}-${kind}-${name}`
  const decided = isNoticeContactFormDecided(status)
  const readOnly = disabled || decided

  return (
    <section aria-label={meta.sectionLabel} className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">{meta.generateLabel}</span>
        <YesNoRadio
          idPrefix={`${idRoot}-${kind}-enabled`}
          label={meta.generateLabel}
          value={draft.enabled}
          disabled={readOnly}
          onChange={(enabled) => update({ enabled })}
        />
        {decided && status !== undefined ? (
          <span
            role="status"
            className={
              status === "approved"
                ? "text-xs font-medium text-tone-emerald-fg"
                : "text-xs font-medium text-tone-rose-fg"
            }
          >
            {approvalStatusLabel(status)}
          </span>
        ) : null}
      </div>
      {draft.enabled ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={fieldId("processingTime")}>处理时间</Label>
            <DateField
              id={fieldId("processingTime")}
              label="处理时间"
              value={draft.processingTime}
              readOnly={readOnly}
              onChange={(processingTime) => update({ processingTime })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={fieldId("recipient")}>发文对象</Label>
            <TextField
              id={fieldId("recipient")}
              label="发文对象"
              value={draft.recipient}
              readOnly={readOnly}
              maxLength={500}
              suggestions={unitOptions}
              onChange={(recipient) => update({ recipient })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={fieldId("cc")}>抄送单位</Label>
            <TextField
              id={fieldId("cc")}
              label="抄送单位"
              value={draft.cc}
              readOnly={readOnly}
              maxLength={500}
              suggestions={unitOptions}
              onChange={(cc) => update({ cc })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={fieldId("reason")}>事由</Label>
            <TextField
              id={fieldId("reason")}
              label="事由"
              value={draft.reason}
              readOnly={readOnly}
              multiline
              maxLength={2000}
              onChange={(reason) => update({ reason })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={fieldId("content")}>内容</Label>
            <TextField
              id={fieldId("content")}
              label="内容"
              value={draft.content}
              readOnly={readOnly}
              multiline
              maxLength={2000}
              onChange={(content) => update({ content })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium">是否归档</span>
            <YesNoRadio
              idPrefix={`${idRoot}-${kind}-archive`}
              label="是否归档"
              value={draft.archive}
              disabled={readOnly}
              onChange={(archive) => update({ archive })}
            />
          </div>
          <div className="space-y-1.5">
            <span className="text-sm font-medium">质量 / 安全</span>
            <div className="flex flex-wrap gap-4">
              <div className="flex items-center gap-2">
                <Checkbox
                  id={fieldId("isQuality")}
                  checked={draft.isQuality}
                  disabled={readOnly}
                  onCheckedChange={(checked) => update({ isQuality: checked === true })}
                />
                <Label htmlFor={fieldId("isQuality")} className="font-normal">
                  质量
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id={fieldId("isSafety")}
                  checked={draft.isSafety}
                  disabled={readOnly}
                  onCheckedChange={(checked) => update({ isSafety: checked === true })}
                />
                <Label htmlFor={fieldId("isSafety")} className="font-normal">
                  安全
                </Label>
              </div>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={fieldId("imgList")}>上传图片：待接入</Label>
            {/* 图片上传与水印放后续批次（立达 img_list 本任务不做）。 */}
            <Input id={fieldId("imgList")} type="file" disabled aria-disabled="true" />
          </div>
          <NoticeContactFormPreview
            kind={kind}
            value={draftToWriteInput(draft) ?? {
              processingTime: "",
              recipient: null,
              cc: null,
              reason: "",
              content: null,
              archive: false,
              isQuality: false,
              isSafety: false,
            }}
            projectName={projectName}
          />
        </div>
      ) : null}
    </section>
  )
}

export interface NoticeContactFormSectionProps {
  readonly drafts: NoticeContactFormDrafts
  readonly onChange: (next: NoticeContactFormDrafts) => void
  readonly unitOptions: readonly string[]
  readonly projectName: string
  readonly disabled: boolean
  /** 各单据审批状态；已审批/未通过的单据只读。不传时保持原行为。 */
  readonly statuses?: NoticeContactFormStatuses
}

/** 通用记录表单末尾的「工作联系单 / 通知单」公共尾部；默认选「否」时收起。 */
export function NoticeContactFormSection({
  drafts,
  onChange,
  unitOptions,
  projectName,
  disabled,
  statuses,
}: NoticeContactFormSectionProps) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-foreground">工作联系单 / 通知单</legend>
      {NOTICE_CONTACT_FORM_KINDS.map((kind) => (
        <NoticeContactFormEditor
          key={kind}
          kind={kind}
          draft={drafts[kind]}
          status={statuses?.[kind]}
          unitOptions={unitOptions}
          projectName={projectName}
          disabled={disabled}
          onChange={(next) => onChange({ ...drafts, [kind]: next })}
        />
      ))}
    </fieldset>
  )
}

function ReadOnlyLine({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="space-y-1">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap text-sm">{value.length === 0 ? "—" : value}</dd>
    </div>
  )
}

export interface NoticeContactFormsViewProps {
  readonly contactForm?: NoticeContactFormRecord | null
  readonly notice?: NoticeContactFormRecord | null
  readonly projectName: string
}

/** 记录只读详情里的两个小节；没有单据时不显示该区块。 */
export function NoticeContactFormsView({
  contactForm,
  notice,
  projectName,
}: NoticeContactFormsViewProps) {
  const records: Array<[NoticeContactFormKind, NoticeContactFormRecord]> = []
  if (contactForm !== null && contactForm !== undefined) records.push(["contact_form", contactForm])
  if (notice !== null && notice !== undefined) records.push(["notice", notice])
  if (records.length === 0) return null

  return (
    <div className="space-y-4">
      {records.map(([kind, record]) => {
        const meta = KIND_META[kind]
        return (
          <section key={kind} aria-label={meta.sectionLabel} className="space-y-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-medium">{meta.sectionLabel}</h4>
              <NoticeContactFormPreview
                kind={kind}
                value={record}
                projectName={projectName}
              />
            </div>
            <dl className="space-y-3">
              <ReadOnlyLine label="处理时间" value={record.processingTime} />
              <ReadOnlyLine label="发文对象" value={record.recipient ?? ""} />
              <ReadOnlyLine label="抄送单位" value={record.cc ?? ""} />
              <ReadOnlyLine label="事由" value={record.reason} />
              <ReadOnlyLine label="内容" value={record.content ?? ""} />
              <ReadOnlyLine label="是否归档" value={record.archive ? "是" : "否"} />
              <ReadOnlyLine
                label="质量 / 安全"
                value={[record.isQuality ? "质量" : "", record.isSafety ? "安全" : ""]
                  .filter((item) => item.length > 0)
                  .join("、")}
              />
            </dl>
          </section>
        )
      })}
    </div>
  )
}