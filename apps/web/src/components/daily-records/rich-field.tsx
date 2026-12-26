import { Button } from "@/components/ui/button"
import { lazy, Suspense, useState } from "react"
import { TextField, type TextFieldProps } from "./fields/text-field"

const Editor = lazy(() => import("./rich-editor"))

export interface TextRange {
  from: number
  to: number
  bold?: true
  italic?: true
  underline?: true
  strike?: true
}

export type Formatting = Record<string, TextRange[]>

export interface RichFieldProps extends TextFieldProps {
  ranges?: TextRange[]
  onChange: (value: string, ranges?: TextRange[]) => void
}

// 接口会去除首尾空白。编辑期间保持原始偏移，保存时再对齐。
export function formatPayload(values: Record<string, string | undefined>, formatting: Formatting) {
  const normalized: Formatting = {}
  for (const [key, ranges] of Object.entries(formatting)) {
    const value = values[key] ?? ""
    const start = value.length - value.trimStart().length
    const length = value.trim().length
    const spans = ranges.map((range) => ({
      ...range,
      from: Math.max(0, range.from - start),
      to: Math.min(length, range.to - start),
    })).filter((range) => range.to > range.from)
    if (spans.length) normalized[key] = spans
  }
  return Object.keys(normalized).length ? { formatting: normalized } : {}
}

export function textParts(value: string, ranges: TextRange[] = []) {
  const parts: { text: string; style?: TextRange }[] = []
  let offset = 0
  for (const range of ranges) {
    if (offset < range.from) parts.push({ text: value.slice(offset, range.from) })
    parts.push({ text: value.slice(range.from, range.to), style: range })
    offset = range.to
  }
  if (offset < value.length) parts.push({ text: value.slice(offset) })
  return parts
}

export function RichText({ value, ranges }: { value: string; ranges?: TextRange[] }) {
  if (!ranges?.length) return value
  return textParts(value, ranges).map(({ text, style }) => style ? (
    <span key={style.from} className={[
      style.bold && "font-bold",
      style.italic && "italic",
      style.underline && !style.strike && "underline",
      style.strike && !style.underline && "line-through",
      style.underline && style.strike && "[text-decoration-line:underline_line-through]",
    ].filter(Boolean).join(" ")}>{text}</span>
  ) : text)
}

export function RichField(props: RichFieldProps) {
  const [enabled, setEnabled] = useState(false)
  if (enabled || props.ranges?.length) {
    return (
      <Suspense fallback={<p className="ly-body text-muted-foreground">正在加载编辑器…</p>}>
        <Editor {...props} />
      </Suspense>
    )
  }
  return (
    <div className="space-y-1" data-slot="record-rich-field">
      <TextField {...props} multiline />
      {!props.readOnly && (
        <Button size="xs" variant="outline" type="button"
          data-hint={`${props.label}：富文本`} aria-controls={props.id} onClick={() => setEnabled(true)}>
          富文本
        </Button>
      )}
    </div>
  )
}
