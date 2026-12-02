/**
 * F-94 `db:reset-password` 应急命令用例。
 *
 * 纯函数部分（生产环境限制）在没有数据库时也执行；真实重置走 registerDatabaseSuite。
 */

import { describe, expect, it } from 'vitest';

import { hashPassword, verifyPassword } from '../auth/password.ts';
import { createDb } from '../data/db.ts';
import { createUser, findCredentialByPhone } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from './test-support.ts';
import { describeResetPasswordRefusal } from './reset-password.ts';

const TEST_PASSWORD = '测试-口令-仅用例';

describe('db:reset-password 生产环境限制', () => {
  it('非生产环境不额外限制', () => {
    expect(describeResetPasswordRefusal({ appEnv: 'test', confirmProduction: false, uid: 1000 })).toBeNull();
    expect(describeResetPasswordRefusal({ appEnv: 'development', confirmProduction: false, uid: 1000 })).toBeNull();
  });

  it('未设置或无法识别的 APP_ENV 直接拒绝，避免生产环境漏过 root 检查', () => {
    expect(
      describeResetPasswordRefusal({ appEnv: undefined, confirmProduction: true, uid: 0 }),
    ).toContain('APP_ENV');
    expect(
      describeResetPasswordRefusal({ appEnv: 'staging', confirmProduction: true, uid: 0 }),
    ).toContain('APP_ENV');
  });

  it('生产环境必须显式确认', () => {
    expect(
      describeResetPasswordRefusal({ appEnv: 'production', confirmProduction: false, uid: 0 }),
    ).toContain('--confirm-production');
  });

  it('生产环境确认后仍要求 root', () => {
    expect(
      describeResetPasswordRefusal({ appEnv: 'production', confirmProduction: true, uid: 1000 }),
    ).toContain('root');
    expect(
      describeResetPasswordRefusal({ appEnv: 'production', confirmProduction: true, uid: 0 }),
    ).toBeNull();
  });
});

describe('F-94 db:reset-password', () => {
  registerDatabaseSuite('应急重置口令', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '重置后临时口令可登录、旧密码失效、强制改密标志与审计写入',
      async () => {
        const schema = `${config.schema}_cli_reset`;
        const url = withSchema(config.migrationUrl, schema);
        expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
        const db = createDb(url);
        try {
          const phone = `1000000${Math.floor(10000 + Math.random() * 89999)}`;
          const user = await createUser(db, {
            phone,
            displayName: '测试-CLI重置（演示）',
            passwordHash: await hashPassword(TEST_PASSWORD),
          });
          const before = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [user.id],
          );

          const result = await runCli(['reset-password', '--phone', phone], {
            DATABASE_URL: url,
            APP_ENV: 'test',
          });
          expect(result.code).toBe(0);
          const match = /临时口令（仅显示一次）：(\S+)/u.exec(result.output);
          expect(match).not.toBeNull();
          const temporaryPassword = match?.[1] ?? '';
          expect(temporaryPassword.length).toBeGreaterThanOrEqual(12);

          const credential = await findCredentialByPhone(db, phone);
          expect(credential).not.toBeNull();
          const oldCheck = await verifyPassword(credential!.passwordHash, TEST_PASSWORD);
          expect(oldCheck.ok).toBe(false);
          const newCheck = await verifyPassword(credential!.passwordHash, temporaryPassword);
          expect(newCheck.ok).toBe(true);

          const after = await db.query<{ token_version: number; must_change_password: boolean }>(
            `SELECT token_version, must_change_password FROM users WHERE id = $1`,
            [user.id],
          );
          expect(after.rows[0]?.must_change_password).toBe(true);
          expect(after.rows[0]?.token_version).toBe((before.rows[0]?.token_version ?? 0) + 1);

          const audit = await db.query<{
            event_type: string;
            actor_user_id: string | null;
            target_user_id: string;
            ip_address: string | null;
          }>(
            `SELECT event_type, actor_user_id, target_user_id, ip_address
             FROM auth_events WHERE target_user_id = $1`,
            [user.id],
          );
          expect(audit.rows).toHaveLength(1);
          expect(audit.rows[0]?.event_type).toBe('password_reset_cli');
          expect(audit.rows[0]?.actor_user_id).toBeNull();
          expect(audit.rows[0]?.target_user_id).toBe(user.id);
          expect(audit.rows[0]?.ip_address).toBeNull();
          expect(JSON.stringify(audit.rows)).not.toContain(temporaryPassword);
        } finally {
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '电话不存在：退出码 1 且不输出临时口令',
      async () => {
        const schema = `${config.schema}_cli_missing`;
        const url = withSchema(config.migrationUrl, schema);
        expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
        try {
          const result = await runCli(['reset-password', '--phone', '10000009999'], {
            DATABASE_URL: url,
            APP_ENV: 'test',
          });
          expect(result.code).toBe(1);
          expect(result.output).toContain('未找到该电话对应的用户');
          expect(result.output).not.toContain('临时口令');
        } finally {
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});