import { useLayoutEffect, useRef, useState } from "react"
import { IconButton, toast } from "@lanyun/ui"
import { LoaderCircle, Mic } from "lucide-react"
import { createPortal } from "react-dom"
import { apiRequest } from "@/lib/api/client"
import type { RecordSubTypeDef } from "./catalog"
import { parseChecklistValue } from "./fields/checklist-field"
import { valuesFromContent } from "./record-content"
import { rememberChoices, voiceChanges, type VoiceChange, type VoiceFields, type VoiceTimeEdits } from "./record-voice-fields"
import { recordVoice } from "./record-voice-input"
import "./record-voice.css"

interface VoiceProps extends VoiceFields {
  projectId: string
  groupCode: string
  form: RecordSubTypeDef
  recordId?: string
  disabled: boolean
  touched: ReadonlySet<string>
  onBusy: (busy: boolean) => void
  onChange: (changes: VoiceFields) => void
}

interface Suggestion {
  polishedText?: string
  retryText?: string
  timeEdits?: VoiceTimeEdits
  rowChoices?: Record<string, string>
  content: Record<string, unknown>
}

function apply(props: VoiceProps, suggested: VoiceFields, previous?: VoiceChange, rowChoices?: Record<string, string>, timeEdits?: VoiceTimeEdits) {
  const patch = voiceChanges(props.form.fields, props, suggested, {
    fresh: !props.recordId, touched: props.touched, checklist: parseChecklistValue, previous, rowChoices, timeEdits,
  })
  if (patch.count) props.onChange(patch.after)
  return patch
}

interface Hold {
  id: number | string
  x: number
  y: number
  started?: number
  finish?: () => void
}

export function RecordVoiceFill(props: VoiceProps) {
  // 仅在当前表单的底栏挂载麦克风，跟随表单关闭和换项目一起卸载。
  const anchor = useRef<HTMLSpanElement>(null)
  const [footer, setFooter] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setFooter(anchor.current?.closest(".daily-record-form")?.querySelector<HTMLElement>('[data-slot="dialog-footer"]') ?? null)
  }, [])
  const latest = useRef(props)
  const request = useRef<AbortController | null>(null)
  const hold = useRef<Hold | null>(null)
  const [phase, setPhase] = useState<"idle" | "requesting" | "recording" | "processing">("idle")
  const last = useRef<VoiceChange | undefined>(undefined)
  function cancel() {
    request.current?.abort()
    request.current = null
    hold.current = null
    setPhase("idle")
    latest.current.onBusy(false)
  }
  function begin(id: Hold["id"], x = 0, y = 0) {
    if (request.current || props.disabled) return
    hold.current = { id, x, y }
    void fill()
  }

  function release(id: Hold["id"]) {
    const press = hold.current
    if (!press || id !== press.id) return
    hold.current = null
    // 授权中松手或误触时不要在用户松手后继续录音。
    if (!press.finish || press.started === undefined || Date.now() - press.started < 300) {
      cancel()
      return
    }
    press.finish()
  }

  useLayoutEffect(() => {
    // 手动换日期立即中断旧请求。语音回填日期时请求已经完成，保留本轮自动填写的字段。
    if (latest.current.values.recordDate !== props.values.recordDate && request.current) cancel()
    latest.current = props
  })
  useLayoutEffect(() => {
    const interrupt = () => {
      if (document.hidden && request.current) cancel()
    }
    const loseFocus = () => { if (hold.current) cancel() }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && request.current) {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }
    window.addEventListener("blur", loseFocus)
    window.addEventListener("keydown", escape, true)
    document.addEventListener("visibilitychange", interrupt)
    return () => {
      window.removeEventListener("blur", loseFocus)
      window.removeEventListener("keydown", escape, true)
      document.removeEventListener("visibilitychange", interrupt)
      request.current?.abort()
      request.current = null
      latest.current.onBusy(false)
    }
  }, [])

  async function fill() {
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    props.onBusy(true)
    setPhase("requesting")
    try {
      const audio = await recordVoice(signal, finish => {
        if (!hold.current) return finish()
        hold.current.finish = finish
        hold.current.started = Date.now()
        setPhase("recording")
      })
      if (signal.aborted) return
      hold.current = null
      setPhase("processing")
      const result = await apiRequest<Suggestion>("/projects/" + encodeURIComponent(props.projectId) + "/daily-records/voice-fill", {
        method: "POST", signal, timeoutMs: 50000,
        body: { groupCode: props.groupCode, subType: props.form.code, recordDate: props.values.recordDate, recordId: props.recordId, audio },
      })
      if (signal.aborted) return
      if (!result.ok) throw result.error
      const { content, polishedText, retryText } = result.data
      if (retryText || typeof polishedText !== "string" || !polishedText.trim() ||
          !content || typeof content !== "object" || Array.isArray(content)) {
        throw new Error("未能整理这段描述，请重新录音")
      }
      const { values, arrays } = valuesFromContent(props.form, content)
      const rowChoices = props.tables.items === latest.current.tables.items ? result.data.rowChoices : undefined
      const timeEdits = props.tables.personnel === latest.current.tables.personnel ? result.data.timeEdits
        : { ...result.data.timeEdits, personnelDates: undefined }
      const patch = apply(latest.current, { values, tables: arrays }, last.current, rowChoices, timeEdits)
      if (patch.count) last.current = rememberChoices(last.current, patch)
      else if (!Object.keys(content).length && !timeEdits?.recordDate) toast("未识别到可填写的内容，请重新录音")
    } catch (error) {
      if (signal.aborted) return
      toast(error instanceof DOMException ? "无法使用麦克风，请检查录音权限"
        : error instanceof Error ? error.message : "智能填表未完成，请重新录音", { tone: "error" })
    } finally {
      if (request.current === controller) {
        request.current = null
        hold.current = null
        setPhase("idle")
        latest.current.onBusy(false)
      }
    }
  }

  const recording = phase === "recording"
  const busy = phase === "processing"
  return (
    <>
      <span hidden ref={anchor} />
      {footer && createPortal(
        <IconButton label="智能语音填表" tone="ai" className="record-mic" data-phase={phase}
          aria-busy={busy || phase === "requesting"}
          aria-pressed={recording} disabled={busy || props.disabled}
          onContextMenu={event => event.preventDefault()}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary || request.current) return
            event.currentTarget.setPointerCapture?.(event.pointerId)
            begin(event.pointerId, event.clientX, event.clientY)
          }}
          onPointerMove={event => {
            const press = hold.current
            if (press && press.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 44) cancel()
          }}
          onPointerUp={event => release(event.pointerId)}
          onPointerCancel={event => { if (hold.current?.id === event.pointerId) cancel() }}
          onLostPointerCapture={event => { if (hold.current?.id === event.pointerId) cancel() }}
          onKeyDown={event => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault()
              if (!event.repeat) begin(event.key)
            }
          }}
          onKeyUp={event => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault()
              release(event.key)
            }
          }}
          onBlur={() => { if (hold.current) cancel() }}>
          {recording ? <span className="record-waves" aria-hidden="true"><i /><i /><i /><i /><i /></span>
            : busy || phase === "requesting" ? <LoaderCircle aria-hidden="true" /> : <Mic aria-hidden="true" />}
        </IconButton>,
        footer,
      )}
    </>
  )
}
