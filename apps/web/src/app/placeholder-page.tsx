import { EmptyState } from "@/components/business/empty-state"

interface PlaceholderPageProps {
  title: string
  subtitle?: string
}

/** 菜单占位页：统一说明后续批次实现。 */
export function PlaceholderPage({ title, subtitle }: PlaceholderPageProps) {
  return (
    <div className="w-full">
      {subtitle ? (
        <p className="mb-2 ly-footnote text-muted-foreground">{subtitle}</p>
      ) : null}
      <EmptyState
        title={title}
        description="该功能暂未开放。"
      />
    </div>
  )
}