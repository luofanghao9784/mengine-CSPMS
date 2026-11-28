export type FormDialogFieldType = "text" | "textarea"

export type FormDialogField = {
  id: string
  groupId: string
  label: string
  required?: boolean
  type?: FormDialogFieldType
  placeholder?: string
}

export type FormDialogGroup = {
  id: string
  title: string
  description?: string
}

export type FormDialogValues = Record<string, string>

export type FormDialogFieldErrors = Record<string, string | undefined>