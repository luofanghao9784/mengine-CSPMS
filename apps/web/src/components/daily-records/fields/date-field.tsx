import { Input } from "@/components/ui/input"

export interface DateFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function DateField({ id, label, value, readOnly, invalid, onChange }: DateFieldProps) {
  return (
    <Input
      id={id}
      aria-label={label}
      type="date"
      value={value}
      disabled={readOnly}
      aria-invalid={invalid}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}