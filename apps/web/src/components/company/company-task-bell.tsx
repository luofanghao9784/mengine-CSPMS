import { Pagination } from "@/components/business/pagination"
import { useEffect, useState } from "react"
import { Bell } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "@/components/ui/popover"
import { listCompanyTasks, type CompanyTasks } from "@/lib/api/company-overview"

const PAGE_SIZE = 8

export function CompanyTaskBell() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [tasks, setTasks] = useState<CompanyTasks | null>(null)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)
  const refresh = () => setVersion((value) => value + 1)

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === "visible") refresh()
    }
    const timer = window.setInterval(refreshVisible, 60_000)
    document.addEventListener("visibilitychange", refreshVisible)
    window.addEventListener("company-tasks-changed", refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refreshVisible)
      window.removeEventListener("company-tasks-changed", refresh)
    }
  }, [])

  useEffect(() => {
    let active = true
    setError(false)
    void listCompanyTasks(page, PAGE_SIZE).then((result) => {
      if (!active) return
      if (!result.ok) {
        setError(true)
        setTasks(null)
        return
      }
      const last = Math.max(1, Math.ceil(result.data.total / PAGE_SIZE))
      if (page > last) {
        setPage(last)
        return
      }
      setTasks(result.data)
    })
    return () => { active = false }
  }, [page, version])

  const total = tasks?.total ?? 0
  const jump = (next: number) => {
    setTasks(null)
    setPage(next)
  }
  return (
    <Popover open={open} onOpenChange={(value) => {
      setOpen(value)
      if (value) {
        jump(1)
        refresh()
      }
    }}>
      <PopoverTrigger aria-label={tasks ? `公司待办 ${total} 项` : "公司待办"}
        className="relative inline-flex size-9 shrink-0 items-center justify-center rounded-md border bg-card hover:bg-muted">
        <Bell aria-hidden="true" className="size-4" />
        {total > 0 && (
          <span className="tnum absolute -top-1.5 -right-1.5 min-w-4 rounded-full bg-primary px-1 ly-caption font-semibold text-primary-foreground">
            {total > 99 ? "99+" : total}
          </span>
        )}
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverPositioner align="end" sideOffset={10}>
          <PopoverContent aria-label="公司待办" className="max-h-[min(70dvh,30rem)] w-[min(22rem,90vw)] overflow-y-auto p-4 ly-body">
            <h3 className="mb-2 font-semibold">公司待办{tasks && ` · ${total} 项`}</h3>
            {error ? (
              <p role="alert">待办加载失败 <Button size="sm" variant="outline" onClick={refresh}>重试</Button></p>
            ) : !tasks ? (
              <p className="text-muted-foreground">正在查询待办…</p>
            ) : total === 0 ? (
              <p className="text-muted-foreground">暂无待处理项目</p>
            ) : (
              <ul className="divide-y">
                {tasks.items.map((task) => (
                  <li key={task.id}>
                    <a href={`/company/projects?focus=${task.id}`}
                      className={buttonVariants({ variant: "outline", size: "xs", className: "w-full justify-between! h-auto! min-h-8 my-1 gap-2 whitespace-normal! text-left" })}>
                      <span className="min-w-0 break-all">{task.name}</span>
                      <span className="shrink-0">待办结</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {total > PAGE_SIZE && (
              <Pagination page={page} total={total} pageSize={PAGE_SIZE} onPageChange={jump} />
            )}
          </PopoverContent>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  )
}
