/**
 * F-21 演示种子集成用例。
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb } from '../data/db.ts';
import { listProjectStatusEvents } from '../data/project-status.ts';
import { findCredentialByPhone } from '../data/users.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import type { ProjectStatus } from '../data/types.ts';
import {
  DEMO_TENANT_A_NAME,
  DEMO_TENANT_A_PROJECTS,
  DEMO_TENANT_B_NAME,
  DEMO_TENANT_B_PROJECT,
  demoAccountByKey,
} from './seed-demo-catalog.ts';
import { assertProjectStatusEventChain } from './seed-demo-event-chain.ts';
import { readSeedCredentialsFile } from './seed-credentials.ts';
import { dropSchema, withSchema } from './test-database.ts';
import { pScope } from '../data/test-scope.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from './test-support.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
  TOKEN_TTL_SECONDS: 3600,
  TOKEN_REMEMBER_TTL_SECONDS: 604_800,
  TOKEN_CLOCK_TOLERANCE_SECONDS: 0,
  PASSWORD_HASH_MEMORY_COST_KIB: 19_456,
  PASSWORD_HASH_TIME_COST: 2,
  PASSWORD_HASH_PARALLELISM: 1,
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 5,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 20,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  const migrate = await runCli(['migrate'], { DATABASE_URL: url });
  expect(migrate.code).toBe(0);
  return url;
}

async function seedEnv(
  url: string,
  credentialsPath: string,
  extra?: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly code: number | null; readonly output: string }> {
  return runCli(['seed'], {
    DATABASE_URL: url,
    APP_ENV: 'test',
    SEED_DEMO_ENABLED: '1',
    SEED_CREDENTIALS_FILE: credentialsPath,
    ...extra,
  });
}

describe('需要真实数据库：F-21 演示种子', () => {
  registerDatabaseSuite('演示种子验收', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '空库迁移后写入完整演示数据并计数',
      async () => {
        const schema = `${config.schema}_f21_full`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const credDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-seed-'));
        const credentialsPath = path.join(credDir, 'credentials.json');
        try {
          const first = await seedEnv(url, credentialsPath);
          expect(first.code).toBe(0);
          expect(first.output).not.toMatch(/password/i);

          const db = createDb(url);
          try {
            const tenants = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM tenants`);
            expect(tenants.rows[0]?.count).toBe('2');

            const projects = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM projects`,
            );
            expect(projects.rows[0]?.count).toBe('6');

            const parties = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM parties p
               INNER JOIN tenants t ON t.id = p.tenant_id
               WHERE t.name = $1`,
              [DEMO_TENANT_A_NAME],
            );
            expect(parties.rows[0]?.count).toBe('3');

            const externalMembers = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM tenant_members tm
               INNER JOIN tenants t ON t.id = tm.tenant_id
               WHERE t.name = $1 AND tm.kind = 'external'`,
              [DEMO_TENANT_A_NAME],
            );
            expect(externalMembers.rows[0]?.count).toBe('3');

            const tenantA = await db.query<{ id: string }>(`SELECT id FROM tenants WHERE name = $1`, [
              DEMO_TENANT_A_NAME,
            ]);
            const tenantAId = tenantA.rows[0]!.id;
            const tenantB = await db.query<{ id: string }>(`SELECT id FROM tenants WHERE name = $1`, [
              DEMO_TENANT_B_NAME,
            ]);
            const tenantBId = tenantB.rows[0]!.id;

            const staffRolesA = await db.query<{ code: string | null; count: string }>(
              `SELECT r.code, count(*)::text AS count
               FROM tenant_members tm
               LEFT JOIN roles r ON r.id = tm.role_id
               WHERE tm.tenant_id = $1 AND tm.kind = 'staff'
               GROUP BY r.code`,
              [tenantAId],
            );
            const roleCountA = new Map(
              staffRolesA.rows.map((row) => [row.code ?? '(null)', Number(row.count)]),
            );
            expect(roleCountA.get('company_admin')).toBe(1);
            expect(roleCountA.get('company_user')).toBe(5);
            expect(roleCountA.get('company_readonly')).toBe(1);
            expect(roleCountA.get('company_special')).toBe(1);

            const staffRolesB = await db.query<{ code: string | null; count: string }>(
              `SELECT r.code, count(*)::text AS count
               FROM tenant_members tm
               LEFT JOIN roles r ON r.id = tm.role_id
               WHERE tm.tenant_id = $1 AND tm.kind = 'staff'
               GROUP BY r.code`,
              [tenantBId],
            );
            const roleCountB = new Map(
              staffRolesB.rows.map((row) => [row.code ?? '(null)', Number(row.count)]),
            );
            expect(roleCountB.get('company_admin')).toBe(1);
            expect(roleCountB.get('company_user')).toBe(1);

            const ownersA = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM tenant_members
               WHERE tenant_id = $1 AND is_owner = TRUE`,
              [tenantAId],
            );
            expect(ownersA.rows[0]?.count).toBe('1');

            const platformPhone = demoAccountByKey('platform_admin').phone;
            const platformUsers = await db.query<{
              id: string;
              display_name: string;
              is_platform_admin: boolean;
            }>(
              `SELECT id, display_name, is_platform_admin FROM users WHERE phone = $1`,
              [platformPhone],
            );
            const platformUser = platformUsers.rows[0];
            expect(platformUser).toBeDefined();
            expect(platformUser?.display_name).toBe('测试-平台管理员（演示）');
            expect(platformUser?.is_platform_admin).toBe(true);
            const platformMemberships = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM tenant_members WHERE user_id = $1`,
              [platformUser!.id],
            );
            expect(platformMemberships.rows[0]?.count).toBe('0');
            const platformAdminCount = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM users WHERE is_platform_admin = TRUE`,
            );
            expect(platformAdminCount.rows[0]?.count).toBe('1');

            for (const def of DEMO_TENANT_A_PROJECTS) {
              const project = await db.query<{ id: string; status: ProjectStatus }>(
                `SELECT id, status FROM projects WHERE tenant_id = $1 AND code = $2`,
                [tenantAId, def.code],
              );
              const row = project.rows[0];
              expect(row).toBeDefined();
              const events = await listProjectStatusEvents(db, pScope(tenantAId, row!.id));
              assertProjectStatusEventChain(events, row!.status, def.targetStatus);
            }

            const projectB = await db.query<{ id: string; status: ProjectStatus }>(
              `SELECT id, status FROM projects WHERE tenant_id = $1 AND code = $2`,
              [tenantBId, DEMO_TENANT_B_PROJECT.code],
            );
            const bRow = projectB.rows[0];
            expect(bRow).toBeDefined();
            const eventsB = await listProjectStatusEvents(db, pScope(tenantBId, bRow!.id));
            assertProjectStatusEventChain(eventsB, bRow!.status, DEMO_TENANT_B_PROJECT.targetStatus);
          } finally {
            await db.close();
          }

          const creds = await readSeedCredentialsFile(credentialsPath);
          expect(creds?.accounts.length).toBe(14);
          const platformCred = creds?.accounts.find((account) => account.key === 'platform_admin');
          expect(platformCred?.phone).toBe('10000001999');
          expect(platformCred?.expectedLandingPath).toBe('/platform/home/users');
        } finally {
          await dropSchema(config.migrationUrl, schema);
          await rm(credDir, { recursive: true, force: true });
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '再次执行：数量不变、口令哈希不变、凭据文件不重写',
      async () => {
        const schema = `${config.schema}_f21_idem`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const credDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-seed-'));
        const credentialsPath = path.join(credDir, 'credentials.json');
        try {
          const first = await seedEnv(url, credentialsPath);
          expect(first.code).toBe(0);
          const before = await readFile(credentialsPath, 'utf8');

          const db = createDb(url);
          const phone = demoAccountByKey('a_user').phone;
          const hashBefore = (await findCredentialByPhone(db, phone))?.passwordHash;
          // 模拟旧库升级：已有演示单位缺少联系人/地区，重跑种子应就地补齐。
          await db.query(
            `UPDATE parties
             SET contact_name = NULL, contact_phone = NULL, region = NULL
             WHERE tenant_id = (SELECT id FROM tenants WHERE name = $1)
               AND name = $2`,
            [DEMO_TENANT_A_NAME, '测试-主管部门（演示）'],
          );
          await db.close();

          const second = await seedEnv(url, credentialsPath);
          expect(second.code).toBe(0);
          const after = await readFile(credentialsPath, 'utf8');
          expect(after).toBe(before);

          const db2 = createDb(url);
          try {
            const hashAfter = (await findCredentialByPhone(db2, phone))?.passwordHash;
            expect(hashAfter).toBe(hashBefore);
            const tenants = await db2.query<{ count: string }>(`SELECT count(*)::text AS count FROM tenants`);
            expect(tenants.rows[0]?.count).toBe('2');
            const party = await db2.query<{
              contact_name: string | null;
              contact_phone: string | null;
              region: string | null;
            }>(
              `SELECT contact_name, contact_phone, region FROM parties
               WHERE tenant_id = (SELECT id FROM tenants WHERE name = $1)
                 AND name = $2`,
              [DEMO_TENANT_A_NAME, '测试-主管部门（演示）'],
            );
            expect(party.rows[0]).toEqual({
              contact_name: '测试-联系人甲（演示）',
              contact_phone: '19900001001',
              region: '演示省/演示市/演示区',
            });
          } finally {
            await db2.close();
          }
        } finally {
          await dropSchema(config.migrationUrl, schema);
          await rm(credDir, { recursive: true, force: true });
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '--rotate-passwords：哈希与 token_version 变化并更新凭据文件',
      async () => {
        const schema = `${config.schema}_f21_rotate`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const credDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-seed-'));
        const credentialsPath = path.join(credDir, 'credentials.json');
        try {
          await seedEnv(url, credentialsPath);
          const phone = demoAccountByKey('a_owner').phone;
          const db = createDb(url);
          const before = await findCredentialByPhone(db, phone);
          expect(before).not.toBeNull();
          await db.close();
          const contentBefore = await readFile(credentialsPath, 'utf8');

          const rotate = await runCli(['seed', '--rotate-passwords'], {
            DATABASE_URL: url,
            APP_ENV: 'test',
            SEED_DEMO_ENABLED: '1',
            SEED_CREDENTIALS_FILE: credentialsPath,
          });
          expect(rotate.code).toBe(0);
          expect(rotate.output).not.toMatch(/password/i);

          const db2 = createDb(url);
          const after = await findCredentialByPhone(db2, phone);
          await db2.close();
          expect(after?.passwordHash).not.toBe(before?.passwordHash);
          expect(after?.tokenVersion).toBe((before?.tokenVersion ?? 0) + 1);

          const contentAfter = await readFile(credentialsPath, 'utf8');
          expect(contentAfter).not.toBe(contentBefore);
        } finally {
          await dropSchema(config.migrationUrl, schema);
          await rm(credDir, { recursive: true, force: true });
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it('未启用与环境闸门', async () => {
      const schema = `${config.schema}_f21_gate`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const credDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-seed-'));
      const credentialsPath = path.join(credDir, 'credentials.json');
      try {
        const disabled = await runCli(['seed'], { DATABASE_URL: url, APP_ENV: 'test' });
        expect(disabled.code).toBe(0);
        expect(disabled.output).toContain('演示种子未启用');

        const db = createDb(url);
        const tenants = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM tenants`);
        await db.close();
        expect(tenants.rows[0]?.count).toBe('0');

        const prod = await runCli(['seed'], {
          DATABASE_URL: url,
          APP_ENV: 'production',
          SEED_DEMO_ENABLED: '1',
          SEED_CREDENTIALS_FILE: credentialsPath,
        });
        expect(prod.code).not.toBe(0);
        expect(prod.output).toContain('production');

        const inRepo = await runCli(['seed'], {
          DATABASE_URL: url,
          APP_ENV: 'test',
          SEED_DEMO_ENABLED: '1',
          SEED_CREDENTIALS_FILE: path.join(process.cwd(), 'seed-in-repo.json'),
        });
        expect(inRepo.code).not.toBe(0);
        expect(inRepo.output).toContain('仓库');
      } finally {
        await dropSchema(config.migrationUrl, schema);
        await rm(credDir, { recursive: true, force: true });
      }
    });

    it(
      '凭据账号可登录且 /auth/me landing 与文件一致',
      async () => {
        const schema = `${config.schema}_f21_login`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const credDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-seed-'));
        const credentialsPath = path.join(credDir, 'credentials.json');
        try {
          await seedEnv(url, credentialsPath);
          const creds = await readSeedCredentialsFile(credentialsPath);
          expect(creds).not.toBeNull();

          const db = createDb(url);
          const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
          for (const account of creds!.accounts) {
            const login = await handle.app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: account.phone, password: account.password },
            });
            expect(login.statusCode).toBe(200);
            const token = login.json<{ token: string }>().token;
            const me = await handle.app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: { authorization: `Bearer ${token}` },
            });
            expect(me.statusCode).toBe(200);
            const meBody = me.json<{
              landing: { path: string };
              user: { isPlatformAdmin: boolean };
            }>();
            const landing = meBody.landing.path;
            if (account.expectedLandingPath.includes('/projects/') && account.expectedLandingPath.endsWith('/home')) {
              expect(landing).toMatch(/^\/projects\/[0-9a-f-]{36}\/home$/);
            } else {
              expect(landing).toBe(account.expectedLandingPath);
            }
            expect(meBody.user.isPlatformAdmin).toBe(account.key === 'platform_admin');
            expect(JSON.stringify(meBody)).not.toMatch(/password_hash|token_version|is_platform_admin/u);
          }
          await handle.app.close();
          await db.close();
        } finally {
          await dropSchema(config.migrationUrl, schema);
          await rm(credDir, { recursive: true, force: true });
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '项目状态事件链连续；双向权限 a_owner 200 / b_owner 403',
      async () => {
        const schema = `${config.schema}_f21_access`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const credDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-seed-'));
        const credentialsPath = path.join(credDir, 'credentials.json');
        try {
          await seedEnv(url, credentialsPath);
          const creds = await readSeedCredentialsFile(credentialsPath);
          const db = createDb(url);

          const tenantA = await db.query<{ id: string }>(`SELECT id FROM tenants WHERE name = $1`, [
            DEMO_TENANT_A_NAME,
          ]);
          const tenantId = tenantA.rows[0]?.id;
          expect(tenantId).toBeDefined();

          const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
          const ownerA = creds!.accounts.find((a) => a.key === 'a_owner')!;
          const ownerB = creds!.accounts.find((a) => a.key === 'b_owner')!;
          const anyProject = await db.query<{ id: string }>(
            `SELECT id FROM projects WHERE tenant_id = $1 LIMIT 1`,
            [tenantId],
          );
          const projectId = anyProject.rows[0]!.id;

          const loginA = await handle.app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: ownerA.phone, password: ownerA.password },
          });
          const tokenA = loginA.json<{ token: string }>().token;
          const accessA = await handle.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/access`,
            headers: { authorization: `Bearer ${tokenA}` },
          });
          expect(accessA.statusCode).toBe(200);

          const loginB = await handle.app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: ownerB.phone, password: ownerB.password },
          });
          const tokenB = loginB.json<{ token: string }>().token;
          const accessB = await handle.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/access`,
            headers: { authorization: `Bearer ${tokenB}` },
          });
          expect(accessB.statusCode).toBe(403);
          expect(accessB.json<{ code: string }>().code).toBe('FORBIDDEN');

          const extContractor = creds!.accounts.find((a) => a.key === 'a_ext_contractor')!;
          const tokenExt = (
            await handle.app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: extContractor.phone, password: extContractor.password },
            })
          ).json<{ token: string }>().token;
          const meExt = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tokenExt}` },
          });
          const body = meExt.json<{ projects: { projectId: string }[] }>();
          expect(body.projects).toHaveLength(1);
          const inProgress = await db.query<{ id: string }>(
            `SELECT id FROM projects WHERE tenant_id = $1 AND code = $2`,
            [tenantId, DEMO_TENANT_A_PROJECTS[0]!.code],
          );
          expect(body.projects[0]?.projectId).toBe(inProgress.rows[0]?.id);

          await handle.app.close();
          await db.close();
        } finally {
          await dropSchema(config.migrationUrl, schema);
          await rm(credDir, { recursive: true, force: true });
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});