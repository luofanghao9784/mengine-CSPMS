import { EmptyState } from "@/components/business/empty-state"

export function PlatformPlaceholderPage({ title }: { title: string }) {
  return (
    <div data-slot="platform-placeholder">
      <EmptyState title={title} description={`${title}功能正在规划中。`} />
    </div>
  )
}
