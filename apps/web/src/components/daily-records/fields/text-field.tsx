import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export interface TextFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly multiline?: boolean
  readonly placeholder?: string
  readonly maxLength?: number
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function TextField({
  id,
  label,
  value,
  readOnly,
  multiline = false,
  placeholder,
  maxLength,
  invalid,
  onChange,
}: TextFieldProps) {
  if (multiline) {
    return (
      <Textarea
        id={id}
        aria-label={label}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={readOnly}
        aria-invalid={invalid}
        onChange={(event) => onChange(event.target.value)}
      />
    )
  }
  return (
    <Input
      id={id}
      aria-label={label}
      value={value}
      placeholder={placeholder}
      maxLength={maxLength}
      disabled={readOnly}
      aria-invalid={invalid}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}