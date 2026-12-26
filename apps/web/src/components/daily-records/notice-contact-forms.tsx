import { Checkbox, FormGroup, Grid, Section, Stack, Switch } from "@lanyun/ui"
import { RichField, RichText, formatPayload, type Formatting } from "@/components/daily-records/rich-field"
import { useEffect, useId, useState } from "react"
import { Eye } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"

import { DateField } from "./fields/date-field"
import { TextField } from "./fields/text-field"
import { NoticeImageWall } from "./record-images"
import { isValidRecordDate } from "./record-content"
import type {
  DailyRecordsBlobResult,
  DailyRecordsResult,
  NoticeContactFormApprovalStatus,
  NoticeContactFormImage,
  NoticeContactFormKind,
  NoticeContactFormRecord,
  NoticeContactFormValues,
  NoticeContactFormWriteValues,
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

export interface NoticeContactFormImageDraft extends NoticeContactFormImage {
  /** 本次弹窗新上传、尚未保存；取消弹窗时要删除。 */
  readonly staged: boolean
}

export interface NoticeContactFormDraft {
  readonly formatting?: Formatting
  readonly enabled: boolean
  readonly processingTime: string
  readonly recipient: string
  readonly cc: string
  readonly reason: string
  readonly content: string
  readonly archive: boolean
  readonly isQuality: boolean
  readonly isSafety: boolean
  readonly images: readonly NoticeContactFormImageDraft[]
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
    images: [],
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
    formatting: record.formatting,
    archive: record.archive,
    isQuality: record.isQuality,
    isSafety: record.isSafety,
    images: (record.images ?? []).map((image) => ({ ...image, staged: false })),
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
): NoticeContactFormWriteValues | null {
  if (!draft.enabled) return null
  return {
    processingTime: draft.processingTime,
    recipient: draft.recipient.trim().length === 0 ? null : draft.recipient,
    cc: draft.cc.trim().length === 0 ? null : draft.cc,
    reason: draft.reason,
    content: draft.content.trim().length === 0 ? null : draft.content,
    ...formatPayload({ reason: draft.reason, content: draft.content }, draft.formatting ?? {}),
    archive: draft.archive,
    isQuality: draft.isQuality,
    isSafety: draft.isSafety,
    imageIds: draft.images.map((image) => image.id),
  }
}

export interface NoticeFieldError {
  kind: NoticeContactFormKind
  field: "processingTime" | "reason"
  message: string
}

/** 前端校验与后端一致：选「是」时处理时间、事由必填；已审批单据不再校验。 */
export function validateNoticeContactFormDrafts(
  drafts: NoticeContactFormDrafts,
  statuses?: NoticeContactFormStatuses,
): NoticeFieldError | null {
  for (const kind of NOTICE_CONTACT_FORM_KINDS) {
    const draft = drafts[kind]
    if (!draft.enabled) continue
    if (isNoticeContactFormDecided(statuses?.[kind])) continue
    const { sectionLabel } = KIND_META[kind]
    if (!isValidRecordDate(draft.processingTime)) {
      return { kind, field: "processingTime", message: `${sectionLabel}：请选择合法的处理时间` }
    }
    if (draft.reason.trim().length === 0) {
      return { kind, field: "reason", message: `${sectionLabel}：请填写事由` }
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
        <DialogContent kind="detail">
          <DialogHeader>
            <DialogTitle>预览</DialogTitle>
          </DialogHeader>
          <Section>
            <article aria-label={meta.title} className="space-y-3 px-1 py-3 ly-body [overflow-wrap:anywhere] sm:px-6">
              <h3 className="text-center font-heading ly-title font-semibold">{meta.title}</h3>
              <p>工程名称：{projectName.length === 0 ? "—" : projectName}</p>
              <p>致:{textOrDash(value.recipient)}</p>
              <p>抄送:{textOrDash(value.cc)}</p>
              <p className="whitespace-pre-wrap">事由:<RichText value={textOrDash(value.reason).trim()} ranges={value.formatting?.reason} /></p>
              <p className="whitespace-pre-wrap">内容:<RichText value={textOrDash(value.content).trim()} ranges={value.formatting?.content} /></p>
              <div className="space-y-1 text-right">
                <p>项目监理机构(盖章)</p>
                <p>总/专业监理工程师(签字):</p>
              </div>
              <p className="text-right tabular-nums">{formatDate(value.processingTime)}</p>
            </article>
          </Section>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** F-64 图片上传/删除/预览；旧调用方不传时只读显示已有图片。 */
export interface NoticeContactFormImageApi {
  readonly upload?: (
    kind: NoticeContactFormKind,
    file: File,
  ) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly remove?: (imageId: string) => Promise<DailyRecordsResult<null>>
  readonly preview?: (imageId: string) => Promise<DailyRecordsBlobResult>
}

function NoticeContactFormEditor({
  kind,
  draft,
  status,
  error,
  onChange,
  unitOptions,
  projectName,
  disabled,
  imageApi,
}: {
  readonly kind: NoticeContactFormKind
  readonly draft: NoticeContactFormDraft
  readonly status?: NoticeContactFormApprovalStatus
  readonly error?: NoticeFieldError
  readonly onChange: (next: NoticeContactFormDraft) => void
  readonly unitOptions: readonly string[]
  readonly projectName: string
  readonly disabled: boolean
  readonly imageApi?: NoticeContactFormImageApi
}) {
  const idRoot = useId()
  const meta = KIND_META[kind]
  const update = (patch: Partial<NoticeContactFormDraft>) => onChange({ ...draft, ...patch })
  const fieldId = (name: string) => `${idRoot}-${kind}-${name}`
  const decided = isNoticeContactFormDecided(status)
  const readOnly = disabled || decided
  const preview = draftToWriteInput(draft)
  const [imageError, setImageError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (error) document.getElementById(`${idRoot}-${kind}-${error.field}`)?.focus()
  }, [error, idRoot, kind])

  const upload = imageApi?.upload
  const remove = imageApi?.remove

  const removeImage = (imageId: string) => {
    const image = draft.images.find((item) => item.id === imageId)
    const nextImages = draft.images.filter((item) => item.id !== imageId)
    if (image?.staged === true && remove !== undefined) {
      void (async () => {
        try {
          const result = await remove(imageId)
          if (!result.ok) {
            setImageError(result.error.message)
            return
          }
          setImageError(undefined)
          update({ images: nextImages })
        } catch {
          setImageError("图片删除失败，请重试")
        }
      })()
      return
    }
    setImageError(undefined)
    update({ images: nextImages })
  }

  return (
    <section aria-label={meta.sectionLabel} className="record-document">
      <Stack direction="row" justify="between" gap="sm">
        <Label htmlFor={fieldId("enabled")}>{meta.generateLabel}</Label>
        <Stack direction="row" gap="sm">
          {decided && status !== undefined && (
            <span role="status" className={status === "approved" ? "ly-footnote text-tone-emerald-fg" : "ly-footnote text-tone-rose-fg"}>
              {approvalStatusLabel(status)}
            </span>
          )}
          {preview && (
            <NoticeContactFormPreview
              kind={kind}
              value={preview}
              projectName={projectName}
            />
          )}
          <Switch
            id={fieldId("enabled")}
            label={meta.generateLabel}
            aria-disabled={readOnly}
            checked={draft.enabled}
            disabled={readOnly}
            onChange={(enabled) => update({ enabled })}
          />
        </Stack>
      </Stack>
      {draft.enabled && (
        <Stack gap="md" className="mt-3">
          <Grid min={208}>
            <Stack gap="xs">
              <Label htmlFor={fieldId("processingTime")} data-required>处理时间</Label>
              <DateField
                required
                id={fieldId("processingTime")}
                label="处理时间"
                value={draft.processingTime}
                readOnly={readOnly}
                invalid={error?.field === "processingTime"}
                onChange={(processingTime) => update({ processingTime })}
              />
              {error?.field === "processingTime" && (
                <span role="alert" className="ly-footnote text-destructive">{error.message}</span>
              )}
            </Stack>
            <Stack gap="xs">
              <Label htmlFor={fieldId("recipient")}>发文对象</Label>
              <TextField
                id={fieldId("recipient")}
                label="发文对象"
                placeholder={unitOptions.length ? "选择或输入发文对象" : "请输入发文对象"}
                value={draft.recipient}
                readOnly={readOnly}
                maxLength={500}
                suggestions={unitOptions}
                onChange={(recipient) => update({ recipient })}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor={fieldId("cc")}>抄送单位</Label>
              <TextField
                id={fieldId("cc")}
                label="抄送单位"
                placeholder={unitOptions.length ? "选择或输入抄送单位" : "请输入抄送单位"}
                value={draft.cc}
                readOnly={readOnly}
                maxLength={500}
                suggestions={unitOptions}
                onChange={(cc) => update({ cc })}
              />
            </Stack>
          </Grid>
          <Grid min={292}>
            {(["reason", "content"] as const).map((key) => {
              const label = key === "reason" ? "事由" : "内容"
              const props = {
                id: fieldId(key),
                label,
                value: draft[key],
                readOnly,
                required: key === "reason",
                invalid: error?.field === key,
                maxLength: 2000,
                placeholder: key === "reason" ? "简述发文事由" : "填写具体事项和要求",
              }
              return (
                <Stack key={key} gap="xs">
                  <Label htmlFor={props.id} data-required={key === "reason" || undefined}>{label}</Label>
                  {kind === "notice" ? (
                    <RichField
                      {...props}
                      ranges={draft.formatting?.[key]}
                      onChange={(value, ranges) => update({
                        [key]: value,
                        formatting: { ...draft.formatting, [key]: ranges ?? [] },
                      })}
                    />
                  ) : (
                    <TextField {...props} multiline onChange={(value) => update({ [key]: value })} />
                  )}
                  {error?.field === key && (
                    <span role="alert" className="ly-footnote text-destructive">{error.message}</span>
                  )}
                </Stack>
              )
            })}
          </Grid>
          <Stack direction="row" justify="between" wrap className="border-t pt-3">
            <Stack direction="row" gap="sm">
              <Label htmlFor={fieldId("archive")}>是否归档</Label>
              <Switch
                id={fieldId("archive")}
                label="是否归档"
                aria-disabled={readOnly}
                checked={draft.archive}
                disabled={readOnly}
                onChange={(archive) => update({ archive })}
              />
            </Stack>
            <Stack direction="row" gap="md" role="group" aria-label="质量 / 安全">
              <Checkbox
                label="质量"
                checked={draft.isQuality}
                disabled={readOnly}
                onChange={(event) => update({ isQuality: event.target.checked })}
              />
              <Checkbox
                label="安全"
                checked={draft.isSafety}
                disabled={readOnly}
                onChange={(event) => update({ isSafety: event.target.checked })}
              />
            </Stack>
            <NoticeImageWall
              images={draft.images}
              editable={!readOnly}
              upload={upload === undefined ? undefined : (file) => upload(kind, file)}
              preview={imageApi?.preview}
              onUploaded={(uploaded) => {
                setImageError(undefined)
                update({
                  images: [...draft.images, ...uploaded.map((image) => ({ ...image, staged: true }))],
                })
              }}
              onRemove={removeImage}
            />
            {imageError !== undefined ? (
              <p role="alert" className="ly-footnote text-destructive">
                {imageError}
              </p>
            ) : null}
          </Stack>
        </Stack>
      )}
    </section>
  )
}

export interface NoticeContactFormSectionProps {
  readonly drafts: NoticeContactFormDrafts
  readonly onChange: (next: NoticeContactFormDrafts) => void
  readonly unitOptions: readonly string[]
  readonly projectName: string
  readonly disabled: boolean
  readonly error?: NoticeFieldError
  /** 各单据审批状态；已审批/未通过的单据只读。不传时保持原行为。 */
  readonly statuses?: NoticeContactFormStatuses
  /** F-64 图片上传/删除/预览；不传时只显示已有图片。 */
  readonly imageApi?: NoticeContactFormImageApi
}

/** 通用记录表单末尾的「工作联系单 / 通知单」公共尾部；默认选「否」时收起。 */
export function NoticeContactFormSection({
  drafts,
  onChange,
  unitOptions,
  projectName,
  disabled,
  statuses,
  error,
  imageApi,
}: NoticeContactFormSectionProps) {
  return (
    <FormGroup title="工作联系单 / 通知单">
      {NOTICE_CONTACT_FORM_KINDS.map((kind) => (
        <NoticeContactFormEditor
          key={kind}
          kind={kind}
          draft={drafts[kind]}
          status={statuses?.[kind]}
          error={error?.kind === kind ? error : undefined}
          unitOptions={unitOptions}
          projectName={projectName}
          disabled={disabled}
          imageApi={imageApi}
          onChange={(next) => onChange({ ...drafts, [kind]: next })}
        />
      ))}
    </FormGroup>
  )
}

function ReadOnlyLine({ label, value, ranges }: { label: string; value: string; ranges?: Formatting[string] }) {
  return (
    <div className="space-y-1">
      <dt className="ly-footnote font-medium text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap ly-body"><RichText value={value || "—"} ranges={ranges} /></dd>
    </div>
  )
}

export interface NoticeContactFormsViewProps {
  readonly contactForm?: NoticeContactFormRecord | null
  readonly notice?: NoticeContactFormRecord | null
  readonly projectName: string
  /** F-64 缩略图预览；不传时只显示文件名占位。 */
  readonly imageApi?: NoticeContactFormImageApi
}

/** 记录只读详情里的两个小节；没有单据时不显示该区块。 */
export function NoticeContactFormsView({
  contactForm,
  notice,
  projectName,
  imageApi,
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
          <section key={kind} aria-label={meta.sectionLabel} className="space-y-3 rounded-lg bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="ly-body font-medium">{meta.sectionLabel}</h4>
              <NoticeContactFormPreview
                kind={kind}
                value={record}
                projectName={projectName}
              />
            </div>
            <dl className="record-summary record-narrative">
              <ReadOnlyLine label="处理时间" value={record.processingTime} />
              <ReadOnlyLine label="发文对象" value={record.recipient ?? ""} />
              <ReadOnlyLine label="抄送单位" value={record.cc ?? ""} />
              <ReadOnlyLine label="事由" value={record.reason} ranges={record.formatting?.reason} />
              <ReadOnlyLine label="内容" value={record.content ?? ""} ranges={record.formatting?.content} />
              <ReadOnlyLine label="是否归档" value={record.archive ? "是" : "否"} />
              <ReadOnlyLine
                label="质量 / 安全"
                value={[record.isQuality ? "质量" : "", record.isSafety ? "安全" : ""]
                  .filter((item) => item.length > 0)
                  .join("、")}
              />
            </dl>
            {!!record.images?.length && <NoticeImageWall
              images={record.images}
              editable={false}
              preview={imageApi?.preview}
              onUploaded={() => undefined}
              onRemove={() => undefined}
            />}
          </section>
        )
      })}
    </div>
  )
}
