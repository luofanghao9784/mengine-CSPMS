export type FormDialogFieldType = "text" | "textarea" | "password" | "date" | "select"

export type FormDialogFieldOption = {
  value: string
  label: string
}

export type FormDialogField = {
  id: string
  groupId: string
  label: string
  required?: boolean
  type?: FormDialogFieldType
  placeholder?: string
  /** `type` 为 `select` 时的选项。 */
  options?: FormDialogFieldOption[]
}

export type FormDialogGroup = {
  id: string
  title: string
  description?: string
}

export type FormDialogValues = Record<string, string>

export type FormDialogFieldErrors = Record<string, string | undefined>