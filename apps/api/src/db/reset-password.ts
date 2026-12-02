/**
 * `db:reset-password`：主管理员/任意账号的应急口令重置（F-94）。
 *
 * 使用场景：主管理员忘记密码时，平台管理员尚未接入（F-91）前由运维在服务器上执行。
 * 约束：
 *   - 生产环境必须显式 `--confirm-production`，且只允许 root 用户执行；
 *   - 临时口令只打印到本次命令输出，不写日志文件、不入审计明文；
 *   - 审计写 auth_events（event_type=password_reset_cli，actor_user_id 为空）。
 *
 * 用法：node src/db/cli.ts reset-password --phone <电话> [--confirm-production]
 */

import process from 'node:process';

import { DEFAULT_PASSWORD_HASH_POLICY, type PasswordHashPolicy } from '../auth/password.ts';
import { createDb } from '../data/db.ts';
import { DataError } from '../data/errors.ts';
import { findUserByPhone, resetUserPassword } from '../data/users.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';

export interface ResetPasswordArgv {
  readonly phone: string;
  readonly confirmProduction: boolean;
}

function parseResetPasswordArgv(argv: readonly string[]): ResetPasswordArgv | { error: string } {
  let phone: string | undefined;
  let confirmProduction = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token === '--confirm-production') {
      confirmProduction = true;
      continue;
    }
    if (token === '--phone') {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        return { error: '缺少参数：--phone' };
      }
      phone = next;
      index += 1;
      continue;
    }
    return { error: `未知参数：${token}` };
  }
  if (phone === undefined || phone.trim().length === 0) {
    return {
      error: '用法：reset-password --phone <电话> [--confirm-production]',
    };
  }
  return { phone: phone.trim(), confirmProduction };
}

export interface ResetPasswordRefusalInput {
  readonly appEnv: string | undefined;
  readonly confirmProduction: boolean;
  /** 当前进程 uid；测试里注入假值，生产由 `process.getuid()` 提供。 */
  readonly uid: number | undefined;
}

/** 生产环境限制为 root + 显式确认；返回非空字符串表示拒绝原因。 */
export function describeResetPasswordRefusal(input: ResetPasswordRefusalInput): string | null {
  if (input.appEnv === 'development' || input.appEnv === 'test') {
    return null;
  }
  if (input.appEnv !== 'production') {
    return '必须设置 APP_ENV=development/test/production，无法确认运行环境时拒绝执行';
  }
  if (!input.confirmProduction) {
    return 'APP_ENV=production 时必须显式传入 --confirm-production';
  }
  if (input.uid !== 0) {
    return '生产环境仅允许 root 用户执行 db:reset-password';
  }
  return null;
}

function passwordPolicyFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): PasswordHashPolicy {
  const numberOr = (key: string, fallback: number): number => {
    const raw = env[key];
    if (raw === undefined || raw.trim().length === 0) {
      return fallback;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  return {
    memoryCost: numberOr('PASSWORD_HASH_MEMORY_COST_KIB', DEFAULT_PASSWORD_HASH_POLICY.memoryCost),
    timeCost: numberOr('PASSWORD_HASH_TIME_COST', DEFAULT_PASSWORD_HASH_POLICY.timeCost),
    parallelism: numberOr('PASSWORD_HASH_PARALLELISM', DEFAULT_PASSWORD_HASH_POLICY.parallelism),
    outputLen: DEFAULT_PASSWORD_HASH_POLICY.outputLen,
  };
}

export async function runResetPassword(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo,
): Promise<CommandResult> {
  const parsed = parseResetPasswordArgv(argv);
  if ('error' in parsed) {
    io.err(parsed.error);
    return { exitCode: 2 };
  }

  const refusal = describeResetPasswordRefusal({
    appEnv: env['APP_ENV'],
    confirmProduction: parsed.confirmProduction,
    uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
  });
  if (refusal !== null) {
    io.err(refusal);
    return { exitCode: 1 };
  }

  let databaseUrl: string;
  try {
    const target = parseDatabaseUrl(env['DATABASE_URL']);
    assertProductionDatabaseUrlWithoutSchema(target.url, env['APP_ENV']);
    databaseUrl = target.url;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(message);
    return { exitCode: 1 };
  }

  const db = createDb(databaseUrl);
  try {
    const user = await findUserByPhone(db, parsed.phone);
    if (user === null) {
      io.err('未找到该电话对应的用户');
      return { exitCode: 1 };
    }

    const { temporaryPassword } = await resetUserPassword(db, {
      targetUserId: user.id,
      actorUserId: null,
      passwordPolicy: passwordPolicyFromEnv(env),
      ipAddress: null,
      eventType: 'password_reset_cli',
    });

    // 一次性展示：命令行输出本身就是交付通道，提示不要再复制进日志或工单。
    io.out(`已重置 ${parsed.phone} 的口令。临时口令（仅显示一次）：${temporaryPassword}`);
    io.out('已写入 auth_events 审计记录（password_reset_cli）。');
    return { exitCode: 0 };
  } catch (error) {
    // DataError 的 message 是我们自己的固定文案；其他错误只报类型名，避免带出连接串。
    const name = error instanceof Error ? error.name : typeof error;
    const message = error instanceof DataError ? error.message : '';
    io.err(`重置密码失败：${name}${message.length > 0 ? ` ${message}` : ''}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }
}