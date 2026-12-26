/**
 * F-51 公司级施工人员花名册接口集成用例（真实数据库）。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty } from '../data/parties.ts';
import { tScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  connectPg,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { loginToken, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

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

interface WorkerBody {
  id: string;
  name: string;
  gender: 'male' | 'female' | null;
  idCardLast6: string | null;
  hometown: string | null;
  entryTime: string | null;
  screenTime: string | null;
  telMasked: string | null;
  partyId: string | null;
  partyName: string | null;
  projectId: string | null;
  projectName: string | null;
  position: string | null;
  isMigrantWorker: boolean;
  isUnpaidWages: boolean;
  isSignAContract: boolean;
  createdAt: string;
}

interface WorkerListBody {
  items: WorkerBody[];
  total: number;
  page: number;
  pageSize: number;
  viewer: { canManage: boolean };
}

interface WorkerTestContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly tokens: {
    readonly admin: string;
    readonly user: string;
    readonly adminB: string;
    readonly extContractor: string;
  };
  readonly contractors: {
    readonly tenantAId: string;
    readonly tenantBId: string;
  };
}

function headers(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

async function withWorkersApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: WorkerTestContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const contractorA = await createParty(db, tScope(fixture.tenantA.tenantId), {
      type: 'contractor',
      name: '测试-花名册施工单位甲（演示）',
    });
    const contractorB = await createParty(db, tScope(fixture.tenantB.tenantId), {
      type: 'contractor',
      name: '测试-花名册施工单位乙（演示）',
    });
    const tokens = {
      admin: await loginToken(handle.app, fixture.tenantA.ownerPhone),
      user: await loginToken(handle.app, fixture.users.plainUser.phone),
      adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
      extContractor: await loginToken(handle.app, fixture.users.extContractor.phone),
    };
    await fn({
      db,
      handle,
      fixture,
      tokens,
      contractors: { tenantAId: contractorA.id, tenantBId: contractorB.id },
    });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

function defaultPayload(partyId: string | null, projectId: string | null): Record<string, unknown> {
  return {
    name: '测试-花名册人员甲（演示）',
    gender: 'male',
    idCardLast6: '123456',
    hometown: '演示省/演示市/演示区',
    entryTime: '2026-01-01',
    screenTime: '2026-06-30',
    tel: '19900001111',
    partyId,
    projectId,
    position: '木工',
    isMigrantWorker: true,
    isUnpaidWages: false,
    isSignAContract: true,
  };
}

async function createViaApi(
  handle: AppHandle,
  token: string,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<WorkerBody> {
  const response = await handle.app.inject({
    method: 'POST',
    url: '/company/workers',
    headers: headers(token, tenantId),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<WorkerBody>();
}

async function listViaApi(
  handle: AppHandle,
  token: string,
  tenantId: string,
  query = '',
): Promise<WorkerListBody> {
  const suffix = query.length > 0 ? `?${query}` : '';
  const response = await handle.app.inject({
    method: 'GET',
    url: `/company/workers${suffix}`,
    headers: headers(token, tenantId),
  });
  expect(response.statusCode).toBe(200);
  return response.json<WorkerListBody>();
}

describe('F-51 施工人员花名册接口', () => {
  registerDatabaseSuite('公司级施工人员管理', (database: DatabaseSuite) => {
    it('验收 1、5：新增、列表分页、姓名筛选、脱敏与关联名称', async () => {
      await withWorkersApp(database, 'list', async ({ handle, fixture, tokens, contractors }) => {
        const { tenantA } = fixture;
        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(contractors.tenantAId, tenantA.projectAId),
        });
        expect(created.name).toBe('测试-花名册人员甲（演示）');
        expect(created.gender).toBe('male');
        expect(created.idCardLast6).toBe('123456');
        expect(created.telMasked).toBe('199****1111');
        expect(created.partyName).toBe('测试-花名册施工单位甲（演示）');
        expect(created.projectName).toBe('测试-项目甲（演示）');
        expect(created.position).toBe('木工');
        expect(created.isMigrantWorker).toBe(true);
        expect(created.isUnpaidWages).toBe(false);
        expect(created.isSignAContract).toBe(true);

        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(null, null),
          name: '测试-花名册人员乙（演示）',
          gender: 'female',
          idCardLast6: null,
          tel: null,
          position: null,
        });

        const list = await listViaApi(handle, tokens.admin, tenantA.tenantId, 'page=1&pageSize=1');
        expect(list.total).toBe(2);
        expect(list.page).toBe(1);
        expect(list.pageSize).toBe(1);
        expect(list.items).toHaveLength(1);
        expect(list.viewer.canManage).toBe(true);

        const secondPage = await listViaApi(handle, tokens.admin, tenantA.tenantId, 'page=2&pageSize=1');
        expect(secondPage.total).toBe(2);
        expect(secondPage.items).toHaveLength(1);
        expect(secondPage.items[0]?.id).not.toBe(list.items[0]?.id);
        expect([list.items[0]?.name, secondPage.items[0]?.name].sort()).toEqual([
          '测试-花名册人员乙（演示）',
          '测试-花名册人员甲（演示）',
        ]);

        const byName = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `name=${encodeURIComponent('人员甲')}`,
        );
        expect(byName.total).toBe(1);
        // 列表返回的是脱敏后的手机号，不回传原值。
        expect(byName.items[0]?.telMasked).toBe('199****1111');

        const filtered = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `name=${encodeURIComponent('人员乙')}`,
        );
        expect(filtered.total).toBe(1);
        expect(filtered.items[0]?.name).toBe('测试-花名册人员乙（演示）');
        expect(filtered.items[0]?.gender).toBe('female');
        expect(filtered.items[0]?.telMasked).toBeNull();
        expect(filtered.items[0]?.position).toBeNull();

        const detail = await handle.app.inject({
          method: 'GET',
          url: `/company/workers/${created.id}`,
          headers: headers(tokens.admin, tenantA.tenantId),
        });
        expect(detail.statusCode).toBe(200);
        expect(detail.json<WorkerBody>().id).toBe(created.id);
        expect(detail.json<WorkerBody>().telMasked).toBe('199****1111');
        expect(detail.json<WorkerBody>().screenTime).toBe('2026-06-30');
      });
    });

    it('验收 5：姓名筛选把 % 与 _ 按字面处理', async () => {
      await withWorkersApp(database, 'like_escape', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(null, null),
          name: '测试-折扣100%人员（演示）',
        });
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(null, null),
          name: '测试-折扣100元人员（演示）',
        });

        const percent = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `name=${encodeURIComponent('100%')}`,
        );
        expect(percent.total).toBe(1);
        expect(percent.items.map((item) => item.name)).toEqual(['测试-折扣100%人员（演示）']);

        const underscore = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `name=${encodeURIComponent('_')}`,
        );
        expect(underscore.total).toBe(0);
      });
    });

    it('验收 2：双向权限——管理员可看可写，普通用户与外部联系人 403，匿名 401', async () => {
      await withWorkersApp(database, 'permission', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const userHeaders = headers(tokens.user, tenantA.tenantId);
        const externalHeaders = headers(tokens.extContractor, tenantA.tenantId);

        const adminList = await handle.app.inject({
          method: 'GET',
          url: '/company/workers',
          headers: adminHeaders,
        });
        expect(adminList.statusCode).toBe(200);
        expect(adminList.json<WorkerListBody>().viewer.canManage).toBe(true);

        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, defaultPayload(null, null));
        const adminPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${created.id}`,
          headers: adminHeaders,
          payload: { position: '测试-钢筋工（演示）' },
        });
        expect(adminPatch.statusCode).toBe(200);
        expect(adminPatch.json<WorkerBody>().position).toBe('测试-钢筋工（演示）');

        // 反向：普通公司角色没有 company.worker.view / company.worker.manage。
        const userList = await handle.app.inject({
          method: 'GET',
          url: '/company/workers',
          headers: userHeaders,
        });
        expect(userList.statusCode).toBe(403);
        expect(userList.json<{ code: string }>().code).toBe('FORBIDDEN');
        const userDetail = await handle.app.inject({
          method: 'GET',
          url: `/company/workers/${created.id}`,
          headers: userHeaders,
        });
        expect(userDetail.statusCode).toBe(403);
        const userCreate = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: userHeaders,
          payload: defaultPayload(null, null),
        });
        expect(userCreate.statusCode).toBe(403);
        const userPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${created.id}`,
          headers: userHeaders,
          payload: { position: '测试-越权改名（演示）' },
        });
        expect(userPatch.statusCode).toBe(403);
        const userDelete = await handle.app.inject({
          method: 'POST',
          url: '/company/workers/delete',
          headers: userHeaders,
          payload: { ids: [created.id] },
        });
        expect(userDelete.statusCode).toBe(403);

        // 外部联系人访问公司级接口一律 403。
        for (const request of [
          { method: 'GET' as const, url: '/company/workers' },
          { method: 'GET' as const, url: `/company/workers/${created.id}` },
          { method: 'POST' as const, url: '/company/workers' },
        ]) {
          const response = await handle.app.inject({
            ...request,
            headers: externalHeaders,
            ...(request.method === 'POST' ? { payload: defaultPayload(null, null) } : {}),
          });
          expect(response.statusCode).toBe(403);
          expect(response.json<{ code: string }>().code).toBe('FORBIDDEN');
        }

        const anonymous = await handle.app.inject({
          method: 'GET',
          url: '/company/workers',
          headers: { 'x-tenant-id': tenantA.tenantId },
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

        // 管理员删除成功后列表变空。
        const deleted = await handle.app.inject({
          method: 'POST',
          url: '/company/workers/delete',
          headers: adminHeaders,
          payload: { ids: [created.id] },
        });
        expect(deleted.statusCode).toBe(200);
        expect(deleted.json<{ deleted: number }>().deleted).toBe(1);
        expect((await listViaApi(handle, tokens.admin, tenantA.tenantId)).total).toBe(0);
      });
    });

    it('验收 4：身份证 6 位、手机 11 位、出场不得早于进场，非法日期 400', async () => {
      await withWorkersApp(database, 'validation', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const cases: readonly Record<string, unknown>[] = [
          { ...defaultPayload(null, null), idCardLast6: '12345' },
          { ...defaultPayload(null, null), idCardLast6: '12345a' },
          { ...defaultPayload(null, null), tel: '1990000111' },
          { ...defaultPayload(null, null), tel: '199000011112' },
          { ...defaultPayload(null, null), entryTime: '2026-02-31' },
        ];
        for (const payload of cases) {
          const response = await handle.app.inject({
            method: 'POST',
            url: '/company/workers',
            headers: adminHeaders,
            payload,
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
          expect(response.json<{ message: string }>().message).toBe(
            '有字段未填写或格式错误！',
          );
        }

        const reversedDates = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: adminHeaders,
          payload: { ...defaultPayload(null, null), entryTime: '2026-06-30', screenTime: '2026-01-01' },
        });
        expect(reversedDates.statusCode).toBe(400);
        expect(reversedDates.json<{ code: string; message: string }>().code).toBe('INVALID_REQUEST');
        expect(reversedDates.json<{ message: string }>().message).toBe('出场时间不得早于进场时间');

        // 校验失败的请求不应写入任何数据。
        expect((await listViaApi(handle, tokens.admin, tenantA.tenantId)).total).toBe(0);

        const sameDay = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(null, null),
          entryTime: '2026-01-01',
          screenTime: '2026-01-01',
        });
        expect(sameDay.entryTime).toBe('2026-01-01');
        expect(sameDay.screenTime).toBe('2026-01-01');

        // 空串按未填写处理，落到库里是 NULL。
        const blanks = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(null, null),
          name: '测试-空值人员（演示）',
          idCardLast6: '',
          tel: '',
          entryTime: '',
          screenTime: '',
        });
        expect(blanks.idCardLast6).toBeNull();
        expect(blanks.telMasked).toBeNull();
        expect(blanks.entryTime).toBeNull();
        expect(blanks.screenTime).toBeNull();

        const clearScreen = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${sameDay.id}`,
          headers: adminHeaders,
          payload: { entryTime: '2026-07-01' },
        });
        // 编辑后出场时间早于新进场时间，同样 400。
        expect(clearScreen.statusCode).toBe(400);
        expect(clearScreen.json<{ message: string }>().message).toBe('出场时间不得早于进场时间');
      });
    });

    it('验收 3：所属单位只允许本公司施工单位，跨公司单位 400、跨公司项目 404', async () => {
      await withWorkersApp(database, 'cross_scope', async ({ handle, fixture, tokens, contractors }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const ownerParty = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: { type: 'owner', name: '测试-花名册建设单位（演示）', creditCode: '91350100MA0000000X' },
        });
        expect(ownerParty.statusCode).toBe(201);

        const notContractor = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: adminHeaders,
          payload: defaultPayload(ownerParty.json<{ id: string }>().id, null),
        });
        expect(notContractor.statusCode).toBe(400);
        expect(notContractor.json<{ code: string }>().code).toBe('WORKER_PARTY_INVALID');

        const crossParty = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: adminHeaders,
          payload: defaultPayload(contractors.tenantBId, null),
        });
        expect(crossParty.statusCode).toBe(400);
        expect(crossParty.json<{ code: string }>().code).toBe('WORKER_PARTY_INVALID');

        const missingParty = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: adminHeaders,
          payload: defaultPayload('00000000-0000-4000-8000-000000000001', null),
        });
        expect(missingParty.statusCode).toBe(400);
        const missingPartyError = missingParty.json<{ code: string; message: string }>();
        expect(missingPartyError.code).toBe('WORKER_PARTY_INVALID');
        expect(missingPartyError.message).toBe('所属单位不存在或不是施工单位');

        const crossProject = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: adminHeaders,
          payload: defaultPayload(contractors.tenantAId, tenantB.projectId),
        });
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.json<{ code: string }>().code).toBe('WORKER_PROJECT_INVALID');

        expect((await listViaApi(handle, tokens.admin, tenantA.tenantId)).total).toBe(0);
      });
    });

    it.each([
      { method: 'POST', outcome: '提交软删', softDelete: true, status: 400, suffix: 'post_party_deleted' },
      { method: 'POST', outcome: '回滚', softDelete: false, status: 201, suffix: 'post_party_rollback' },
      { method: 'PATCH', outcome: '提交软删', softDelete: true, status: 400, suffix: 'patch_party_deleted' },
      { method: 'PATCH', outcome: '回滚', softDelete: false, status: 200, suffix: 'patch_party_rollback' },
    ] as const)(
      'CSP-376（测试）：$method 等待所属单位行锁，$outcome 后返回 $status',
      async ({ method, softDelete, status, suffix }) => {
        await withWorkersApp(database, suffix, async ({ db, handle, fixture, tokens, contractors }) => {
          const { tenantId } = fixture.tenantA;
          const target = await createParty(db, tScope(tenantId), {
            type: 'contractor',
            name: '目标施工单位（测试）',
          });
          const name = '锁等待施工人员（测试）';
          const worker = method === 'PATCH'
            ? await createViaApi(handle, tokens.admin, tenantId, {
                name,
                partyId: contractors.tenantAId,
              })
            : null;

          const locker = await connectPg(
            withSchema(database.config.migrationUrl, `${database.schema}_${suffix}`),
          );
          try {
            await locker.query('BEGIN');
            const locked = await locker.query<{ id: string; pid: number }>(
              `SELECT id, pg_backend_pid() AS pid FROM parties
               WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
              [tenantId, target.id],
            );
            expect(locked.rows.map((row) => row.id)).toEqual([target.id]);

            const request = handle.app.inject({
              method,
              url: worker === null ? '/company/workers' : `/company/workers/${worker.id}`,
              headers: headers(tokens.admin, tenantId),
              payload: worker === null ? { name, partyId: target.id } : { partyId: target.id },
            });
            const pending = Promise.allSettled([request]);
            let released = false;
            try {
              let waitingQuery: string | undefined;
              await expect.poll(async () => {
                const activity = await db.query<{ query: string }>(
                  `SELECT query FROM pg_stat_activity
                   WHERE datname = current_database() AND wait_event_type = 'Lock'
                     AND $1::int = ANY(pg_blocking_pids(pid))`,
                  [locked.rows[0]?.pid],
                );
                waitingQuery = activity.rows[0]?.query;
                return waitingQuery;
              }, { timeout: 5_000, message: '未观察到请求等待所属单位行锁' }).toBeDefined();
              // FOR UPDATE 也会阻塞工人写入时的外键检查，必须确认等待发生在复核语句中。
              expect(waitingQuery).toMatch(/SELECT id, type FROM parties/u);

              if (softDelete) {
                const deleted = await locker.query<{ id: string }>(
                  `UPDATE parties SET deleted_at = NOW(), is_active = FALSE
                   WHERE tenant_id = $1 AND id = $2 RETURNING id`,
                  [tenantId, target.id],
                );
                expect(deleted.rows).toEqual([{ id: target.id }]);
              }
              await locker.query(softDelete ? 'COMMIT' : 'ROLLBACK');
              released = true;
            } finally {
              try {
                if (!released) await locker.query('ROLLBACK');
              } finally {
                await pending;
              }
            }

            const response = await request;
            expect(response.statusCode).toBe(status);
            const stored = await db.query<{ id: string; party_id: string }>(
              'SELECT id, party_id FROM construction_workers WHERE tenant_id = $1',
              [tenantId],
            );
            if (softDelete) {
              const error = response.json<{ code: string; message: string }>();
              expect(error.code).toBe('WORKER_PARTY_INVALID');
              expect(error.message).toBe('所属单位不存在或不是施工单位');
              expect(stored.rows).toEqual(
                worker === null ? [] : [{ id: worker.id, party_id: contractors.tenantAId }],
              );
            } else {
              const saved = response.json<WorkerBody>();
              expect(saved.partyId).toBe(target.id);
              expect(stored.rows).toEqual([{ id: worker?.id ?? saved.id, party_id: target.id }]);
            }
          } finally {
            await locker.end();
          }
        });
      },
    );

    it('转场保存原在场区间，拒绝过期指令和重叠日期，出场日从在场名单移除', async () => {
      await withWorkersApp(database, 'transfer', async ({ handle, fixture, tokens, contractors }) => {
        const { projectAId, projectBId, tenantId } = fixture.tenantA;
        const partyId = contractors.tenantAId;
        const worker = await createViaApi(handle, tokens.admin, tenantId, {
          name: '测试-施工转场', projectId: projectAId, partyId, entryTime: '2024-01-05',
        });
        const update = (payload: Record<string, unknown>, token = tokens.admin) =>
          handle.app.inject({
            method: 'PATCH', url: `/company/workers/${worker.id}`, headers: headers(token, tenantId), payload,
          });
        const move = { projectId: projectBId, expectedProjectId: projectAId, entryTime: '2024-02-01' };
        expect((await update(move, tokens.user)).statusCode).toBe(403);
        const result = await update(move);
        expect(result.statusCode).toBe(200);
        expect(result.json()).toMatchObject({
          projectId: projectBId, onSite: true, entryTime: '2024-02-01',
          previousProjects: [{ projectName: worker.projectName, enteredOn: '2024-01-05', leftOn: '2024-02-01' }],
        });
        expect((await update(move)).statusCode).toBe(409);
        expect((await update({ entryTime: '2024-01-31' })).statusCode).toBe(400);
        const filter = `partyId=${partyId}&projectId=${projectBId}&onSite=`;
        expect((await listViaApi(handle, tokens.admin, tenantId, filter + 'true')).total).toBe(1);
        expect((await update({ screenTime: '2024-02-01' })).statusCode).toBe(200);
        expect((await listViaApi(handle, tokens.admin, tenantId, filter + 'true')).total).toBe(0);
        expect((await listViaApi(handle, tokens.admin, tenantId, filter + 'false')).items[0]?.id).toBe(worker.id);
      });
    });

    it('验收 6：编辑保留未传手机号、可清空字段；跨公司编辑 404 且乙数据未变', async () => {
      await withWorkersApp(database, 'cross_tenant', async ({ handle, fixture, tokens, contractors }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const adminBHeaders = headers(tokens.adminB, tenantB.tenantId);

        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, defaultPayload(contractors.tenantAId, tenantA.projectAId));

        const keepTel = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${created.id}`,
          headers: adminHeaders,
          payload: { position: '测试-电工（演示）', isUnpaidWages: true },
        });
        expect(keepTel.statusCode).toBe(200);
        expect(keepTel.json<WorkerBody>().position).toBe('测试-电工（演示）');
        expect(keepTel.json<WorkerBody>().isUnpaidWages).toBe(true);
        expect(keepTel.json<WorkerBody>().telMasked).toBe('199****1111');

        const clearFields = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${created.id}`,
          headers: adminHeaders,
          payload: { screenTime: null, partyId: null, projectId: null, tel: null },
        });
        expect(clearFields.statusCode).toBe(200);
        const cleared = clearFields.json<WorkerBody>();
        expect(cleared.screenTime).toBeNull();
        expect(cleared.partyId).toBeNull();
        expect(cleared.partyName).toBeNull();
        expect(cleared.projectId).toBeNull();
        expect(cleared.projectName).toBeNull();
        expect(cleared.telMasked).toBeNull();

        const workerB = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          ...defaultPayload(contractors.tenantBId, tenantB.projectId),
          name: '测试-乙公司人员（演示）',
        });
        const crossPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${workerB.id}`,
          headers: adminHeaders,
          payload: { name: '测试-甲公司越权改名（演示）' },
        });
        expect(crossPatch.statusCode).toBe(404);
        expect(crossPatch.json<{ code: string }>().code).toBe('WORKER_NOT_FOUND');

        const crossDetail = await handle.app.inject({
          method: 'GET',
          url: `/company/workers/${workerB.id}`,
          headers: adminHeaders,
        });
        expect(crossDetail.statusCode).toBe(404);

        const stillB = await handle.app.inject({
          method: 'GET',
          url: `/company/workers/${workerB.id}`,
          headers: adminBHeaders,
        });
        expect(stillB.statusCode).toBe(200);
        expect(stillB.json<WorkerBody>().name).toBe('测试-乙公司人员（演示）');

        const ownPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${workerB.id}`,
          headers: adminBHeaders,
          payload: { name: '测试-乙公司人员改名（演示）' },
        });
        expect(ownPatch.statusCode).toBe(200);
        expect(ownPatch.json<WorkerBody>().name).toBe('测试-乙公司人员改名（演示）');
      });
    });

    it('验收 6：列表按公司双向隔离，去掉 tenant_id 条件会影响结果', async () => {
      await withWorkersApp(database, 'list_isolation', async ({ handle, fixture, tokens, contractors }) => {
        const { tenantA, tenantB } = fixture;
        const sharedName = '测试-列表隔离人员（演示）';
        const workerA = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(contractors.tenantAId, tenantA.projectAId),
          name: sharedName,
        });
        const workerB = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          ...defaultPayload(contractors.tenantBId, tenantB.projectId),
          name: sharedName,
        });

        const search = encodeURIComponent('列表隔离');
        const listA = await listViaApi(handle, tokens.admin, tenantA.tenantId, `name=${search}`);
        expect(listA.total).toBe(1);
        expect(listA.items.map((item) => item.id)).toEqual([workerA.id]);
        expect(listA.items.some((item) => item.id === workerB.id)).toBe(false);

        const listB = await listViaApi(handle, tokens.adminB, tenantB.tenantId, `name=${search}`);
        expect(listB.total).toBe(1);
        expect(listB.items.map((item) => item.id)).toEqual([workerB.id]);
        expect(listB.items.some((item) => item.id === workerA.id)).toBe(false);
      });
    });

    it('验收 7：批量删除物理删除；含别家 ID 时整体回滚 404', async () => {
      await withWorkersApp(database, 'delete', async ({ db, handle, fixture, tokens, contractors }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const adminBHeaders = headers(tokens.adminB, tenantB.tenantId);

        const first = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(contractors.tenantAId, tenantA.projectAId),
          name: '测试-待删人员甲（演示）',
        });
        const second = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(null, null),
          name: '测试-待删人员乙（演示）',
        });
        const other = await createViaApi(handle, tokens.adminB, tenantB.tenantId, defaultPayload(contractors.tenantBId, null));

        const crossDelete = await handle.app.inject({
          method: 'POST',
          url: '/company/workers/delete',
          headers: adminHeaders,
          payload: { ids: [first.id, other.id] },
        });
        expect(crossDelete.statusCode).toBe(404);
        expect(crossDelete.json<{ code: string }>().code).toBe('WORKER_NOT_FOUND');
        // 事务回滚：本院的两条都还在，乙的也没删。
        const stillThere = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM construction_workers WHERE tenant_id = $1`,
          [tenantA.tenantId],
        );
        expect(stillThere.rows[0]?.count).toBe('2');
        const otherStillThere = await handle.app.inject({
          method: 'GET',
          url: `/company/workers/${other.id}`,
          headers: adminBHeaders,
        });
        expect(otherStillThere.statusCode).toBe(200);

        const deleted = await handle.app.inject({
          method: 'POST',
          url: '/company/workers/delete',
          headers: adminHeaders,
          payload: { ids: [first.id, second.id] },
        });
        expect(deleted.statusCode).toBe(200);
        expect(deleted.json<{ deleted: number }>().deleted).toBe(2);
        const remaining = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM construction_workers WHERE tenant_id = $1`,
          [tenantA.tenantId],
        );
        expect(remaining.rows[0]?.count).toBe('0');

        const deletedAgain = await handle.app.inject({
          method: 'POST',
          url: '/company/workers/delete',
          headers: adminHeaders,
          payload: { ids: [first.id] },
        });
        expect(deletedAgain.statusCode).toBe(404);
        expect(deletedAgain.json<{ code: string }>().code).toBe('WORKER_NOT_FOUND');
      });
    });

    it('影响面：参建单位被施工人员引用时不能删除，返回 409 且数据不丢', async () => {
      await withWorkersApp(database, 'party_in_use', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const contractor = await createParty(db, tScope(tenantA.tenantId), {
          type: 'contractor',
          name: '测试-被引用施工单位（演示）',
        });
        const worker = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          ...defaultPayload(contractor.id, tenantA.projectAId),
          name: '测试-引用单位人员（演示）',
        });

        const deleted = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${contractor.id}?type=contractor`,
          headers: headers(tokens.admin, tenantA.tenantId),
        });
        expect(deleted.statusCode).toBe(409);
        expect(deleted.json<{ code: string }>().code).toBe('PARTY_IN_USE');

        const partyRow = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, contractor.id],
        );
        expect(partyRow.rows[0]?.count).toBe('1');
        const workerDetail = await handle.app.inject({
          method: 'GET',
          url: `/company/workers/${worker.id}`,
          headers: headers(tokens.admin, tenantA.tenantId),
        });
        expect(workerDetail.statusCode).toBe(200);
        expect(workerDetail.json<WorkerBody>().partyId).toBe(contractor.id);
      });
    });
  });
});
