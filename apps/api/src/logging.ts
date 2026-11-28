import { redactForLog } from '../../../packages/shared/src/redact.ts';

/**
 * 日志：统一输出 JSON 行，字段先经过 `@mengine/shared` 的 `redactForLog` 脱敏。
 *
 * `redactForLog` 只按**键名**判断敏感度（`password` / `token` / `secret` / `authorization`，
 * 不区分大小写），所以日志对象必须按键组织，不能把整段请求头或请求体拼成字符串再打。
 * 访问日志另外按白名单挑选请求头：`authorization`、`cookie` 这类头连键都不会写进去。
 */

const LEVEL_ORDER = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Number.POSITIVE_INFINITY,
} as const;

export type LogLevel = keyof typeof LEVEL_ORDER;

/** 允许的日志级别，供环境变量校验复用，避免两处各写一份。 */
export const LOG_LEVELS = Object.keys(LEVEL_ORDER) as readonly LogLevel[];

export interface LogSink {
  readonly write: (chunk: string) => void;
}

export interface AppLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

/** 只记录这些请求头；其余（含 `authorization`、`token`、`cookie`）一律不进日志。 */
const LOGGABLE_REQUEST_HEADERS = [
  'content-type',
  'content-length',
  'user-agent',
  'accept',
  'host',
] as const;

/** 查询参数名命中这些词的，值替换成 `***`。 */
const SENSITIVE_QUERY_KEY = /password|token|secret|authorization/i;

export function createLogger(level: LogLevel, sink: LogSink): AppLogger {
  const threshold = LEVEL_ORDER[level];
  const write = (entryLevel: LogLevel, fields: Record<string, unknown>, message: string): void => {
    if (LEVEL_ORDER[entryLevel] < threshold) {
      return;
    }
    const entry = {
      level: entryLevel,
      time: new Date().toISOString(),
      msg: message,
      ...(redactForLog(fields) as Record<string, unknown>),
    };
    sink.write(`${JSON.stringify(entry)}\n`);
  };

  return {
    info: (fields, message) => {
      write('info', fields, message);
    },
    warn: (fields, message) => {
      write('warn', fields, message);
    },
    error: (fields, message) => {
      write('error', fields, message);
    },
  };
}

/** 把 URL 里的敏感查询参数遮掉，避免 `?token=…` 原样进日志或回显给客户端。 */
export function sanitizeUrl(url: string): string {
  const queryStart = url.indexOf('?');
  if (queryStart === -1) {
    return url;
  }
  const path = url.slice(0, queryStart);
  const params = url
    .slice(queryStart + 1)
    .split('&')
    .map((pair) => {
      const separator = pair.indexOf('=');
      const name = separator === -1 ? pair : pair.slice(0, separator);
      if (name.length === 0 || !SENSITIVE_QUERY_KEY.test(name)) {
        return pair;
      }
      return `${name}=***`;
    });
  return `${path}?${params.join('&')}`;
}

function pickLoggableHeaders(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of LOGGABLE_REQUEST_HEADERS) {
    const value = headers[name];
    if (value === undefined) {
      continue;
    }
    picked[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return picked;
}

export interface AccessLogFields {
  readonly requestId: string;
  readonly method: string;
  readonly url: string;
  readonly statusCode: number;
  readonly durationMs: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly remoteAddress?: string | undefined;
}

/**
 * 组装访问日志对象：请求头先按白名单裁剪、URL 先遮住敏感查询参数，
 * 最后整体再过一遍 `redactForLog`，多一层兜底。
 */
export function buildAccessLog(fields: AccessLogFields): Record<string, unknown> {
  return redactForLog({
    requestId: fields.requestId,
    method: fields.method,
    url: sanitizeUrl(fields.url),
    statusCode: fields.statusCode,
    durationMs: fields.durationMs,
    remoteAddress: fields.remoteAddress,
    headers: pickLoggableHeaders(fields.headers),
  }) as Record<string, unknown>;
}

/**
 * 组装错误日志：只取错误对象的名字、消息、堆栈，不序列化整个 error，
 * 免得把 error 上挂着的 `config.headers.authorization` 之类带进日志。
 */
export function buildErrorLog(error: unknown, requestId: string): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return redactForLog({
      requestId,
      errorName: typeof error,
      message: String(error),
      stack: '',
    }) as Record<string, unknown>;
  }
  return redactForLog({
    requestId,
    errorName: error.name,
    message: error.message,
    stack: error.stack ?? '',
  }) as Record<string, unknown>;
}
