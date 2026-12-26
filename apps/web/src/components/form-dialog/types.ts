export type FormDialogFieldType =
  | "text"
  | "textarea"
  | "password"
  | "date"
  | "select"
  /** 由调用方通过 `renderField` 渲染；必填校验交给自定义控件。 */
  | "custom"

export type FormDialogFieldOption = {
  value: string
  label: string
}

export type FormDialogField = {
  id: string
  groupId: string
  label: string
  /** 长名称、跨列选择器等需要单独占一行。 */
  fullWidth?: boolean
  required?: boolean
  /** 必填项为空时的提示；缺省用通用「请填写此项」。 */
  requiredMessage?: string
  type?: FormDialogFieldType
  placeholder?: string
  /** `type` 为 `select` 时的选项。 */
  options?: FormDialogFieldOption[]
}

export type FormDialogGroup = {
  id: string
  title: string
  /** 短字段允许三列，默认最多两列。窄屏自动换行。 */
  columns?: 2 | 3
  description?: string
}

export type FormDialogValues = Record<string, string>

export type FormDialogFieldErrors = Record<string, string | undefined>