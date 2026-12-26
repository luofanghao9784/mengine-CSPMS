import { useEffect, useRef, useState } from "react"
import type { FormDialogValues } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { apiRequest } from "@/lib/api/client"

interface Props {
  projectId: string
  kind: "weekly" | "monthly" | "periodic"
  values: FormDialogValues
  onChange: (key: string, value: string) => void
}

export function ReportSourceButton({ projectId, kind, values, onChange }: Props) {
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const current = useRef(values)
  const from = values.periodStart
  const to = values.periodEnd
  const controller = useRef<AbortController | null>(null)

  useEffect(() => {
    current.current = values
  }, [values])

  useEffect(() => {
    setMessage("")
    setBusy(false)
    return () => controller.current?.abort()
  }, [projectId, from, to])

  const fill = async () => {
    if (!from || !to || busy) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    const query = new URLSearchParams({ kind, from, to })
    const result = await apiRequest<{ fields: Record<string, string>; omitted: number }>(
      `/projects/${projectId}/records/report-source?${query}`,
      { signal: request.signal },
    )
    if (request.signal.aborted) return
    setBusy(false)
    if (!result.ok) {
      setMessage(result.error.message)
      return
    }
    const entries = Object.entries(result.data.fields)
    const blank = entries.filter(([key]) => !current.current[key]?.trim())
    for (const [key, value] of blank) onChange(key, value)
    if (!entries.length) {
      setMessage("本期暂无已通过的进度、质量或安全记录。")
      return
    }
    const overflow = result.data.omitted
      ? `另有 ${result.data.omitted} 条超出字数限制，请查阅每日记录。` : ""
    setMessage(`已填入 ${blank.length} 个空白栏，保留已有内容。请核对后保存。${overflow}`)
  }

  return (
    <div className="space-y-2 pb-3">
      <Button type="button" variant="outline" size="sm" disabled={!from || !to || busy} onClick={() => void fill()}>
        {busy ? "正在汇总…" : "从已通过的每日记录填入"}
      </Button>
      <p role="status" className="ly-footnote text-muted-foreground">
        {message || "根据所选日期填写进度、质量和安全工作摘要，仅填空白栏。"}
      </p>
    </div>
  )
}
