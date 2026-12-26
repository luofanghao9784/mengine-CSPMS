import * as React from "react"
import { Button, Calendar, Field, formatDate } from "@lanyun/ui"
import { isValidRecordDate, isValidRecordDateTime } from "@/lib/calendar-date"
import { CalendarDays } from "lucide-react"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "./popover"
import { cn } from "cn"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return <Field type={type} data-slot="input" className={cn("min-w-0 w-full", className)} {...props} />
}

type DateInputProps = Omit<React.ComponentProps<"input">, "type" | "onChange" | "min" | "max" | "value"> & {
  value: string
  min?: string
  max?: string
  withTime?: boolean
  onValueChange: (value: string) => void
}

// 日历与键盘共用日期校验。输入过程中不向业务表单提交半截日期。
function DateInput({ value, min, max, withTime, className, onValueChange, ...props }: DateInputProps) {
  const [draft, setDraft] = React.useState<string>()
  const [error, setError] = React.useState(false)
  const errorId = React.useId()
  const day = value.slice(0, 10)
  const format = withTime ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD"
  const inputRef = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    setDraft(undefined)
    setError(false)
  }, [value])
  function enter(text: string) {
    const date = text.replace(" ", "T")
    const valid = withTime ? isValidRecordDateTime(date) : isValidRecordDate(date)
    const inRange = (!min || date >= min) && (!max || date.slice(0, 10) <= max)
    setError(false)
    if (!text || (valid && inRange)) {
      setDraft(undefined)
      onValueChange(date)
    } else {
      setDraft(text)
    }
  }
  const [open, setOpen] = React.useState(false)
  const [month, setMonth] = React.useState<string>()
  const today = formatDate(new Date())
  const trigger = React.useRef<HTMLButtonElement>(null)
  const [container, setContainer] = React.useState<HTMLElement>()
  function changeOpen(next: boolean) {
    if (next) {
      if (props.readOnly || props.disabled) return
      if (!open) setMonth(undefined)
      const owner = trigger.current?.ownerDocument
      setContainer(owner === document ? undefined : owner?.body)
    }
    setOpen(next)
  }
  function outOfRange(date: string) {
    return Boolean((min && date < min) || (max && date > max))
  }
  function select(date: string) {
    if (date && outOfRange(date)) return
    const time = value.slice(11)
    enter(withTime && date ? `${date} ${time}` : date)
    setOpen(false)
    if (withTime && date) {
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.setSelectionRange(11, 16)
      })
    }
  }
  return (
    <span className={cn("cspms-date relative inline-flex w-full min-w-0", className)} data-with-time={withTime || undefined}>
      <Input
        {...props}
        ref={inputRef}
        type="text"
        placeholder={props.placeholder || (withTime ? "请选择日期和时间" : "请选择日期")}
        autoComplete="off"
        maxLength={format.length}
        aria-invalid={error || props["aria-invalid"]}
        aria-describedby={error ? errorId : props["aria-describedby"]}
        value={draft ?? value.replace("T", " ")}
        onClick={(event) => {
          props.onClick?.(event)
          if (!event.defaultPrevented) changeOpen(true)
        }}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.stopPropagation()
            setOpen(false)
            return
          }
          props.onKeyDown?.(event)
        }}
        onChange={(event) => enter(event.target.value)}
        onBlur={(event) => {
          if (draft !== undefined && event.relatedTarget !== trigger.current) {
            setDraft(undefined)
            setError(true)
          }
          props.onBlur?.(event)
        }}
      />
      {error && (
        <span role="alert" id={errorId} className="ly-footnote text-destructive">
          日期无效，已恢复原值。请按 {format} 填写{min && `，不早于 ${min}`}{max && `，不晚于 ${max}`}。
        </span>
      )}
      {!props.readOnly && (
        <Popover open={open} onOpenChange={changeOpen}>
          <PopoverTrigger ref={trigger} aria-label="打开日历" disabled={props.disabled}>
            <CalendarDays size={14} aria-hidden="true" />
          </PopoverTrigger>
          <PopoverPortal container={container}>
            <PopoverPositioner anchor={inputRef} align="start">
              <PopoverContent
                aria-label="选择日期"
                className="cspms-calendar"
                initialFocus={() => inputRef.current?.ownerDocument.activeElement !== inputRef.current}
              >
                <Calendar
                  value={day || null}
                  month={month}
                  onMonthChange={setMonth}
                  today={today}
                  min={min}
                  max={max}
                  onSelect={select}
                />
                <div className="ly-datepop__foot">
                  <Button size="sm" variant="outline" disabled={outOfRange(today)} onClick={() => select(today)}>
                    今天
                  </Button>
                  {!props.required && day && (
                    <Button size="sm" onClick={() => select("")}>清除</Button>
                  )}
                </div>
              </PopoverContent>
            </PopoverPositioner>
          </PopoverPortal>
        </Popover>
      )}
    </span>
  )
}

export { Input, DateInput }
