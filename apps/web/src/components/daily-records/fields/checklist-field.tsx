import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"

import type { RecordChecklistItemDef } from "../catalog-groups/types"

export interface ChecklistFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly items: readonly RecordChecklistItemDef[]
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function emptyChecklistValue(items: readonly RecordChecklistItemDef[]): string {
  return JSON.stringify(items.map(() => null))
}

export function parseChecklistValue(
  value: string,
  items: readonly RecordChecklistItemDef[],
): (string | null)[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return items.map(() => null)
  }
  if (!Array.isArray(parsed)) return items.map(() => null)
  return items.map((item, index) => {
    const selected = parsed[index]
    return typeof selected === "string" && item.options.includes(selected)
      ? selected
      : null
  })
}

/** 固定题目、每题单选；值按题目顺序存字符串或 null。 */
export function ChecklistField({
  id,
  label,
  value,
  readOnly,
  items,
  invalid,
  onChange,
}: ChecklistFieldProps) {
  const selections = parseChecklistValue(value, items)

  const selectOption = (index: number, option: string) => {
    const next = [...selections]
    next[index] = option
    onChange(JSON.stringify(next))
  }

  return (
    <div className="space-y-4" aria-label={label} aria-invalid={invalid}>
      {items.map((item, index) => (
        <fieldset key={`${id}-${index}`} className="space-y-1.5">
          <legend className="text-sm leading-snug">
            {index + 1}. {item.title}
          </legend>
          <RadioGroup
            aria-label={`${index + 1}. ${item.title}`}
            className="flex flex-wrap gap-x-4 gap-y-2"
            value={selections[index] ?? ""}
            disabled={readOnly}
            onValueChange={(selected) => {
              if (selected !== null) selectOption(index, String(selected))
            }}
          >
            {item.options.map((option, optionIndex) => {
              const optionId = `${id}-${index}-${optionIndex}`
              return (
                <div key={option} className="flex items-center gap-2">
                  <RadioGroupItem id={optionId} value={option} />
                  <Label htmlFor={optionId} className="font-normal">
                    {option}
                  </Label>
                </div>
              )
            })}
          </RadioGroup>
        </fieldset>
      ))}
    </div>
  )
}