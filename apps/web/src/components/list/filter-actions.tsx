import { Button, Stack } from "@lanyun/ui"

type FilterActionsProps = {
  onReset: () => void
  /** 放在表单中时沿用表单的提交和回车处理。 */
  onQuery?: () => void
}

export function FilterActions({ onQuery, onReset }: FilterActionsProps) {
  return (
    <Stack direction="row" gap="sm" className="filter-actions">
      <Button type={onQuery ? "button" : "submit"} variant="outline" onClick={onQuery}>查询</Button>
      <Button type="button" variant="secondary" onClick={onReset}>重置</Button>
    </Stack>
  )
}
