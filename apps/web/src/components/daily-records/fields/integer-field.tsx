import { Input } from "@/components/ui/input"

export interface IntegerFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly min?: number
  readonly max?: number
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function IntegerField({
  id,
  label,
  value,
  readOnly,
  min = 0,
  max = 999999,
  invalid,
  onChange,
}: IntegerFieldProps) {
  return (
    <Input
      id={id}
      aria-label={label}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={value}
      disabled={readOnly}
      aria-invalid={invalid}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}