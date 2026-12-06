/**
 * 登录页的前端校验规则（F-10）。
 *
 * 只做任务说明要求的两条：电话号 3–20 位且不含空格，密码至少 6 位。
 * 电话号不按手机号规则收紧（可以是座机），也不做真实账号校验 —— 那是服务端的事。
 * 校验函数是纯函数，返回错误文案或 undefined，便于单测与在表单里复用。
 */

export interface LoginValues {
  phone: string
  password: string
}

export type LoginField = keyof LoginValues

export type LoginErrors = Partial<Record<LoginField, string>>

export const PHONE_MIN_LENGTH = 3
export const PHONE_MAX_LENGTH = 20
export const PASSWORD_MIN_LENGTH = 6

/**
 * 联系人开户/改号的前端校验（CSP-288 / #339）。
 * 与 API `apps/api/src/routes/party-accounts.ts` 的 `ACCOUNT_PHONE_MAX_LENGTH` 对应：
 * 登录号必须能通过登录页 `validatePhone`，否则开出的账号登不进去。
 */
export const ACCOUNT_PHONE_MIN_LENGTH = 5
export const ACCOUNT_PHONE_MAX_LENGTH = PHONE_MAX_LENGTH
const ACCOUNT_PHONE_PATTERN = /^(?=.*[0-9])[0-9+\-()]{5,20}$/u

/** 表单字段的校验顺序，也是提交失败时寻找「第一个错误字段」的顺序。 */
export const LOGIN_FIELDS: readonly LoginField[] = ["phone", "password"]

export function validatePhone(phone: string): string | undefined {
  if (phone.length === 0) return "请输入电话号"
  if (/\s/u.test(phone)) return "电话号不能包含空格"
  if (phone.length < PHONE_MIN_LENGTH || phone.length > PHONE_MAX_LENGTH) {
    return `电话号长度在${PHONE_MIN_LENGTH}到${PHONE_MAX_LENGTH}个字符`
  }
  return undefined
}

/**
 * 联系人登录电话（开户/改号）校验：先复用登录页 `validatePhone`（长度 3–20、无空白），
 * 再收紧到 5–20 字符、字符集 `[0-9+\-()]`、至少 1 位数字、不含掩码 `*`。
 * 返回中文错误文案；通过返回 undefined。
 */
export function validateAccountPhone(phone: string): string | undefined {
  const loginError = validatePhone(phone)
  if (loginError !== undefined) return loginError
  if (phone.length < ACCOUNT_PHONE_MIN_LENGTH) {
    return `联系电话长度至少${ACCOUNT_PHONE_MIN_LENGTH}个字符`
  }
  if (phone.includes("*")) return "联系电话不能是掩码"
  if (!ACCOUNT_PHONE_PATTERN.test(phone)) {
    return "联系电话须为数字或 + - ( )，且至少包含 1 位数字"
  }
  return undefined
}

export function validatePassword(password: string): string | undefined {
  if (password.length === 0) return "请输入密码"
  if (password.length < PASSWORD_MIN_LENGTH) return `密码长度至少${PASSWORD_MIN_LENGTH}位`
  return undefined
}

export function validateLoginField(field: LoginField, value: string): string | undefined {
  return field === "phone" ? validatePhone(value) : validatePassword(value)
}

export function validateLogin(values: LoginValues): LoginErrors {
  const errors: LoginErrors = {}
  for (const field of LOGIN_FIELDS) {
    const message = validateLoginField(field, values[field])
    if (message) errors[field] = message
  }
  return errors
}
