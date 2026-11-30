import { useEffect, useMemo, useState } from "react"
import { Plus, Trash2, Upload } from "lucide-react"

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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

import type { ArchiveApi, ArchiveFileItem, ArchiveFolderNode, ArchivePublication } from "./types"

/** 单文件上限，与后端默认 FILE_MAX_BYTES 一致；后端仍会独立校验。 */
export const ARCHIVE_MAX_UPLOAD_BYTES = 52_428_800

const ALLOWED_EXTENSIONS = new Set(["rar", "zip", "doc", "docx", "pdf", "jpg"])
const ACCEPT_ATTRIBUTE = ".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg"

export interface LeafFolderOption {
  readonly code: string
  readonly label: string
}

/** 目录树 → 叶子目录选项（含一级到叶子的完整路径，顺序与接口一致）。 */
export function leafFolderOptions(folders: readonly ArchiveFolderNode[]): LeafFolderOption[] {
  const options: LeafFolderOption[] = []
  const walk = (nodes: readonly ArchiveFolderNode[], path: readonly string[]) => {
    for (const node of nodes) {
      const nextPath = [...path, node.name]
      if (node.children !== undefined && node.children.length > 0) {
        walk(node.children, nextPath)
      } else {
        options.push({ code: node.code, label: nextPath.join(" / ") })
      }
    }
  }
  walk(folders, [])
  return options
}

/** 按目录代码找到从一级目录到该目录的节点路径；找不到返回 undefined。 */
export function findFolderPath(
  folders: readonly ArchiveFolderNode[],
  code: string,
): ArchiveFolderNode[] | undefined {
  for (const node of folders) {
    if (node.code === code) return [node]
    if (node.children === undefined) continue
    const childPath = findFolderPath(node.children, code)
    if (childPath !== undefined) return [node, ...childPath]
  }
  return undefined
}

export function extensionOfFileName(fileName: string): string | null {
  const index = fileName.lastIndexOf(".")
  if (index <= 0 || index === fileName.length - 1) return null
  const raw = fileName.slice(index + 1).toLowerCase()
  return raw === "jpeg" ? "jpg" : raw
}

/** 前端先按扩展名和大小拦一次；后端仍会独立校验扩展名与文件头。 */
export function validateArchiveFile(file: File): string | undefined {
  const extension = extensionOfFileName(file.name)
  if (extension === null || !ALLOWED_EXTENSIONS.has(extension)) {
    return "只允许上传 rar、zip、doc、docx、pdf、jpg 文件"
  }
  if (file.size === 0) return "文件内容为空"
  if (file.size > ARCHIVE_MAX_UPLOAD_BYTES) return "文件超过 50 MiB 上限"
  return undefined
}

function fileNameWithoutExtension(fileName: string): string {
  const index = fileName.lastIndexOf(".")
  return index > 0 ? fileName.slice(0, index) : fileName
}

export interface ArchiveUploadDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly folders: readonly ArchiveFolderNode[]
  readonly defaultFolderCode: string
  readonly api: ArchiveApi
  readonly onUploaded: (file: ArchiveFileItem) => void
}

export function ArchiveUploadDialog({
  open,
  onOpenChange,
  projectId,
  folders,
  defaultFolderCode,
  api,
  onUploaded,
}: ArchiveUploadDialogProps) {
  const options = leafFolderOptions(folders)
  const initialPath = useMemo(
    () => findFolderPath(folders, defaultFolderCode)?.map((node) => node.code) ?? [],
    [folders, defaultFolderCode],
  )
  const [tab, setTab] = useState<"manual" | "smart">("manual")
  const [file, setFile] = useState<File | null>(null)
  const [fileName, setFileName] = useState("")
  const [folderPath, setFolderPath] = useState<string[]>(initialPath)
  const [publication, setPublication] = useState<ArchivePublication>("internal")
  const [keywords, setKeywords] = useState<string[]>([])
  const [error, setError] = useState<string | undefined>()
  const [submitError, setSubmitError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    setTab("manual")
    setFile(null)
    setFileName("")
    setFolderPath(initialPath)
    setPublication("internal")
    setKeywords([])
    setError(undefined)
    setSubmitError(undefined)
    setSubmitting(false)
  }, [open, initialPath])

  const folderCode = folderPath[folderPath.length - 1] ?? ""
  const selectedLeaf = options.find((option) => option.code === folderCode)
  const folderColumns = useMemo(() => {
    const columns: { level: number; options: readonly ArchiveFolderNode[]; value: string }[] = []
    let siblings: readonly ArchiveFolderNode[] = folders
    for (let level = 0; level <= folderPath.length; level += 1) {
      const value = folderPath[level] ?? ""
      columns.push({ level, options: siblings, value })
      const node = siblings.find((item) => item.code === value)
      if (node?.children === undefined || node.children.length === 0) break
      siblings = node.children
    }
    return columns
  }, [folders, folderPath])

  const updateFolderLevel = (level: number, value: string) => {
    setFolderPath((current) => [...current.slice(0, level), value])
  }

  const handleFileChange = (next: File | null) => {
    setFile(next)
    setSubmitError(undefined)
    if (next === null) {
      setError(undefined)
      return
    }
    const validation = validateArchiveFile(next)
    setError(validation)
    if (validation === undefined) {
      setFileName(fileNameWithoutExtension(next.name))
    }
  }

  const updateKeyword = (index: number, value: string) => {
    setKeywords((current) => current.map((item, itemIndex) => (itemIndex === index ? value : item)))
  }

  const handleSubmit = async () => {
    if (tab === "smart") return
    if (file === null) {
      setError("请选择要上传的文件")
      return
    }
    const fileError = validateArchiveFile(file)
    if (fileError !== undefined) {
      setError(fileError)
      return
    }
    const trimmedName = fileName.trim()
    if (trimmedName.length < 1 || trimmedName.length > 120) {
      setError("文件名称长度须在 1～120 字")
      return
    }
    if (selectedLeaf === undefined) {
      setError("请选择到最末级归档目录")
      return
    }
    const trimmedKeywords = keywords.map((keyword) => keyword.trim())
    if (trimmedKeywords.some((keyword) => keyword.length < 1 || keyword.length > 20)) {
      setError("关键词需填写 1～20 字")
      return
    }
    if (new Set(trimmedKeywords).size > 10) {
      setError("关键词最多 10 个")
      return
    }

    const formData = new FormData()
    formData.append("file", file)
    formData.append("fileName", trimmedName)
    formData.append("folderCode", folderCode)
    formData.append("publication", publication)
    for (const keyword of trimmedKeywords) {
      formData.append("keywords", keyword)
    }

    setSubmitting(true)
    setSubmitError(undefined)
    try {
      const result = await api.upload(projectId, formData)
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>上传资料</DialogTitle>
          <DialogDescription>
            上传时间由系统记录，不需要填写。选择单个文件，前端先按扩展名和大小校验，后端仍会独立校验。
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(value) => setTab(value === "smart" ? "smart" : "manual")}>
          <TabsList aria-label="上传方式">
            <TabsTrigger value="manual">手动上传</TabsTrigger>
            <TabsTrigger value="smart">智能上传</TabsTrigger>
          </TabsList>

          <TabsContent value="manual" className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="archive-upload-file">选择文件</Label>
              <Input
                id="archive-upload-file"
                type="file"
                accept={ACCEPT_ATTRIBUTE}
                disabled={submitting}
                onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
              />
              <p className="text-xs text-muted-foreground">允许 rar、zip、doc、docx、pdf、jpg，单个不超过 50 MiB。</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="archive-upload-name">文件名称</Label>
              <Input
                id="archive-upload-name"
                value={fileName}
                disabled={submitting}
                onChange={(event) => setFileName(event.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label>归档路径</Label>
              <div className="flex flex-col gap-2">
                {folderColumns.map((column) => {
                  const selectedNode = column.options.find(
                    (option) => option.code === column.value,
                  )
                  return (
                    <Select<string>
                      key={column.level}
                      value={column.value}
                      items={column.options.map((option) => ({
                        value: option.code,
                        label: option.name,
                      }))}
                      onValueChange={(value) => updateFolderLevel(column.level, value ?? "")}
                    >
                      <SelectTrigger
                        aria-label={`归档路径 第 ${column.level + 1} 级`}
                        className="w-full"
                        disabled={submitting}
                      >
                        <SelectValue>{selectedNode?.name ?? "请选择目录"}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {column.options.map((option) => (
                          <SelectItem key={option.code} value={option.code}>
                            {option.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                只能上传到最末级目录。当前路径：{selectedLeaf?.label ?? "未选择"}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="archive-upload-publication">公开方式</Label>
              <Select<string>
                value={publication}
                items={[
                  { value: "public", label: "公开" },
                  { value: "internal", label: "内部" },
                  { value: "specific", label: "特定（待接入）" },
                ]}
                onValueChange={(value) => setPublication(value === "public" ? "public" : "internal")}
              >
                <SelectTrigger id="archive-upload-publication" className="w-full" disabled={submitting}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="public">公开</SelectItem>
                  <SelectItem value="internal">内部</SelectItem>
                  <SelectItem value="specific" disabled>
                    特定（待接入）
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>关键词</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={submitting || keywords.length >= 10}
                  onClick={() => setKeywords((current) => [...current, ""])}
                >
                  <Plus aria-hidden="true" />
                  添加关键词
                </Button>
              </div>
              {keywords.length === 0 ? (
                <p className="text-xs text-muted-foreground">可不填，最多 10 个，每个 1～20 字。</p>
              ) : (
                <ul className="space-y-2">
                  {keywords.map((keyword, index) => (
                    <li key={index} className="flex items-center gap-2">
                      <Input
                        aria-label={`关键词 ${index + 1}`}
                        value={keyword}
                        disabled={submitting}
                        onChange={(event) => updateKeyword(index, event.target.value)}
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`删除关键词 ${index + 1}`}
                        disabled={submitting}
                        onClick={() => setKeywords((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {error ? (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            {submitError ? (
              <p className="text-xs text-destructive" role="alert">
                {submitError}
              </p>
            ) : null}
          </TabsContent>

          <TabsContent value="smart" className="pt-2">
            <div className="rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground">
              智能上传（待接入）：立达通过 AI 识别资料内容，识别结果的字段与交互形态未获取，本版本先不开放。
            </div>
          </TabsContent>
        </Tabs>

        <DialogFooter>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={submitting || tab === "smart"}>
            <Upload aria-hidden="true" />
            确认上传
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}