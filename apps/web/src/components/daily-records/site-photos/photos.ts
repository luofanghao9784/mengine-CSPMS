import { API_BASE_URL, apiRequest, captureTokenGeneration, notifyUnauthorizedForRequest } from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"
import { watermarkDetails } from "./scenes"
import type { NoticeContactFormImage } from "../types"

export interface PhotoContext {
  batchId: string
  project: string
  author: string
  weather: string
}

export interface Scene {
  category: string
  part: string
  subject: string
  extra?: string
  fieldCode?: string
  hazardId?: string | null
}

interface Capture {
  capturedAt: string
  source: "album" | "camera"
  location: string
}

export interface Shot extends Capture {
  original: Blob
}

export interface RecordPhotos extends Scene {
  images: NoticeContactFormImage[]
  date: string
}

export function photoTime(value: string) {
  const timestamp = new Date(value).getTime() + 8 * 60 * 60 * 1000
  return new Date(timestamp).toISOString().slice(0, 19).replace("T", " ")
}

export function photoPath(project: string) {
  return "/projects/" + encodeURIComponent(project) + "/site-photos"
}

async function transfer(project: string, body: FormData) {
  const token = getToken()
  if (!token) throw new Error("请重新登录")
  const generation = captureTokenGeneration()
  const response = await fetch(API_BASE_URL.replace(/\/$/u, "") + photoPath(project), {
    method: "POST",
    body,
    headers: { Authorization: "Bearer " + token },
  }).catch(() => {
    throw new Error("网络中断，请恢复连接后重试")
  })
  if (response.status === 401) notifyUnauthorizedForRequest(generation)
  if (!response.ok) {
    const error = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null
    throw new Error(error?.message || "照片传输失败，请重试")
  }
  return response
}

export async function selectPhotos(
  project: string,
  ids: string[],
  action: "attach" | "archive",
) {
  const result = await apiRequest<{ images: NoticeContactFormImage[] }>(photoPath(project) + "/selection", {
    method: "POST",
    body: { ids, action },
  })
  if (!result.ok) throw new Error(result.error.message)
  return result.data.images
}

function sceneValues(scene: Scene) {
  return {
    category: scene.category,
    part: scene.part.trim(),
    subject: scene.subject.trim(),
    extra: scene.extra?.trim() ?? "",
    fieldCode: scene.fieldCode ?? "",
    hazardId: scene.hazardId || undefined,
  }
}

function jpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("照片生成失败，请重拍"))), "image/jpeg", 0.92)
  })
}

export async function captureFrame(video: HTMLVideoElement) {
  if (!video.videoWidth || !video.videoHeight) throw new Error("相机尚未就绪")
  const canvas = document.createElement("canvas")
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("请使用系统相机")
  ctx.drawImage(video, 0, 0)
  return jpeg(canvas)
}

export function stampLines(info: Omit<PhotoContext, "batchId">, scene: Scene, shot: Capture) {
  return [
    info.project,
    watermarkDetails(scene),
    (shot.source === "album" ? "相册导入" : "现场拍摄") + " · " + info.author + " · " + photoTime(shot.capturedAt),
    shot.source === "camera" ? [shot.location, info.weather].filter(Boolean).join(" · ") : "",
  ].filter(Boolean)
}

// 以照片像素确定水印比例，横竖图均从左下角排版。原文件不经画布重新编码。
export async function stamp(shot: Shot, lines: string[]) {
  const image = await createImageBitmap(shot.original, { imageOrientation: "from-image" })
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  try {
    if (!ctx || Math.min(image.width, image.height) < 160) throw new Error("图片尺寸过小，请重新选择")
    const scale = Math.min(1, 2560 / Math.max(image.width, image.height))
    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  } finally {
    image.close()
  }
  const style = getComputedStyle(document.querySelector(".ly-root") ?? document.documentElement)
  const font = Math.max(8, Math.round(Math.min(canvas.width, canvas.height) / 26))
  const margin = Math.round(font * 0.85)
  const step = Math.ceil(font * 1.42)
  ctx.font = "500 " + font + "px " + style.fontFamily
  const rows: string[] = []
  for (const line of lines) {
    let row = ""
    for (const char of line) {
      if (ctx.measureText(row + char).width > canvas.width - margin * 2) {
        rows.push(row)
        row = ""
      }
      row += char
    }
    if (row) rows.push(row)
  }
  const top = canvas.height - margin - rows.length * step
  if (top < margin) throw new Error("水印过长，请缩短部位或工作名称")
  const backdrop = ctx.createLinearGradient(0, top - step, 0, canvas.height)
  backdrop.addColorStop(0, "transparent")
  backdrop.addColorStop(1 / (rows.length + 1), style.getPropertyValue("--ly-glass-dark-solid").trim())
  ctx.fillStyle = backdrop
  ctx.globalAlpha = 0.8
  ctx.fillRect(0, top - step, canvas.width, canvas.height - top + step)
  ctx.globalAlpha = 1
  ctx.fillStyle = style.getPropertyValue("--ly-on-dark").trim()
  ctx.textBaseline = "middle"
  rows.forEach((line, index) => ctx.fillText(line, margin, top + (index + 0.5) * step))
  return jpeg(canvas)
}

export async function uploadBatch(project: string, info: PhotoContext, scene: Scene, shots: Shot[]) {
  const body = new FormData()
  const photos = shots.map(({ source, capturedAt, location }) => ({ source, capturedAt, location }))
  body.append("metadata", JSON.stringify({ ...sceneValues(scene), id: info.batchId, photos }))
  for (const shot of shots) {
    const marked = await stamp(shot, stampLines(info, scene, shot))
    body.append("original", shot.original, "original")
    body.append("marked", marked, "photo.jpg")
  }
  const response = await transfer(project, body)
  const result: { ids: string[] } = await response.json()
  return result.ids
}
