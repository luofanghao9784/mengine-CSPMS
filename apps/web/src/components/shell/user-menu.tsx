import { moveChoiceFocus } from "@/components/ui/choice-navigation"
import { useCallback, useState } from "react"
import { AccountCenter, AccountMenu, Button, Segmented, SideAccount, Stack } from "@lanyun/ui"
import { KeyRound, UserRound } from "lucide-react"
import { useTheme } from "@/lib/theme/theme"
import { useShellSidebar } from "./shell-sidebar-context"

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DetailGrid } from "@/components/business/detail-grid"
import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog/types"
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

export function UserMenu({ displayName, phoneMasked, onLogout, onPasswordChanged }: UserMenuProps) {
  const { roleName, drawer, collapsed } = useShellSidebar()
  const { theme, setTheme } = useTheme()
  const [section, setSection] = useState<string | null>(null)
  const user = { name: displayName, role: roleName, account: phoneMasked }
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

  function changePassword() {
    setOpen(false)
    setSection(null)
    resetChangeForm()
    setChangeOpen(true)
  }

  const sections = [
    { key: "profile", label: "个人资料", icon: <UserRound /> },
    { key: "security", label: "账号与安全", icon: <KeyRound /> },
  ]
  const sectionContent = section === "profile" ? (
    <DetailGrid items={[
      { label: "姓名", value: displayName },
      { label: "手机号", value: phoneMasked || "未设置" },
      ...(roleName ? [{ label: "当前角色", value: roleName }] : []),
    ]} />
  ) : (
    <Button onClick={changePassword}>修改密码</Button>
  )

  return (
    <>
      <div data-slot="shell-user-menu" className={collapsed ? "mx-auto w-7 overflow-clip" : undefined}>
        <SideAccount
          user={user}
          subline={roleName || phoneMasked}
          open={open}
          inline={drawer}
          onOpenChange={setOpen}
          menu={
            <AccountMenu
              user={user}
              items={sections.map(({ key, label, icon }) => ({
                label,
                icon,
                onSelect: () => {
                  setOpen(false)
                  setSection(key)
                },
              }))}
              appearance={theme}
              onAppearanceChange={setTheme}
              onSignOut={() => { setOpen(false); void onLogout() }}
            />
          }
        />
      </div>
      {drawer ? (
        <Dialog open={section !== null} onOpenChange={(next) => { if (!next) setSection(null) }}>
          <DialogContent kind="detail" onKeyDown={moveChoiceFocus}>
            <DialogHeader><DialogTitle>账号中心</DialogTitle></DialogHeader>
            <Stack gap="lg">
              <Segmented
                role="tabs"
                label="账号中心"
                block
                items={sections.map(({ key, label }) => ({ value: key, label }))}
                value={section ?? "profile"}
                onChange={setSection}
              />
              {sectionContent}
            </Stack>
          </DialogContent>
        </Dialog>
      ) : (
        <AccountCenter
          open={section !== null}
          user={user}
          section={section ?? "profile"}
          sections={sections}
          onSectionChange={setSection}
          onClose={() => setSection(null)}
        >
          {sectionContent}
        </AccountCenter>
      )}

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
        onSave={(nextValues) => handleSavePassword(nextValues)}
      />
    </>
  )
}
