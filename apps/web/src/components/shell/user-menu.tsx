import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react"
import { KeyRound, LogOut } from "lucide-react"

import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog/types"
import { Button } from "@/components/ui/button"
import { apiRequest } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import { validatePasswordChange } from "@/lib/password-policy"

export interface UserMenuProps {
  readonly displayName: string
  /** 当前用户的脱敏手机号，显示在姓名下方；不传时只显示姓名。 */
  readonly phoneMasked?: string
  readonly onLogout: () => void | Promise<void>
  readonly onPasswordChanged: () => void | Promise<void>
}

const CHANGE_PASSWORD_GROUPS: FormDialogGroup[] = [{ id: "password", title: "修改密码" }]

const CHANGE_PASSWORD_FIELDS: FormDialogField[] = [
  {
    id: "oldPassword",
    groupId: "password",
    label: "当前密码",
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

function initialsFromDisplayName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) return "测"
  return trimmed.slice(0, 1)
}

export function UserMenu({ displayName, phoneMasked, onLogout, onPasswordChanged }: UserMenuProps) {
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [changeOpen, setChangeOpen] = useState(false)
  const [values, setValues] = useState<FormDialogValues>({
    oldPassword: "",
    newPassword: "",
    confirmPassword: "",
  })
  const [dirty, setDirty] = useState(false)
  const [submitError, setSubmitError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (!rootRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  const resetChangeForm = useCallback(() => {
    setValues({ oldPassword: "", newPassword: "", confirmPassword: "" })
    setDirty(false)
    setSubmitError(undefined)
  }, [])

  const handleSavePassword = useCallback(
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
      const result = await apiRequest<undefined>("/auth/change_password", {
        method: "POST",
        body: {
          oldPassword: nextValues.oldPassword,
          newPassword: nextValues.newPassword,
          confirmPassword: nextValues.confirmPassword,
        },
      })
      setSubmitting(false)
      if (!result.ok) {
        const message =
          result.error instanceof ApiError && result.error.message.length > 0
            ? result.error.message
            : "修改密码失败，请稍后再试"
        setSubmitError(message)
        return false
      }
      resetChangeForm()
      await onPasswordChanged()
      return true
    },
    [onPasswordChanged, resetChangeForm, submitting],
  )

  return (
    <>
      <UserMenuDropdown
        rootRef={rootRef}
        menuId={menuId}
        displayName={displayName}
        phoneMasked={phoneMasked}
        open={open}
        onToggle={() => setOpen((previous) => !previous)}
        onChangePassword={() => {
          setOpen(false)
          resetChangeForm()
          setChangeOpen(true)
        }}
        onLogout={() => {
          setOpen(false)
          void onLogout()
        }}
      />

      <FormDialog
        open={changeOpen}
        onOpenChange={(next) => {
          if (submitting) return
          setChangeOpen(next)
          if (!next) resetChangeForm()
        }}
        title="修改密码"
        description={submitError ?? "修改成功后需要重新登录。"}
        descriptionRole={submitError ? "alert" : undefined}
        groups={CHANGE_PASSWORD_GROUPS}
        fields={CHANGE_PASSWORD_FIELDS}
        values={values}
        dirty={dirty}
        onFieldChange={(fieldId, value) => {
          setValues((previous) => ({ ...previous, [fieldId]: value }))
          setDirty(true)
          setSubmitError(undefined)
        }}
        onCancel={resetChangeForm}
        onDraft={() => {
          /* 改密弹窗不使用暂存 */
        }}
        onSave={(nextValues) => handleSavePassword(nextValues)}
      />
    </>
  )
}

interface UserMenuDropdownProps {
  readonly rootRef: RefObject<HTMLDivElement | null>
  readonly menuId: string
  readonly displayName: string
  readonly phoneMasked?: string
  readonly open: boolean
  readonly onToggle: () => void
  readonly onChangePassword: () => void
  readonly onLogout: () => void
}

function UserMenuDropdown({
  rootRef,
  menuId,
  displayName,
  phoneMasked,
  open,
  onToggle,
  onChangePassword,
  onLogout,
}: UserMenuDropdownProps) {
  return (
    <div ref={rootRef} className="relative flex items-center gap-2" data-slot="shell-user-menu">
      <button
        type="button"
        id={`${menuId}-trigger`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={`${menuId}-menu`}
        className="flex items-center gap-2 rounded-md py-1 pr-1 pl-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={onToggle}
      >
        <span
          aria-hidden="true"
          data-slot="shell-user-avatar"
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[12px] font-semibold text-white shadow-[0_0_0_2px_var(--card),0_0_0_3px_var(--brand-500)]"
        >
          {initialsFromDisplayName(displayName)}
        </span>
        <span className="hidden min-w-0 flex-col items-start sm:flex">
          <span className="max-w-[8rem] truncate text-[13px] leading-[1.2] font-medium">
            {displayName}
          </span>
          {phoneMasked === undefined ? null : (
            <span className="max-w-[8rem] truncate text-[11px] leading-[1.5] text-muted-foreground">
              {phoneMasked}
            </span>
          )}
        </span>
      </button>
      {open ? (
        <div
          id={`${menuId}-menu`}
          role="menu"
          aria-labelledby={`${menuId}-trigger`}
          className="absolute top-full right-0 z-50 mt-1 min-w-[10rem] rounded-md border bg-popover p-1 shadow-md"
        >
          <Button
            type="button"
            role="menuitem"
            variant="ghost"
            className="h-8 w-full justify-start gap-2 px-2 text-[12px] leading-[1.5] font-normal"
            onClick={onChangePassword}
          >
            <KeyRound aria-hidden="true" className="size-3.5" />
            修改密码
          </Button>
          <Button
            type="button"
            role="menuitem"
            variant="ghost"
            className="h-8 w-full justify-start gap-2 px-2 text-[12px] leading-[1.5] font-normal"
            onClick={() => void onLogout()}
          >
            <LogOut aria-hidden="true" className="size-3.5" />
            退出登录
          </Button>
        </div>
      ) : null}
    </div>
  )
}