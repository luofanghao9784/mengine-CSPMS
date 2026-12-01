import { cn } from "cn"
import { toneClass, toneDot, toneForStatus, type Tone } from "@/lib/status-tones"

type StatusTagProps = {
  /** 项目状态、审批状态或任意业务状态文本；未收录的状态用中性色。 */
  status: string
  /** 同名状态在不同业务里语义色不同时，可显式指定色调。 */
  tone?: Tone
  shape?: "md" | "full"
  className?: string
}

/** 统一状态标签：高 20px、12px 字、前置 6px 圆点。未知状态不抛错，按中性色显示。 */
function StatusTag({ status, tone, shape = "md", className }: StatusTagProps) {
  const resolvedTone = tone ?? toneForStatus(status)

  return (
    <span
      data-slot="status-tag"
      data-tone={resolvedTone}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 px-1.5 text-xs leading-none font-medium whitespace-nowrap ring-1 ring-inset",
        shape === "full" ? "rounded-full px-2" : "rounded-[5px]",
        toneClass[resolvedTone],
        className
      )}
    >
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", toneDot[resolvedTone])} />
      {status}
    </span>
  )
}

export { StatusTag }
export type { StatusTagProps }
