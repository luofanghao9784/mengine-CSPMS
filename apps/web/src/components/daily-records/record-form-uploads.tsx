/**
 * F-71 每日记录「表单专用上传字段」。
 *
 * 立达部分子表单在公共尾部之外还有表单自带的命名上传框：每个框按钮文字都是
 * 「上传文件」，单框最多 3 个文件，保存时按字段分别归档到资料库指定目录。
 * 这里复用 F-65 尾部上传的文件行样式与交互，不含归档目录配置（目录由后端管）。
 */

import { FormGroup, Grid } from "@lanyun/ui"
import { useId, useRef, useState } from "react"
import { Plus } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"

import { RecordFileItem, type RecordTailAttachmentDraft } from "./record-tail-uploads"
import { NoticeImageWall } from "./record-images"
import type { RecordUploadFieldDef } from "./catalog"
import type {
  DailyRecordsBlobResult,
  DailyRecordsResult,
  NoticeContactFormImage,
} from "./types"

/** 字段代码 → 本次待保存的附件（`staged` 表示取消弹窗时要删除）。 */
export type RecordFormUploadsDraft = Readonly<
  Record<string, readonly RecordTailAttachmentDraft[]>
>

export interface RecordFormUploadApi {
  readonly projectId?: string
  readonly upload?: (
    field: RecordUploadFieldDef,
    file: File,
  ) => Promise<DailyRecordsResult<NoticeContactFormImage>>
  readonly remove?: (attachmentId: string) => Promise<DailyRecordsResult<null>>
  readonly preview?: (attachmentId: string) => Promise<DailyRecordsBlobResult>
  readonly download?: (attachmentId: string) => Promise<DailyRecordsBlobResult>
}

const FILE_ACCEPT = ".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"

export function createEmptyRecordFormUploadsDraft(
  fields: readonly RecordUploadFieldDef[],
): RecordFormUploadsDraft {
  return Object.fromEntries(fields.map((field) => [field.code, []]))
}

export function recordFormUploadsDraftFromRecord(
  fields: readonly RecordUploadFieldDef[],
  formUploads: Readonly<Record<string, readonly NoticeContactFormImage[]>> | undefined,
): RecordFormUploadsDraft {
  return Object.fromEntries(
    fields.map((field) => [
      field.code,
      (formUploads?.[field.code] ?? []).map((file) => ({ ...file, staged: false })),
    ]),
  )
}

/** 保存时每个字段都提交完整 id 列表：编辑时后端据此替换该字段、移除的文件被删。 */
export function recordFormUploadsWriteInput(
  fields: readonly RecordUploadFieldDef[],
  draft: RecordFormUploadsDraft,
): Record<string, readonly string[]> {
  return Object.fromEntries(
    fields.map((field) => [field.code, (draft[field.code] ?? []).map((file) => file.id)]),
  )
}

export function validateRecordFormUploadsDraft(
  fields: readonly RecordUploadFieldDef[],
  draft: RecordFormUploadsDraft,
): string | null {
  for (const field of fields) {
    if ((draft[field.code] ?? []).length > field.max) {
      return `${field.label}最多 ${field.max} ${field.kind === "file" ? "个" : "张"}`
    }
  }
  return null
}

function RecordFormFieldUploader({
  camera,
  field,
  files,
  editable,
  api,
  onChange,
}: {
  readonly camera?: React.ReactNode
  readonly field: RecordUploadFieldDef
  readonly files: readonly RecordTailAttachmentDraft[]
  readonly editable: boolean
  readonly api?: RecordFormUploadApi
  readonly onChange: (files: readonly RecordTailAttachmentDraft[]) => void
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const upload = api?.upload
  const remove = api?.remove
  const canUpload = editable && upload !== undefined
  const atLimit = files.length >= field.max

  const removeFile = (file: RecordTailAttachmentDraft) => {
    const nextFiles = files.filter((item) => item.id !== file.id)
    if (file.staged && remove !== undefined) {
      void (async () => {
        try {
          const result = await remove(file.id)
          if (!result.ok) {
            setError(result.error.message)
            return
          }
          setError(undefined)
          onChange(nextFiles)
        } catch {
          setError("文件删除失败，请重试")
        }
      })()
      return
    }
    setError(undefined)
    onChange(nextFiles)
  }

  const addFiles = async (selected: readonly File[]) => {
    if (upload === undefined) return
    const remaining = field.max - files.length
    const accepted = selected.slice(0, Math.max(remaining, 0))
    if (selected.length > accepted.length) setError(`${field.label}最多 ${field.max} 个`)
    else setError(undefined)
    if (accepted.length === 0) {
      if (inputRef.current !== null) inputRef.current.value = ""
      return
    }
    setUploading(true)
    try {
      const uploaded: RecordTailAttachmentDraft[] = []
      for (const file of accepted) {
        try {
          const result = await upload(field, file)
          if (!result.ok) {
            setError(result.error.message)
            continue
          }
          uploaded.push({ ...result.data, staged: true })
        } catch {
          setError("文件上传失败，请重试")
        }
      }
      if (uploaded.length > 0) onChange([...files, ...uploaded])
    } finally {
      setUploading(false)
      if (inputRef.current !== null) inputRef.current.value = ""
    }
  }

  return (
    <div className="space-y-2">
      {field.kind === "image" ? (
        <NoticeImageWall
          camera={camera}
          label={`${field.label}：`}
          max={field.max}
          images={files}
          editable={editable}
          upload={canUpload ? (file: File) => upload(field, file) : undefined}
          preview={api?.preview}
          onUploaded={(uploaded) => {
            onChange([
              ...files,
              ...uploaded.map((image) => ({ ...image, staged: true })),
            ])
          }}
          onRemove={(imageId) => {
            const target = files.find((file) => file.id === imageId)
            if (target !== undefined) removeFile(target)
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {canUpload ? (
              <input
                ref={inputRef}
                id={inputId}
                type="file"
                accept={FILE_ACCEPT}
                multiple
                className="sr-only"
                aria-label={`${field.label}：`}
                disabled={uploading || atLimit}
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? [])
                  if (selected.length > 0) void addFiles(selected)
                }}
              />
            ) : null}
            <Label htmlFor={canUpload ? inputId : undefined} className="ly-body font-medium">
              {field.label}：
            </Label>
            {canUpload ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploading || atLimit}
                onClick={() => inputRef.current?.click()}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                上传文件
              </Button>
            ) : null}
            {camera}
            {atLimit ? (
              <p className="ly-footnote text-muted-foreground">最多 {field.max} 个</p>
            ) : null}
          </div>
          {files.length > 0 ? (
            <ul className="space-y-1">
              {files.map((file) => (
                <RecordFileItem
                  key={file.id}
                  file={file}
                  editable={editable}
                  api={api}
                  onRemove={removeFile}
                />
              ))}
            </ul>
          ) : null}
          {uploading ? <p className="ly-footnote text-muted-foreground">文件上传中…</p> : null}
          {error !== undefined ? (
            <p role="alert" className="ly-footnote text-destructive">
              {error}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}

export interface RecordFormUploadsSectionProps {
  readonly camera?: (field: RecordUploadFieldDef) => React.ReactNode
  readonly fields: readonly RecordUploadFieldDef[]
  readonly draft: RecordFormUploadsDraft
  readonly onChange: (next: RecordFormUploadsDraft) => void
  readonly disabled: boolean
  readonly api?: RecordFormUploadApi
}

/** 新增/编辑弹窗：按字段顺序渲染「<标签>:」+ 文件列表 + 「上传文件」按钮；图片字段复用图片卡片墙。 */
export function RecordFormUploadsSection({
  camera,
  fields,
  draft,
  onChange,
  disabled,
  api,
}: RecordFormUploadsSectionProps) {
  if (fields.length === 0) return null
  return (
    <FormGroup title="专项附件">
      <Grid role="group" aria-label="表单专用上传" min={288} className="p-3">
        {fields.map((field) => (
          <RecordFormFieldUploader
            camera={camera?.(field)}
            key={field.code}
            field={field}
            files={draft[field.code] ?? []}
            editable={!disabled}
            api={api}
            onChange={(files) => onChange({ ...draft, [field.code]: files })}
          />
        ))}
      </Grid>
    </FormGroup>
  )
}

export interface RecordFormUploadsViewProps {
  readonly fields: readonly RecordUploadFieldDef[]
  readonly formUploads?: Readonly<Record<string, readonly NoticeContactFormImage[]>>
  readonly api?: RecordFormUploadApi
}

/** 只读详情：按字段顺序显示已上传文件（可预览/下载，已归档显示目录名）。 */
export function RecordFormUploadsView({
  fields,
  formUploads,
  api,
}: RecordFormUploadsViewProps) {
  const uploaded = fields.filter(field => formUploads?.[field.code]?.length)
  if (uploaded.length === 0) return null
  return (
    <section aria-label="表单专用上传" className="space-y-3 rounded-lg bg-card p-4">
      {uploaded.map((field) => {
        const files = formUploads?.[field.code] ?? []
        return (
          <div key={field.code} className="space-y-1">
            <h4 className="ly-body font-medium">{field.label}：</h4>
            <ul className="space-y-1">
              {files.map((file) => (
                <RecordFileItem
                  key={file.id}
                  file={{ ...file, staged: false }}
                  editable={false}
                  api={api}
                />
              ))}
            </ul>
          </div>
        )
      })}
    </section>
  )
}
