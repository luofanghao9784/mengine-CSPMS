import { redactForLog } from '@mengine/shared';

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

/**
 * 完整的 UUID 记号原样放行：其十六进制片段偶尔会出现「11 位数字后接字母」，不能误当手机号遮掉。
 * 前后必须不是字母、数字、连字符，所以夹在自由文本里的 UUID 形态片段不享受放行。
 */
const PHONE_OR_UUID =
  /(?<![0-9a-z-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-z-])|(?<!\d)1[3-9]\d{9}(?!\d)/gi;

function redactPhoneNumbers(text: string): string {
  return text.replace(PHONE_OR_UUID, (match) => (match.includes('-') ? match : '***'));
}

function decodeUrlComponent(value: string, formEncoded = false): string {
  try {
    return decodeURIComponent(formEncoded ? value.replaceAll('+', ' ') : value);
  } catch {
    return value;
  }
}

function sanitizePathSegment(segment: string): string {
  const decoded = decodeUrlComponent(segment);
  if (redactPhoneNumbers(decoded) === decoded) {
    return segment;
  }
  if (decoded === segment) {
    return redactPhoneNumbers(segment);
  }

  // 按连续数字判断边界，跳过其他百分号编码，保留号码以外的原始字节。
  return segment.replace(/((?:%3\d|\d)+)|%[\da-f]{2}/gi, (part, digits: string | undefined) => {
    if (digits === undefined) {
      return part;
    }
    const decodedDigits = decodeURIComponent(digits);
    return redactPhoneNumbers(decodedDigits) === decodedDigits ? part : '***';
  });
}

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

/** 遮住 URL 里的敏感查询参数和手机号，供日志及 404 提示使用。 */
export function sanitizeUrl(url: string): string {
  const queryStart = url.indexOf('?');
  const path = (queryStart === -1 ? url : url.slice(0, queryStart))
    .split('/')
    .map(sanitizePathSegment)
    .join('/');
  if (queryStart === -1) {
    return path;
  }
  const params = url
    .slice(queryStart + 1)
    .split('&')
    .map((pair) => {
      const separator = pair.indexOf('=');
      const name = separator === -1 ? pair : pair.slice(0, separator);
      if (SENSITIVE_QUERY_KEY.test(name)) {
        return `${name}=***`;
      }
      if (separator === -1) {
        return pair;
      }
      const value = decodeUrlComponent(pair.slice(separator + 1), true);
      return redactPhoneNumbers(value) === value ? pair : `${name}=***`;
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
 * 组装访问日志对象：请求头先按白名单裁剪、URL 先遮住敏感查询参数和手机号，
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
      message: redactPhoneNumbers(String(error)),
      stack: '',
    }) as Record<string, unknown>;
  }
  return redactForLog({
    requestId,
    errorName: error.name,
    message: redactPhoneNumbers(error.message),
    stack: redactPhoneNumbers(error.stack ?? ''),
  }) as Record<string, unknown>;
}
