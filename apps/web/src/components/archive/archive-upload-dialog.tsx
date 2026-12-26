import { Button, FileItem, Grid, IconButton, Notice, Segmented, Upload } from "@lanyun/ui"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { useEffect, useMemo, useRef, useState } from "react"
import { Plus, Trash2 } from "lucide-react"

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

import { PublicationFields, internalOnly } from "./archive-publication"
import type { ArchiveApi, ArchiveFileItem, ArchiveFolderNode, ArchiveSuggestion } from "./types"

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
  if (extension === "xlsx" || extension === "xls") {
    return "此处不接收 Excel 文件。项目台账请在「台账查询」中选择「生成 Excel 并归档」。"
  }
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
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [remark, setRemark] = useState("")
  const [fileName, setFileName] = useState("")
  const [folderPath, setFolderPath] = useState<string[]>(initialPath)
  const [sharing, setSharing] = useState(internalOnly)
  const [suggestion, setSuggestion] = useState<ArchiveSuggestion>()
  const [analyzing, setAnalyzing] = useState(false)
  const [analysisError, setAnalysisError] = useState("")
  const [keywords, setKeywords] = useState<string[]>([])
  const [error, setError] = useState<string | undefined>()
  const [submitError, setSubmitError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)
  const dirty = file !== null || remark !== "" || fileName !== "" || keywords.length > 0 ||
    folderPath.join("/") !== initialPath.join("/") || sharing.publication !== internalOnly.publication
  const { requestClose, discardDialog } = useFormDismiss({
    open,
    dirty,
    busy: submitting,
    onClose: () => onOpenChange(false),
  })


  useEffect(() => {
    if (!open) return
    setTab("manual")
    setFile(null)
    setRemark("")
    setFileName("")
    setFolderPath(initialPath)
    setSharing(internalOnly)
    setKeywords([])
    setError(undefined)
    setSubmitError(undefined)
    setSubmitting(false)
  }, [open, initialPath])

  useEffect(() => {
    setSuggestion(undefined)
    setAnalysisError("")
    setAnalyzing(false)
    if (!open || tab !== "smart" || !file || validateArchiveFile(file) || !api.analyze) return
    let current = true
    setAnalyzing(true)
    setFolderPath([])
    setKeywords([])
    void api.analyze(projectId, file).then((result) => {
      if (!current) return
      setAnalyzing(false)
      if (!result.ok) {
        setAnalysisError(result.error.message)
        return
      }
      const suggestion = result.data
      setSuggestion(suggestion)
      if (suggestion.folderCode) {
        const path = findFolderPath(folders, suggestion.folderCode)
        setFolderPath(path?.map((node) => node.code) ?? [])
        setKeywords(suggestion.keywords)
      }
    })
    return () => { current = false }
  }, [api, open, file, folders, projectId, tab])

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
    if (!next) setFileName("")
    setSubmitError(undefined)
    if (next === null) {
      setError(undefined)
      return
    }
    const validation = validateArchiveFile(next)
    setError(validation)
    setFileName(validation ? "" : fileNameWithoutExtension(next.name))
  }

  const updateKeyword = (index: number, value: string) => {
    setKeywords((current) => current.map((item, itemIndex) => (itemIndex === index ? value : item)))
  }

  const fileError = file ? validateArchiveFile(file) : undefined

  const handleSubmit = async () => {
    if (analyzing || submitting) return
    if (file === null) {
      setError("请选择要上传的文件")
      return
    }
    if (fileError !== undefined) {
      setError(fileError)
      return
    }
    const trimmedName = fileName.trim()
    if (trimmedName.length < 1 || trimmedName.length > 120) {
      document.getElementById("archive-upload-name")?.focus()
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

    if (sharing.publication === "specific" && sharing.sharedPartyIds.length === 0) {
      setError("请选择接收单位")
      return
    }
    const formData = new FormData()
    formData.append("file", file)
    formData.append("fileName", trimmedName)
    if (remark.trim()) formData.append("remark", remark.trim())
    formData.append("folderCode", folderCode)
    formData.append("publication", sharing.publication)
    if (sharing.publication === "specific") formData.append("sharedPartyIds", sharing.sharedPartyIds.join(","))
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
    } catch {
      setSubmitError("未确认上传结果，请先刷新归档列表核对文件。")
    } finally {
      setSubmitting(false)
    }
  }

  const duplicate = suggestion && (suggestion.sameContent > 0 || suggestion.sameName > 0)
  const actions = (
    <DialogFooter>
      <Button size="lg" disabled={submitting} onClick={requestClose}>取消</Button>
      <Button
        variant="primary"
        size="lg"
        loading={submitting}
        onClick={() => void handleSubmit()}
        disabled={analyzing || (tab === "smart" && !file)}
      >
        确认上传
      </Button>
    </DialogFooter>
  )

  const form = (
    <>
      <Segmented
        role="tabs"
        label="上传方式"
        items={[{ value: "manual", label: "手动上传" }, { value: "smart", label: "智能上传" }]}
        value={tab}
        onChange={(value) => setTab(value === "smart" ? "smart" : "manual")}
      />
      <div className="space-y-3" aria-busy={submitting || undefined}>
          {tab === "smart" && (
            <div className="upload-analysis" data-busy={analyzing}>
              <Notice
                tone={analysisError || duplicate ? "amber" : "blue"}
                title={analyzing ? "正在识别目录并检查重复文件…" :
                  analysisError ? `${analysisError}，可手动选择目录。` :
                  !suggestion ? "按文件名和正文推荐目录，确认后才会归档。" :
                  suggestion.folderCode ? `已根据${suggestion.source}推荐目录和关键词，可在下方修改。` :
                  "未能确定归档位置，请手动选择目录。"}
              >
                {duplicate && (
                  <>已有 {suggestion.sameName} 份同名资料、{suggestion.sameContent} 份相同内容。继续上传会保留原件。</>
                )}
              </Notice>
            </div>
          )}
          <div
            className="cspms-form-section space-y-2"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              if (submitting) return
              const files = event.dataTransfer.files
              if (files.length !== 1) {
                handleFileChange(null)
                setError("请一次拖入一个文件")
                return
              }
              handleFileChange(files[0] ?? null)
            }}
          >
            <input
              ref={fileInput}
              hidden
              aria-label="选择文件"
              aria-describedby="archive-file-help"
              aria-invalid={Boolean(fileError)}
              aria-required
              type="file"
              accept={ACCEPT_ATTRIBUTE}
              disabled={submitting}
              onChange={(event) => {
                handleFileChange(event.currentTarget.files?.[0] ?? null)
                event.currentTarget.value = ""
              }}
            />
            <Upload
              layout="row"
              title="点击或拖入文件"
              hint={<span id="archive-file-help">允许 rar、zip、doc、docx、pdf、jpg，单个不超过 50 MiB。</span>}
              action={file ? "重新选择" : "选择文件"}
              onClick={() => fileInput.current?.click()}
            />
            {file && (
              <FileItem name={file.name} onRemove={submitting ? undefined : () => handleFileChange(null)} />
            )}
            {error && (!file || fileError) && (
              <p className="ly-footnote text-destructive" role="alert">{error}</p>
            )}
          </div>

          <Grid min={236} className="cspms-form-section cspms-field-grid">
            <div className="space-y-1">
              <Label data-required htmlFor="archive-upload-name">文件名称</Label>
              <Input
                id="archive-upload-name"
                aria-required
                value={fileName}
                disabled={submitting}
                onChange={(event) => setFileName(event.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="archive-upload-remark">备注</Label>
              <Input id="archive-upload-remark" value={remark} maxLength={500} disabled={submitting}
                onChange={(event) => setRemark(event.target.value)} />
            </div>
          </Grid>

          <div className="cspms-form-section space-y-2">
            <Label data-required>归档路径</Label>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,144px),1fr))] gap-2">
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
                      disabled={submitting || analyzing}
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
            {folderPath.length > 0 && (
              <p className="ly-footnote text-muted-foreground">
                {selectedLeaf ? `当前路径：${selectedLeaf.label}` : "请选择到最末级归档目录"}
              </p>
            )}
          </div>

          <PublicationFields api={api} projectId={projectId} value={sharing} onChange={setSharing} disabled={submitting} />

          <div className="cspms-form-section space-y-2">
            <div className="flex items-center justify-between">
              <Label>关键词</Label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting || analyzing || keywords.length >= 10}
                onClick={() => setKeywords((current) => [...current, ""])}
              >
                <Plus size={14} strokeWidth={1.6} aria-hidden="true" />
                添加关键词
              </Button>
            </div>
            {keywords.length > 0 && (
              <p className="ly-footnote text-muted-foreground">最多 10 个，每个 1～20 字</p>
            )}
            {keywords.length > 0 && (
              <ul className="space-y-2">
                {keywords.map((keyword, index) => (
                  <li key={index} className="flex items-center gap-2">
                    <Input
                      aria-label={`关键词 ${index + 1}`}
                      value={keyword}
                      disabled={submitting || analyzing}
                      onChange={(event) => updateKeyword(index, event.target.value)}
                    />
                    <IconButton
                      size="sm"
                      label={`删除关键词 ${index + 1}`}
                      disabled={submitting || analyzing}
                      onClick={() => setKeywords((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                    >
                      <Trash2 size={14} strokeWidth={1.6} aria-hidden="true" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && file && !fileError ? (
            <p className="ly-footnote text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {submitError ? (
            <p className="ly-footnote text-destructive" role="alert">
              {submitError}
            </p>
          ) : null}
      </div>

      {discardDialog}
    </>
  )

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) requestClose() }}>
      <DialogContent kind="form" className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>上传资料</DialogTitle>
          <DialogDescription>上传时间由系统记录。</DialogDescription>
        </DialogHeader>
        {form}
        {actions}
      </DialogContent>
    </Dialog>
  )
}
