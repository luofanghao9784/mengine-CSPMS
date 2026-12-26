import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export interface TextFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly required?: boolean
  readonly multiline?: boolean
  readonly placeholder?: string
  readonly maxLength?: number
  readonly invalid?: boolean
  /** 可选建议（如本项目施工单位），仍允许手填任意值。 */
  readonly suggestions?: readonly string[]
  readonly onChange: (value: string) => void
}

export function TextField({
  id,
  label,
  value,
  readOnly,
  required,
  multiline = false,
  placeholder,
  maxLength,
  invalid,
  suggestions,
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
        aria-required={required}
        onChange={(event) => onChange(event.target.value)}
      />
    )
  }
  const listId = `${id}-suggestions`
  return (
    <>
      <Input
        id={id}
        aria-label={label}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={readOnly}
        aria-invalid={invalid}
        aria-required={required}
        list={suggestions !== undefined && suggestions.length > 0 ? listId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {suggestions !== undefined && suggestions.length > 0 ? (
        <datalist id={listId}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
    </>
  )
}