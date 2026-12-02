import { useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiRequest } from "@/lib/api/client"
import { ApiError, NetworkError } from "@/lib/api/errors"
import { clearProjectCache } from "@/lib/api/project-access-cache"
import { clearToken } from "@/lib/api/token-store"
import { validatePasswordChange, type PasswordChangeValues } from "@/lib/password-policy"

const EMPTY_VALUES: PasswordChangeValues = {
  oldPassword: "",
  newPassword: "",
  confirmPassword: "",
}

function changePasswordErrorMessage(error: ApiError | NetworkError): string {
  if (error instanceof NetworkError) {
    return "网络异常，请稍后重试"
  }
  if (error.status === 401) {
    return "登录状态已失效，请重新登录后再试"
  }
  return error.message.length > 0 ? error.message : "修改密码失败，请稍后再试"
}

export interface ForcedPasswordChangePageProps {
  /** 测试注入：返回 null 表示成功；缺省时直接调用 `/auth/change_password`。 */
  readonly onSubmit?: (values: PasswordChangeValues) => Promise<ApiError | NetworkError | null>
  /** 改密成功后的回调；缺省时清空令牌并整页回到登录页。 */
  readonly onChanged?: () => void
}

/**
 * 强制改密页（F-94）。
 *
 * 登录响应 / `/auth/me` 的 `mustChangePassword` 为 true 时，前端只渲染本页；
 * 服务端守卫此时只放行改密、登出与 `/auth/me`，业务接口全部 403。
 * 改密成功会吊销本人全部旧会话，因此这里清掉本地令牌并回到登录页，用新密码重新登录。
 */
export function ForcedPasswordChangePage({
  onSubmit,
  onChanged,
}: ForcedPasswordChangePageProps) {
  const [values, setValues] = useState<PasswordChangeValues>(EMPTY_VALUES)
  const [error, setError] = useState<string | undefined>(undefined)
  const [pending, setPending] = useState(false)

  const update = (field: keyof PasswordChangeValues, value: string) => {
    setValues((previous) => ({ ...previous, [field]: value }))
    setError(undefined)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending) return

    const problem = validatePasswordChange(values)
    if (problem !== undefined) {
      setError(problem)
      return
    }

    setPending(true)
    setError(undefined)
    try {
      const outcome =
        onSubmit === undefined
          ? await apiRequest<undefined>("/auth/change_password", {
            method: "POST",
            body: {
              oldPassword: values.oldPassword,
              newPassword: values.newPassword,
              confirmPassword: values.confirmPassword,
            },
          })
          : await onSubmit(values).then((failure) =>
            failure === null ? ({ ok: true as const }) : ({ ok: false as const, error: failure }),
          )

      if (!outcome.ok) {
        setError(changePasswordErrorMessage(outcome.error))
        return
      }

      clearToken()
      clearProjectCache()
      if (onChanged !== undefined) {
        onChanged()
      } else {
        window.location.assign("/login")
      }
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-muted px-6 py-12">
      <div className="w-full max-w-[420px] rounded-xl bg-card p-8 shadow-2xl ring-1 ring-black/10">
        <h1 className="text-lg font-semibold text-card-foreground">修改密码</h1>
        <p className="mt-1 text-[13px] text-muted-foreground">
          首次登录或密码被管理员重置后，需要先修改密码。修改成功后请用新密码重新登录。
        </p>

        <form className="mt-5 space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="forced-old-password">原密码</Label>
            <Input
              id="forced-old-password"
              type="password"
              autoComplete="current-password"
              value={values.oldPassword}
              disabled={pending}
              onChange={(event) => update("oldPassword", event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forced-new-password">新密码</Label>
            <Input
              id="forced-new-password"
              type="password"
              autoComplete="new-password"
              value={values.newPassword}
              disabled={pending}
              onChange={(event) => update("newPassword", event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forced-confirm-password">确认新密码</Label>
            <Input
              id="forced-confirm-password"
              type="password"
              autoComplete="new-password"
              value={values.confirmPassword}
              disabled={pending}
              onChange={(event) => update("confirmPassword", event.target.value)}
            />
          </div>
          {error !== undefined ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="h-10 w-full" disabled={pending} aria-busy={pending}>
            {pending ? "提交中…" : "修改密码"}
          </Button>
        </form>
      </div>
    </div>
  )
}

export default ForcedPasswordChangePage