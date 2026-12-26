import { useFormDismiss } from "./use-form-dismiss"
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { DateInput, Input } from "@/components/ui/input"
import { FormGroup, FormRow, Grid, Select } from "@lanyun/ui"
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
  /** 仅在支持保存草稿时提供。 */
  onDraft?: (values: FormDialogValues) => void | Promise<unknown>
  onSave: (values: FormDialogValues) => void | boolean | Promise<void | boolean>
  /** 整单提交失败时，错误与操作留在同一个可见区域。 */
  submitError?: string
  /** 查看模式：字段只读，从标题栏关闭。 */
  readOnly?: boolean
  /** 隐藏「暂存」按钮（如编辑已提交/已退回记录时只能保存），有暂存回调时默认显示。 */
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
  submitError,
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
  const large = fields.length > 6 || groups.length > 2 || className?.includes("record-entry")
  const [errors, setErrors] = useState<FormDialogFieldErrors>({})
  const sessionRef = useRef(0)
  const [saving, setSaving] = useState(false)
  const [drafting, setDrafting] = useState(false)

  useLayoutEffect(() => {
    // 开关状态切换或组件卸载时，作废上一次会话的保存结果。
    return () => {
      sessionRef.current += 1
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setSaving(false)
      setDrafting(false)
      setErrors({})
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

  const { requestClose, discardDialog } = useFormDismiss({
    open,
    dirty,
    busy: preventDismiss || drafting,
    onClose: () => {
      onCancel()
      onOpenChange(false)
    },
  })

  const handleSave = () => {
    if (saving || drafting || disableSubmit) return
    void (async () => {
      const session = sessionRef.current
      const nextErrors = validateFormDialogFields(fields, values)
      setErrors(nextErrors)
      if (formDialogHasErrors(nextErrors)) {
        requestAnimationFrame(() => {
          if (sessionRef.current === session) {
            const panel = document.getElementById(formId)
            const field = panel?.querySelector<HTMLElement>('[aria-invalid="true"]')
            field?.focus()
            field?.closest(".cspms-form-cell")?.scrollIntoView?.({ block: "nearest" })
          }
        })
        return
      }
      setSaving(true)
      try {
        const keepOpen = await onSave(values)
        if (sessionRef.current === session && keepOpen !== false) onOpenChange(false)
      } finally {
        if (sessionRef.current === session) setSaving(false)
      }
    })()
  }

  const handleDraft = async () => {
    if (!onDraft || drafting || saving || disableSubmit) return
    const session = sessionRef.current
    setDrafting(true)
    try {
      await onDraft(values)
    } finally {
      if (sessionRef.current === session) setDrafting(false)
    }
  }

  const fieldsByGroup = groups.map((group) => ({
    group,
    fields: fields.filter((field) => field.groupId === group.id),
  }))

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => next ? onOpenChange(true) : requestClose()}>
        <DialogContent
          id={formId}
          kind={readOnly ? "detail" : large ? "large-form" : "form"}
          showCloseButton={readOnly && !preventDismiss}
          className={cn("cspms-form", className)}
          aria-describedby={description ? `${formId}-desc` : undefined}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? (
              <DialogDescription id={`${formId}-desc`} role={descriptionRole}>
                {description}
              </DialogDescription>
            ) : null}
          </DialogHeader>

          <div className="cspms-fields">
            {fieldsByGroup.map(({ group, fields: groupFields }) => (
              <FormGroup key={group.id} title={group.title} note={group.description}>
                <Grid min={group.columns === 3 ? 216 : 240} gap="lg" className="cspms-field-grid cspms-form-rows p-3">
                  {groupFields.map((field) => {
                    const error = errors[field.id]
                    const fieldId = `${formId}-${field.id}`
                    const fullWidth = groupFields.length === 1 || field.fullWidth ||
                      field.type === "textarea" || field.type === "password"
                    // 窄屏输入区只能容纳约 10 个字符，较长的填写规则单独占一行。
                    const longHint = (field.placeholder?.length ?? 0) > 10
                    return (
                      <div
                        key={field.id}
                        className={cn("cspms-form-cell", fullWidth && "col-span-full")}
                        data-long-hint={longHint || undefined}
                      >
                        <FormRow
                          label={field.label}
                          htmlFor={fieldId}
                          required={field.required}
                          error={error && <span id={`${fieldId}-error`} role="alert">{error}</span>}
                        >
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
                              aria-required={field.required}
                              aria-invalid={Boolean(error)}
                              aria-describedby={error ? `${fieldId}-error` : undefined}
                              onChange={(event) => onFieldChange(field.id, event.target.value)}
                            />
                          ) : field.type === "select" ? (
                            <Select
                              inline
                              variant="field"
                              id={fieldId}
                              disabled={readOnly}
                              invalid={Boolean(error)}
                              describedBy={error ? `${fieldId}-error` : undefined}
                              value={values[field.id] ?? ""}
                              options={[...(field.options ?? [])]}
                              onChange={(value) => onFieldChange(field.id, value)}
                            />
                          ) : field.type === "date" ? (
                            <DateInput
                              required={field.required}
                              id={fieldId}
                              value={values[field.id] ?? ""}
                              disabled={readOnly}
                              aria-required={field.required}
                              aria-invalid={Boolean(error)}
                              aria-describedby={error ? `${fieldId}-error` : undefined}
                              onValueChange={(date) => onFieldChange(field.id, date)}
                            />
                          ) : (
                            <Input
                              id={fieldId}
                              type={field.type === "password" ? "password" : "text"}
                              value={values[field.id] ?? ""}
                              placeholder={field.placeholder}
                              autoComplete={field.type === "password" ? "new-password" : undefined}
                              disabled={readOnly}
                              aria-required={field.required}
                              aria-invalid={Boolean(error)}
                              aria-describedby={error ? `${fieldId}-error` : undefined}
                              onChange={(event) => onFieldChange(field.id, event.target.value)}
                            />
                          ))}
                        </FormRow>
                      </div>
                    )
                  })}
                </Grid>
              </FormGroup>
            ))}
            {children}
            {readOnly && submitError && <p role="alert" className="ly-footnote text-destructive">{submitError}</p>}
          </div>

          {!readOnly && (
            <DialogFooter>
              {submitError && <p role="alert" className="form-submit-error ly-footnote text-destructive">{submitError}</p>}
              <Button variant="outline" type="button" disabled={preventDismiss || drafting} onClick={requestClose}>
                {cancelLabel}
              </Button>
              {hideDraftAction || !onDraft ? null : (
                <Button variant="outline" type="button" onClick={handleDraft} loading={drafting} disabled={disableSubmit || saving}>
                  暂存
                </Button>
              )}
              <Button type="button" onClick={handleSave} loading={saving} disabled={disableSubmit || drafting}>
                {saveLabel}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      {discardDialog}
    </>
  )
}

export { FormDialog }
