import { ChoiceSegments } from "@/components/ui/radio-group"
import { Switch } from "@lanyun/ui"

export interface BooleanFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly required?: boolean
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

const BOOLEAN_OPTIONS = [
  { value: "true", label: "是" },
  { value: "false", label: "否" },
] as const

export function BooleanField({
  id,
  label,
  value,
  readOnly,
  required = false,
  invalid,
  onChange,
}: BooleanFieldProps) {
  // 可选字段需要保留「未填写」，不能将空值提交为否。
  if (!required) {
    return (
      <ChoiceSegments
        id={id}
        label={label}
        options={[{ value: "", label: "未填写" }, ...BOOLEAN_OPTIONS]}
        value={value}
        readOnly={readOnly}
        invalid={invalid}
        onChange={onChange}
      />
    )
  }
  return (
    <Switch
      id={id}
      label={label}
      aria-invalid={invalid}
      checked={value === "true"}
      disabled={readOnly}
      onChange={(next) => onChange(String(next))}
    />
  )
}
