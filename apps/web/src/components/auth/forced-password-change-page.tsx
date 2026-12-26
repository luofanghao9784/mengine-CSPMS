import { useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiRequest } from "@/lib/api/client"
import { ApiError, NetworkError } from "@/lib/api/errors"
import { clearProjectCache } from "@/lib/api/project-access-cache"
import { clearToken } from "@/lib/api/token-store"
import type { ChangePasswordSuccessBody } from "@/lib/api/types"
import { validatePasswordChange, type PasswordChangeValues } from "@/lib/password-policy"
import { useSession } from "@/lib/session/session-provider"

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

/** 测试注入的提交结果：`null` 表示成功但没有新令牌（旧后端 204 的等价场景）。 */
export type ForcedPasswordChangeSubmitResult =
  | { readonly token?: string }
  | ApiError
  | NetworkError
  | null

export interface ForcedPasswordChangePageProps {
  /** 测试注入：返回 `null` 或 `{ token? }` 表示成功；缺省时直接调用 `/auth/change_password`。 */
  readonly onSubmit?: (values: PasswordChangeValues) => Promise<ForcedPasswordChangeSubmitResult>
  /** 改密成功后的回调；缺省时按结果进入系统（新令牌）或整页回到登录页（无令牌兜底）。 */
  readonly onChanged?: () => void
}

/**
 * 强制改密页（F-94）。
 *
 * 登录响应 / `/auth/me` 的 `mustChangePassword` 为 true 时，前端只渲染本页；
 * 服务端守卫此时只放行改密、登出与 `/auth/me`，业务接口全部 403。
 * 强制改密成功后服务端会吊销旧会话并重新签发令牌：这里沿用当前存储位置写入新令牌、
 * 清掉旧会话派生的项目访问缓存并重新取 `/auth/me`，随后路由直接按原有落点进入系统。
 * 只有响应里没有令牌（例如旧后端返回 204）时才退回「清令牌回登录页」。
 */
export function ForcedPasswordChangePage({
  onSubmit,
  onChanged,
}: ForcedPasswordChangePageProps) {
  const session = useSession()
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

    if (values.oldPassword.length === 0) {
      setError("请输入原密码")
      return
    }
    if (values.newPassword.length === 0) {
      setError("请输入新密码")
      return
    }
    if (values.confirmPassword.length === 0) {
      setError("请再次输入新密码")
      return
    }

    const problem = validatePasswordChange(values)
    if (problem !== undefined) {
      setError(problem)
      return
    }

    setPending(true)
    setError(undefined)
    try {
      let failure: ApiError | NetworkError | null = null
      let issuedToken: string | undefined

      if (onSubmit === undefined) {
        const response = await apiRequest<ChangePasswordSuccessBody | undefined>("/auth/change_password", {
          method: "POST",
          body: {
            oldPassword: values.oldPassword,
            newPassword: values.newPassword,
            confirmPassword: values.confirmPassword,
          },
        })
        if (response.ok) {
          issuedToken = response.data?.token
        } else {
          failure = response.error
        }
      } else {
        const injected = await onSubmit(values)
        if (injected instanceof ApiError || injected instanceof NetworkError) {
          failure = injected
        } else if (injected !== null) {
          issuedToken = injected.token
        }
      }

      if (failure !== null) {
        setError(changePasswordErrorMessage(failure))
        return
      }

      if (issuedToken !== undefined && issuedToken.length > 0) {
        const error = await session.applyIssuedToken(issuedToken)
        if (error !== null) {
          setError(changePasswordErrorMessage(error))
          return
        }
        onChanged?.()
        return
      }

      // 兜底：响应没有新令牌（旧后端 204）时保持原行为，清令牌回登录页重新登录。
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
      <div className="w-full max-w-[420px] rounded-4xl bg-card p-8 shadow-xl">
        <h1 className="ly-title font-semibold text-card-foreground">修改密码</h1> {/* lanyun-ui-check-ignore 独立认证流程，无标签栏 */}
        <p className="mt-1 ly-body text-muted-foreground">
          首次登录或密码被管理员重置后，需要先修改密码。修改成功后直接进入系统。
        </p>

        <form className="cspms-form-section mt-5 space-y-3" onSubmit={submit} noValidate>
          <div className="space-y-1">
            <Label data-required htmlFor="forced-old-password">原密码</Label>
            <Input
              aria-required
              id="forced-old-password"
              type="password"
              autoComplete="current-password"
              value={values.oldPassword}
              disabled={pending}
              onChange={(event) => update("oldPassword", event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label data-required htmlFor="forced-new-password">新密码</Label>
            <Input
              aria-required
              id="forced-new-password"
              type="password"
              autoComplete="new-password"
              value={values.newPassword}
              disabled={pending}
              onChange={(event) => update("newPassword", event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label data-required htmlFor="forced-confirm-password">确认新密码</Label>
            <Input
              aria-required
              id="forced-confirm-password"
              type="password"
              autoComplete="new-password"
              value={values.confirmPassword}
              disabled={pending}
              onChange={(event) => update("confirmPassword", event.target.value)}
            />
          </div>
          {error !== undefined ? (
            <p role="alert" className="ly-footnote text-destructive">
              {error}
            </p>
          ) : null}
          <Button loading={pending} type="submit" className="w-full">
            修改密码
          </Button>
        </form>
      </div>
    </div>
  )
}

export default ForcedPasswordChangePage
