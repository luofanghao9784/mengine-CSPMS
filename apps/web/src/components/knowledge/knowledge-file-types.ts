import {
  ARCHIVE_MAX_UPLOAD_BYTES,
  extensionOfFileName,
} from "@/components/archive/archive-upload-dialog"

/**
 * F-98b 知识库上传白名单。
 *
 * 与后端 `KNOWLEDGE_FILE_EXTENSIONS` 保持一致；资料归档、危大、事件回复、
 * 记录附件仍使用原来的 rar/zip/doc/docx/pdf/jpg 白名单。
 */
export const KNOWLEDGE_ALLOWED_EXTENSIONS = [
  "rar",
  "zip",
  "doc",
  "docx",
  "pdf",
  "jpg",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "png",
  "gif",
  "bmp",
  "txt",
  "dwg",
  "dxf",
] as const

export type KnowledgeAllowedExtension = (typeof KNOWLEDGE_ALLOWED_EXTENSIONS)[number]

const ALLOWED_EXTENSIONS = new Set<string>(KNOWLEDGE_ALLOWED_EXTENSIONS)

/** `.jpeg` 仍按 jpg 接受，选择器里保留 .jpeg。 */
export const KNOWLEDGE_ACCEPT_ATTRIBUTE =
  ".rar,.zip,.doc,.docx,.pdf,.jpg,.jpeg,.xls,.xlsx,.ppt,.pptx,.png,.gif,.bmp,.txt,.dwg,.dxf"

export const KNOWLEDGE_ALLOWED_EXTENSION_LIST = KNOWLEDGE_ALLOWED_EXTENSIONS.join("、")

export const KNOWLEDGE_ALLOWED_MESSAGE = `只允许上传 ${KNOWLEDGE_ALLOWED_EXTENSION_LIST} 文件`

/** 前端先按扩展名和大小拦一次；后端仍会独立校验扩展名与文件内容。 */
export function validateKnowledgeFile(file: File): string | undefined {
  const extension = extensionOfFileName(file.name)
  if (extension === null || !ALLOWED_EXTENSIONS.has(extension)) {
    return KNOWLEDGE_ALLOWED_MESSAGE
  }
  if (file.size === 0) return "文件内容为空"
  if (file.size > ARCHIVE_MAX_UPLOAD_BYTES) return "文件超过 50 MiB 上限"
  return undefined
}