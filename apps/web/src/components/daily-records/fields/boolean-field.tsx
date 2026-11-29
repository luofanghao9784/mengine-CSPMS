import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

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
  const selected = BOOLEAN_OPTIONS.find((option) => option.value === value)
  return (
    <Select<string>
      value={value}
      items={BOOLEAN_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
      onValueChange={(next) => onChange(next ?? "")}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        className="w-full"
        disabled={readOnly}
        aria-invalid={invalid}
      >
        <SelectValue>{selected?.label ?? (required ? "请选择" : "未填写")}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {BOOLEAN_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}