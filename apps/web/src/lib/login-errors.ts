import { ApiError, NetworkError } from "@/lib/api/errors"

/** 将登录接口错误映射为登录页展示的统一文案。 */
export function formatLoginErrorMessage(error: ApiError | NetworkError): string {
  if (error instanceof NetworkError) {
    return "网络异常，请稍后重试"
  }
  if (error.status === 401) {
    return "未能获取您的权限信息，请确认用户名或密码是否正确"
  }
  if (error.code === "NO_WORKSPACE") {
    return "当前账号未关联公司或项目，无法登录，请联系管理员"
  }
  if (error.status === 403) {
    return "账号已停用，请联系公司管理员"
  }
  if (error.status === 429) {
    const seconds = error.retryAfterSeconds ?? 60
    const minutes = Math.max(1, Math.ceil(seconds / 60))
    return `尝试次数过多，请 ${minutes} 分钟后再试`
  }
  return error.message.length > 0 ? error.message : "登录失败，请稍后再试"
}