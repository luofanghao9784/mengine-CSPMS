import { EmptyState } from "@/components/business/empty-state"

interface PlaceholderPageProps {
  title: string
  subtitle?: string
}

/** 菜单占位页：统一说明后续批次实现。 */
export function PlaceholderPage({ title, subtitle }: PlaceholderPageProps) {
  return (
    <div className="mx-auto max-w-[1080px]">
      {subtitle ? (
        <p className="mb-2 text-xs text-muted-foreground">{subtitle}</p>
      ) : null}
      <EmptyState
        title={title}
        description="本页面将在后续批次实现（演示）。"
      />
    </div>
  )
}