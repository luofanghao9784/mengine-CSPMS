import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { useEffect, useMemo, useState } from "react"
import { Upload } from "lucide-react"

import {
  KNOWLEDGE_ACCEPT_ATTRIBUTE,
  KNOWLEDGE_ALLOWED_EXTENSION_LIST,
  validateKnowledgeFile,
} from "@/components/knowledge/knowledge-file-types"
import type { KnowledgeFileItem, KnowledgeFolderNode } from "@/components/knowledge/types"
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

import type { PlatformKnowledgeApi } from "./platform-knowledge-api"

const ACCEPT_ATTRIBUTE = KNOWLEDGE_ACCEPT_ATTRIBUTE

export interface PlatformKnowledgeUploadDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly folders: readonly KnowledgeFolderNode[]
  readonly defaultFolderCode: string
  readonly api: PlatformKnowledgeApi
  readonly onUploaded: (file: KnowledgeFileItem) => void
}

function fileNameWithoutExtension(fileName: string): string {
  const index = fileName.lastIndexOf(".")
  return index > 0 ? fileName.slice(0, index) : fileName
}

/**
 * F-92 平台知识库上传弹窗。
 *
 * 立达平台上传弹窗只有「归档路径 / 文件 / 文件名」三项（规格 §6.12），
 * 不暴露公开方式；公开方式由后端默认值保存，平台详情仍按公司知识库口径展示。
 */
export function PlatformKnowledgeUploadDialog({
  open,
  onOpenChange,
  folders,
  defaultFolderCode,
  api,
  onUploaded,
}: PlatformKnowledgeUploadDialogProps) {
  const folderOptions = folders.map((folder) => ({
    value: folder.code,
    label: folder.code === "kb270" ? `${folder.name} · 全部公司可见` : folder.name,
  }))
  const initialFolderCode = useMemo(() => {
    const current = folders.find((folder) => folder.code === defaultFolderCode)
    return current?.code ?? folders[0]?.code ?? ""
  }, [defaultFolderCode, folders])

  const [file, setFile] = useState<File | null>(null)
  const [fileName, setFileName] = useState("")
  const [folderCode, setFolderCode] = useState(initialFolderCode)
  const [error, setError] = useState<string | undefined>()
  const [submitError, setSubmitError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)
  const { requestClose, discardDialog } = useFormDismiss({
    open,
    dirty: file !== null || fileName !== "" || folderCode !== initialFolderCode,
    busy: submitting,
    onClose: () => onOpenChange(false),
  })


  useEffect(() => {
    if (!open) return
    setFile(null)
    setFileName("")
    setFolderCode(initialFolderCode)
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

  const handleSubmit = async () => {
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
      document.getElementById("platform-knowledge-upload-name")?.focus()
      setError("文件名称长度须在 1～120 字")
      return
    }
    if (folderCode.length === 0) {
      setError("请选择归档目录")
      return
    }

    const formData = new FormData()
    formData.append("file", file)
    formData.append("fileName", trimmedName)
    formData.append("folderCode", folderCode)

    setSubmitting(true)
    setSubmitError(undefined)
    try {
      const result = await api.upload(formData)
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
            <Label data-required htmlFor="platform-knowledge-upload-folder">归档路径</Label>
            <Select<string>
              value={folderCode}
              items={folderOptions}
              onValueChange={(value) => setFolderCode(value ?? "")}
            >
              <SelectTrigger
                id="platform-knowledge-upload-folder"
                className="w-full"
                disabled={submitting}
              >
                <SelectValue placeholder="请选择归档目录" />
              </SelectTrigger>
              <SelectContent>
                {folderOptions.map((folder) => (
                  <SelectItem key={folder.value} value={folder.value}>
                    {folder.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label data-required htmlFor="platform-knowledge-upload-file">文件</Label>
            <Input
              id="platform-knowledge-upload-file"
              aria-required
              type="file"
              accept={ACCEPT_ATTRIBUTE}
              disabled={submitting}
              onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
            />
            <p className="ly-footnote text-muted-foreground">
              允许 {KNOWLEDGE_ALLOWED_EXTENSION_LIST}，单个不超过 50 MiB。
            </p>
          </div>

          <div className="space-y-1">
            <Label data-required htmlFor="platform-knowledge-upload-name">文件名</Label>
            <Input
              id="platform-knowledge-upload-name"
              aria-required
              value={fileName}
              placeholder="请输入文件名"
              disabled={submitting}
              onChange={(event) => setFileName(event.target.value)}
            />
          </div>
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
          <Button type="button" onClick={() => void handleSubmit()} disabled={submitting}>
            <Upload aria-hidden="true" />
            上传
          </Button>
        </DialogFooter>
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}