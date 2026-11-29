/**
 * 修改密码的前端校验（F-32）。
 *
 * 规则与后端 `apps/api/src/routes/auth.ts` 的 `assertNewPasswordPolicy` 保持一致：
 * 新密码至少 8 位，UTF-8 编码后不超过 1024 字节。前端只做提前提示，
 * 服务端仍会独立校验；两边不另写一套不同的规则。
 */

export const NEW_PASSWORD_MIN_LENGTH = 8

export const NEW_PASSWORD_MAX_BYTES = 1024

export interface PasswordChangeValues {
  readonly oldPassword: string
  readonly newPassword: string
  readonly confirmPassword: string
}

export function validateNewPasswordPolicy(newPassword: string): string | undefined {
  if (newPassword.length < NEW_PASSWORD_MIN_LENGTH) {
    return `新密码长度不得少于 ${NEW_PASSWORD_MIN_LENGTH} 位`
  }
  if (new TextEncoder().encode(newPassword).byteLength > NEW_PASSWORD_MAX_BYTES) {
    return `新密码过长：UTF-8 编码后不得超过 ${NEW_PASSWORD_MAX_BYTES} 字节`
  }
  return undefined
}

/** 返回第一条不满足的校验文案；全部通过时返回 undefined。 */
export function validatePasswordChange(values: PasswordChangeValues): string | undefined {
  if (values.newPassword !== values.confirmPassword) {
    return "两次输入的新密码不一致"
  }
  if (values.oldPassword === values.newPassword) {
    return "新密码不能与当前密码相同"
  }
  return validateNewPasswordPolicy(values.newPassword)
}