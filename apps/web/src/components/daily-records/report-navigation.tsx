import { Button, Stack, Tag } from "@lanyun/ui"
import { navigateTo } from "@/components/shell/shell-state"

const reports = [
  ["daily", "每日记录"],
  ["weekly", "监理周报"],
  ["monthly", "监理月报"],
  ["periodic", "监理期报"],
] as const

export function ReportNavigation({ projectId, current }: {
  projectId: string
  current: typeof reports[number][0]
}) {
  const base = `/projects/${encodeURIComponent(projectId)}/records`
  return (
    <nav aria-label="记录类型">
      <Stack direction="row" gap="xs" wrap>
        {reports.map(([type, label]) => {
          if (current === type) {
            return <span key={type} aria-current="page"><Tag tone="blue">{label}</Tag></span>
          }
          if (type === "daily") {
            return (
              <Button key={type} size="sm" variant="outline" aria-label="返回每日记录" onClick={() => navigateTo(base)}>
                每日记录
              </Button>
            )
          }
          const href = `${base}/${type}`
          return (
            <Button key={type} size="sm" variant="outline" asChild>
              <a href={href} onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                navigateTo(href)
              }}>{label}</a>
            </Button>
          )
        })}
      </Stack>
    </nav>
  )
}
