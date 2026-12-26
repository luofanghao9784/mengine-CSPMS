import { ChoiceSegments } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import type { RecordSelectOption } from "../catalog-groups/types"

export interface SelectFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly options: readonly RecordSelectOption[]
  readonly placeholder?: string
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function SelectField({
  id,
  label,
  value,
  readOnly,
  options,
  placeholder = "请选择",
  invalid,
  onChange,
}: SelectFieldProps) {
  if (options.length >= 2 && options.length <= 4) {
    return (
      <ChoiceSegments
        id={id}
        label={label}
        value={value}
        options={options}
        readOnly={readOnly}
        invalid={invalid}
        onChange={onChange}
      />
    )
  }
  const selected = options.find((option) => option.value === value)
  return (
    <Select<string>
      value={value}
      items={options.map((option) => ({ value: option.value, label: option.label }))}
      onValueChange={(next) => onChange(next ?? "")}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        className="w-full"
        disabled={readOnly}
        aria-invalid={invalid}
      >
        <SelectValue>{selected?.label ?? placeholder}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}