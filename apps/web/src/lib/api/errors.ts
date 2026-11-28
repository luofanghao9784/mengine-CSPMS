/** 业务/API 层错误：对应非 2xx 且已解析响应体的情况。 */
export class ApiError extends Error {
  override readonly name = "ApiError"
  readonly code: string
  readonly status: number
  readonly requestId: string
  /** 登录限流（429）时由服务端 `Retry-After` 解析出的秒数。 */
  readonly retryAfterSeconds?: number

  constructor(
    message: string,
    options: {
      readonly code: string
      readonly status: number
      readonly requestId: string
      readonly retryAfterSeconds?: number
    },
  ) {
    super(message)
    this.code = options.code
    this.status = options.status
    this.requestId = options.requestId
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

export type NetworkErrorReason = "offline" | "timeout" | "aborted"

/** 传输层错误：断网、超时、主动取消。 */
export class NetworkError extends Error {
  override readonly name = "NetworkError"
  readonly reason: NetworkErrorReason

  constructor(message: string, reason: NetworkErrorReason) {
    super(message)
    this.reason = reason
  }
}