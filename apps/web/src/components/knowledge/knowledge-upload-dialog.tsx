import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { useEffect, useMemo, useState } from "react"
import { Upload } from "lucide-react"

import {
  KNOWLEDGE_ACCEPT_ATTRIBUTE,
  KNOWLEDGE_ALLOWED_EXTENSION_LIST,
  validateKnowledgeFile,
} from "@/components/knowledge/knowledge-file-types"
import { Button } from "@/components/ui/button"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import {
  KNOWLEDGE_PUBLICATION_OPTIONS,
  type KnowledgeApi,
  type KnowledgeFileItem,
  type KnowledgeFolderNode,
  type KnowledgePublication,
  type KnowledgeScope,
} from "./types"

const PLATFORM_FOLDER_NAME = "平台知识库（国标）"
const PROJECT_UPLOAD_FOLDER_NAME = "项目上报文件"

export interface KnowledgeUploadDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly scope: KnowledgeScope
  readonly folders: readonly KnowledgeFolderNode[]
  readonly defaultFolderCode: string
  readonly api: KnowledgeApi
  readonly onUploaded: (file: KnowledgeFileItem) => void
}

function fileNameWithoutExtension(fileName: string): string {
  const index = fileName.lastIndexOf(".")
  return index > 0 ? fileName.slice(0, index) : fileName
}

export function KnowledgeUploadDialog({
  open,
  onOpenChange,
  scope,
  folders,
  defaultFolderCode,
  api,
  onUploaded,
}: KnowledgeUploadDialogProps) {
  const isCompany = scope.kind === "company"
  const uploadFolders = useMemo(() => folders.filter((folder) => !folder.readOnly), [folders])
  const projectFolder = folders.find((folder) => folder.name === PROJECT_UPLOAD_FOLDER_NAME)
  const initialFolderCode = useMemo(() => {
    if (!isCompany) return projectFolder?.code ?? ""
    const current = uploadFolders.find((folder) => folder.code === defaultFolderCode)
    return current?.code ?? uploadFolders[0]?.code ?? ""
  }, [defaultFolderCode, isCompany, projectFolder?.code, uploadFolders])

  const [file, setFile] = useState<File | null>(null)
  const [fileName, setFileName] = useState("")
  const [folderCode, setFolderCode] = useState(initialFolderCode)
  const [publication, setPublication] = useState<KnowledgePublication>("kb_normal")
  const [error, setError] = useState<string | undefined>()
  const [submitError, setSubmitError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)
  const { requestClose, discardDialog } = useFormDismiss({
    open,
    dirty: file !== null || fileName !== "" || folderCode !== initialFolderCode || publication !== "kb_normal",
    busy: submitting,
    onClose: () => onOpenChange(false),
  })


  useEffect(() => {
    if (!open) return
    setFile(null)
    setFileName("")
    setFolderCode(initialFolderCode)
    setPublication("kb_normal")
    setError(undefined)
    setSubmitError(undefined)
    setSubmitting(false)
  }, [open, initialFolderCode])

  const handleFileChange = (next: File | null) => {
    setFile(next)
    setSubmitError(undefined)
    if (next === null) {
      setError(undefined)
      return
    }
    const validation = validateKnowledgeFile(next)
    setError(validation)
    if (validation === undefined) setFileName(fileNameWithoutExtension(next.name))
  }

  const missingProjectFolder = !isCompany && projectFolder === undefined

  const handleSubmit = async () => {
    if (missingProjectFolder) {
      setSubmitError("未找到「项目上报文件」目录，请刷新后重试")
      return
    }
    if (file === null) {
      setError("请选择文件")
      return
    }
    const fileError = validateKnowledgeFile(file)
    if (fileError !== undefined) {
      setError(fileError)
      return
    }
    const trimmedName = fileName.trim()
    if (trimmedName.length < 1 || trimmedName.length > 120) {
      document.getElementById("knowledge-upload-name")?.focus()
      setError("文件名称长度须在 1～120 字")
      return
    }
    if (isCompany && folderCode.length === 0) {
      setError("请选择归档目录")
      return
    }

    const formData = new FormData()
    formData.append("file", file)
    formData.append("fileName", trimmedName)
    if (isCompany) {
      formData.append("folderCode", folderCode)
      formData.append("publication", publication)
    }

    setSubmitting(true)
    setSubmitError(undefined)
    try {
      const result = await api.upload(scope, formData)
      if (result.ok) {
        onUploaded(result.data)
        onOpenChange(false)
        return
      }
      setSubmitError(result.error.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) requestClose() }}>
      <DialogContent kind="form">
        <DialogHeader>
          <DialogTitle>文档上传</DialogTitle>
          <DialogDescription>
            每次上传一个文件，上传时间由系统记录。
          </DialogDescription>
        </DialogHeader>

        <div className="cspms-form-section space-y-3">
          <div className="space-y-1">
            <Label data-required htmlFor="knowledge-upload-file">文件</Label>
            <Input
              id="knowledge-upload-file"
              aria-required
              type="file"
              accept={KNOWLEDGE_ACCEPT_ATTRIBUTE}
              disabled={submitting}
              onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
            />
            <p className="ly-footnote text-muted-foreground">
              允许 {KNOWLEDGE_ALLOWED_EXTENSION_LIST}，单个不超过 50 MiB。
            </p>
          </div>

          <div className="space-y-1">
            <Label data-required htmlFor="knowledge-upload-name">文件名</Label>
            <Input
              id="knowledge-upload-name"
              aria-required
              value={fileName}
              placeholder="请输入文件名"
              disabled={submitting}
              onChange={(event) => setFileName(event.target.value)}
            />
          </div>

          <div className="space-y-1">
            <Label data-required htmlFor="knowledge-upload-folder">{isCompany ? "归档路径" : "归档路径："}</Label>
            {isCompany ? (
              <>
                <Select<string>
                  value={folderCode}
                  items={[
                    ...uploadFolders.map((folder) => ({ value: folder.code, label: folder.name })),
                    { value: "kb270", label: `${PLATFORM_FOLDER_NAME}（平台维护，只读）` },
                  ]}
                  onValueChange={(value) => setFolderCode(value ?? "")}
                >
                  <SelectTrigger id="knowledge-upload-folder" className="w-full" disabled={submitting}>
                    <SelectValue placeholder="请选择归档目录" />
                  </SelectTrigger>
                  <SelectContent>
                    {uploadFolders.map((folder) => (
                      <SelectItem key={folder.code} value={folder.code}>
                        {folder.name}
                      </SelectItem>
                    ))}
                    <SelectItem value="kb270" disabled>
                      {PLATFORM_FOLDER_NAME}（平台维护，只读）
                    </SelectItem>
                  </SelectContent>
                </Select>
              </>
            ) : (
              <>
                <Input
                  id="knowledge-upload-folder"
                  value={projectFolder?.name ?? PROJECT_UPLOAD_FOLDER_NAME}
                  readOnly
                  disabled
                />
                {missingProjectFolder ? (
                  <p className="ly-footnote text-destructive" role="alert">
                    未找到「{PROJECT_UPLOAD_FOLDER_NAME}」目录，请刷新后重试
                  </p>
                ) : null}
              </>
            )}
          </div>

          {isCompany ? (
            <div className="space-y-1">
              <Label htmlFor="knowledge-upload-publication">公开方式</Label>
              <Select<string>
                value={publication}
                items={KNOWLEDGE_PUBLICATION_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                onValueChange={(value) => {
                  const matched = KNOWLEDGE_PUBLICATION_OPTIONS.find((option) => option.value === value)
                  if (matched !== undefined) setPublication(matched.value)
                }}
              >
                <SelectTrigger id="knowledge-upload-publication" className="w-full" disabled={submitting}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KNOWLEDGE_PUBLICATION_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
        </div>

        {error ? (
          <p className="ly-footnote text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        {submitError ? (
          <p className="ly-footnote text-destructive" role="alert">
            {submitError}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" type="button" onClick={requestClose}>
            取消
          </Button>
          <Button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || missingProjectFolder}
          >
            <Upload aria-hidden="true" />
            确认上传
          </Button>
        </DialogFooter>
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}