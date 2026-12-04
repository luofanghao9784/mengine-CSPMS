import { useCallback, useState } from "react"

import { FormDialog } from "@/components/form-dialog"
import type {
  FormDialogField,
  FormDialogGroup,
  FormDialogValues,
} from "@/components/form-dialog/types"
import { apiRequest } from "@/lib/api/client"
import { ApiError, NetworkError } from "@/lib/api/errors"
import { clearToken } from "@/lib/api/token-store"
import { formatLoginErrorMessage } from "@/lib/login-errors"
import { validatePasswordChange } from "@/lib/password-policy"
import type { LoginSuccessBody } from "@/lib/api/types"

const GROUPS: FormDialogGroup[] = [{ id: "password", title: "修改密码" }]

const FIELDS: FormDialogField[] = [
  { id: "phone", groupId: "password", label: "电话号", required: true, type: "text" },
  {
    id: "oldPassword",
    groupId: "password",
    label: "原密码",
    required: true,
    requiredMessage: "请输入原密码",
    type: "password",
  },
  {
    id: "newPassword",
    groupId: "password",
    label: "新密码",
    required: true,
    requiredMessage: "请输入新密码",
    type: "password",
  },
  {
    id: "confirmPassword",
    groupId: "password",
    label: "确认新密码",
    required: true,
    requiredMessage: "请再次输入新密码",
    type: "password",
  },
]

const EMPTY_VALUES: FormDialogValues = {
  phone: "",
  oldPassword: "",
  newPassword: "",
  confirmPassword: "",
}

const SUCCESS_MESSAGE = "密码修改成功"

function changePasswordErrorMessage(error: ApiError | NetworkError): string {
  if (error instanceof NetworkError) {
    return "网络异常，请稍后重试"
  }
  if (error.status === 401) {
    return "登录状态已失效，请重新输入原密码"
  }
  return error.message.length > 0 ? error.message : "修改密码失败，请稍后再试"
}

export interface ChangePasswordDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  /** 改密成功后由路由层关闭弹窗并展示提示。 */
  readonly onSuccess: (message: string) => void
}

/**
 * 登录页的「修改密码」弹窗（F-32）。
 *
 * 不新增匿名改密接口：先用电话号 + 原密码调 `/auth/login` 拿临时令牌，
 * 再带临时令牌调 `/auth/change_password`，成功后丢弃令牌，不写入任何存储。
 * 原密码错误沿用登录接口的统一文案，不泄露账号是否存在。
 */
export function ChangePasswordDialog({
  open,
  onOpenChange,
  onSuccess,
}: ChangePasswordDialogProps) {
  const [values, setValues] = useState<FormDialogValues>(EMPTY_VALUES)
  const [dirty, setDirty] = useState(false)
  const [submitError, setSubmitError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)

  const resetForm = useCallback(() => {
    setValues(EMPTY_VALUES)
    setDirty(false)
    setSubmitError(undefined)
  }, [])

  const handleSave = useCallback(
    async (nextValues: FormDialogValues): Promise<boolean> => {
      if (submitting) return false
      setSubmitError(undefined)

      const problem = validatePasswordChange({
        oldPassword: nextValues.oldPassword ?? "",
        newPassword: nextValues.newPassword ?? "",
        confirmPassword: nextValues.confirmPassword ?? "",
      })
      if (problem !== undefined) {
        setSubmitError(problem)
        return false
      }

      setSubmitting(true)
      try {
        const loginResult = await apiRequest<LoginSuccessBody>("/auth/login", {
          method: "POST",
          body: {
            phone: nextValues.phone,
            password: nextValues.oldPassword,
          },
          skipAuth: true,
        })
        if (!loginResult.ok) {
          setSubmitError(formatLoginErrorMessage(loginResult.error))
          return false
        }

        // 临时令牌只放在本次调用的局部变量里，不调用 setToken，也不写任何存储。
        const changeResult = await apiRequest<undefined>("/auth/change_password", {
          method: "POST",
          body: {
            oldPassword: nextValues.oldPassword,
            newPassword: nextValues.newPassword,
            confirmPassword: nextValues.confirmPassword,
          },
          authToken: loginResult.data.token,
        })
        if (!changeResult.ok) {
          setSubmitError(changePasswordErrorMessage(changeResult.error))
          return false
        }

        // 改密成功后旧令牌全部失效：清掉两种存储里的任何令牌，提示用新密码重新登录。
        clearToken()
        resetForm()
        onSuccess(SUCCESS_MESSAGE)
        return true
      } finally {
        setSubmitting(false)
      }
    },
    [onSuccess, resetForm, submitting],
  )

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return
        onOpenChange(next)
        if (!next) resetForm()
      }}
      title="修改密码"
      description={submitError ?? "修改成功后请用新密码重新登录。"}
      descriptionRole={submitError ? "alert" : undefined}
      groups={GROUPS}
      fields={FIELDS}
      values={values}
      dirty={dirty}
      onFieldChange={(fieldId, value) => {
        setValues((previous) => ({ ...previous, [fieldId]: value }))
        setDirty(true)
        setSubmitError(undefined)
      }}
      onCancel={resetForm}
      onDraft={() => {
        /* 改密弹窗不使用暂存 */
      }}
      onSave={(nextValues) => handleSave(nextValues)}
    />
  )
}

export default ChangePasswordDialog