import { Input } from "@/components/ui/input"

export interface DateTimeFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

/** 按 UTC+8 本地时间理解，不带时区、不做换算；提交值形如 YYYY-MM-DDTHH:mm。 */
export function DateTimeField({
  id,
  label,
  value,
  readOnly,
  invalid,
  onChange,
}: DateTimeFieldProps) {
  return (
    <Input
      id={id}
      aria-label={label}
      type="datetime-local"
      value={value}
      disabled={readOnly}
      aria-invalid={invalid}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}