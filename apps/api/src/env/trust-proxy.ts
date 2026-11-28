/**
 * 解析 `TRUST_PROXY` 环境变量，供 Fastify `trustProxy` 使用。
 * 允许 `false`、单个地址或逗号分隔的多个地址；禁止 `true`。
 */

const FORBIDDEN_TRUE = 'true';

export type TrustProxySetting = false | string | readonly string[];

function splitAddresses(raw: string): readonly string[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error('TRUST_PROXY 不能为空');
  }
  return parts;
}

/** 将校验前的字符串解析为 Fastify 可接受的 trustProxy 形态。 */
export function parseTrustProxyString(raw: string): TrustProxySetting {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'false') {
    return false;
  }
  if (lower === FORBIDDEN_TRUE) {
    throw new Error('TRUST_PROXY 不允许设为 true');
  }
  const parts = splitAddresses(trimmed);
  if (parts.length === 1) {
    return parts[0]!;
  }
  return parts;
}

export function trustProxyForFastify(setting: TrustProxySetting): false | string | string[] {
  if (setting === false) {
    return false;
  }
  if (typeof setting === 'string') {
    return setting;
  }
  return [...setting];
}