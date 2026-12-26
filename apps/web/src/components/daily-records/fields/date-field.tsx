import { DateInput } from "@/components/ui/input"

export interface DateFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly required?: boolean
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function DateField({ id, label, value, readOnly, required, invalid, onChange }: DateFieldProps) {
  return (
    <DateInput
      id={id}
      aria-label={label}
      value={value}
      disabled={readOnly}
      aria-required={required}
      aria-invalid={invalid}
      onValueChange={onChange}
    />
  )
}