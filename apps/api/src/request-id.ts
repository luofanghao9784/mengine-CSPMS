/**
 * 请求 ID：沿用客户端传入的 `x-request-id`，但先做长度与字符校验；
 * 不合法时一律换成服务端生成的 ID，且不把客户端原值写回响应或日志。
 */
export const REQUEST_ID_HEADER = 'x-request-id';

/** 允许的最大长度；UUID 为 36 位，留出富余但足以挡住超长值。 */
export const MAX_REQUEST_ID_LENGTH = 64;

/** 只允许字母、数字、点、下划线、短横线，避免控制字符、空白与日志注入。 */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]+$/u;

export type RequestIdResolution =
  | { readonly kind: 'generated' }
  | { readonly kind: 'given'; readonly value: string }
  | { readonly kind: 'invalid' };

/**
 * 判定请求头里的 ID 能不能直接用。
 *
 * - 未传或空串：`generated`，由服务端生成；
 * - 长度 1-64 且字符都在白名单内：`given`，直接沿用；
 * - 超长或含其它字符：`invalid`，调用方应返回 400 并改用服务端生成的 ID。
 */
export function resolveRequestId(raw: string | undefined): RequestIdResolution {
  if (raw === undefined || raw.length === 0) {
    return { kind: 'generated' };
  }
  if (raw.length > MAX_REQUEST_ID_LENGTH) {
    return { kind: 'invalid' };
  }
  if (!REQUEST_ID_PATTERN.test(raw)) {
    return { kind: 'invalid' };
  }
  return { kind: 'given', value: raw };
}
