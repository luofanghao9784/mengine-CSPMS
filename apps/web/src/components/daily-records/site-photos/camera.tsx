import { usePhotoNavigation } from "@/components/business/use-photo-navigation"
import { useEffect, useRef, useState } from "react"
import { Button, Checkbox, IconButton, Loader, Notice, Sheet, Stack, confirm, toast } from "@lanyun/ui"
import { Camera, Images, MapPin, Trash2 } from "lucide-react"

import { apiRequest } from "@/lib/api/client"
import { PhotoFields, PhotoPager, Preview, type CameraProps } from "./photo-fields"
import { photoCapacity, validatePhotoScene, watermarkDetails } from "./scenes"
import {
  captureFrame,
  photoPath,
  photoTime,
  selectPhotos,
  uploadBatch,
  type PhotoContext,
  type Shot,
} from "./photos"
import "./camera.css"

function useLocation(enabled: boolean) {
  const [location, setLocation] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [locating, setLocating] = useState(true)
  useEffect(() => {
    let active = true
    setLocation("")
    setLocating(true)
    if (!enabled || !navigator.geolocation) {
      setLocating(false)
      return
    }
    const watchId = navigator.geolocation.watchPosition(
      ({ coords }) => {
        if (!active) return
        const longitude = Math.abs(coords.longitude).toFixed(5) + (coords.longitude < 0 ? "°W" : "°E")
        const latitude = Math.abs(coords.latitude).toFixed(5) + (coords.latitude < 0 ? "°S" : "°N")
        setLocation(longitude + " " + latitude)
        setLocating(false)
      },
      () => {
        if (!active) return
        setLocation("")
        setLocating(false)
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 },
    )
    return () => {
      active = false
      navigator.geolocation.clearWatch(watchId)
    }
  }, [enabled, attempt])
  return { location, locating, locate: () => setAttempt((value) => value + 1) }
}

function Viewfinder({
  video,
  onFallback,
}: {
  video: React.RefObject<HTMLVideoElement | null>
  onFallback: () => void
}) {
  useEffect(() => {
    let active = true
    let stream: MediaStream | undefined
    const stop = () => stream?.getTracks().forEach((track) => track.stop())
    const open = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1440 } },
          audio: false,
        })
        if (!active || !video.current) return stop()
        video.current.srcObject = stream
        await video.current.play()
      } catch {
        stop()
        if (active) onFallback()
      }
    }
    void open()
    window.addEventListener("pagehide", stop)
    return () => {
      active = false
      stop()
      window.removeEventListener("pagehide", stop)
    }
  }, [video, onFallback])
  return <video ref={video} className="site-viewfinder" muted playsInline autoPlay aria-label="实时取景" />
}

export function SiteCamera(props: CameraProps) {
  const { projectId, initial, inForm, onRecord, onClose } = props
  const [info, setInfo] = useState<PhotoContext>()
  const [scene, setScene] = useState(initial)
  const [shots, setShots] = useState<Shot[]>([])
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState<Shot[]>([])
  const [mode, setMode] = useState<"capture" | "review">("capture")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [system, setSystem] = useState(!navigator.mediaDevices?.getUserMedia)
  const [saved, setSaved] = useState<string[]>()
  const [visible, setVisible] = useState(() => !document.hidden)
  const capturing = visible && !!info && mode === "capture"
  const { location, locate, locating } = useLocation(capturing)
  const video = useRef<HTMLVideoElement>(null)
  const album = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const fallback = useRef(() => setSystem(true))
  const current = shots[index]
  const reviewing = mode === "review"
  const canUse = inForm || scene.category !== "photo"
  const limit = shots.length >= 12
  const capacity = photoCapacity(scene, props.existingCount)
  const navigation = usePhotoNavigation(index, shots.length, setIndex)
  const choose = shots.length > capacity
  const selectedShots = choose ? shots.filter((shot) => picked.includes(shot)) : shots

  useEffect(() => {
    const syncVisibility = () => setVisible(!document.hidden)
    document.addEventListener("visibilitychange", syncVisibility)
    return () => document.removeEventListener("visibilitychange", syncVisibility)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void apiRequest<PhotoContext>(photoPath(projectId) + "/context", { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return
        if (result.ok) setInfo(result.data)
        else setError(result.error.message)
      },
    )
    return () => controller.abort()
  }, [projectId])

  const dismiss = async () => {
    if (busy) return
    if (
      !shots.length ||
      saved ||
      (await confirm({
        title: "放弃这组照片？",
        message: shots.length + " 张照片尚未保存。",
        confirmLabel: "放弃",
        cancelLabel: "继续编辑",
        danger: true,
      }))
    )
      onClose()
  }

  const run = async (task: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      await task()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "照片处理失败，请重试")
    } finally {
      setBusy(false)
    }
  }

  const add = (files: Blob[], source: Shot["source"], capturedAt: string) => {
    if (!files.length) return
    if (files.length + shots.length > 12) throw new Error("每组最多 12 张，请分组选择")
    if (files.some((file) => !["image/jpeg", "image/png"].includes(file.type)))
      throw new Error("请选择 JPG 或 PNG 照片")
    const additions = files.map((original) => ({
      original,
      source,
      location: source === "album" ? "" : location,
      capturedAt,
    }))
    setShots([...shots, ...additions])
    setIndex(shots.length + additions.length - 1)
    if (system || source === "album" || shots.length + additions.length === 12) setMode("review")
  }

  const take = () => {
    if (system) camera.current?.click()
    else
      void run(async () => {
        if (!video.current) return
        // 快门时刻和当前渲染的坐标属于同一帧，不能等图片编码结束再取时间。
        const capturedAt = new Date().toISOString()
        add([await captureFrame(video.current)], "camera", capturedAt)
      })
  }

  const pick = (input: HTMLInputElement, source: Shot["source"]) => {
    const files = Array.from(input.files ?? [])
    input.value = ""
    void run(async () => add(files, source, new Date().toISOString()))
  }

  const needsPurpose = !canUse && !props.canArchive
  const save = () =>
    run(async () => {
      if (!info || !current || needsPurpose || !selectedShots.length || selectedShots.length > capacity) return
      const action = canUse ? "attach" : "archive"
      validatePhotoScene(scene, canUse)
      const ids = saved ?? (await uploadBatch(projectId, info, scene, selectedShots))
      setSaved(ids)
      const images = await selectPhotos(projectId, ids, action)
      if (canUse) {
        onRecord({ ...scene, images, date: photoTime(selectedShots[0]!.capturedAt).slice(0, 10) })
      } else {
        toast("照片已上传至项目首页", { tone: "success" })
        onClose()
      }
    })

  const primary = inForm ? "带入表单" : canUse || needsPurpose ? "填写记录" : "确认上传"
  return (
    <Sheet
      open
      className="site-camera"
      title={reviewing ? "确认照片" : "现场拍照"}
      subtitle={info?.project}
      onClose={() => void dismiss()}
      footer={
        <>
          <Button size="lg" variant="outline" disabled={busy} onClick={() => void dismiss()}>
            {saved ? "关闭" : "取消"}
          </Button>
          {reviewing ? (
            <Button
              variant="primary"
              size="lg"
              loading={busy}
              disabled={!info || !current || needsPurpose || !selectedShots.length || selectedShots.length > capacity}
              onClick={() => void save()}
            >
              {primary}
            </Button>
          ) : (
            <Button
              size="lg"
              variant="primary"
              icon={<Camera size={14} strokeWidth={1.6} />}
              loading={busy}
              disabled={!info || limit}
              onClick={take}
            >
              拍照
            </Button>
          )}
        </>
      }
    >
      <Stack>
        {error && <Notice tone="red" title={error} />}
        {!info && !error && <Loader label="读取项目信息" />}
        <input
          hidden
          type="file"
          accept="image/jpeg,image/png"
          capture="environment"
          ref={camera}
          onChange={(event) => pick(event.target, "capture" in event.target ? "camera" : "album")}
        />
        <input
          hidden
          type="file"
          accept="image/jpeg,image/png"
          multiple
          ref={album}
          onChange={(event) => pick(event.target, "album")}
        />
        {!reviewing && (
          <>
            {capturing && !system && <Viewfinder video={video} onFallback={fallback.current} />}
            <Stack direction="row" justify="between" gap="sm" wrap>
              <Button
                variant="plain"
                icon={<Images size={14} strokeWidth={1.6} />}
                disabled={!info || busy}
                onClick={() => album.current?.click()}
              >
                选相册
              </Button>
              {!!shots.length && (
                <Button variant="outline" disabled={busy} aria-label="预览" onClick={() => setMode("review")}>
                  预览 {shots.length} 张
                </Button>
              )}
            </Stack>
            {info && (
              <Stack direction="row" gap="xs" wrap>
                <span>{info.author}</span>
                {inForm && <span className="ly-footnote site-ellipsis">{watermarkDetails(initial)}</span>}
                {info.weather && <span className="ly-footnote">{info.weather}</span>}
                <Button
                  variant="plain"
                  icon={<MapPin size={14} strokeWidth={1.6} />}
                  disabled={locating}
                  onClick={locate}
                >
                  {locating ? "定位中" : location || "重新定位"}
                </Button>
              </Stack>
            )}
          </>
        )}
        {reviewing && current && info && (
          <>
            <div role="group" aria-label="确认照片" tabIndex={navigation ? 0 : undefined} {...navigation}>
              <Preview key={index} shot={current} scene={scene} info={info} />
            </div>
            <Stack direction="row" justify="between" wrap gap="sm">
              <PhotoPager index={index} count={shots.length} onChange={setIndex} onKeyDown={navigation?.onKeyDown} />
              {choose && (
                <Checkbox
                  checked={picked.includes(current)}
                  disabled={busy || !!saved || (!picked.includes(current) && selectedShots.length >= capacity)}
                  label={`带入此张（已选 ${selectedShots.length}，可选 ${capacity} 张）`}
                  onChange={(event) =>
                    setPicked(
                      event.target.checked ? [...picked, current] : picked.filter((shot) => shot !== current),
                    )
                  }
                />
              )}
              {!busy && !saved && (
                <Stack direction="row" gap="sm">
                  {!limit && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setMode("capture")
                        setError("")
                        if (system) camera.current?.click()
                      }}
                    >
                      继续拍
                    </Button>
                  )}
                  <IconButton
                    label="移除这张"
                    tone="danger"
                    onClick={() => {
                      setPicked(picked.filter((shot) => shot !== current))
                      setShots(shots.filter((_, i) => i !== index))
                      setIndex(Math.max(0, index - 1))
                      setError("")
                      if (shots.length === 1) setMode("capture")
                    }}
                  >
                    <Trash2 size={16} strokeWidth={1.6} />
                  </IconButton>
                </Stack>
              )}
            </Stack>
            {choose && <span className="ly-footnote">只保存勾选的照片，未选照片不会上传。</span>}
            {needsPurpose && <span className="ly-footnote">请选择记录用途后填写记录。</span>}
            {!busy && !saved && (
              <PhotoFields
                scene={scene}
                onChange={setScene}
                hazards={props.hazards}
                fixed={inForm ? initial : undefined}
                chooseMaterial={props.chooseMaterial}
              />
            )}
          </>
        )}
      </Stack>
    </Sheet>
  )
}
