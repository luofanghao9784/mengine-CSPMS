/**
 * F-88 平台级监理公司（租户）管理集成用例。
 *
 * 覆盖：平台门闸双向权限、列表/分页、开通首任主管理员与初始口令一次性、
 * 手机号/公司名冲突、编辑与启停、停用后会话立即失效与禁止登录、删除规则。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { findActiveProjectMemberForUser } from '../data/project-access.ts';
import { addProjectMember } from '../data/project-members.ts';
import {
  deleteProject,
  listProjectStatusEvents,
  transitionProjectStatus,
} from '../data/project-status.ts';
import { recordProjectFee } from '../data/project-fees.ts';
import { recordObservations } from '../data/platform-monitors.ts';
import { recordIncident } from '../data/platform-operations.ts';
import { createProject } from '../data/projects.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { ACCESS_TEST_PASSWORD, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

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
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 50,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 100,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

interface Harness {
  readonly app: AppHandle['app'];
  readonly database: AppHandle['database'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface LoginBody {
  token?: string;
  code?: string;
  message?: string;
  mustChangePassword?: boolean;
}

async function login(
  app: Harness['app'],
  phone: string,
  password: string,
): Promise<{ statusCode: number; body: LoginBody }> {
  const response = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password },
  });
  return { statusCode: response.statusCode, body: response.json<LoginBody>() };
}

async function loginToken(app: Harness['app'], phone: string, password: string): Promise<string> {
  const result = await login(app, phone, password);
  if (result.statusCode !== 200 || result.body.token === undefined) {
    throw new Error(`登录失败：${result.statusCode}`);
  }
  return result.body.token;
}

/** F-94e：新开通公司的主管理员首登必须先强制改密，换取可用的新会话令牌。 */
async function forceChangeInitialPassword(
  app: Harness['app'],
  token: string,
  oldPassword: string,
  newPassword: string,
): Promise<string> {
  const changed = await app.inject({
    method: 'POST',
    url: '/auth/change_password',
    headers: { authorization: `Bearer ${token}` },
    payload: { oldPassword, newPassword, confirmPassword: newPassword },
  });
  expect(changed.statusCode).toBe(200);
  const body = changed.json<{ token?: string; mustChangePassword?: boolean }>();
  expect(body.mustChangePassword).toBe(false);
  if (body.token === undefined) {
    throw new Error('强制改密后没有返回新会话令牌');
  }
  return body.token;
}

async function platformToken(app: Harness['app'], fixture: AccessFixture): Promise<string> {
  const raw = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone: fixture.users.platformAdmin.phone, password: ACCESS_TEST_PASSWORD },
  });
  const token = raw.json<LoginBody>().token;
  if (raw.statusCode !== 200 || token === undefined) {
    throw new Error('平台管理员登录失败');
  }
  return token;
}

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];
/** F-94e：平台开通的首任主管理员强制改密时使用的新口令。 */
const FORCED_PASSWORD_NEW = '测试-首登新口令-仅用例';

async function findOwnerMemberId(db: Db, tenantId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members
     WHERE tenant_id = $1 AND is_owner = TRUE AND is_active = TRUE
     LIMIT 1`,
    [tenantId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试公司缺少主管理员');
  }
  return id;
}

/** 构造历史平台审批事件，验证两类操作者的记录均受保护。 */
async function createClosedProjectWithRealEvents(
  h: Harness,
  input: {
    readonly tenantId: string;
    readonly ownerMemberId: string;
    readonly platformUserId: string;
    readonly code: string;
    readonly name: string;
  },
): Promise<{ readonly projectId: string }> {
  const project = await createProject(h.appDb, tScope(input.tenantId), {
    code: input.code,
    name: input.name,
    startDate: '2026-03-01',
  });
  await h.appDb.transaction(async (tx) => {
    await tx.query("UPDATE projects SET status='closing' WHERE tenant_id=$1 AND id=$2", [
      input.tenantId, project.id,
    ]);
    await tx.query(
      `INSERT INTO project_status_events
         (tenant_id, project_id, actor_user_id, actor_scope, from_status, to_status, reason)
       VALUES ($1, $2, $3, 'platform', 'in_progress', 'closing', '测试-历史平台审批（演示）')`,
      [input.tenantId, project.id, input.platformUserId],
    );
  });

  const chain = [
    ['closing', 'in_progress'],
    ['in_progress', 'closing'],
    ['closing', 'closed'],
  ] as const;
  for (const [from, to] of chain) {
    await transitionProjectStatus(h.appDb, tScope(input.tenantId), {
      projectId: project.id,
      toStatus: to,
      actorMemberId: input.ownerMemberId,
      actorPermissions: ALL_TENANT_PERMISSIONS,
      expectedFromStatus: from,
      reason: '测试-公司侧真实流转（测试）',
    });
  }

  return { projectId: project.id };
}

interface TenantDataCounts {
  readonly tenants: number;
  readonly members: number;
  readonly projects: number;
  readonly events: number;
}

async function countTenantData(db: Db, tenantId: string): Promise<TenantDataCounts> {
  const result = await db.query<TenantDataCounts>(
    `SELECT
       (SELECT count(*)::int FROM tenants WHERE id = $1) AS tenants,
       (SELECT count(*)::int FROM tenant_members WHERE tenant_id = $1) AS members,
       (SELECT count(*)::int FROM projects WHERE tenant_id = $1) AS projects,
       (SELECT count(*)::int FROM project_status_events WHERE tenant_id = $1) AS events`,
    [tenantId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('统计公司数据失败：没有返回行');
  }
  return row;
}

interface CreatedBody {
  tenant: {
    id: string;
    name: string;
    contactName: string;
    contactPhoneMasked: string;
    remark: string | null;
    projectCount: number;
    totalFee: number | null;
    isActive: boolean;
    createdAt: string;
  };
  initialPassword: string;
}

async function createTenant(
  h: Harness,
  token: string,
  input: {
    name: string;
    contactName: string;
    contactPhone: string;
    remark?: string;
    isActive?: boolean;
  },
): Promise<CreatedBody> {
  const response = await h.app.inject({
    method: 'POST',
    url: '/platform/tenants',
    headers: { authorization: `Bearer ${token}` },
    payload: { ...input },
  });
  expect(response.statusCode).toBe(201);
  return response.json<CreatedBody>();
}

describe('F-88 平台监理公司管理接口', () => {
  registerDatabaseSuite('平台监理公司管理', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      await createSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const logs: string[] = [];
      const handle = buildApp({
        env: BASE_ENV,
        db,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, database: handle.database, appDb: db, fixture, logs });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('平台岗位隔离，变更即时失效，人工巡检下线后仍可办结历史异常', async () => {
      await withHarness('roles', async (h) => {
        const admin = await platformToken(h.app, h.fixture);
        const owner = await loginToken(h.app, h.fixture.tenantA.ownerPhone, ACCESS_TEST_PASSWORD);
        const base = '/platform/system';
        const operators = base + '/operators';
        const send = (token: string, url: string, payload?: Record<string, unknown>) => h.app.inject({
          method: payload ? 'POST' : 'GET', url, headers: { authorization: `Bearer ${token}` }, ...(payload && { payload }),
        });
        const read = async (token: string, url: string) => {
          const response = await send(token, url);
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const create = { action: 'create', phone: 'TEST-OPS-08', name: '测试-内部岗位', role: 'operations' };
        expect((await send(owner, operators)).statusCode).toBe(403);
        expect((await send(owner, operators, create)).statusCode).toBe(403);
        const created = await send(admin, operators, create);
        expect(created.statusCode).toBe(200);
        const password = created.json().initialPassword;
        const first = await loginToken(h.app, create.phone, password);
        expect((await send(first, '/platform/home/overview')).statusCode).toBe(403);
        const ops = await forceChangeInitialPassword(h.app, first, password, ACCESS_TEST_PASSWORD);
        const tenant = '/platform/tenants/' + h.fixture.tenantA.tenantId;
        const detail = await read(ops, tenant + '/service');
        expect(detail.activityOnly).toBe(true);
        expect(detail.fees).toBeUndefined();
        expect(detail.tenant.totalFee).toBeUndefined();
        const overview = await read(ops, '/platform/home/overview');
        expect(overview.overdueAmount).toBeUndefined();
        expect(overview.customers[0].remaining).toBeUndefined();
        const follow = { revision: detail.activity.revision, signals: detail.activity.signals, cause: 'training',
          note: '测试-平台跟进', outcome: 'scheduled', reviewOn: '2099-01-01' };
        expect((await send(ops, tenant + '/followups', follow)).statusCode).toBe(204);
        expect((await send(ops, tenant + '/deactivate', {})).statusCode).toBe(403);
        expect((await send(ops, '/xiaomeng/tools')).statusCode).toBe(403);
        expect((await send(ops, operators, create)).statusCode).toBe(403);
        const self = { id: h.fixture.users.platformAdmin.id, revision: null, action: 'update',
          reason: '测试-变更', active: false, role: 'admin' };
        expect((await send(admin, operators, self)).statusCode).toBe(403);
        const assignment = async () => (await read(admin, operators)).items.find((row: { name: string }) => row.name === create.name);
        const change = async (role: string, active = true) => {
          const { id, revision } = await assignment();
          const update = { ...self, id, revision, role, active };
          expect((await send(admin, operators, update)).statusCode).toBe(200);
          expect((await send(admin, operators, update)).statusCode).toBe(409);
        };
        const feeProject = h.fixture.tenantA.projectAId;
        const feePath = '/platform/projects/' + feeProject;
        await h.appDb.query("UPDATE projects SET status='in_progress' WHERE id=$1", [feeProject]);
        const before = await read(admin, feePath);
        const price = { kind: 'billing', approvedCost: 20000, reviewVersion: before.reviewVersion, note: '测试-授权结算' };
        expect((await send(ops, feePath + '/fees', price)).statusCode).toBe(403);
        await change('billing');
        expect((await send(ops, tenant + '/service')).statusCode).toBe(401);
        const loginAgain = () => loginToken(h.app, create.phone, ACCESS_TEST_PASSWORD);
        const billing = await loginAgain();
        const billingTasks = await read(billing, '/platform/home/overview');
        expect(billingTasks.taskOnly).toBe(true);
        expect(billingTasks.customers).toBeUndefined();
        expect(billingTasks.incidents).toBeUndefined();
        expect(billingTasks.pending).toBeUndefined();
        expect(billingTasks.review).toBeGreaterThan(0);
        expect((await read(billing, '/auth/me')).landing.path).toBe('/platform/home/prices');
        expect((await send(billing, '/platform/home/price-stats')).statusCode).toBe(200);
        expect((await send(billing, tenant + '/service')).statusCode).toBe(403);
        expect((await send(admin, tenant + '/deactivate', {})).statusCode).toBe(200);
        expect((await read(billing, feePath)).canSettle).toBe(true);
        expect((await send(billing, feePath + '/fees', price)).statusCode).toBe(200);
        expect((await send(billing, tenant + '/activate', {})).statusCode).toBe(403);
        expect((await read(billing, feePath)).approvedCost).toBe('200.00');
        expect((await send(admin, tenant + '/activate', {})).statusCode).toBe(200);
        await change('knowledge');
        const knowledge = await loginAgain();
        expect(Object.keys(await read(knowledge,'/platform/home/overview')).sort()).toEqual(['asOf','pending','taskOnly']);
        expect((await send(knowledge, '/platform/knowledge/folders')).statusCode).toBe(200);
        expect((await send(knowledge, '/platform/projects')).statusCode).toBe(403);
        await change('maintenance');
        const staff = await loginAgain();
        expect((await send(staff, operators)).statusCode).toBe(403);
        expect((await send(staff, base + '/audit')).statusCode).toBe(403);
        expect((await send(staff, base + '/storage')).statusCode).toBe(200);
        const check = { area: '恢复验证', passed: false, previous: null, detail: '测试-未恢复' };
        expect((await send(staff, base + '/checks', check)).statusCode).toBe(404);
        expect((await send(admin, base + '/checks', check)).statusCode).toBe(404);
        const health = () => read(staff, base + '/health');
        const initial = await health();
        expect(initial).not.toHaveProperty('checks');
        expect(initial.open).toBe(0);

        // 模拟下线前已登记、尚未处理的异常，验证历史说明和原来的恢复流程。
        await h.appDb.query(
          'INSERT INTO platform_checks(area,passed,detail,operator_name) VALUES ($1,$2,$3,$4)',
          [check.area, check.passed, check.detail, create.name],
        );
        await recordIncident(h.appDb, 'check:' + check.area, check.area);
        const issue = (await health()).items[0];
        expect(issue.reported).toBe(check.detail);
        const path = base + '/incidents/' + issue.id;
        const activeOwner = await loginToken(h.app, h.fixture.tenantA.ownerPhone, ACCESS_TEST_PASSWORD);
        expect((await send(activeOwner, base + '/health')).statusCode).toBe(403);
        expect((await send(activeOwner, path, { action: 'start', revision: issue.revision })).statusCode).toBe(403);
        const verify = { action: 'resolve', revision: issue.revision, verification: '测试-恢复后校验通过' };
        expect((await send(staff, path, verify)).statusCode).toBe(409);
        expect((await send(staff, path, { action: 'start', revision: issue.revision })).statusCode).toBe(200);
        verify.revision = (await health()).items[0].revision;
        expect((await send(staff, path, verify)).statusCode).toBe(200);
        expect((await health()).open).toBe(0);
        expect((await send(staff, path, verify)).statusCode).toBe(409);
        const resolved = (await read(admin, base + '/health?state=resolved')).items[0];
        expect(resolved.id).toBe(issue.id);
        expect(resolved.reported).toBe(check.detail);
        expect(resolved.verification).toBe(verify.verification);
        expect(resolved.verifier).toBe(create.name);
        // 监测故障在断线补报、重复投递、人工接手和恢复抖动期间必须保持同一条待办。
        const from = Date.now() - 6 * 60_000;
        const sample = (minute: number, failure: string | null) => recordObservations(h.appDb, [{
          target: 'web', at: new Date(from + minute * 60_000).toISOString(), failure, latency: 30,
        }]);
        await sample(0, '测试-网页故障');
        const outage = (await health()).items[0];
        const outagePath = base + '/incidents/' + outage.id;
        expect(outage.automatic).toBe(true);
        expect(await read(staff, base + '/alerts')).toEqual({ open: 1 });
        expect((await send(activeOwner, base + '/alerts')).statusCode).toBe(403);
        expect((await health()).monitors.web.state).toBe('stale');
        expect((await send(activeOwner, outagePath, { action: 'start', revision: outage.revision })).statusCode).toBe(403);
        expect((await send(staff, outagePath, { action: 'start', revision: outage.revision })).statusCode).toBe(200);
        await sample(1, null);
        await sample(2, '测试-再次故障');
        await sample(2, '测试-重复补报');
        await sample(1, null);
        const pending = await health();
        expect(pending.open).toBe(1);
        expect(pending.items[0]).toMatchObject({
          id: outage.id, occurrences: 2, handler: create.name, reported: '测试-再次故障',
        });
        expect((await send(admin, outagePath, { ...verify, revision: pending.items[0].revision })).statusCode).toBe(409);
        await sample(5, null);
        await sample(5.1, null);
        expect((await health()).monitors.web.state).toBe('recovering');
        expect((await read(admin, '/platform/home/overview')).incidents).toBe(1);
        await sample(6, null);
        expect((await health()).monitors.web.state).toBe('ok');
        expect((await read(admin, '/platform/home/overview')).incidents).toBe(0);
        expect(await read(admin, base + '/alerts')).toEqual({ open: 0 });
        const monitorHistory = await read(staff, base + '/health?state=resolved');
        expect(monitorHistory.items[0]).toMatchObject({
          id: outage.id, handler: create.name, verification: '连续两次监测正常', verifier: '系统',
        });
        await recordObservations(h.appDb, [{
          target: 'backup', at: new Date(from).toISOString(), failure: '测试-恢复失败', restoreFailed: true,
        }]);
        const failedBackup = await health();
        expect(failedBackup.monitors.backup.restoreFailed).toBe(true);
        expect(failedBackup.open).toBe(1);
        const verifiedAt = new Date().toISOString();
        await recordObservations(h.appDb, [{
          target: 'backup', at: verifiedAt, failure: null, verifiedAt, backupAt: verifiedAt, bytes: 28123,
        }]);
        const restoredBackup = await health();
        expect(restoredBackup.monitors.backup).toMatchObject({ state: 'ok', restoreFailed: false, bytes: 28123 });
        expect(new Date(restoredBackup.monitors.backup.verifiedAt).toISOString()).toBe(verifiedAt);
        expect(restoredBackup.open).toBe(0);
        expect((await read(admin, base + '/health?state=resolved')).items[0].verification).toBe('已隔离恢复并核对关键数据');
        expect(restoredBackup.monitors.backup.attachmentCount).toBeNull();
        const missingAt = new Date(Date.parse(verifiedAt) + 1).toISOString();
        await recordObservations(h.appDb, [{
          target: 'backup', at: missingAt, failure: '附件缺失、不可读或与登记信息不符',
        }]);
        expect((await health()).open).toBe(1);
        const recoveredAt = new Date(Date.parse(verifiedAt) + 2).toISOString();
        await recordObservations(h.appDb, [{
          target: 'backup', at: recoveredAt, failure: null, verifiedAt: recoveredAt, backupAt: recoveredAt,
          bytes: 12345, attachmentCount: 3, attachmentBytes: 23456,
        }]);
        const recovered = await health();
        expect(recovered.monitors.backup).toMatchObject({
          state: 'ok', restoreFailed: false, attachmentCount: 3, attachmentBytes: 23456,
        });
        expect(recovered.open).toBe(0);
        expect((await read(admin, base + '/health?state=resolved')).items[0].verification)
          .toBe('已隔离恢复数据库并核验 3 份附件原文件');
        const checkHistory = await h.appDb.query('SELECT passed,detail FROM platform_checks WHERE area=$1', [check.area]);
        expect(checkHistory.rows).toEqual([{ passed: false, detail: check.detail }]);
        const fault = () => recordIncident(h.appDb, 'test:upload', '测试-文件上传', h.fixture.tenantA.tenantId);
        await Promise.all([fault(), fault(), recordIncident(h.appDb, 'test:upload', '测试-文件上传', h.fixture.tenantB.tenantId)]);
        const summary = await health();
        expect(summary.open).toBe(2);
        expect((await read(admin, '/platform/home/overview')).incidents).toBe(2);
        const repeated = summary.items.find((item: { occurrences: number }) => item.occurrences === 2);
        expect(repeated.customer).toBe(detail.tenant.name);
        const fix = base + '/incidents/' + repeated.id;
        expect((await send(staff, fix, { action: 'start', revision: repeated.revision })).statusCode).toBe(200);
        const current = (await health()).items.find((item: { id: string }) => item.id === repeated.id);
        await fault();
        expect((await send(staff, fix, { ...verify, revision: current.revision })).statusCode).toBe(409);
        expect((await health()).open).toBe(2);
        await change('maintenance', false);
        expect((await send(staff, base + '/health')).statusCode).toBe(401);
        expect((await login(h.app, create.phone, ACCESS_TEST_PASSWORD)).statusCode).not.toBe(200);
        const audit = await read(admin, base + '/audit?q=' + encodeURIComponent('变更平台权限') + '&result=success');
        expect(audit.items[0].detail).toBe('技术运维 → 技术运维（停用） · 测试-变更');
        expect((await read(admin, base + '/audit?result=denied')).total).toBeGreaterThan(0);
        expect(h.logs.join('')).not.toContain(password);
        await change('billing');
        const restored = await loginAgain();
        const account = await assignment();
        const reset = await send(admin, operators, { action: 'reset', id: account.id, revision: account.revision, reason: '测试-重置' });
        expect(reset.statusCode).toBe(200);
        expect((await send(restored, '/platform/projects')).statusCode).toBe(401);
        const temporary = reset.json().initialPassword;
        expect((await login(h.app, create.phone, temporary)).body.mustChangePassword).toBe(true);
        const history = await read(admin, base + '/audit?q=' + encodeURIComponent('重置平台密码'));
        expect(history.items[0].detail).toBe('测试-重置');
        expect(h.logs.join('')).not.toContain(temporary);
      });
    });

    it('跨端汇总去重，草稿和平台账号不计活跃，活跃项目只算在服项目', async () => {
      await withHarness('activity', async (h) => {
        const { tenantA: a, tenantB: b, users } = h.fixture;
        const headers = { authorization: `Bearer ${await platformToken(h.app, h.fixture)}` };
        const get = async (url: string) => {
          const response = await h.app.inject({ method: 'GET', url, headers });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const dashboard = '/platform/home/overview';
        const detail = `/platform/tenants/${a.tenantId}/service`;
        await h.appDb.query("UPDATE projects SET status='in_progress' WHERE id=$1", [a.projectAId]);
        await h.appDb.query(
          `INSERT INTO daily_records (tenant_id,project_id,group_code,sub_type,record_date,content,summary,
                                      status,created_by_user_id,submitted_at)
           VALUES ($1,$2,'inspection','quality',current_date,'{}','测试-暂存','draft',$3,now())`,
          [a.tenantId, a.projectAId, a.ownerUserId],
        );
        await h.appDb.query(
          `INSERT INTO ledger_exports (tenant_id,project_id,ledger_code,exported_by_user_id)
           VALUES ($1,$2,'test',$3)`, [a.tenantId, a.projectAId, users.platformAdmin.id],
        );
        expect((await get(detail)).activity.firstUse).toBeNull();
        await h.appDb.query("UPDATE projects SET created_at=now()-interval '8 days' WHERE id=$1", [a.projectAId]);
        expect((await get(detail)).activity.unusedProjectIds).toEqual([a.projectAId]);
        await h.appDb.query(
          `INSERT INTO ledger_exports (tenant_id,project_id,ledger_code,exported_by_user_id,created_at)
           VALUES ($1,$2,'test',$3,now()),($1,$2,'test',$3,now()),($1,$2,'test',$4,now()-interval '10 days')`,
          [a.tenantId, a.projectAId, a.ownerUserId, users.chief.id],
        );
        const active = await get(detail);
        expect(active.activity).toMatchObject({ users7: 1, users30: 2, days7: 1, days30: 2, features7: ['ledger'], projects7: 1, idle: 0 });
        expect(active.activity.unusedProjectIds).toEqual([]);
        expect(active.info.stage).toBe('using');
        expect((await get(`/platform/tenants/${b.tenantId}/service`)).activity.users30).toBe(0);
        expect((await get(dashboard)).usage).toMatchObject({ active: 1, projects: 1, users: 1, activated: 1 });
        expect((await get(dashboard+'?period=30')).usage.users).toBe(2);
        expect((await get(dashboard+'?view=active')).customerTotal).toBe(1);
        await h.appDb.query("UPDATE tenants SET created_at=now()-interval '40 days' WHERE id=$1", [a.tenantId]);
        await h.appDb.query("UPDATE projects SET created_at=now()-interval '39 days' WHERE id=$1", [a.projectAId]);
        await h.appDb.query(
          `INSERT INTO ledger_exports (tenant_id,project_id,ledger_code,exported_by_user_id,created_at)
           SELECT $1,$2,'test',$3,now()-day*interval '1 day' FROM generate_series(1,6) day`,
          [a.tenantId, a.projectAId, a.ownerUserId],
        );
        expect((await get(detail)).activity.signals).toEqual(['low','limited']);
        await h.appDb.query("UPDATE ledger_exports SET created_at=created_at-interval '8 days' WHERE tenant_id=$1", [a.tenantId]);
        expect((await get(detail)).activity.signals).toEqual(['inactive']);
        expect((await get(detail)).activity.health).toBe('watch');
        await h.appDb.query("UPDATE ledger_exports SET created_at=created_at-interval '30 days' WHERE tenant_id=$1", [a.tenantId]);
        expect((await get(detail)).activity.health).toBe('risk');
        expect((await get(detail)).activity.signals).toEqual(['longIdle']);
        expect((await get(dashboard+'?view=risk')).customers[0].id).toBe(a.tenantId);
        await h.appDb.query("UPDATE ledger_exports SET created_at=created_at+interval '30 days' WHERE tenant_id=$1", [a.tenantId]);
        await h.appDb.query("UPDATE projects SET status='closing' WHERE id=$1", [a.projectAId]);
        await h.appDb.query("UPDATE projects SET status='closed' WHERE id=$1", [a.projectAId]);
        expect((await get(dashboard+'?period=30')).usage).toMatchObject({ projects: 0, users: 2 });
        await h.appDb.query('UPDATE tenants SET is_active=false WHERE id=$1', [a.tenantId]);
        expect((await get(dashboard)).usage).toMatchObject({ active: 0, users: 0, activated: 0 });
      });
    });

    it('客户异常跟进、预约复核、核实及恢复使用，拒绝越权、重复和失效的操作', async () => {
      await withHarness('followups', async (h) => {
        const { tenantA: a } = h.fixture;
        const token = await platformToken(h.app, h.fixture);
        const owner = await loginToken(h.app, a.ownerPhone, ACCESS_TEST_PASSWORD);
        const contactPhone = nextUniqueTestPhone();
        const { tenant, initialPassword } = await createTenant(h, token, {
          name: '测试-运营客户（演示）', contactName: '测试-客户（演示）', contactPhone,
        });
        const url = `/platform/tenants/${tenant.id}`;
        const get = async (path = url+'/service') => {
          const response = await h.app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${token}` } });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const submit = (payload: object, credential = token) => h.app.inject({
          method: 'POST', url: url+'/followups', payload, headers: { authorization: `Bearer ${credential}` },
        });
        expect((await get()).activity.signals).toEqual([]);
        await h.appDb.query("UPDATE tenants SET created_at=now()-interval '8 days' WHERE id=$1", [tenant.id]);
        expect((await get()).activity).toMatchObject({ work: 'open', signals: ['login'] });
        const follow = { revision: null, signals: ['login'], cause: 'training', note: '测试-已安排培训', outcome: 'scheduled', reviewOn: '2099-01-01' };
        expect((await submit(follow,owner)).statusCode).toBe(403);
        expect((await submit({ ...follow, note: ' ' })).statusCode).toBe(400);
        expect((await submit({ ...follow, reviewOn: '2000-01-01' })).statusCode).toBe(400);
        expect((await Promise.all([submit(follow),submit(follow)])).map(r => r.statusCode).sort()).toEqual([204,409]);
        const scheduled = (await get()).activity;
        expect(scheduled.work).toBe('scheduled');
        expect((await get('/platform/home/overview?view=scheduled')).customers.map((r: { id: string }) => r.id)).toEqual([tenant.id]);
        const review = { revision: scheduled.revision, cause: 'training', outcome: 'resolved', note: '测试-复核', signals: ['login'] };
        expect((await submit(review)).statusCode).toBe(409);
        await h.appDb.query('UPDATE tenant_followups SET review_on=current_date-1 WHERE tenant_id=$1', [tenant.id]);
        expect((await get('/platform/home/overview?view=review')).customerTotal).toBe(1);
        expect((await get('/platform/home/overview')).usage.late).toBe(1);
        await loginToken(h.app, contactPhone, initialPassword);
        expect((await get()).activity.signals).toEqual(['project']);
        expect((await submit({ ...review, outcome: 'confirmed' })).statusCode).toBe(409);
        expect((await submit({ ...review, outcome: 'confirmed', signals: ['project'] })).statusCode).toBe(204);
        const checked = (await get()).activity;
        expect(checked.work).toBe('closed');
        expect((await get('/platform/home/overview?view=review')).customerTotal).toBe(0);
        await h.appDb.query("UPDATE tenant_followups SET created_at=now()-interval '31 days' WHERE tenant_id=$1 AND outcome='confirmed'", [tenant.id]);
        await h.appDb.query("UPDATE tenant_followups SET created_at=now()-interval '32 days' WHERE tenant_id=$1 AND outcome='scheduled'", [tenant.id]);
        expect((await get()).activity.work).toBe('open');
        expect((await submit({ ...follow, signals: ['project'], revision: checked.revision })).statusCode).toBe(204);
        const pending = (await get()).activity;
        const project = await createProject(h.appDb, tScope(tenant.id), {
          name: '测试-运营项目（演示）', code: 'TEST-ACT', startDate: '2026-03-01',
        });
        await h.appDb.query(
          `INSERT INTO ledger_exports (tenant_id,project_id,ledger_code,exported_by_user_id)
           SELECT tenant_id,$2,'test',user_id FROM tenant_members WHERE tenant_id=$1 AND is_owner`, [tenant.id,project.id],
        );
        expect((await submit({ ...review, signals: [], revision: pending.revision })).statusCode).toBe(204);
        const done = await get();
        expect(done.activity.work).toBe('closed');
        expect(done.history.items[0]).toMatchObject({ action: 'resolved', reason: '测试-复核' });
        await h.appDb.query('UPDATE tenants SET is_active=false WHERE id=$1', [tenant.id]);
        expect((await submit({ ...follow, signals: [], revision: done.activity.revision })).statusCode).toBe(409);
      });
    });

    it('停用后的核价、收退、核对与终止不恢复登录，首页、明细和审计一致', async () => {
      await withHarness('paused_fees', async (h) => {
        const token = await platformToken(h.app, h.fixture);
        const headers = { authorization: `Bearer ${token}` };
        const contactPhone = nextUniqueTestPhone();
        const { tenant, initialPassword } = await createTenant(h, token, {
          name: '测试-暂停结算（演示）', contactName: '测试-财务（演示）', contactPhone,
        });
        const { projectId } = await createClosedProjectWithRealEvents(h, {
          tenantId: tenant.id, ownerMemberId: await findOwnerMemberId(h.appDb, tenant.id),
          platformUserId: h.fixture.users.platformAdmin.id, code: 'TEST-PAUSE', name: '测试-尾款（演示）',
        });
        const url = '/platform/tenants/' + tenant.id;
        const project = '/platform/projects/' + projectId;
        const read = async (path: string) => {
          const response = await h.app.inject({ method: 'GET', url: path, headers });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const post = async (path: string, payload: object) => h.app.inject({ method: 'POST', url: path, headers, payload });
        const fee = async (payload: object) => post(project + '/fees', {
          reviewVersion: (await read(project)).reviewVersion, note: '测试-历史尾款', ...payload,
        });
        const before = await read(url + '/service');
        const today = (await read(project)).account.today;
        expect((await fee({ kind: 'billing', approvedCost: 10000, terms: [{ dueDate: today, amount: 10000 }] })).statusCode).toBe(200);
        const retention = { projectId, reviewVersion: (await read(project)).reviewVersion, reason: '测试-资料移交' };
        expect((await post(url + '/service', { ...retention, action: 'retain', version: before.info.version, until: '2099-01-01' })).statusCode).toBe(204);
        expect((await post(url + '/deactivate', {})).statusCode).toBe(200);
        const paused = await read(url + '/service');
        expect((await post(url + '/service', { ...retention, action: 'release', version: paused.info.version })).statusCode).toBe(204);
        const service = await read(url + '/service');
        expect(service.tenant.isActive).toBe(false);
        expect(service.projects[0].retainUntil).toBeNull();
        expect(service.exitProjectPage).toBe(1);
        expect(service.exitFeeProject.id).toBe(projectId);
        const exit = { version: service.info.version, action: 'terminate', reason: '测试-结清退出' };
        expect((await post(url + '/service', exit)).statusCode).toBe(409);
        expect((await read(project)).canSettle).toBe(true);
        const stats = '/platform/home/price-stats?collection=today';
        expect((await read('/platform/home/overview')).dueToday).toBe(1);
        expect((await read(stats)).items).toMatchObject([{ id: projectId, tenantActive: false, canSettle: true }]);
        expect((await fee({ kind: 'billing', approvedCost: 8000 })).statusCode).toBe(409);
        expect((await fee({ kind: 'billing', terms: [] })).statusCode).toBe(409);
        expect((await fee({ kind: 'receipt', occurredOn: today, amount: 10001 })).statusCode).toBe(409);
        const receipt = { kind: 'receipt', occurredOn: today, amount: 10000, reviewVersion: (await read(project)).reviewVersion } as const;
        const { id: userId } = h.fixture.users.platformAdmin;
        const actor = await h.appDb.query('SELECT token_version FROM users WHERE id=$1', [userId]);
        const tokenVersion = actor.rows[0]!.token_version;
        const scope = { kind: 'platform-admin', userId, tokenVersion } as const;
        const entry = { ...receipt, note: '测试-事务回滚' };
        await expect(recordProjectFee(h.appDb, { ...scope, tokenVersion: tokenVersion + 1 }, projectId, entry))
          .rejects.toThrow('需要平台管理员权限');
        const failedAudit: Db = {
          ...h.appDb,
          transaction: (run) => h.appDb.transaction((tx) => run({
            ...tx,
            query(sql, params) {
              if (sql.includes('INSERT INTO platform_audit')) throw new Error('测试-审计不可用');
              return tx.query(sql, params);
            },
          })),
        };
        await expect(recordProjectFee(failedAudit, scope, projectId, entry)).rejects.toThrow('测试-审计不可用');
        expect((await read(project)).collectedFee).toBeNull();
        expect((await fee(receipt)).statusCode).toBe(200);
        expect((await fee(receipt)).statusCode).toBe(409);
        expect((await read('/platform/home/overview')).dueToday).toBe(0);
        expect((await read(stats)).total).toBe(0);
        const paid = await read(project);
        expect(paid.account.settled).toBe(true);
        const refund = { kind: 'refund', occurredOn: today, amount: 2000, refundOf: paid.account.refundSources[0].id };
        expect((await fee(refund)).statusCode).toBe(200);
        expect((await read(stats)).summary.dueToday).toBe('20.00');
        expect((await fee({ kind: 'contact', revision: null, asOf: today, reviewOn: '2099-01-01' })).statusCode).toBe(200);
        expect((await fee({ kind: 'receipt', occurredOn: today, amount: 2000 })).statusCode).toBe(200);
        const cleared = await read(project);
        expect((await fee({ kind: 'contact', revision: cleared.account.contacts[0].id, asOf: today })).statusCode).toBe(200);
        expect((await read(project)).account.checked).toBe(true);
        expect((await login(h.app, contactPhone, initialPassword)).statusCode).toBe(403);
        expect((await post(url + '/service', exit)).statusCode).toBe(204);
        expect((await read(project)).canSettle).toBe(false);
        expect((await fee(refund)).statusCode).toBe(409);
        expect((await read(project)).collectedFee).toBe('100.00');
        const entries = await h.appDb.query(
          "SELECT action FROM platform_audit WHERE target_id=$1 AND result='success' ORDER BY id", [projectId],
        );
        expect(entries.rows.filter(row => row.action === '登记收款')).toEqual([{ action: '登记收款' }, { action: '登记收款' }]);
      });
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('客户详情限平台、按公司汇总，服务期限与保管记录独立于项目状态，终止保留资料并阻止绕行', async () => {
      await withHarness('service', async (h) => {
        const token = await platformToken(h.app, h.fixture);
        const { tenantA, tenantB, users } = h.fixture;
        const owner = await loginToken(h.app, tenantA.ownerPhone, ACCESS_TEST_PASSWORD);
        const headers = { authorization: `Bearer ${token}` };
        const contactPhone = nextUniqueTestPhone();
        const { tenant } = await createTenant(h, token, {
          name: '测试-客户服务（演示）', contactName: '测试-客户（演示）', contactPhone,
        });
        const url = `/platform/tenants/${tenant.id}`;
        const read = async () => {
          const response = await h.app.inject({ method: 'GET', url: url + '/service', headers });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const change = (action: string, version: string, extra = {}, credential = token) => h.app.inject({
          method: 'POST', url: url + '/service', headers: { authorization: `Bearer ${credential}` },
          payload: { action, version, reason: '测试-服务变动（演示）', ...extra },
        });
        expect((await h.app.inject({ method: 'GET', url: url + '/service' })).statusCode).toBe(401);
        const denied = await h.app.inject({ method: 'GET', url: url + '/service', headers: { authorization: `Bearer ${owner}` } });
        expect(denied.statusCode).toBe(403);
        const first = await read();
        expect(first.info.stage).toBe('activation');
        expect(first.info.ownerState).toBe('password');
        expect(first.info.phone).toBeUndefined();
        expect(first.tenant.contactPhone).toBeUndefined();
        expect(first.info.ownerPhoneMasked).not.toBe(contactPhone);
        expect(first.people).toEqual({ staff: 1, external: 0, available: 1 });
        expect(first.history.items[0].action).toBe('open');
        expect((await change('terminate', first.info.version, {}, owner)).statusCode).toBe(403);
        expect((await change('renew', first.info.version, { until: '2020-01-01' })).statusCode).toBe(409);
        expect((await change('terminate', first.info.version, { reason: ' ' })).statusCode).toBe(400);
        const renew = () => change('renew', first.info.version, { until: '2099-01-01' });
        expect((await Promise.all([renew(), renew()])).map((item) => item.statusCode).sort()).toEqual([204,409]);
        const renewed = await read();
        expect(renewed.info.serviceUntil).toBe('2099-01-01');
        const { projectId } = await createClosedProjectWithRealEvents(h, {
          tenantId: tenant.id, ownerMemberId: await findOwnerMemberId(h.appDb, tenant.id),
          platformUserId: users.platformAdmin.id, code: 'TEST-SVC', name: '测试-保管项目（演示）',
        });
        const closed = await read();
        expect(closed.projects).toHaveLength(1);
        expect(closed.projects[0]).toMatchObject({ id: projectId, status: 'closed', retainUntil: null });
        expect(closed.info.stage).toBe('record');
        expect(closed.usage.participants).toBe(0);
        await h.appDb.query(
          `INSERT INTO daily_records (tenant_id,project_id,group_code,sub_type,record_date,content,summary,
                                      status,created_by_user_id,submitted_at)
           SELECT tenant_id,$2,'inspection','quality',current_date,'{}','测试-记录（演示）',
                  'submitted',user_id,now() FROM tenant_members CROSS JOIN generate_series(1,2)
           WHERE tenant_id=$1 AND is_owner`, [tenant.id, projectId],
        );
        const used = await read();
        expect(used.info.stage).toBe('using');
        expect(used.usage).toMatchObject({ recent: 1, participants: 1 });
        expect(used.projects[0].participants).toBe(1);
        expect(closed.exitObstacle).toContain('待核价');
        expect((await change('terminate', closed.info.version)).statusCode).toBe(409);
        await h.appDb.query('UPDATE projects SET approved_cost=100, collected_fee=100 WHERE id=$1', [projectId]);
        const project = (await read()).projects[0];
        const data = { projectId, reviewVersion: project.reviewVersion };
        const retention = { ...data, until: '2099-02-01' };
        const foreign = await change('retain', closed.info.version, { ...retention, projectId: tenantB.projectId });
        expect(foreign.statusCode).toBe(409);
        expect((await change('retain', closed.info.version, retention)).statusCode).toBe(204);
        const retained = await read();
        expect(retained.projects[0]).toMatchObject({ retainUntil: '2099-02-01', status: 'closed', totalFee: '100.00' });
        expect(retained.exitObstacle).toContain('保管');
        expect((await h.app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(409);
        await expect(deleteProject(h.appDb, tScope(tenant.id), {
          actorMemberId: await findOwnerMemberId(h.appDb, tenant.id), actorPermissions: ['company.project.delete'], projectId,
        })).rejects.toThrow('项目仍在资料保管期内');
        expect((await change('terminate', retained.info.version)).statusCode).toBe(409);
        expect((await change('release', retained.info.version, data)).statusCode).toBe(204);
        const released = await read();
        expect(released.exitObstacle).toBeNull();
        expect((await h.app.inject({ method: 'POST', url: url+'/deactivate', headers })).statusCode).toBe(200);
        const paused = await read();
        expect(paused.info.stage).toBe('paused');
        expect((await h.app.inject({
          method: 'PATCH', url, headers, payload: {
            name: tenant.name, contactName: tenant.contactName, contactPhone, isActive: true, profileOnly: true,
          },
        })).statusCode).toBe(409);
        expect((await change('terminate', paused.info.version)).statusCode).toBe(204);
        const ended = await read();
        expect(ended.info.stage).toBe('ended');
        expect(ended.people.available).toBe(0);
        expect(ended.projects[0].id).toBe(projectId);
        expect((await h.app.inject({ method: 'POST', url: url+'/activate', headers })).statusCode).toBe(409);
        expect((await h.app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(409);
        expect((await h.app.inject({
          method: 'PATCH', url, headers, payload: { name: tenant.name, contactName: tenant.contactName, contactPhone, isActive: true },
        })).statusCode).toBe(409);
        const list = await h.app.inject({ method: 'GET', url: '/platform/tenants?lifecycle=1&stage=ended', headers });
        expect(list.json().items).toMatchObject([{ id: tenant.id, stage: 'ended' }]);
        expect((await change('restore', ended.info.version)).statusCode).toBe(204);
        const restored = await read();
        expect(restored.tenant.isActive).toBe(true);
        expect(restored.info.serviceUntil).toBeNull();
        expect(restored.history.items.map((entry: { action: string }) => entry.action)).toEqual([
          'restore', 'terminate', 'deactivate', 'release', 'retain', 'renew', 'open',
        ]);
      });
    });

    it('到期提醒与预约按上海日历日切换，续期后清除预约且不改变启停、收费', async () => {
      await withHarness('renewal', async (h) => {
        const { tenantA, tenantB } = h.fixture;
        const admin = await platformToken(h.app, h.fixture);
        const send = (token: string, url: string, payload?: object) => h.app.inject({
          method: payload ? 'POST' : 'GET', url, headers: { authorization: `Bearer ${token}` }, ...(payload && { payload }),
        });
        const account = { action: 'create', role: 'operations', name: '测试-运营续期', phone: nextUniqueTestPhone() };
        const created = await send(admin, '/platform/system/operators', account);
        const password = created.json().initialPassword;
        const first = await loginToken(h.app, account.phone, password);
        const ops = await forceChangeInitialPassword(h.app, first, password, ACCESS_TEST_PASSWORD);
        const service = '/platform/tenants/' + tenantA.tenantId + '/service';
        const overview = '/platform/home/overview?view=';
        const today = "(now() AT TIME ZONE 'Asia/Shanghai')::date";
        await h.appDb.query(
          `UPDATE tenants SET service_until=${today}+CASE WHEN id=$1 THEN 30 ELSE 31 END WHERE id IN ($1,$2)`,
          [tenantA.tenantId, tenantB.tenantId],
        );
        const read = async (url: string) => {
          const response = await send(ops, url);
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const pending = await read(overview+'renewals');
        expect(pending.renewals).toBe(1);
        expect(pending.deadlines.map((row: { id: string }) => row.id)).toEqual([tenantA.tenantId]);
        expect(pending.retention).toBeUndefined();
        expect((await send(ops, overview+'retention')).statusCode).toBe(403);
        const { info } = await read(service);
        const review = { action: 'renewal_review', reason: '测试-等待授权', version: info.version, reviewOn: '2099-02-01' };
        expect((await send(ops, service, { ...review, reviewOn: info.today })).statusCode).toBe(409);
        expect((await send(ops, service, { action: 'terminate', version: info.version, reason: '测试-越权' })).statusCode).toBe(403);
        expect((await send(ops, service.replace('service','owner'))).statusCode).toBe(403);
        expect((await send(ops, service, review)).statusCode).toBe(204);
        expect((await send(admin, service, review)).statusCode).toBe(409);
        expect((await read(overview+'renewals')).renewals).toBe(0);
        expect((await read(overview+'appointments')).deadlines[0].reviewOn).toBe(review.reviewOn);
        expect((await read(service)).info.serviceUntil).toBe(info.serviceUntil);
        await h.appDb.query(`UPDATE tenant_service_events SET review_on=${today} WHERE tenant_id=$1 AND action='renewal_review'`, [tenantA.tenantId]);
        await h.appDb.query(`UPDATE tenants SET service_until=${today}-1 WHERE id=$1`, [tenantA.tenantId]);
        expect((await read(overview+'renewals')).deadlines[0].reviewOn).toBe(info.today);
        const current = await read(service);
        expect(current.tenant.isActive).toBe(true);
        const renew = { action: 'renew', version: current.info.version, reason: '测试-续期', until: '2099-03-01' };
        expect((await send(ops, service, renew)).statusCode).toBe(204);
        expect((await read(overview+'renewals')).renewals).toBe(0);
        const renewed = await read(service);
        expect(renewed.info.renewalReviewOn).toBeNull();
        expect(renewed.info.serviceUntil).toBe(renew.until);
        expect((await send(ops, service, { ...renew, version: renewed.info.version, until: '2100-01-01' })).statusCode).toBe(403);
        const fees = await h.appDb.query('SELECT count(*)::int AS total FROM project_fee_records WHERE tenant_id=$1', [tenantA.tenantId]);
        expect(fees.rows[0]!.total).toBe(0);
      });
    });

    it('授权接管要求公司核验、同公司在职员工，撤回原成员权限并保留交接依据', async () => {
      await withHarness('takeover', async (h) => {
        const { tenantA, tenantB, users } = h.fixture;
        const platform = await platformToken(h.app, h.fixture);
        const owner = await loginToken(h.app, tenantA.ownerPhone, ACCESS_TEST_PASSWORD);
        const staff = await loginToken(h.app, users.plainUser.phone, ACCESS_TEST_PASSWORD);
        const send = (id: string, payload?: object, token = platform) => h.app.inject({
          method: payload ? 'POST' : 'GET', url: '/platform/tenants/' + id + '/owner',
          headers: { authorization: `Bearer ${token}` }, ...(payload && { payload }),
        });
        const before = (await send(tenantA.tenantId)).json();
        expect(before.canTakeOver).toBe(true);
        const target = await h.appDb.query(
          'SELECT id FROM tenant_members WHERE tenant_id=$1 AND user_id=$2', [tenantA.tenantId,users.plainUser.id],
        );
        const transfer = {
          fromMemberId: before.owner.id, toMemberId: target.rows[0]!.id, reason: '测试-原负责人离职',
          authorization: '测试-授权函A', verified: true,
        };
        const submit = (payload: object) => send(tenantA.tenantId, payload);
        expect((await send(tenantA.tenantId, transfer, owner)).statusCode).toBe(403);
        expect((await submit({ ...transfer, verified: false })).statusCode).toBe(400);
        expect((await submit({ ...transfer, authorization: '  ' })).statusCode).toBe(400);
        expect((await submit({ ...transfer, toMemberId: users.extOwner.memberId })).statusCode).toBe(409);
        const foreign = await findOwnerMemberId(h.appDb, tenantB.tenantId);
        expect((await submit({ ...transfer, toMemberId: foreign })).statusCode).toBe(409);
        const attempts = await Promise.all([submit(transfer),submit(transfer)]);
        expect(attempts.map((result) => result.statusCode).sort()).toEqual([200,409]);
        const after = (await send(tenantA.tenantId)).json();
        expect(after.owner.id).toBe(transfer.toMemberId);
        expect(after.history).toHaveLength(1);
        expect(after.history[0].authorization).toBe(transfer.authorization);
        const prior = await h.appDb.query(
          'SELECT m.is_active,m.is_owner,r.code FROM tenant_members m JOIN roles r ON m.role_id=r.id WHERE m.id=$1', [before.owner.id],
        );
        expect(prior.rows[0]).toEqual({ is_active: false, is_owner: false, code: 'company_user' });
        for (const token of [owner,staff]) {
          const check = await h.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` } });
          expect(check.statusCode).toBe(401);
        }
        const created = await createTenant(h, platform, {
          name: '测试-仅主管理员（演示）', contactName: '测试-原主管理员', contactPhone: nextUniqueTestPhone(),
        });
        const id = created.tenant.id;
        const input = {
          fromMemberId: await findOwnerMemberId(h.appDb,id), verified: true, reason: '测试-离任',
          authorization: '测试-授权函B', newOwner: { displayName: '测试-授权负责人', phone: nextUniqueTestPhone() },
        };
        expect((await send(id, { ...input, newOwner: { ...input.newOwner, phone: tenantA.ownerPhone } })).statusCode).toBe(409);
        const response = await send(id,input);
        expect(response.statusCode).toBe(200);
        const { ownerMemberId, initialPassword } = response.json();
        expect(await findOwnerMemberId(h.appDb,id)).toBe(ownerMemberId);
        expect((await send(id)).json().initialPassword).toBeUndefined();
        const fresh = await loginToken(h.app, input.newOwner.phone, initialPassword);
        await forceChangeInitialPassword(h.app, fresh, initialPassword, ACCESS_TEST_PASSWORD);
        expect(await findOwnerMemberId(h.appDb,tenantB.tenantId)).toBe(foreign);
      });
    });

    it('保管期满后仍可复核，暂停客户可延长已有保管或结束保管，不再提醒已解除项目', async () => {
      await withHarness('retention_due', async (h) => {
        const token = await platformToken(h.app, h.fixture);
        const headers = { authorization: `Bearer ${token}` };
        const { tenantA, users } = h.fixture;
        const id = tenantA.tenantId;
        const url = '/platform/tenants/' + id;
        const { projectId } = await createClosedProjectWithRealEvents(h, {
          tenantId: id, ownerMemberId: await findOwnerMemberId(h.appDb,id),
          platformUserId: users.platformAdmin.id, code: 'TEST-DUE', name: '测试-保管复核',
        });
        const read = async (path: string) => {
          const response = await h.app.inject({ method: 'GET', url: path, headers });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const service = () => read(url+'/service?project='+projectId);
        const queue = () => read('/platform/home/overview?view=retention');
        const detail = await service();
        const project = detail.projects.find((item: { id: string }) => item.id === projectId);
        const post = (version: string, until?: string) => h.app.inject({
          method: 'POST', url: url+'/service', headers,
          payload: { action: until ? 'retain' : 'release', version, projectId, reviewVersion: project.reviewVersion,
            reason: '测试-到期处理', ...(until && { until }) },
        });
        expect((await post(detail.info.version,detail.info.today)).statusCode).toBe(204);
        const due = await queue();
        expect(due.retention).toBe(1);
        expect(due.deadlines[0].projectId).toBe(projectId);
        expect(due.deadlines[0].deadline).toBe(detail.info.today);
        await h.appDb.query('UPDATE tenant_service_events SET until_date=until_date-1 WHERE project_id=$1', [projectId]);
        const stopped = await h.app.inject({ method: 'POST', url: url+'/deactivate', headers });
        expect(stopped.statusCode).toBe(200);
        expect(stopped.json()).toMatchObject({ id, isActive: false });
        const paused = await service();
        const expired = paused.projects.find((item: { id: string }) => item.id === projectId);
        expect(expired.retainUntil).toBeNull();
        expect(expired.retentionDeadline).toBe((await queue()).deadlines[0].deadline);
        expect((await post(paused.info.version,'2099-02-01')).statusCode).toBe(204);
        expect((await queue()).retention).toBe(0);
        expect((await post(paused.info.version)).statusCode).toBe(409);
        expect((await post((await service()).info.version)).statusCode).toBe(204);
        const after = await service();
        expect(after.tenant.isActive).toBe(false);
        expect(after.projects.find((item: { id: string }) => item.id === projectId).retentionDeadline).toBeNull();
        expect((await post(after.info.version,'2099-02-01')).statusCode).toBe(409);
        expect((await queue()).customerTotal).toBe(0);
      });
    });

    it('终止后重新合作不重开原保管待办，仍能查到历史约定', async () => {
      await withHarness('retention_restored', async (h) => {
        const token = await platformToken(h.app,h.fixture);
        const headers = { authorization: `Bearer ${token}` };
        const { tenant } = await createTenant(h, token, {
          name: '测试-重新合作（演示）', contactName: '测试-合作人', contactPhone: nextUniqueTestPhone(),
        });
        const { projectId } = await createClosedProjectWithRealEvents(h, {
          tenantId: tenant.id, ownerMemberId: await findOwnerMemberId(h.appDb,tenant.id),
          platformUserId: h.fixture.users.platformAdmin.id, code: 'TEST-PAST', name: '测试-过期保管',
        });
        await h.appDb.query('UPDATE projects SET approved_cost=0,collected_fee=0 WHERE id=$1', [projectId]);
        const url = '/platform/tenants/'+tenant.id+'/service';
        const read = async () => (await h.app.inject({ method: 'GET', url, headers })).json();
        const submit = async (action: string, fields = {}) => {
          const version = (await read()).info.version;
          const response = await h.app.inject({ method: 'POST', url, headers,
            payload: { version, action, reason: '测试-原合作期结束', ...fields } });
          expect(response.statusCode).toBe(204);
        };
        const detail = await read();
        await submit('retain', { projectId, reviewVersion: detail.projects[0].reviewVersion, until: detail.info.today });
        await h.appDb.query('UPDATE tenant_service_events SET until_date=until_date-1 WHERE project_id=$1', [projectId]);
        const count = async () => (await h.app.inject({ method: 'GET', url: '/platform/home/overview?view=retention', headers })).json().retention;
        expect(await count()).toBe(1);
        await submit('terminate');
        await submit('restore');
        expect(await count()).toBe(0);
        const restored = await read();
        expect(restored.projects[0].retentionDeadline).toBeNull();
        expect(restored.history.items.map((item: { action: string }) => item.action)).toEqual(['restore','terminate','retain','open']);
      });
    });

    it('负责人移交保留复核和运维记录，岗位变更后由接任人回访办结', async () => {
      await withHarness('handover', async (h) => {
        const admin = await platformToken(h.app, h.fixture);
        const a = h.fixture.tenantA;
        const customer = '/platform/tenants/' + a.tenantId;
        const overview = '/platform/home/overview';
        const operators = '/platform/system/operators';
        const send = (token: string, url: string, payload?: Record<string, unknown>) => h.app.inject({
          method: payload ? 'POST' : 'GET', url, headers: { authorization: `Bearer ${token}` }, ...(payload && { payload }),
        });
        const read = async (token: string, url: string) => {
          const result = await send(token,url);
          expect(result.statusCode).toBe(200);
          return result.json();
        };
        const create = async (name: string, role: string) => {
          const phone = nextUniqueTestPhone();
          const created = await send(admin, operators, { action: 'create', name, phone, role });
          expect(created.statusCode).toBe(200);
          const password = created.json().initialPassword;
          const first = await loginToken(h.app, phone, password);
          const token = await forceChangeInitialPassword(h.app, first, password, ACCESS_TEST_PASSWORD);
          const account = (await read(admin,operators)).items.find((row: { name: string }) => row.name === name);
          return { token, id: account.id, revision: account.revision };
        };
        const first = await create('测试-运营甲','operations');
        const next = await create('测试-运营乙','operations');
        const tech = await create('测试-运维','maintenance');
        const detail = async (token: string) => read(token,customer + '/service');
        const assign = (token: string, successorId: string, revision: string | null) =>
          send(token, customer + '/assignment', { successorId, revision, reason: '测试-移交' });
        const owner = await loginToken(h.app,a.ownerPhone,ACCESS_TEST_PASSWORD);
        expect((await send(owner, '/platform/assignees')).statusCode).toBe(403);
        expect((await assign(owner,first.id,null)).statusCode).toBe(403);
        expect((await send(tech.token, '/platform/assignees')).statusCode).toBe(403);
        expect((await assign(admin,tech.id,null)).statusCode).toBe(409);
        expect((await assign(first.token,next.id,null)).statusCode).toBe(403);
        const candidates = (await read(first.token, '/platform/assignees')).items;
        expect(candidates.map((row: { id: string }) => row.id)).not.toContain(tech.id);
        const phone = nextUniqueTestPhone();
        await h.appDb.query('UPDATE tenants SET contact_phone=$2 WHERE id=$1',[a.tenantId,phone]);
        const contact = customer + '/contact-phone';
        expect((await send(first.token,contact)).statusCode).toBe(403);
        const claims = await Promise.all([assign(first.token,first.id,null),assign(admin,first.id,null)]);
        expect(claims.map((r) => r.statusCode).sort()).toEqual([204,409]);
        expect((await read(first.token,contact)).phone).toBe(phone);
        expect((await read(admin,contact)).phone).toBe(phone);
        expect((await send(tech.token,contact)).statusCode).toBe(403);
        const current = (await detail(first.token)).activity;
        expect(current).toMatchObject({ health: 'activation', responsibleId: first.id, mine: true });
        const report = {
          revision: current.revision, assignmentRevision: current.assignmentRevision, signals: current.signals,
          cause: 'technical', note: '测试-运营内部记录', reviewOn: '2099-01-01', outcome: 'scheduled', technicalSummary: '测试-导出失败',
        };
        const submit = (token: string, body: Record<string, unknown>) => send(token,customer + '/followups',body);
        expect((await submit(next.token,report)).statusCode).toBe(403);
        expect((await submit(first.token,report)).statusCode).toBe(204);
        const started = (await detail(first.token)).activity;
        expect(started).toMatchObject({ work: 'technical', health: 'risk' });
        expect((await submit(first.token,{ ...report, revision: started.revision })).statusCode).toBe(409);
        expect((await assign(first.token,next.id,current.assignmentRevision)).statusCode).toBe(204);
        expect((await submit(first.token,report)).statusCode).toBe(403);
        expect((await read(first.token,overview+'?view=mine')).customerTotal).toBe(0);
        expect((await send(first.token,contact)).statusCode).toBe(403);
        expect((await read(next.token,contact)).phone).toBe(phone);
        const handed = await detail(next.token);
        expect(handed.tenant.contactPhone).toBeUndefined();
        expect(handed.activity).toMatchObject({ mine: true, reviewOn: report.reviewOn, revision: started.revision });
        expect(handed.history.items[0]).toMatchObject({ action: 'handover', reason: '测试-移交' });
        expect((await read(next.token,overview+'?view=technical')).customerTotal).toBe(1);
        const tasks = await read(tech.token,overview);
        expect(Object.keys(tasks).sort()).toEqual(['asOf','incidents','taskOnly']);
        expect(tasks.incidents).toBe(1);
        const health = async () => (await read(tech.token,'/platform/system/health')).items[0];
        const incident = await health();
        expect(incident.reported).toBe(report.technicalSummary);
        expect(incident.reviewOn).toBe(report.reviewOn);
        expect(incident.note).toBeUndefined();
        const path = '/platform/system/incidents/' + incident.id;
        const start = { action: 'start', revision: incident.revision };
        expect((await send(next.token,path,start)).statusCode).toBe(403);
        expect((await send(tech.token,path,start)).statusCode).toBe(200);
        const verification = '测试-导出验证成功';
        const verify = { action: 'resolve', revision: (await health()).revision, verification };
        expect((await send(tech.token,path,verify)).statusCode).toBe(200);
        expect((await read(tech.token,overview)).incidents).toBe(0);
        expect((await read(next.token,overview)).usage.callback).toBe(1);
        expect((await read(first.token,overview+'?view=callback')).customerTotal).toBe(0);
        const change = { action: 'update', id: next.id, role: 'billing', active: true, revision: next.revision,
          reason: '测试-转岗', customers: 1, successorId: first.id };
        expect((await send(admin,operators,{ ...change, customers: 0 })).statusCode).toBe(409);
        expect((await send(admin,operators,{ ...change, successorId: tech.id })).statusCode).toBe(409);
        expect((await send(admin,operators,change)).statusCode).toBe(200);
        expect((await send(next.token,overview)).statusCode).toBe(401);
        const callback = (await detail(first.token)).activity;
        expect(callback).toMatchObject({ mine: true, verification, work: 'callback', health: 'activation' });
        const close = { revision: callback.revision, signals: callback.signals, cause: 'technical', outcome: 'resolved', note: '测试-回访通过' };
        expect((await submit(first.token,{ ...close, assignmentRevision: current.assignmentRevision })).statusCode).toBe(409);
        expect((await submit(first.token,{ ...close, assignmentRevision: callback.assignmentRevision })).statusCode).toBe(204);
        expect((await detail(first.token)).activity.work).toBe('closed');
        expect((await read(admin,overview+'?view=callback')).customerTotal).toBe(0);

        // 重新报告问题，延期回访后仍可找回运维验证，未恢复必须再次交给运维。
        const follow = async () => (await detail(first.token)).activity;
        const repeat = async (input: Record<string,unknown>) => {
          const row = await follow();
          return { ...report,revision: row.revision,assignmentRevision: row.assignmentRevision,signals: row.signals,...input };
        };
        expect((await submit(first.token,await repeat({}))).statusCode).toBe(204);
        const restore = async (message: string) => {
          const item = await health();
          const url = '/platform/system/incidents/'+item.id;
          expect((await send(tech.token,url,{ action: 'start',revision: item.revision })).statusCode).toBe(200);
          expect((await send(tech.token,url,{ action: 'resolve',revision: (await health()).revision,verification: message })).statusCode).toBe(200);
        };
        await restore('测试-首次恢复');
        const defer = await repeat({ technicalSummary: undefined,note: '测试-另约时间' });
        expect((await submit(first.token,defer)).statusCode).toBe(204);
        expect(await follow()).toMatchObject({ work: 'scheduled',verification: '测试-首次恢复',technicalSummary: report.technicalSummary });
        expect((await read(first.token,overview)).usage.callback).toBe(0);
        await h.appDb.query('UPDATE tenant_followups SET review_on=$1 WHERE id=$2',[(await follow()).today,(await follow()).revision]);
        expect((await read(first.token,overview)).usage.callback).toBe(1);
        const again = await repeat({ technicalSummary: '测试-仍无法导出' });
        expect((await submit(tech.token,again)).statusCode).toBe(403);
        expect((await submit(first.token,again)).statusCode).toBe(204);
        expect((await submit(first.token,again)).statusCode).toBe(409);
        expect(await health()).toMatchObject({ area: '回访未恢复',reported: '测试-仍无法导出',previousVerification: '测试-首次恢复' });
        expect((await health()).note).toBeUndefined();
        expect((await read(first.token,overview)).usage.callback).toBe(0);
        await restore('测试-再次验证');
        expect(await follow()).toMatchObject({ work: 'callback',verification: '测试-再次验证' });
        const final = await repeat({ technicalSummary: undefined,reviewOn: undefined,outcome: 'resolved',note: '测试-已恢复' });
        expect((await submit(first.token,final)).statusCode).toBe(204);
        expect((await detail(first.token)).history.items[0]).toMatchObject({ action: 'verified',reason: '测试-已恢复' });
        expect((await read(first.token,overview)).usage.callback).toBe(0);
      });
    });

    it('平台仅可交接给同公司在职管理员，旧会话失效且并发交接只成功一次', async () => {
      await withHarness('owner_transfer', async (h) => {
        const { tenantA, tenantB, users } = h.fixture;
        const ownerId = await findOwnerMemberId(h.appDb, tenantA.tenantId);
        const otherId = await findOwnerMemberId(h.appDb, tenantB.tenantId);
        const url = `/platform/tenants/${tenantA.tenantId}/owner`;
        const platform = await platformToken(h.app, h.fixture);
        const owner = await loginToken(h.app, tenantA.ownerPhone, ACCESS_TEST_PASSWORD);
        const read = (token: string) => h.app.inject({
          method: 'GET', url, headers: { authorization: `Bearer ${token}` },
        });
        const submit = (toMemberId: string, token = platform) => h.app.inject({
          method: 'POST', url, headers: { authorization: `Bearer ${token}` },
          payload: { fromMemberId: ownerId, toMemberId, reason: '测试-交接' },
        });
        expect((await read(owner)).statusCode).toBe(403);
        expect((await read(platform)).json()).toMatchObject({ owner: { id: ownerId }, candidates: [] });
        expect((await submit(ownerId)).statusCode).toBe(400);
        expect((await submit(otherId)).statusCode).toBe(409);
        expect((await submit(users.extOwner.memberId)).statusCode).toBe(409);
        const target = await h.appDb.query<{ id: string }>(
          'SELECT id FROM tenant_members WHERE tenant_id=$1 AND user_id=$2', [tenantA.tenantId, users.plainUser.id],
        );
        const id = target.rows[0]!.id;
        expect((await submit(id)).statusCode).toBe(409);
        const adminRole = await findRoleIdByCode(h.appDb, 'company_admin');
        await h.appDb.query('UPDATE tenant_members SET role_id=$1, is_active=false WHERE id=$2', [adminRole, id]);
        expect((await submit(id)).statusCode).toBe(409);
        await h.appDb.query('UPDATE tenant_members SET is_active=true WHERE id=$1', [id]);
        await h.appDb.query('UPDATE tenants SET is_active=false WHERE id=$1', [tenantA.tenantId]);
        expect((await submit(id)).statusCode).toBe(409);
        await h.appDb.query('UPDATE tenants SET is_active=true WHERE id=$1', [tenantA.tenantId]);
        const successor = await loginToken(h.app, users.plainUser.phone, ACCESS_TEST_PASSWORD);
        expect((await submit(id, owner)).statusCode).toBe(403);
        const before = (await read(platform)).json();
        expect(before.candidates).toMatchObject([{ id }]);
        expect(before.candidates[0].phoneMasked).not.toBe(users.plainUser.phone);
        const bypass = await h.app.inject({
          method: 'POST', url, headers: { authorization: `Bearer ${platform}` },
          payload: { fromMemberId: ownerId, toMemberId: id, reason: '测试-已有管理员', authorization: '测试-授权', verified: true },
        });
        expect(bypass.statusCode).toBe(409);
        const attempts = await Promise.all([submit(id), submit(id)]);
        expect(attempts.map((item) => item.statusCode).sort()).toEqual([200, 409]);
        expect(await findOwnerMemberId(h.appDb, tenantA.tenantId)).toBe(id);
        const after = (await read(platform)).json();
        expect(after).toMatchObject({ owner: { id }, candidates: [{ id: ownerId }] });
        expect(after.history).toMatchObject([{
          fromName: before.owner.name, toName: before.candidates[0].name, reason: '测试-交接',
        }]);
        for (const token of [owner, successor]) {
          const check = await h.app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` } });
          expect(check.statusCode).toBe(401);
        }
        expect(await findOwnerMemberId(h.appDb, tenantB.tenantId)).toBe(otherId);
      });
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it(
      '双向权限：平台管理员可用；公司管理员/普通/只读/外部与未登录 403/401，且带 X-Tenant-Id 也不能越权',
      async () => {
        await withHarness('tenant_auth', async (h) => {
          const anonymous = await h.app.inject({ method: 'GET', url: '/platform/tenants' });
          expect(anonymous.statusCode).toBe(401);

          const anonymousWrite = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            payload: {
              name: '测试-匿名开通（测试）',
              contactName: '测试-匿名',
              contactPhone: nextUniqueTestPhone(),
            },
          });
          expect(anonymousWrite.statusCode).toBe(401);

          const deniedTokens = await Promise.all([
            loginToken(h.app, h.fixture.tenantA.ownerPhone, ACCESS_TEST_PASSWORD),
            loginToken(h.app, h.fixture.users.plainUser.phone, ACCESS_TEST_PASSWORD),
            loginToken(h.app, h.fixture.users.readonlyInspector.phone, ACCESS_TEST_PASSWORD),
            loginToken(h.app, h.fixture.users.extContractor.phone, ACCESS_TEST_PASSWORD),
          ]);
          const tenantHeaders = { 'x-tenant-id': h.fixture.tenantA.tenantId };

          for (const token of deniedTokens) {
            const list = await h.app.inject({
              method: 'GET',
              url: '/platform/tenants',
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(list.statusCode).toBe(403);
            expect(list.json<{ code: string }>().code).toBe('FORBIDDEN');

            const create = await h.app.inject({
              method: 'POST',
              url: '/platform/tenants',
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
              payload: {
                name: '测试-越权开通（测试）',
                contactName: '测试-越权',
                contactPhone: nextUniqueTestPhone(),
              },
            });
            expect(create.statusCode).toBe(403);

            const update = await h.app.inject({
              method: 'PATCH',
              url: `/platform/tenants/${h.fixture.tenantB.tenantId}`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
              payload: {
                name: '测试-越权改名（测试）',
                contactName: '测试-越权',
                contactPhone: nextUniqueTestPhone(),
                isActive: false,
              },
            });
            expect(update.statusCode).toBe(403);

            const deactivate = await h.app.inject({
              method: 'POST',
              url: `/platform/tenants/${h.fixture.tenantB.tenantId}/deactivate`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(deactivate.statusCode).toBe(403);

            const remove = await h.app.inject({
              method: 'DELETE',
              url: `/platform/tenants/${h.fixture.tenantC.tenantId}`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(remove.statusCode).toBe(403);
          }

          const stillThere = await h.appDb.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM tenants WHERE id = $1`,
            [h.fixture.tenantC.tenantId],
          );
          expect(stillThere.rows[0]?.count).toBe('1');

          const adminToken = await platformToken(h.app, h.fixture);
          const allowed = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${adminToken}` },
          });
          expect(allowed.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '列表：列字段与分页；联系方式脱敏，不返回完整电话/口令',
      async () => {
        await withHarness('tenant_list', async (h) => {
          const token = await platformToken(h.app, h.fixture);

          const page1 = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants?page=1&pageSize=2',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(page1.statusCode).toBe(200);
          const body1 = page1.json<{
            items: Record<string, unknown>[];
            total: number;
            page: number;
            pageSize: number;
          }>();
          expect(body1.total).toBe(3);
          expect(body1.page).toBe(1);
          expect(body1.pageSize).toBe(2);
          expect(body1.items).toHaveLength(2);
          for (const item of body1.items) {
            expect(Object.keys(item).sort()).toEqual(
              [
                'contactName',
                'contactPhoneMasked',
                'createdAt',
                'id',
                'isActive',
                'name',
                'projectCount',
                'remark',
                'totalFee',
              ].sort(),
            );
          }
          const tenantB = body1.items.find((item) => item.id === h.fixture.tenantB.tenantId);
          expect(tenantB?.name).toBeDefined();
          expect(tenantB?.contactPhoneMasked).toBe('');
          expect(tenantB?.projectCount).toBe(1);
          expect(tenantB?.totalFee).toBeNull();
          expect(JSON.stringify(body1)).not.toMatch(/password_hash|initialPassword/u);

          const page2 = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants?page=2&pageSize=2',
            headers: { authorization: `Bearer ${token}` },
          });
          const body2 = page2.json<{
            items: { id: string; projectCount: number; name: string }[];
          }>();
          expect(body2.items).toHaveLength(1);
          expect(body2.items[0]?.id).toBe(h.fixture.tenantA.tenantId);
          expect(body2.items[0]?.name).toBe(h.fixture.tenantA.tenantName);
          expect(body2.items[0]?.projectCount).toBe(2);

          const invalid = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants?page=0',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(invalid.statusCode).toBe(400);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '开通：首任主管理员用初始口令登录；口令只返回一次且不进日志/列表；手机号与公司名撞号返回明确错误',
      async () => {
        await withHarness('tenant_create', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-平台开通甲（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-首任主管理（测试）',
            contactPhone: phone,
            remark: '测试-备注（测试）',
          });

          expect(created.initialPassword).toHaveLength(20);
          expect(created.tenant.name).toBe(name);
          expect(created.tenant.contactName).toBe('测试-首任主管理（测试）');
          expect(created.tenant.contactPhoneMasked).toMatch(/^\d{3}\*+\d{4}$/u);
          expect(created.tenant.contactPhoneMasked).not.toBe(phone);
          expect(created.tenant.projectCount).toBe(0);
          expect(created.tenant.isActive).toBe(true);
          expect(JSON.stringify(created)).not.toMatch(/password_hash|passwordHash/u);

          const loggedIn = await login(h.app, phone, created.initialPassword);
          expect(loggedIn.statusCode).toBe(200);
          const companyToken = loggedIn.body.token ?? '';

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantName: string; isOwner?: boolean }[] }>();
          expect(meBody.tenants.some((tenant) => tenant.tenantName === name)).toBe(true);

          const detail = await h.app.inject({
            method: 'GET',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<{
            contactPhone: string;
            remark: string;
            initialPassword?: string;
          }>();
          expect(detailBody.contactPhone).toBe(phone);
          expect(detailBody.remark).toBe('测试-备注（测试）');
          expect(detailBody.initialPassword).toBeUndefined();
          expect(JSON.stringify(detailBody)).not.toMatch(/password_hash/u);

          const list = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
          });
          const listBody = list.json<{ items: { id: string; contactPhoneMasked: string; initialPassword?: string }[] }>();
          const listed = listBody.items.find((item) => item.id === created.tenant.id);
          expect(listed?.contactPhoneMasked).toBe(created.tenant.contactPhoneMasked);
          expect(listed?.initialPassword).toBeUndefined();
          expect(JSON.stringify(listBody)).not.toContain(created.initialPassword);
          expect(h.logs.join('')).not.toContain(created.initialPassword);

          const duplicatePhone = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: `测试-平台开通乙（测试）-${Date.now()}`,
              contactName: '测试-撞号（测试）',
              contactPhone: phone,
            },
          });
          expect(duplicatePhone.statusCode).toBe(409);
          const duplicateBody = duplicatePhone.json<{ code: string; message: string }>();
          expect(duplicateBody.code).toBe('TENANT_PHONE_EXISTS');
          expect(duplicateBody.message).toContain('手机号已被使用');
          expect(duplicateBody.message).not.toContain(name);
          expect(duplicateBody.message).not.toContain('测试-首任主管理（测试）');

          const duplicateName = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name,
              contactName: '测试-同名（测试）',
              contactPhone: nextUniqueTestPhone(),
            },
          });
          expect(duplicateName.statusCode).toBe(409);
          expect(duplicateName.json<{ code: string }>().code).toBe('TENANT_NAME_EXISTS');

          const invalid = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: { name: '', contactName: '', contactPhone: '1' },
          });
          expect(invalid.statusCode).toBe(400);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '首任主管理员首登强制改密：改密前业务接口 403，改密后可用；平台开通的已有电话仍 409',
      async () => {
        await withHarness('tenant_owner_force_change', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-首登强制改密（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-首登改密管理员（测试）',
            contactPhone: phone,
          });

          const loggedIn = await login(h.app, phone, created.initialPassword);
          expect(loggedIn.statusCode).toBe(200);
          expect(loggedIn.body.mustChangePassword).toBe(true);
          const initialToken = loggedIn.body.token ?? '';

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${initialToken}` },
          });
          expect(me.statusCode).toBe(200);
          expect(
            me.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword,
          ).toBe(true);

          const blocked = await h.app.inject({
            method: 'GET',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${initialToken}`,
              'x-tenant-id': created.tenant.id,
            },
          });
          expect(blocked.statusCode).toBe(403);
          expect(blocked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_REQUIRED');

          const companyToken = await forceChangeInitialPassword(
            h.app,
            initialToken,
            created.initialPassword,
            FORCED_PASSWORD_NEW,
          );

          const oldToken = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${initialToken}` },
          });
          expect(oldToken.statusCode).toBe(401);

          const meAfterChange = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(meAfterChange.statusCode).toBe(200);
          expect(
            meAfterChange.json<{ user: { mustChangePassword: boolean } }>().user
              .mustChangePassword,
          ).toBe(false);

          const members = await h.app.inject({
            method: 'GET',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${companyToken}`,
              'x-tenant-id': created.tenant.id,
            },
          });
          expect(members.statusCode).toBe(200);

          const duplicatePhone = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: `测试-首登强制改密撞号（测试）-${Date.now()}`,
              contactName: '测试-撞号（测试）',
              contactPhone: phone,
            },
          });
          expect(duplicatePhone.statusCode).toBe(409);
          expect(duplicatePhone.json<{ code: string }>().code).toBe('TENANT_PHONE_EXISTS');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '编辑与启停：停用立即吊销全部成员会话并禁止登录；启用后可重新登录；改名撞名 409',
      async () => {
        await withHarness('tenant_active', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-平台启停（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-启停管理员（测试）',
            contactPhone: phone,
          });
          const initialLogin = await login(h.app, phone, created.initialPassword);
          expect(initialLogin.statusCode).toBe(200);
          expect(initialLogin.body.mustChangePassword).toBe(true);
          const companyToken = await forceChangeInitialPassword(
            h.app,
            initialLogin.body.token ?? '',
            created.initialPassword,
            FORCED_PASSWORD_NEW,
          );

          const memberPhone = nextUniqueTestPhone();
          const memberCreated = await h.app.inject({
            method: 'POST',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${companyToken}`,
              'x-tenant-id': created.tenant.id,
            },
            payload: {
              phone: memberPhone,
              name: '测试-启停成员（测试）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(memberCreated.statusCode).toBe(201);
          // F-94b：新建成员由系统生成一次性临时口令，仅在 201 响应里返回一次。
          const memberCreatedBody = memberCreated.json<{ temporaryPassword?: string }>();
          const memberTemporaryPassword = memberCreatedBody.temporaryPassword ?? '';
          expect(typeof memberCreatedBody.temporaryPassword).toBe('string');
          expect(memberTemporaryPassword).not.toBe('');
          const memberTempToken = await loginToken(h.app, memberPhone, memberTemporaryPassword);
          // 首次登录处于强制改密状态，先完成改密，再用新密码与重签发的令牌继续原断言。
          const memberPasswordChanged = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${memberTempToken}` },
            payload: {
              oldPassword: memberTemporaryPassword,
              newPassword: ACCESS_TEST_PASSWORD,
              confirmPassword: ACCESS_TEST_PASSWORD,
            },
          });
          expect(memberPasswordChanged.statusCode).toBe(200);
          const memberChangedBody = memberPasswordChanged.json<{
            token?: string;
            mustChangePassword: boolean;
          }>();
          expect(memberChangedBody.mustChangePassword).toBe(false);
          const memberToken = memberChangedBody.token ?? '';
          expect(memberToken).not.toBe('');

          const before = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(before.statusCode).toBe(200);

          const updated = await h.app.inject({
            method: 'PATCH',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name,
              contactName: '测试-改名联系人（测试）',
              contactPhone: phone,
              remark: '测试-编辑备注（测试）',
              isActive: true,
            },
          });
          expect(updated.statusCode).toBe(200);
          const updatedBody = updated.json<{
            contactName: string;
            remark: string;
            isActive: boolean;
          }>();
          expect(updatedBody.contactName).toBe('测试-改名联系人（测试）');
          expect(updatedBody.remark).toBe('测试-编辑备注（测试）');
          expect(updatedBody.isActive).toBe(true);

          const renamed = await h.app.inject({
            method: 'PATCH',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: h.fixture.tenantA.tenantName,
              contactName: '测试-改名联系人（测试）',
              contactPhone: phone,
              isActive: true,
            },
          });
          expect(renamed.statusCode).toBe(409);
          expect(renamed.json<{ code: string }>().code).toBe('TENANT_NAME_EXISTS');

          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${created.tenant.id}/deactivate`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deactivated.statusCode).toBe(200);
          expect(deactivated.json<{ isActive: boolean }>().isActive).toBe(false);

          const sessionAfterDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(sessionAfterDeactivate.statusCode).toBe(401);

          const memberSessionAfterDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${memberToken}` },
          });
          expect(memberSessionAfterDeactivate.statusCode).toBe(401);

          const memberLoginWhileDisabled = await login(h.app, memberPhone, ACCESS_TEST_PASSWORD);
          expect(memberLoginWhileDisabled.statusCode).toBe(403);
          expect(memberLoginWhileDisabled.body.code).toBe('TENANT_DISABLED');

          const loginWhileDisabled = await login(h.app, phone, FORCED_PASSWORD_NEW);
          expect(loginWhileDisabled.statusCode).toBe(403);
          expect(loginWhileDisabled.body.code).toBe('TENANT_DISABLED');

          const activated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${created.tenant.id}/activate`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(activated.statusCode).toBe(200);
          expect(activated.json<{ isActive: boolean }>().isActive).toBe(true);

          const loginAfterActivate = await login(h.app, phone, FORCED_PASSWORD_NEW);
          expect(loginAfterActivate.statusCode).toBe(200);
          expect(loginAfterActivate.body.token).toBeDefined();

          const memberLoginAfterActivate = await login(h.app, memberPhone, ACCESS_TEST_PASSWORD);
          expect(memberLoginAfterActivate.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '删除规则：有未结束项目不可删；无项目可删且成员会话失效、孤儿账号停用；不存在 404',
      async () => {
        await withHarness('tenant_delete', async (h) => {
          const token = await platformToken(h.app, h.fixture);

          const blocked = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(blocked.statusCode).toBe(409);
          expect(blocked.json<{ code: string }>().code).toBe('TENANT_HAS_UNFINISHED_PROJECTS');
          const stillThere = await h.appDb.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM tenants WHERE id = $1`,
            [h.fixture.tenantA.tenantId],
          );
          expect(stillThere.rows[0]?.count).toBe('1');

          const phone = nextUniqueTestPhone();
          const name = `测试-平台删除（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-删除管理员（测试）',
            contactPhone: phone,
          });
          const companyToken = await loginToken(h.app, phone, created.initialPassword);
          const list = await h.app.inject({
            method: 'GET', url: '/platform/tenants?lifecycle=1', headers: { authorization: `Bearer ${token}` },
          });
          const customers: { id: string; canDelete: boolean }[] = list.json().items;
          expect(customers.find(row => row.id === created.tenant.id)?.canDelete).toBe(true);
          expect(customers.find(row => row.id === h.fixture.tenantA.tenantId)?.canDelete).toBe(false);

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(204);

          const history = await h.appDb.query(
            "SELECT target, result FROM platform_audit WHERE action='删除公司' AND target_id=$1", [created.tenant.id],
          );
          expect(history.rows).toEqual([{ target: name, result: 'success' }]);
          const detailGone = await h.app.inject({
            method: 'GET',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detailGone.statusCode).toBe(404);
          expect(detailGone.json<{ code: string }>().code).toBe('TENANT_NOT_FOUND');

          const sessionGone = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(sessionGone.statusCode).toBe(401);

          const loginAfterDelete = await login(h.app, phone, created.initialPassword);
          expect(loginAfterDelete.statusCode).toBe(403);
          expect(loginAfterDelete.body.code).toBe('ACCOUNT_DISABLED');

          const owner = await h.appDb.query<{ is_active: boolean; token_version: number }>(
            `SELECT is_active, token_version FROM users WHERE phone = $1`,
            [phone],
          );
          expect(owner.rows[0]?.is_active).toBe(false);

          const missing = await h.app.inject({
            method: 'DELETE',
            url: '/platform/tenants/00000000-0000-4000-8000-000000000000',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(missing.statusCode).toBe(404);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '有已结束项目的启用公司不能绕开结算直接删除',
      async () => {
        await withHarness('tenant_delete_closed', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-已结束项目公司（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-已结束公司管理员（测试）',
            contactPhone: phone,
          });

          await h.appDb.query(
            `INSERT INTO projects (tenant_id, code, name, status, start_date)
             VALUES ($1, $2, $3, 'in_progress', '2026-01-01')`,
            [created.tenant.id, '测试-CLOSED-01', '测试-已结束项目（测试）'],
          );
          for (const nextStatus of ['closing', 'closed']) {
            await h.appDb.query(`UPDATE projects SET status = $2 WHERE tenant_id = $1`, [
              created.tenant.id,
              nextStatus,
            ]);
          }

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(409);
          expect(deleted.json().message).toBe('公司已使用，请在客户详情办理终止合作');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it('收费留痕保护：仅登记日单价的已结束项目也不能随公司删除', async () => {
      await withHarness('tenant_delete_billed', async (h) => {
        const token = await platformToken(h.app, h.fixture);
        const headers = { authorization: `Bearer ${token}` };
        const created = await createTenant(h, token, {
          name: `测试-保留收费-${Date.now()}`,
          contactName: '测试-经办人',
          contactPhone: nextUniqueTestPhone(),
        });
        const tenantId = created.tenant.id;
        const { projectId } = await createClosedProjectWithRealEvents(h, {
          tenantId,
          ownerMemberId: await findOwnerMemberId(h.appDb, tenantId),
          platformUserId: h.fixture.users.platformAdmin.id,
          code: '测试-已登记',
          name: '测试-保留收费项目',
        });
        const url = `/platform/projects/${projectId}`;
        const before = await h.app.inject({ method: 'GET', url, headers });
        const bill = await h.app.inject({
          method: 'POST', url: url + '/fees', headers,
          payload: {
            kind: 'billing', amount: null, feePerDay: 125, note: '测试-日单价',
            reviewVersion: before.json<{ reviewVersion: string }>().reviewVersion,
          },
        });
        expect(bill.statusCode).toBe(200);
        const deleted = await h.app.inject({ method: 'DELETE', url: `/platform/tenants/${tenantId}`, headers });
        expect(deleted.statusCode).toBe(409);
        expect(deleted.json().message).toBe('公司下有项目已登记平台收费，不能删除公司');
        const after = await h.app.inject({ method: 'GET', url, headers });
        expect(after.json().feePerDay).toBe('1.25');
        expect(after.json().fees[0].kind).toBe('billing');
        expect(await countTenantData(h.appDb, tenantId)).toEqual({
          tenants: 1, members: 1, projects: 1, events: 4,
        });
      });
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it(
      '拒绝删除已流转公司，保留公司、成员、项目和每一条状态事件',
      async () => {
        await withHarness('tenant_delete_real_events', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const created = await createTenant(h, token, {
            name: `测试-真实流转已结束公司（测试）-${Date.now()}`,
            contactName: '测试-真实流转管理员（测试）',
            contactPhone: phone,
          });
          const ownerMemberId = await findOwnerMemberId(h.appDb, created.tenant.id);
          const { projectId } = await createClosedProjectWithRealEvents(h, {
            tenantId: created.tenant.id,
            ownerMemberId,
            platformUserId: h.fixture.users.platformAdmin.id,
            code: '测试-EVT-CLOSED-01',
            name: '测试-真实流转已结束项目（测试）',
          });

          const eventsBefore = await listProjectStatusEvents(
            h.appDb,
            pScope(created.tenant.id, projectId),
          );
          expect(eventsBefore).toHaveLength(4);
          expect(eventsBefore.map((event) => event.actorScope).sort()).toEqual([
            'platform',
            'tenant',
            'tenant',
            'tenant',
          ]);
          expect(
            eventsBefore
              .filter((event) => event.actorScope === 'tenant')
              .every((event) => event.actorMemberId === ownerMemberId),
          ).toBe(true);
          expect(
            eventsBefore.some(
              (event) =>
                event.actorScope === 'platform' &&
                event.actorUserId === h.fixture.users.platformAdmin.id,
            ),
          ).toBe(true);
          expect(await countTenantData(h.appDb, created.tenant.id)).toEqual({
            tenants: 1,
            members: 1,
            projects: 1,
            events: 4,
          });

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(409);
          expect(deleted.json().message).toBe('公司已使用，请在客户详情办理终止合作');

          expect(await countTenantData(h.appDb, created.tenant.id)).toEqual({
            tenants: 1,
            members: 1,
            projects: 1,
            events: 4,
          });
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '跨租户反例：拒绝删除有真实流转与共享成员的甲公司，乙公司项目、成员和共享账号均不变',
      async () => {
        await withHarness('tenant_delete_cross_tenant', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const createdA = await createTenant(h, token, {
            name: `测试-跨租户甲公司（测试）-${Date.now()}`,
            contactName: '测试-跨租户甲管理员（测试）',
            contactPhone: nextUniqueTestPhone(),
          });
          const createdB = await createTenant(h, token, {
            name: `测试-跨租户乙公司（测试）-${Date.now()}`,
            contactName: '测试-跨租户乙管理员（测试）',
            contactPhone: nextUniqueTestPhone(),
          });

          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const sharedUser = h.fixture.users.plainUser;
          await addTenantMember(h.appDb, tScope(createdA.tenant.id), {
            userId: sharedUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });
          await addTenantMember(h.appDb, tScope(createdB.tenant.id), {
            userId: sharedUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });

          const projectA = await createClosedProjectWithRealEvents(h, {
            tenantId: createdA.tenant.id,
            ownerMemberId: await findOwnerMemberId(h.appDb, createdA.tenant.id),
            platformUserId: h.fixture.users.platformAdmin.id,
            code: '测试-EVT-CROSS-A',
            name: '测试-跨租户甲公司已结束项目（测试）',
          });
          const projectB = await createClosedProjectWithRealEvents(h, {
            tenantId: createdB.tenant.id,
            ownerMemberId: await findOwnerMemberId(h.appDb, createdB.tenant.id),
            platformUserId: h.fixture.users.platformAdmin.id,
            code: '测试-EVT-CROSS-B',
            name: '测试-跨租户乙公司已结束项目（测试）',
          });

          const beforeB = await countTenantData(h.appDb, createdB.tenant.id);
          expect(beforeB).toEqual({ tenants: 1, members: 2, projects: 1, events: 4 });

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${createdA.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(409);
          expect(deleted.json().message).toBe('公司已使用，请在客户详情办理终止合作');

          expect(await countTenantData(h.appDb, createdA.tenant.id)).toEqual({
            tenants: 1,
            members: 2,
            projects: 1,
            events: 4,
          });
          expect(await countTenantData(h.appDb, createdB.tenant.id)).toEqual(beforeB);

          const projectAAfter = await h.appDb.query<{ status: string }>(
            `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
            [createdA.tenant.id, projectA.projectId],
          );
          expect(projectAAfter.rows).toEqual([{ status: 'closed' }]);
          const projectBAfter = await h.appDb.query<{ status: string }>(
            `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
            [createdB.tenant.id, projectB.projectId],
          );
          expect(projectBAfter.rows[0]?.status).toBe('closed');

          const sharedUserRow = await h.appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM users WHERE id = $1`,
            [sharedUser.id],
          );
          expect(sharedUserRow.rows[0]?.is_active).toBe(true);

          const sharedLogin = await login(h.app, sharedUser.phone, ACCESS_TEST_PASSWORD);
          expect(sharedLogin.statusCode).toBe(200);
          expect(sharedLogin.body.token).toBeDefined();
          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${sharedLogin.body.token ?? ''}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantId: string }[] }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toContain(createdB.tenant.id);
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toContain(
            createdA.tenant.id,
          );
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '停用公司后，多公司成员重新登录不再看到该公司项目，原项目访问被拒',
      async () => {
        await withHarness('tenant_disabled_projects', async (h) => {
          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const memberB = await addTenantMember(h.appDb, tScope(h.fixture.tenantB.tenantId), {
            userId: h.fixture.users.plainUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });
          await addProjectMember(
            h.appDb,
            pScope(h.fixture.tenantB.tenantId, h.fixture.tenantB.projectId),
            { tenantMemberId: memberB.id, position: 'prof_supervisor' },
          );

          const platform = await platformToken(h.app, h.fixture);
          const beforeDisable = await findActiveProjectMemberForUser(
            h.appDb,
            h.fixture.users.plainUser.id,
            h.fixture.tenantA.projectAId,
          );
          expect(beforeDisable).not.toBeNull();

          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}/deactivate`,
            headers: { authorization: `Bearer ${platform}` },
          });
          expect(deactivated.statusCode).toBe(200);

          const afterDisable = await findActiveProjectMemberForUser(
            h.appDb,
            h.fixture.users.plainUser.id,
            h.fixture.tenantA.projectAId,
          );
          expect(afterDisable).toBeNull();

          const relogin = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(relogin.statusCode).toBe(200);
          const reloginToken = relogin.body.token;
          expect(reloginToken).toBeDefined();

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{
            tenants: { tenantId: string }[];
            projects: { projectId: string; tenantId: string }[];
          }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toEqual([
            h.fixture.tenantB.tenantId,
          ]);
          expect(meBody.projects.map((project) => project.projectId)).toEqual([
            h.fixture.tenantB.projectId,
          ]);
          expect(
            meBody.projects.some((project) => project.projectId === h.fixture.tenantA.projectAId),
          ).toBe(false);
          expect(
            meBody.projects.some((project) => project.tenantId === h.fixture.tenantA.tenantId),
          ).toBe(false);

          const projectBAccess = await h.app.inject({
            method: 'GET',
            url: `/projects/${h.fixture.tenantB.projectId}/access`,
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(projectBAccess.statusCode).toBe(200);

          const projectAAccess = await h.app.inject({
            method: 'GET',
            url: `/projects/${h.fixture.tenantA.projectAId}/access`,
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(projectAAccess.statusCode).toBe(403);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多公司成员：仍有启用公司时可重新登录；只剩停用公司且其他公司成员被停用时 403 TENANT_DISABLED',
      async () => {
        await withHarness('tenant_login_gate', async (h) => {
          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const memberB = await addTenantMember(h.appDb, tScope(h.fixture.tenantB.tenantId), {
            userId: h.fixture.users.plainUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });

          const platform = await platformToken(h.app, h.fixture);
          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}/deactivate`,
            headers: { authorization: `Bearer ${platform}` },
          });
          expect(deactivated.statusCode).toBe(200);

          const stillHasActiveCompany = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(stillHasActiveCompany.statusCode).toBe(200);
          expect(stillHasActiveCompany.body.token).toBeDefined();

          const sessionToken = stillHasActiveCompany.body.token;
          const meBeforeDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${sessionToken}` },
          });
          expect(meBeforeDeactivate.statusCode).toBe(200);

          const tenantBAdminToken = await loginToken(
            h.app,
            h.fixture.users.otherTenantAdmin.phone,
            ACCESS_TEST_PASSWORD,
          );
          const memberDeactivated = await h.app.inject({
            method: 'POST',
            url: `/company/members/${memberB.id}/deactivate`,
            headers: {
              authorization: `Bearer ${tenantBAdminToken}`,
              'x-tenant-id': h.fixture.tenantB.tenantId,
            },
          });
          expect(memberDeactivated.statusCode).toBe(200);

          const meAfterDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${sessionToken}` },
          });
          expect(meAfterDeactivate.statusCode).toBe(401);
          expect(meAfterDeactivate.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const changePasswordAfterDeactivate = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${sessionToken}` },
            payload: {
              oldPassword: ACCESS_TEST_PASSWORD,
              newPassword: '测试-新口令-乙公司',
              confirmPassword: '测试-新口令-乙公司',
            },
          });
          expect(changePasswordAfterDeactivate.statusCode).toBe(401);
          expect(changePasswordAfterDeactivate.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const blocked = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(blocked.statusCode).toBe(403);
          expect(blocked.body.code).toBe('TENANT_DISABLED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多公司成员：甲公司停用、乙成员仍启用时，乙签发会话不被误伤（/auth/me 仍 200）',
      async () => {
        await withHarness('tenant_login_gate_keep', async (h) => {
          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          await addTenantMember(h.appDb, tScope(h.fixture.tenantB.tenantId), {
            userId: h.fixture.users.plainUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });

          const platform = await platformToken(h.app, h.fixture);
          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}/deactivate`,
            headers: { authorization: `Bearer ${platform}` },
          });
          expect(deactivated.statusCode).toBe(200);

          const relogin = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(relogin.statusCode).toBe(200);
          const reloginToken = relogin.body.token;
          expect(reloginToken).toBeDefined();

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantId: string }[] }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toEqual([
            h.fixture.tenantB.tenantId,
          ]);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '开通与编辑联系人电话拒绝内部空白：400 且不新增公司/账号、不改原值',
      async () => {
        await withHarness('tenant_phone_space', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const countRows = async () => {
            const result = await h.appDb.query<{ tenants: string; users: string }>(
              `SELECT (SELECT count(*) FROM tenants)::text AS tenants,
                      (SELECT count(*) FROM users)::text AS users`,
            );
            return result.rows[0];
          };

          const before = await countRows();
          const validPhone = nextUniqueTestPhone();
          const spacedPhone = `${validPhone.slice(0, 4)} ${validPhone.slice(4)}`;
          const create = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: `测试-空白电话（测试）-${Date.now()}`,
              contactName: '测试-空白联系人（测试）',
              contactPhone: spacedPhone,
            },
          });
          expect(create.statusCode).toBe(400);
          expect(create.json<{ code: string }>().code).toBe('INVALID_REQUEST');
          const afterCreate = await countRows();
          expect(afterCreate?.tenants).toBe(before?.tenants);
          expect(afterCreate?.users).toBe(before?.users);

          const created = await createTenant(h, token, {
            name: `测试-空白电话编辑（测试）-${Date.now()}`,
            contactName: '测试-空白电话编辑联系人（测试）',
            contactPhone: validPhone,
          });

          const update = await h.app.inject({
            method: 'PATCH',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: created.tenant.name,
              contactName: created.tenant.contactName,
              contactPhone: spacedPhone,
              isActive: true,
            },
          });
          expect(update.statusCode).toBe(400);
          expect(update.json<{ code: string }>().code).toBe('INVALID_REQUEST');

          const detail = await h.app.inject({
            method: 'GET',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detail.statusCode).toBe(200);
          expect(detail.json<{ contactPhone: string }>().contactPhone).toBe(validPhone);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});