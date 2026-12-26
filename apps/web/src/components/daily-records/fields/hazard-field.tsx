import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import type { HazardOption } from "../types"

export const HAZARD_LABEL_SEPARATOR = "————"

export interface HazardFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly options: readonly HazardOption[]
  readonly snapshotLabel?: string
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

function splitSnapshot(
  label: string | undefined,
): { readonly name: string; readonly content: string } | undefined {
  if (label === undefined) return undefined
  const parts = label.split(HAZARD_LABEL_SEPARATOR)
  if (parts.length < 3) return undefined
  return { name: parts[0] ?? "", content: parts[1] ?? "" }
}

/** 危大工程下拉 + 名称/内容两行只读；无待选项时提示先去危大管理添加。 */
export function HazardField({
  id,
  label,
  value,
  readOnly,
  options,
  snapshotLabel,
  invalid,
  onChange,
}: HazardFieldProps) {
  const selected = options.find((option) => option.id === value)
  const snapshot = splitSnapshot(snapshotLabel)
  const name = selected?.name ?? snapshot?.name ?? ""
  const content = selected?.content ?? snapshot?.content ?? ""

  return (
    <div className="space-y-3">
      <Select<string>
        value={value}
        items={options.map((option) => ({ value: option.id, label: option.label }))}
        onValueChange={(next) => onChange(next ?? "")}
      >
        <SelectTrigger
          id={id}
          aria-label={label}
          className="w-full"
          disabled={readOnly || options.length === 0}
          aria-invalid={invalid}
        >
          <SelectValue>{selected?.label ?? "请选择危大工程"}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {options.length === 0 ? (
        <p className="ly-footnote text-muted-foreground">本项目暂无危大工程，请先在危大管理中添加</p>
      ) : null}
      <div className="space-y-1">
        <p className="ly-footnote font-medium text-muted-foreground">危险性较大分部分项工程名称</p>
        <p className="whitespace-pre-wrap ly-body">{name.length === 0 ? "—" : name}</p>
      </div>
      <div className="space-y-1">
        <p className="ly-footnote font-medium text-muted-foreground">危大工程内容</p>
        <p className="whitespace-pre-wrap ly-body">{content.length === 0 ? "—" : content}</p>
      </div>
    </div>
  )
}