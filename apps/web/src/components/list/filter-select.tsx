import { Select, type SelectOption } from "@lanyun/ui"

type FilterSelectProps = {
  id?: string
  "aria-label"?: string
  value: string
  options: readonly SelectOption[]
  onValueChange: (value: string) => void
  className?: string
  disabled?: boolean
}

export function FilterSelect({ "aria-label": label, options, onValueChange, ...props }: FilterSelectProps) {
  return <Select {...props} label={label} options={[...options]} onChange={onValueChange} />
}
