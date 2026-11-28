import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

import { type LogSink, createLogger } from './logging.ts';
import {
  UNHANDLED_REJECTION_EXIT_CODE,
  installUnhandledRejectionHandler,
  reportUnhandledRejection,
} from './startup.ts';

// 编造的测试值，带「测试-」标记。
const FAKE_PASSWORD = '测试-假口令-不得出现在日志里';
const FAKE_AUTH_HEADER = 'Bearer 测试-假令牌-不得出现在日志里';
const FAKE_REJECTION_MESSAGE = '测试-注入 logger 的拒绝原因';

const API_ROOT = path.resolve(import.meta.dirname, '..');

/** 用内存 sink 收日志，避免断言落在进程 stdout 上。 */
function captureSink(): { readonly sink: LogSink; readonly text: () => string } {
  const chunks: string[] = [];
  return {
    sink: {
      write: (chunk) => {
        chunks.push(chunk);
      },
    },
    text: () => chunks.join(''),
  };
}

function parseSingleEntry(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

describe('reportUnhandledRejection', () => {
  it('记录脱敏后的 error 日志，并以非 0 退出码结束进程', () => {
    const sink = captureSink();
    const exitCodes: number[] = [];

    reportUnhandledRejection(
      Object.assign(new Error('测试-未处理的拒绝'), {
        password: FAKE_PASSWORD,
        config: { headers: { authorization: FAKE_AUTH_HEADER } },
      }),
      {
        sink: sink.sink,
        exit: (code) => {
          exitCodes.push(code);
        },
      },
    );

    expect(exitCodes).toEqual([UNHANDLED_REJECTION_EXIT_CODE]);
    expect(UNHANDLED_REJECTION_EXIT_CODE).not.toBe(0);

    const entry = parseSingleEntry(sink.text());
    expect(entry['level']).toBe('error');
    expect(entry['msg']).toBe('unhandled rejection');
    expect(entry['requestId']).toBe('unhandled-rejection');
    expect(entry['errorName']).toBe('Error');
    expect(entry['message']).toBe('测试-未处理的拒绝');
    expect(String(entry['stack'])).toContain('测试-未处理的拒绝');
    // 挂在 error 上的敏感字段不能被序列化进日志。
    expect(sink.text()).not.toContain(FAKE_PASSWORD);
    expect(sink.text()).not.toContain('测试-假令牌');
  });

  it('非 Error 的拒绝原因也能安全记录', () => {
    const sink = captureSink();
    reportUnhandledRejection('测试-字符串拒绝原因', {
      sink: sink.sink,
      exit: () => {
        /* 本用例只验证日志内容，不关心退出码 */
      },
    });

    const entry = parseSingleEntry(sink.text());
    expect(entry['errorName']).toBe('string');
    expect(entry['message']).toBe('测试-字符串拒绝原因');
  });
});

describe('installUnhandledRejectionHandler', () => {
  it('复用应用 logger 记录拒绝原因，并以非 0 退出码结束进程', () => {
    const entries: Record<string, unknown>[] = [];
    const logger = createLogger('error', {
      write: (chunk) => {
        entries.push(JSON.parse(chunk) as Record<string, unknown>);
      },
    });
    const exitCodes: number[] = [];

    const uninstall = installUnhandledRejectionHandler({
      logger,
      exit: (code) => {
        exitCodes.push(code);
      },
    });

    // vitest 自身也会注册 unhandledRejection 监听器，所以只比较注册前后的数量差。
    const countWithHandler = process.listeners('unhandledRejection').length;

    try {
      const listeners = process.listeners('unhandledRejection');
      const handler = listeners[listeners.length - 1] as (reason: unknown) => void;
      handler(new Error(FAKE_REJECTION_MESSAGE));
    } finally {
      uninstall();
    }

    expect(exitCodes).toEqual([UNHANDLED_REJECTION_EXIT_CODE]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.['level']).toBe('error');
    expect(entries[0]?.['msg']).toBe('unhandled rejection');
    expect(entries[0]?.['message']).toBe(FAKE_REJECTION_MESSAGE);
    // 注销后监听器数量回到注册前的水平。
    expect(process.listeners('unhandledRejection')).toHaveLength(countWithHandler - 1);
  });

  it('真实进程里未处理的拒绝会让进程以非 0 退出，且日志经过脱敏', () => {
    const script = `
      const { installUnhandledRejectionHandler } = await import('./src/startup.ts');
      installUnhandledRejectionHandler();
      const error = Object.assign(new Error('测试-未处理的拒绝'), {
        password: ${JSON.stringify(FAKE_PASSWORD)},
        config: { headers: { authorization: ${JSON.stringify(FAKE_AUTH_HEADER)} } },
      });
      Promise.reject(error);
      // 保持事件循环存活，等 unhandledRejection 触发；进程不该走到这里。
      setTimeout(() => {
        console.log('KEPT_RUNNING');
      }, 5000);
    `;

    const result = spawnSync(
      process.execPath,
      ['--conditions=development', '--input-type=module', '-e', script],
      {
        cwd: API_ROOT,
        encoding: 'utf8',
        timeout: 20_000,
        env: { PATH: process.env['PATH'] ?? '' },
      },
    );
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(UNHANDLED_REJECTION_EXIT_CODE);
    expect(output).toContain('unhandled rejection');
    expect(output).not.toContain(FAKE_PASSWORD);
    expect(output).not.toContain('测试-假令牌');
    // 进程应当在拒绝发生后立即结束，而不是带着坏状态继续跑到定时器。
    expect(output).not.toContain('KEPT_RUNNING');
  });
});
