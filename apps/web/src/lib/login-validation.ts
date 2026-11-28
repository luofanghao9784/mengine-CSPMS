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

/** 表单字段的校验顺序，也是提交失败时寻找「第一个错误字段」的顺序。 */
export const LOGIN_FIELDS: readonly LoginField[] = ["phone", "password"]

export function validatePhone(phone: string): string | undefined {
  if (phone.length === 0) {
    return `请输入电话号（${PHONE_MIN_LENGTH}–${PHONE_MAX_LENGTH} 位，不能含空格）`
  }
  if (/\s/u.test(phone)) return "电话号不能包含空格"
  if (phone.length < PHONE_MIN_LENGTH) return `电话号至少 ${PHONE_MIN_LENGTH} 位`
  if (phone.length > PHONE_MAX_LENGTH) return `电话号最多 ${PHONE_MAX_LENGTH} 位`
  return undefined
}

export function validatePassword(password: string): string | undefined {
  if (password.length === 0) return `请输入密码（至少 ${PASSWORD_MIN_LENGTH} 位）`
  if (password.length < PASSWORD_MIN_LENGTH) return `密码至少 ${PASSWORD_MIN_LENGTH} 位`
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
