import { writeSync } from 'node:fs';
import process from 'node:process';

import { type AppLogger, type LogSink, buildErrorLog, createLogger } from './logging.ts';

/** 未处理的 Promise 拒绝一律以该退出码结束进程，便于部署脚本识别。 */
export const UNHANDLED_REJECTION_EXIT_CODE = 1;

/**
 * 退出前最后一次写日志用同步写：`process.exit()` 不会等待异步写入，
 * 用异步 stdout 会把最后一条日志截断。字段仍然经过 `redactForLog`，脱敏不受影响。
 */
export const EXIT_SINK: LogSink = {
  write: (chunk) => {
    writeSync(1, chunk);
  },
};

/** 此时没有关联的 HTTP 请求，用固定值占住日志的 requestId 字段。 */
const NO_REQUEST_ID = 'unhandled-rejection';

export interface ReportOptions {
  /** 复用应用自己的 logger；不传时现场创建一个只写 stdout 的 logger。 */
  readonly logger?: AppLogger;
  /** 日志输出目标；与 `logger` 二选一，测试里常用内存 sink。 */
  readonly sink?: LogSink;
  /** 结束进程的方式，测试里可注入；默认 `process.exit`。 */
  readonly exit?: (code: number) => void;
}

/**
 * 运行期出现未处理的 Promise 拒绝，说明有代码路径绕过了统一异常处理。
 * 记一条脱敏后的 error 日志，然后以非 0 退出码结束进程，不带着未知状态继续服务。
 */
export function reportUnhandledRejection(error: unknown, options: ReportOptions = {}): void {
  const logger = options.logger ?? createLogger('error', options.sink ?? EXIT_SINK);
  logger.error(buildErrorLog(error, NO_REQUEST_ID), 'unhandled rejection');
  const exit = options.exit ?? ((code: number) => process.exit(code));
  exit(UNHANDLED_REJECTION_EXIT_CODE);
}

/**
 * 注册 `unhandledRejection` 处理，返回注销函数。
 *
 * 注册应在任何异步工作开始前完成，启动阶段与运行阶段的拒绝都会被记录并终止进程。
 * 传入应用 logger 时复用它（格式一致、级别可控）；不传时退回同步写 stdout 的 logger，
 * 供应用还没建起来的启动阶段使用。
 */
export function installUnhandledRejectionHandler(options: ReportOptions = {}): () => void {
  const handler = (reason: unknown): void => {
    reportUnhandledRejection(reason, options);
  };
  process.on('unhandledRejection', handler);
  return () => {
    process.off('unhandledRejection', handler);
  };
}
