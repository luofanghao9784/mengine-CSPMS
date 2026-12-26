import { ActionMenu } from "@/components/business/action-menu"
import { FormGroup, Grid, Switch } from "@lanyun/ui"
import { useEffect, useMemo, useRef, useState } from "react"
import { Upload } from "lucide-react"

import { validateArchiveFile } from "@/components/archive/archive-upload-dialog"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogValues } from "@/components/form-dialog/types"
import { isOfficeFileName, OfficeEditButton } from "@/components/archive/office-editor"
import { canPreviewFile, ArchivePreview } from "@/components/archive/archive-preview"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ChoiceSegments } from "@/components/ui/radio-group"

import type {
  HazardAttachment,
  HazardCategory,
  HazardDetail,
  HazardPayload,
  HazardStatus,
  HazardUploadedFile,
  HazardsApi,
} from "./types"
import { HAZARD_STATUS_OPTIONS, HAZARD_UPLOAD_ITEMS } from "./types"

const EMPTY_VALUES: FormDialogValues = {
  category: "",
  content: "",
  isSuperDanger: "false",
  part: "",
  description: "",
  constructionPlanName: "",
  approvalUnit: "",
  approvalTime: "",
  reviewer: "",
  auditConclusion: "",
  argumentSituation: "",
  reviewStatus: "",
  declarationDate: "",
  isPass: "",
  passingTime: "",
  status: "0",
}

const FIELDS: readonly FormDialogField[] = [
  { id: "category", groupId: "info", label: "危大工程名称", type: "select", required: true },
  { id: "isSuperDanger", groupId: "info", label: "是否超危大工程", type: "custom", required: true },
  { id: "content", groupId: "info", label: "危大工程内容", type: "select", required: true },
  { id: "part", groupId: "info", label: "危大工程部位", required: true },
  {
    id: "description",
    groupId: "info",
    label: "危大工程规模/工程特点/特征描述",
    type: "textarea",
  },
  { id: "constructionPlanName", groupId: "plan", label: "专项施工方案名称" },
  { id: "approvalUnit", groupId: "plan", label: "专项施工方案报审单位" },
  { id: "approvalTime", groupId: "plan", label: "专项施工方案报审日期", type: "date" },
  { id: "reviewer", groupId: "plan", label: "监理审核人员" },
  { id: "auditConclusion", groupId: "plan", label: "专项施工方案审核结论", type: "textarea" },
  {
    id: "argumentSituation",
    groupId: "plan",
    label: "需验证的专项施工方案专家论证情况",
    type: "textarea",
  },
  { id: "reviewStatus", groupId: "review", label: "需业主审批的审核情况", fullWidth: true },
  { id: "declarationDate", groupId: "review", label: "申报日期", type: "date", required: true },
  { id: "isPass", groupId: "review", label: "是否审核通过", type: "custom" },
  { id: "passingTime", groupId: "review", label: "审核通过时间", type: "date" },
  { id: "status", groupId: "review", label: "状态", type: "select" },
]

const GROUPS = [
  { id: "info", title: "记录信息" },
  { id: "plan", title: "专项施工方案" },
  { id: "review", title: "审批情况" },
]

function contentIndex(category: HazardCategory | undefined, content: string): string {
  if (category === undefined) return ""
  const index = category.items.findIndex((item) => item.content === content)
  return index < 0 ? "" : String(index)
}

function valuesFromDetail(detail: HazardDetail, categories: readonly HazardCategory[]): FormDialogValues {
  const category = categories.find((item) => item.value === detail.category)
  return {
    category: String(detail.category),
    content: contentIndex(category, detail.content),
    isSuperDanger: String(detail.isSuperDanger),
    part: detail.part,
    description: detail.description ?? "",
    constructionPlanName: detail.constructionPlanName ?? "",
    approvalUnit: detail.approvalUnit ?? "",
    approvalTime: detail.approvalTime ?? "",
    reviewer: detail.reviewer ?? "",
    auditConclusion: detail.auditConclusion ?? "",
    argumentSituation: detail.argumentSituation ?? "",
    reviewStatus: detail.reviewStatus ?? "",
    declarationDate: detail.declarationDate,
    isPass: detail.isPass === null ? "" : String(detail.isPass),
    passingTime: detail.passingTime ?? "",
    status: String(detail.status),
  }
}

function attachmentsFromDetail(detail: HazardDetail | undefined): Record<string, HazardAttachment> {
  const result: Record<string, HazardAttachment> = {}
  for (const attachment of detail?.attachments ?? []) {
    result[attachment.uploadItem] = attachment
  }
  return result
}

function uploadedToAttachment(file: HazardUploadedFile): HazardAttachment {
  return {
    uploadItem: file.uploadItem,
    fileId: file.id,
    fileName: file.fileName,
    originalName: file.originalName,
    extension: file.extension,
    sizeBytes: file.sizeBytes,
    uploadedAt: file.uploadedAt,
  }
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

function dateOrNull(value: string): string | null {
  return value.length === 0 ? null : value
}

export interface HazardFormDialogProps {
  readonly canPreview?: boolean
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly mode: "create" | "edit"
  readonly categories: readonly HazardCategory[]
  readonly detail?: HazardDetail
  readonly api: HazardsApi
  readonly onSaved: (detail: HazardDetail) => void
}

/** 添加/修改记录弹窗：字段顺序与立达一致，附件按材料类型上传到资料域。 */
export function HazardFormDialog({
  canPreview,
  open,
  onOpenChange,
  projectId,
  mode,
  categories,
  detail,
  api,
  onSaved,
}: HazardFormDialogProps) {
  const initialValues = useMemo(
    () => (detail === undefined ? EMPTY_VALUES : valuesFromDetail(detail, categories)),
    [categories, detail],
  )
  const initialAttachments = useMemo(() => attachmentsFromDetail(detail), [detail])
  const [values, setValues] = useState<FormDialogValues>(initialValues)
  const [attachments, setAttachments] = useState<Record<string, HazardAttachment>>(initialAttachments)
  const [error, setError] = useState<string | undefined>()
  const [uploading, setUploading] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)
  /** 本次弹窗里上传、尚未保存（staging）的文件 id；取消/关闭/替换时删除。 */
  const pendingUploadIds = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!open) return
    pendingUploadIds.current = new Set()
    setValues(initialValues)
    setAttachments(initialAttachments)
    setError(undefined)
    setUploading(undefined)
    setSubmitting(false)
  }, [open, initialValues, initialAttachments])

  const deletePendingUpload = async (fileId: string): Promise<void> => {
    try {
      const result = await api.deleteUpload(projectId, fileId)
      if (!result.ok) {
        console.warn("危大附件暂存清理失败", result.error.message)
        return
      }
      pendingUploadIds.current.delete(fileId)
    } catch (error) {
      console.warn("危大附件暂存清理失败", error)
    }
  }

  /** 取消/关闭弹窗：逐个删除本次上传但未保存的文件，失败不阻塞关闭。 */
  const discardPendingUploads = () => {
    const fileIds = [...pendingUploadIds.current]
    pendingUploadIds.current.clear()
    for (const fileId of fileIds) {
      void deletePendingUpload(fileId)
    }
  }

  const selectedCategory = categories.find((item) => String(item.value) === values.category)

  const fieldOptions = useMemo(() => {
    const options: Record<string, { value: string; label: string }[]> = {
      category: categories.map((item) => ({ value: String(item.value), label: item.name })),
      content: (selectedCategory?.items ?? []).map((item, index) => ({
        value: String(index),
        label: item.content,
      })),
      status: [...HAZARD_STATUS_OPTIONS],
    }
    return options
  }, [categories, selectedCategory])

  const handleFieldChange = (fieldId: string, value: string) => {
    setValues((current) => {
      if (fieldId === "category") {
        return { ...current, category: value, content: "" }
      }
      if (fieldId === "content") {
        const index = Number(value)
        const item = selectedCategory?.items[index]
        return item === undefined
          ? { ...current, content: value }
          : { ...current, content: value, isSuperDanger: String(item.isSuperDanger) }
      }
      return { ...current, [fieldId]: value }
    })
  }

  const dirty = useMemo(
    () =>
      JSON.stringify(values) !== JSON.stringify(initialValues) ||
      JSON.stringify(attachments) !== JSON.stringify(initialAttachments),
    [attachments, initialAttachments, initialValues, values],
  )

  const handleUpload = async (uploadItem: string, file: File | null) => {
    if (file === null || uploading !== undefined) return
    const validation = validateArchiveFile(file)
    if (validation !== undefined) {
      setError(validation)
      return
    }
    setError(undefined)
    setUploading(uploadItem)
    try {
      const previous = attachments[uploadItem]
      const result = await api.uploadAttachment(projectId, uploadItem, file)
      if (result.ok) {
        if (previous !== undefined && pendingUploadIds.current.has(previous.fileId)) {
          // 新文件上传成功后再删本次弹窗里刚上传、尚未保存的旧文件；上传失败时保留旧附件。
          void deletePendingUpload(previous.fileId)
        }
        pendingUploadIds.current.add(result.data.id)
        setAttachments((current) => ({ ...current, [uploadItem]: uploadedToAttachment(result.data) }))
      } else {
        setError(result.error.message)
      }
    } finally {
      setUploading(undefined)
    }
  }

  const handleSave = async () => {
    if (submitting || uploading !== undefined) return false
    const valueOf = (id: string): string => values[id] ?? ""
    if (
      valueOf("category").trim().length === 0 ||
      valueOf("content").trim().length === 0 ||
      valueOf("part").trim().length === 0 ||
      valueOf("declarationDate").trim().length === 0
    ) {
      return false
    }
    const item = selectedCategory?.items[Number(valueOf("content"))]
    if (item === undefined) {
      setError("危大工程内容与所选类别不匹配")
      return false
    }
    const payload: HazardPayload = {
      category: Number(valueOf("category")),
      content: item.content,
      part: valueOf("part").trim(),
      isSuperDanger: valueOf("isSuperDanger") === "true",
      description: textOrNull(valueOf("description")),
      constructionPlanName: textOrNull(valueOf("constructionPlanName")),
      approvalUnit: textOrNull(valueOf("approvalUnit")),
      approvalTime: dateOrNull(valueOf("approvalTime")),
      reviewer: textOrNull(valueOf("reviewer")),
      auditConclusion: textOrNull(valueOf("auditConclusion")),
      argumentSituation: textOrNull(valueOf("argumentSituation")),
      reviewStatus: textOrNull(valueOf("reviewStatus")),
      declarationDate: valueOf("declarationDate"),
      isPass: valueOf("isPass").length === 0 ? null : valueOf("isPass") === "true",
      passingTime: dateOrNull(valueOf("passingTime")),
      status: Number(valueOf("status")) as HazardStatus,
      attachments: Object.values(attachments).map((attachment) => ({
        uploadItem: attachment.uploadItem,
        documentFileId: attachment.fileId,
      })),
    }

    setSubmitting(true)
    setError(undefined)
    try {
      const result =
        mode === "create" || detail === undefined
          ? await api.create(projectId, payload)
          : await api.update(projectId, detail.id, payload)
      if (!result.ok) {
        setError(result.error.message)
        return false
      }
      // 保存成功后 staging 行已转正，本次上传文件不再需要清理。
      pendingUploadIds.current.clear()
      onSaved(result.data)
      return undefined
    } finally {
      setSubmitting(false)
    }
  }

  const renderField = (field: FormDialogField, context: { fieldId: string; readOnly: boolean }) => {
    if (field.id === "isSuperDanger") {
      return (
        <Switch
          id={context.fieldId}
          label={field.label}
          checked={values[field.id] === "true"}
          disabled={submitting}
          onChange={(checked) => handleFieldChange(field.id, String(checked))}
        />
      )
    }
    if (field.id === "isPass") {
      const options = [
        { value: "", label: "未填写" },
        { value: "true", label: "是" },
        { value: "false", label: "否" },
      ]
      return (
        <ChoiceSegments
          id={context.fieldId}
          label={field.label}
          options={options}
          value={values[field.id] ?? ""}
          readOnly={submitting}
          onChange={(value) => handleFieldChange(field.id, value)}
        />
      )
    }
    return undefined
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "create" ? "新增危大工程" : "修改危大工程"}
      description="先选类别，再选危大工程内容。附件将归入对应目录。"
      groups={GROUPS}
      fields={FIELDS.map((field) =>
        fieldOptions[field.id] === undefined ? field : { ...field, options: fieldOptions[field.id] },
      )}
      values={values}
      onFieldChange={handleFieldChange}
      dirty={dirty}
      onCancel={() => {
        discardPendingUploads()
        setValues(initialValues)
        setAttachments(initialAttachments)
        setError(undefined)
      }}
      onDraft={() => undefined}
      submitError={error}
      onSave={handleSave}
      hideDraftAction
      renderField={renderField}
    >
      <FormGroup title="附件">
        <Grid min={288} role="region" aria-label="附件上传" className="cspms-field-grid p-3">
          {HAZARD_UPLOAD_ITEMS.map((item) => {
            const current = attachments[item.key]
            const fileId = `hazard-upload-${item.key}`
            return (
              <div key={item.key} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={fileId}>{item.label}</Label>
                  <Input
                    id={fileId}
                    className="sr-only"
                    tabIndex={-1}
                    type="file"
                    accept=".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"
                    disabled={submitting || uploading !== undefined}
                    onChange={(event) => {
                      void handleUpload(item.key, event.target.files?.[0] ?? null)
                      event.target.value = ""
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`${current ? "替换" : "选择"}${item.label.replace(/上传$/, "")}文件`}
                    disabled={submitting || uploading !== undefined}
                    onClick={() => document.getElementById(fileId)?.click()}
                  >
                    <Upload aria-hidden="true" className="size-3" />
                    {uploading === item.key ? "上传中…" : current ? "替换" : "选择文件"}
                  </Button>
                </div>
                {current && (
                  <div className="flex items-center justify-between gap-2 ly-footnote text-muted-foreground">
                    <span className="min-w-0 flex-1 break-all">
                      {current.fileName}.{current.extension}
                    </span>
                    <ActionMenu keepMounted>
                      {canPreview && canPreviewFile(current.extension) && <ArchivePreview projectId={projectId}
                        file={{ id: current.fileId, fileName: current.fileName, extension: current.extension }} />}
                      {canPreview && pendingUploadIds.current.has(current.fileId) && isOfficeFileName(current.originalName) && (
                        <OfficeEditButton path={"/projects/" + projectId + "/office/hazard"}
                          fileId={current.fileId} name={current.originalName}
                          onSaved={({ fileName, sizeBytes }) => {
                            const extension = fileName.split(".").pop() ?? current.extension
                            setAttachments(state => ({
                              ...state, [item.key]: { ...current, originalName: fileName, extension, sizeBytes },
                            }))
                          }} />
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={submitting || uploading !== undefined}
                        onClick={() =>
                          setAttachments((state) => {
                            const next = { ...state }
                            delete next[item.key]
                            return next
                          })
                        }
                      >
                        移除
                      </Button>
                    </ActionMenu>
                  </div>
                )}
              </div>
            )
          })}
        </Grid>
      </FormGroup>
    </FormDialog>
  )
}
