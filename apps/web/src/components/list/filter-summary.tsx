import { Button, FilterChip, FilterChips } from "@lanyun/ui"

type AppliedCondition = {
  label: string
  value: string | undefined
  remove: () => void
}

export type FilterSummaryProps = {
  items: AppliedCondition[]
  onClear: () => void
}

/** 只展示列表正在使用的条件，不把尚未提交的输入带入查询。 */
export function FilterSummary({ items, onClear, showClear = true }: FilterSummaryProps & { showClear?: boolean }) {
  const active = items.filter((item) => item.value)
  if (!active.length) return null
  return (
    <div role="group" aria-label="已生效筛选" className="filter-summary">
      <FilterChips>
        {active.map(({ label, value, remove }) => (
          <span key={label} role="group" aria-label={label}>
            <FilterChip label={label} value={value} onRemove={remove} />
          </span>
        ))}
        {showClear && <Button size="sm" variant="outline" onClick={onClear}>清除筛选</Button>}
      </FilterChips>
    </div>
  )
}
