import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "cn"

import type {
  FormDialogField,
  FormDialogFieldErrors,
  FormDialogGroup,
  FormDialogValues,
} from "./types"

export type FormDialogRenderFieldContext = {
  fieldId: string
  readOnly: boolean
  invalid: boolean
}

export type FormDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  /** 为描述文案设置 ARIA role（如改密失败时用 alert）。 */
  descriptionRole?: "alert"
  groups: FormDialogGroup[]
  fields: FormDialogField[]
  values: FormDialogValues
  onFieldChange: (fieldId: string, value: string) => void
  dirty: boolean
  onCancel: () => void
  onDraft: (values: FormDialogValues) => void
  onSave: (values: FormDialogValues) => void | boolean | Promise<void | boolean>
  /** 查看模式：字段只读，底部只保留关闭按钮。 */
  readOnly?: boolean
  /** 隐藏「暂存」按钮（如编辑已提交/已退回记录时只能保存），默认显示。 */
  hideDraftAction?: boolean
  /** 禁用暂存与保存（如危大工程下拉为空时不允许保存），默认不启用。 */
  disableSubmit?: boolean
  /**
   * 提交进行中禁止关闭：忽略取消按钮、Esc、点遮罩与关闭按钮，且不弹出放弃确认。
   * 仅用于「保存请求已发出、撤回会留下半完成结果」的场景；默认关闭。
   */
  preventDismiss?: boolean
  /** 底部保存按钮文案，默认「保存」；立达部分弹窗用「确认」。 */
  saveLabel?: string
  /** 底部取消按钮文案，默认「取消」；立达部分弹窗用「关闭」。 */
  cancelLabel?: string
  /** 追加在字段之后的自定义内容（如角色、状态等非文本控件）。 */
  children?: ReactNode
  /** 覆盖单个字段的控件渲染；返回 undefined 或 null 时使用内置控件。 */
  renderField?: (field: FormDialogField, context: FormDialogRenderFieldContext) => ReactNode
  className?: string
}

/** 按 id 校验必填项，返回各字段错误文案。 */
export function validateFormDialogFields(
  fields: FormDialogField[],
  values: FormDialogValues,
): FormDialogFieldErrors {
  const errors: FormDialogFieldErrors = {}
  for (const field of fields) {
    if (!field.required || field.type === "custom") continue
    const value = values[field.id]?.trim() ?? ""
    if (value.length === 0) {
      errors[field.id] = field.requiredMessage ?? "请填写此项"
    }
  }
  return errors
}

export function formDialogHasErrors(errors: FormDialogFieldErrors): boolean {
  return Object.values(errors).some(Boolean)
}

/**
 * 分组表单弹窗：取消 / 暂存 / 保存；必填校验；脏数据关闭需确认。
 * 不发请求，字段与值均由父组件受控传入。
 */
function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  descriptionRole,
  groups,
  fields,
  values,
  onFieldChange,
  dirty,
  onCancel,
  onDraft,
  onSave,
  readOnly = false,
  hideDraftAction = false,
  disableSubmit = false,
  preventDismiss = false,
  saveLabel = "保存",
  cancelLabel = "取消",
  children,
  renderField,
  className,
}: FormDialogProps) {
  const formId = useId()
  const [errors, setErrors] = useState<FormDialogFieldErrors>({})
  const [discardOpen, setDiscardOpen] = useState(false)
  const sessionRef = useRef(0)

  useLayoutEffect(() => {
    // 开关状态切换或组件卸载时，作废上一次会话的保存结果。
    return () => {
      sessionRef.current += 1
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setErrors({})
      setDiscardOpen(false)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    setErrors((previous) => {
      const errorIds = Object.keys(previous)
      if (errorIds.length === 0) return previous
      const currentErrors = validateFormDialogFields(fields, values)
      const resolvedIds = errorIds.filter((id) => currentErrors[id] === undefined)
      if (resolvedIds.length === 0) return previous
      const nextErrors = { ...previous }
      for (const id of resolvedIds) delete nextErrors[id]
      return nextErrors
    })
  }, [fields, open, values])

  // 进入提交中状态时，若放弃确认还开着，直接收起，避免在请求完成前误确认放弃。
  useEffect(() => {
    if (preventDismiss) setDiscardOpen(false)
  }, [preventDismiss])

  const requestClose = useCallback(() => {
    if (preventDismiss) return
    if (dirty) {
      setDiscardOpen(true)
      return
    }
    onCancel()
    onOpenChange(false)
  }, [dirty, onCancel, onOpenChange, preventDismiss])

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      if (preventDismiss) return
      if (dirty) {
        setDiscardOpen(true)
        return
      }
      onCancel()
      onOpenChange(false)
      return
    }
    onOpenChange(next)
  }

  const handleSave = () => {
    void (async () => {
      const session = sessionRef.current
      const nextErrors = validateFormDialogFields(fields, values)
      setErrors(nextErrors)
      if (formDialogHasErrors(nextErrors)) return
      const keepOpen = await onSave(values)
      if (sessionRef.current !== session || keepOpen === false) return
      onOpenChange(false)
    })()
  }

  const handleDraft = () => {
    onDraft(values)
  }

  const confirmDiscard = () => {
    if (preventDismiss) return
    setDiscardOpen(false)
    onCancel()
    onOpenChange(false)
  }

  const fieldsByGroup = groups.map((group) => ({
    group,
    fields: fields.filter((field) => field.groupId === group.id),
  }))

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className={cn("sm:max-w-lg", className)} aria-describedby={description ? `${formId}-desc` : undefined}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? (
              <DialogDescription id={`${formId}-desc`} role={descriptionRole}>
                {description}
              </DialogDescription>
            ) : null}
          </DialogHeader>

          <div className="max-h-[min(60vh,28rem)] space-y-6 overflow-y-auto pr-1">
            {fieldsByGroup.map(({ group, fields: groupFields }) => (
              <fieldset key={group.id} className="space-y-3">
                <legend className="text-sm font-medium text-foreground">{group.title}</legend>
                {group.description ? (
                  <p className="text-xs text-muted-foreground">{group.description}</p>
                ) : null}
                {groupFields.map((field) => {
                  const error = errors[field.id]
                  const fieldId = `${formId}-${field.id}`
                  return (
                    <div key={field.id} className="space-y-1.5">
                      <Label htmlFor={fieldId}>
                        {field.label}
                        {field.required ? (
                          <span className="text-destructive" aria-hidden="true">
                            {" "}
                            *
                          </span>
                        ) : null}
                      </Label>
                      {renderField?.(field, {
                        fieldId,
                        readOnly,
                        invalid: Boolean(error),
                      }) ?? (field.type === "textarea" ? (
                        <Textarea
                          id={fieldId}
                          value={values[field.id] ?? ""}
                          placeholder={field.placeholder}
                          disabled={readOnly}
                          aria-invalid={Boolean(error)}
                          aria-describedby={error ? `${fieldId}-error` : undefined}
                          onChange={(event) => onFieldChange(field.id, event.target.value)}
                        />
                      ) : field.type === "select" ? (
                        <Select<string>
                          value={values[field.id] ?? ""}
                          items={(field.options ?? []).map((option) => ({
                            value: option.value,
                            label: option.label,
                          }))}
                          onValueChange={(value) => {
                            onFieldChange(field.id, value ?? "")
                          }}
                        >
                          <SelectTrigger
                            id={fieldId}
                            className="w-full"
                            disabled={readOnly}
                            aria-invalid={Boolean(error)}
                            aria-describedby={error ? `${fieldId}-error` : undefined}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(field.options ?? []).map((option) => (
                              <SelectItem key={option.value} value={option.value}>
                                {option.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          id={fieldId}
                          type={
                            field.type === "password"
                              ? "password"
                              : field.type === "date"
                                ? "date"
                                : "text"
                          }
                          value={values[field.id] ?? ""}
                          placeholder={field.placeholder}
                          autoComplete={field.type === "password" ? "new-password" : undefined}
                          disabled={readOnly}
                          aria-invalid={Boolean(error)}
                          aria-describedby={error ? `${fieldId}-error` : undefined}
                          onChange={(event) => onFieldChange(field.id, event.target.value)}
                        />
                      ))}
                      {error ? (
                        <p id={`${fieldId}-error`} className="text-xs text-destructive" role="alert">
                          {error}
                        </p>
                      ) : null}
                    </div>
                  )
                })}
              </fieldset>
            ))}
            {children}
          </div>

          <DialogFooter>
            {readOnly ? (
              <Button variant="ghost" type="button" onClick={requestClose}>
                关闭
              </Button>
            ) : (
              <>
                <Button variant="ghost" type="button" onClick={requestClose}>
                  {cancelLabel}
                </Button>
                {hideDraftAction ? null : (
                  <Button variant="outline" type="button" onClick={handleDraft} disabled={disableSubmit}>
                    暂存
                  </Button>
                )}
                <Button type="button" onClick={handleSave} disabled={disableSubmit}>
                  {saveLabel}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={discardOpen && !preventDismiss} onOpenChange={setDiscardOpen}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>放弃未保存的修改？</DialogTitle>
            <DialogDescription>关闭后，尚未保存的修改将丢失。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDiscardOpen(false)}>
              继续编辑
            </Button>
            <Button variant="destructive" onClick={confirmDiscard}>
              放弃修改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export { FormDialog }
