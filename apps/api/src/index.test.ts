import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

// 编造的测试值，带「测试-」标记；只用于验证「错误文案不回显变量值」。
const FAKE_PORT_VALUE = '测试-假端口值-不可回显';
const FAKE_ENV_VALUE = '测试-假环境值-不可回显';
// 合法的假密钥（≥32 字符），只用于本地用例。
const FAKE_TOKEN_SECRET = '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz';
// 过短的假密钥，用来验证启动失败时文案不回显密钥。
const FAKE_SHORT_SECRET = '测试-短密钥-不可回显';

const API_ROOT = path.resolve(import.meta.dirname, '..');

/**
 * 子进程与 `pnpm dev:api` 一致地带上 `development` 条件，
 * 这样 `@mengine/shared` 解析到源码入口，不依赖 shared 是否已经构建。
 */
const ENTRY_ARGS = ['--conditions=development', 'src/index.ts'];

/** 子进程只拿到显式传入的变量，避免本机已有的 APP_ENV / PORT 把用例结果带偏。 */
function baseEnv(extra: Record<string, string>): Record<string, string> {
  return { PATH: process.env['PATH'] ?? '', ...extra };
}

interface RunResult {
  readonly status: number | null;
  readonly output: string;
}

/**
 * 同步启动入口，期望它因环境变量不合法而立即退出。
 * 超时未退出时 status 为 null，断言会直接失败，不会被当成成功。
 */
function runEntryExpectingExit(env: Record<string, string>): RunResult {
  const result = spawnSync(process.execPath, ENTRY_ARGS, {
    cwd: API_ROOT,
    encoding: 'utf8',
    timeout: 20_000,
    env: baseEnv(env),
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('入口对环境变量的校验', () => {
  it('缺 APP_ENV 与 PORT 时退出码非 0，并点名两个变量', () => {
    const result = runEntryExpectingExit({ TOKEN_SECRET: FAKE_TOKEN_SECRET });

    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(result.output).toContain('APP_ENV');
    expect(result.output).toContain('PORT');
    expect(result.output).not.toContain('api started');
  });

  it('缺少 TOKEN_SECRET 时退出码非 0，并点名该变量', () => {
    const result = runEntryExpectingExit({ APP_ENV: 'test', PORT: '3100' });

    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(result.output).toContain('TOKEN_SECRET');
    expect(result.output).not.toContain('api started');
  });

  it('TOKEN_SECRET 过短时退出码非 0，且错误文案不含密钥值', () => {
    const result = runEntryExpectingExit({
      APP_ENV: 'test',
      PORT: '3100',
      TOKEN_SECRET: FAKE_SHORT_SECRET,
    });

    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(result.output).toContain('TOKEN_SECRET');
    expect(result.output).not.toContain(FAKE_SHORT_SECRET);
    expect(result.output).not.toContain('api started');
  });

  it('PORT 取值非法时退出码非 0，错误文案不含该变量的值', () => {
    const result = runEntryExpectingExit({
      APP_ENV: 'test',
      PORT: FAKE_PORT_VALUE,
      TOKEN_SECRET: FAKE_TOKEN_SECRET,
    });

    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(result.output).toContain('PORT');
    expect(result.output).not.toContain(FAKE_PORT_VALUE);
  });

  it('APP_ENV 取值非法时退出码非 0，错误文案不含该变量的值', () => {
    const result = runEntryExpectingExit({
      APP_ENV: FAKE_ENV_VALUE,
      PORT: '3100',
      TOKEN_SECRET: FAKE_TOKEN_SECRET,
    });

    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(result.output).toContain('APP_ENV');
    expect(result.output).not.toContain(FAKE_ENV_VALUE);
  });

  it('环境变量合法时能启动，收到 SIGTERM 后正常退出', async () => {
    // 端口取一个高位随机值，降低与本机已占用端口冲突的概率。
    const port = String(32_000 + Math.floor(Math.random() * 2_000));
    const child = spawn(process.execPath, ENTRY_ARGS, {
      cwd: API_ROOT,
      env: baseEnv({ APP_ENV: 'test', PORT: port, TOKEN_SECRET: FAKE_TOKEN_SECRET }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    const exited = new Promise<number | null>((resolve) => {
      child.on('exit', (code) => resolve(code));
    });
    const started = new Promise<void>((resolve) => {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (stdout.includes('api started')) resolve();
      });
    });

    try {
      await started;
      expect(stdout).toContain(`"port":${port}`);
    } finally {
      child.kill('SIGTERM');
    }

    expect(await exited).toBe(0);
  });
});
