/**
 * F-58 每日记录审查审核「施工人员管理」接口集成用例（真实数据库）。
 *
 * 覆盖人员资格审查 7 列与身份证号、首次提交同步、后续修改不同步、
 * 人员修改/批量删除、来源记录删除后保留、事务回滚、双向权限与跨项目/跨公司隔离。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  listQualificationPersonnel,
  syncQualificationPersonnelFromReview,
} from '../data/qualification-personnel.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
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

const REVIEW_TAIL = {
  reviewer: '测试-审查人（演示）',
  approver: '测试-审核人（演示）',
  conclusion: '同意进场（测试）',
};

const PEOPLE = [
  {
    post: '木工',
    name: '测试-进场人员甲（演示）',
    phone: '19900002101',
    idCard: '11010119900101001x',
    certificateName: '岗位证书（测试）',
    certificateNo: 'TES-Q-001（测试）',
    validUntil: '2027-12-31',
  },
  {
    post: '电工',
    name: '测试-进场人员乙（演示）',
    phone: '19900002102',
    idCard: '11010119900101002X',
    certificateName: '特种作业证（测试）',
    certificateNo: 'TES-Q-002（测试）',
    validUntil: '2027-06-30',
  },
  {
    post: '安全员',
    name: '测试-进场人员丙（演示）',
    phone: '',
    certificateName: '',
    certificateNo: '',
    validUntil: '',
  },
];

function personnelContent(people: readonly Record<string, unknown>[] = PEOPLE): Record<string, unknown> {
  return {
    unit: '演示劳务分包-丙（测试）',
    personnel: people.map((person) => ({ ...person })),
    ...REVIEW_TAIL,
  };
}

interface PersonnelBody {
  id: string;
  sourceRecordId: string | null;
  position: string | null;
  name: string;
  phone: string | null;
  idCard: string | null;
  certName: string | null;
  certNo: string | null;
  validUntil: string | null;
  handlingStatus: string | null;
  leaveTime: string | null;
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

interface PersonnelListBody {
  items: PersonnelBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface RecordBody {
  id: string;
  status: string;
  content: Record<string, unknown>;
}

interface Fixture extends AccessFixture {
  readonly tokens: {
    readonly adminA: string;
    readonly adminB: string;
    readonly chief: string;
    readonly prof: string;
    readonly inspector: string;
    readonly readonlyInspector: string;
    readonly special: string;
    readonly multi: string;
    readonly extOwner: string;
    readonly extContractor: string;
  };
  readonly projectBId: string;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function personnelPath(projectId: string): string {
  return `/projects/${projectId}/qualification-personnel`;
}

async function withPersonnelApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: {
    readonly db: Db;
    readonly handle: AppHandle;
    readonly fixture: Fixture;
  }) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const seeded = await seedAccessFixture(db);
    const adminAMember = await findActiveTenantMemberForUser(db, seeded.tenantA.ownerUserId, seeded.tenantA.tenantId);
    const adminBMember = await findActiveTenantMemberForUser(db, seeded.tenantB.adminUserId, seeded.tenantB.tenantId);
    const chiefMember = await findActiveTenantMemberForUser(db, seeded.users.chief.id, seeded.tenantA.tenantId);
    if (adminAMember === null || adminBMember === null || chiefMember === null) {
      throw new Error('测试夹具缺少公司成员');
    }
    await addProjectMember(db, pScope(seeded.tenantA.tenantId, seeded.tenantA.projectBId), {
      tenantMemberId: chiefMember.id,
      position: 'chief_supervisor',
    });

    const fixture: Fixture = {
      ...seeded,
      projectBId: seeded.tenantA.projectBId,
      tokens: {
        adminA: await loginToken(handle.app, seeded.tenantA.ownerPhone),
        adminB: await loginToken(handle.app, seeded.users.otherTenantAdmin.phone),
        chief: await loginToken(handle.app, seeded.users.chief.phone),
        prof: await loginToken(handle.app, seeded.users.plainUser.phone),
        inspector: await loginToken(handle.app, seeded.users.inspectorStaff.phone),
        readonlyInspector: await loginToken(handle.app, seeded.users.readonlyInspector.phone),
        special: await loginToken(handle.app, seeded.users.specialUser.phone),
        multi: await loginToken(handle.app, seeded.users.multi.phone),
        extOwner: await loginToken(handle.app, seeded.users.extOwner.phone),
        extContractor: await loginToken(handle.app, seeded.users.extContractor.phone),
      },
    };
    await fn({ db, handle, fixture });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function createRecord(
  handle: AppHandle,
  token: string,
  projectId: string,
  content: Record<string, unknown>,
  action: 'draft' | 'submit',
): Promise<RecordBody> {
  const response = await handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload: { groupCode: 'review', subType: 'personnel_qualification', recordDate: '2026-11-30', content, action },
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function submitRecord(
  handle: AppHandle,
  token: string,
  projectId: string,
  recordId: string,
  content: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await handle.app.inject({
    method: 'PATCH',
    url: `${recordsPath(projectId)}/${recordId}`,
    headers: auth(token),
    payload: { recordDate: '2026-11-30', content, action: 'submit' },
  });
  expect(response.statusCode).toBe(200);
  return response.json<RecordBody>();
}

async function listPersonnel(
  handle: AppHandle,
  token: string,
  projectId: string,
  query = '',
): Promise<PersonnelListBody> {
  const response = await handle.app.inject({
    method: 'GET',
    url: `${personnelPath(projectId)}${query.length > 0 ? `?${query}` : ''}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<PersonnelListBody>();
}

async function patchPersonnel(
  handle: AppHandle,
  token: string,
  projectId: string,
  personnelId: string,
  payload: Record<string, unknown>,
): Promise<PersonnelBody> {
  const response = await handle.app.inject({
    method: 'PATCH',
    url: `${personnelPath(projectId)}/${personnelId}`,
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(200);
  return response.json<PersonnelBody>();
}

async function countPersonnel(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    'SELECT count(*)::int AS total FROM qualification_personnel WHERE project_id = $1',
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

function byName(items: readonly PersonnelBody[], name: string): PersonnelBody {
  const found = items.find((item) => item.name === name);
  if (found === undefined) throw new Error(`未找到人员 ${name}`);
  return found;
}

describe('F-58 审查审核施工人员管理', () => {
  registerDatabaseSuite('F-58 施工人员管理接口', (database: DatabaseSuite) => {
    it('项目办结后能查施工人员，不能修改或批量删除', async () => {
      await withPersonnelApp(database, 'closed', async ({ db, handle, fixture }) => {
        const { tenantId, projectAId: projectId, ownerUserId } = fixture.tenantA;
        const token = fixture.tokens.inspector;
        await createRecord(handle, token, projectId, personnelContent(), 'submit');
        const before = await listPersonnel(handle, token, projectId);
        const person = byName(before.items, '测试-进场人员甲（演示）');
        const owner = await findActiveTenantMemberForUser(db, ownerUserId, tenantId);
        if (!owner) throw new Error('测试项目缺少管理员');
        for (const toStatus of ['closing', 'closed'] as const) {
          await transitionProjectStatus(db, tScope(tenantId), {
            projectId,
            actorMemberId: owner.id,
            actorPermissions: ['company.project.manage', 'project.close'],
            expectedFromStatus: toStatus === 'closing' ? 'in_progress' : 'closing',
            toStatus,
          });
        }
        const patch = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectId)}/${person.id}`,
          headers: auth(token),
          payload: { name: '测试-办结后修改' },
        });
        const deletion = await handle.app.inject({
          method: 'POST',
          url: `${personnelPath(projectId)}/batch-delete`,
          headers: auth(token),
          payload: { ids: [person.id] },
        });
        expect(patch.statusCode).toBe(409);
        expect(deletion.statusCode).toBe(409);
        expect(await listPersonnel(handle, token, projectId)).toEqual(before);
      });
    });

    it('验收1、2：人员资格审查 7 列与身份证号，旧记录可读可改，小写 x 存大写', async () => {
      await withPersonnelApp(database, 'columns', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const oldContent = personnelContent([
          { post: '木工', name: '测试-旧记录人员甲（演示）', phone: '19900002201' },
        ]);
        const draft = await createRecord(handle, fixture.tokens.inspector, projectId, oldContent, 'draft');
        expect(draft.content).toEqual(oldContent);

        const updated = await submitRecord(
          handle,
          fixture.tokens.inspector,
          projectId,
          draft.id,
          personnelContent([{ ...PEOPLE[0], idCard: '11010119900101001x' }]),
        );
        const rows = updated.content['personnel'] as Record<string, unknown>[];
        expect(rows[0]?.['idCard']).toBe('11010119900101001X');

        const invalid = await handle.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(fixture.tokens.inspector),
          payload: {
            groupCode: 'review',
            subType: 'personnel_qualification',
            recordDate: '2026-11-30',
            content: personnelContent([{ ...PEOPLE[0], idCard: '12345' }]),
            action: 'draft',
          },
        });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        expect(await countPersonnel(db, projectId)).toBe(1);
      });
    });

    it('旧报审表去掉证件列后，调换人员顺序再提交不会清空或串用原证件', async () => {
      await withPersonnelApp(database, 'legacy', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const token = fixture.tokens.inspector;
        const draft = await createRecord(handle, token, projectId, personnelContent(), 'draft');
        const people = PEOPLE.map(({ post, name, phone, certificateNo }) => ({
          post, name, phone, certificateNo,
        })).reverse();
        people[0]!.post = '测试-调整岗位';
        const saved = await submitRecord(handle, token, projectId, draft.id, personnelContent(people));
        const rows = saved.content['personnel'] as Record<string, unknown>[];
        expect(rows[0]).not.toHaveProperty('idCard');
        expect(rows[0]?.post).toBe('测试-调整岗位');
        expect(rows[1]?.idCard).toBe(PEOPLE[1]!.idCard);
        expect(rows[2]?.idCard).toBe(PEOPLE[0]!.idCard!.toUpperCase());
        const listed = await listPersonnel(handle, token, projectId);
        expect(byName(listed.items, PEOPLE[0]!.name).idCard).toBe(PEOPLE[0]!.idCard!.toUpperCase());
        expect(byName(listed.items, PEOPLE[2]!.name).idCard).toBeNull();
      });
    });

    it('验收3、4：暂存不同步；首次提交写入 3 人且字段对应；再改记录不新增、不覆盖', async () => {
      await withPersonnelApp(database, 'sync', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const draft = await createRecord(handle, fixture.tokens.inspector, projectId, personnelContent(), 'draft');
        expect(await countPersonnel(db, projectId)).toBe(0);

        await submitRecord(handle, fixture.tokens.inspector, projectId, draft.id, personnelContent());
        const listed = await listPersonnel(handle, fixture.tokens.inspector, projectId);
        expect(listed.total).toBe(3);
        const first = byName(listed.items, '测试-进场人员甲（演示）');
        expect(first.sourceRecordId).toBe(draft.id);
        expect(first.position).toBe('木工');
        expect(first.phone).toBe('19900002101');
        expect(first.idCard).toBe('11010119900101001X');
        expect(first.certName).toBe('岗位证书（测试）');
        expect(first.certNo).toBe('TES-Q-001（测试）');
        expect(first.validUntil).toBe('2027-12-31');
        expect(first.handlingStatus).toBeNull();
        expect(first.leaveTime).toBeNull();
        const third = byName(listed.items, '测试-进场人员丙（演示）');
        expect(third.phone).toBeNull();
        expect(third.idCard).toBeNull();

        // 再修改来源记录：不新增，也不覆盖管理页里的人员数据。
        const edited = personnelContent(PEOPLE.map((person) => ({ ...person, name: `${person.name}-改` })));
        await submitRecord(handle, fixture.tokens.chief, projectId, draft.id, edited);
        const afterEdit = await listPersonnel(handle, fixture.tokens.inspector, projectId);
        expect(afterEdit.total).toBe(3);
        expect(byName(afterEdit.items, '测试-进场人员甲（演示）').name).toBe('测试-进场人员甲（演示）');
        expect(await countPersonnel(db, projectId)).toBe(3);
      });
    });

    it('验收5：修改处理情况与离场时间后回显；非法日期/身份证号/多余字段 400', async () => {
      await withPersonnelApp(database, 'update', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        await createRecord(handle, fixture.tokens.inspector, projectId, personnelContent(), 'submit');
        const listed = await listPersonnel(handle, fixture.tokens.inspector, projectId);
        const target = byName(listed.items, '测试-进场人员甲（演示）');
        expect(target.canEdit).toBe(true);

        const updated = await patchPersonnel(handle, fixture.tokens.inspector, projectId, target.id, {
          position: '木工班长（测试）',
          name: '测试-进场人员甲-改名（演示）',
          phone: '19900002999',
          idCard: '11010119900101003x',
          certName: '岗位证书-新（测试）',
          certNo: 'TES-Q-009（测试）',
          validUntil: '2028-01-31',
          handlingStatus: '已退场（测试）',
          leaveTime: '2026-12-05',
        });
        expect(updated.idCard).toBe('11010119900101003X');
        expect(updated.handlingStatus).toBe('已退场（测试）');
        expect(updated.leaveTime).toBe('2026-12-05');

        const invalidDate = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectId)}/${target.id}`,
          headers: auth(fixture.tokens.inspector),
          payload: { leaveTime: '2026-02-30' },
        });
        expect(invalidDate.statusCode).toBe(400);
        const invalidIdCard = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectId)}/${target.id}`,
          headers: auth(fixture.tokens.inspector),
          payload: { idCard: '11010119900101' },
        });
        expect(invalidIdCard.statusCode).toBe(400);
        const extra = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectId)}/${target.id}`,
          headers: auth(fixture.tokens.inspector),
          payload: { name: '测试-多余字段（演示）', extra: '不允许' },
        });
        expect(extra.statusCode).toBe(400);
        expect(extra.json()).toMatchObject({ code: 'INVALID_REQUEST' });
      });
    });

    it('验收6：批量删除只删本项目有权人员，传别的项目/公司 ID 计数为 0 且不删', async () => {
      await withPersonnelApp(database, 'delete', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.projectBId;
        await createRecord(handle, fixture.tokens.inspector, projectA, personnelContent(), 'submit');
        await createRecord(handle, fixture.tokens.special, projectB, personnelContent(), 'submit');
        const listA = await listPersonnel(handle, fixture.tokens.inspector, projectA);
        const listB = await listPersonnel(handle, fixture.tokens.special, projectB);
        expect(listA.total).toBe(3);
        expect(listB.total).toBe(3);

        const mixed = await handle.app.inject({
          method: 'POST',
          url: `${personnelPath(projectA)}/batch-delete`,
          headers: auth(fixture.tokens.inspector),
          payload: { ids: [listA.items[0]?.id, listB.items[0]?.id] },
        });
        expect(mixed.statusCode).toBe(200);
        expect(mixed.json()).toMatchObject({ deleted: 1 });
        expect(await countPersonnel(db, projectB)).toBe(3);

        const onlyOther = await handle.app.inject({
          method: 'POST',
          url: `${personnelPath(projectA)}/batch-delete`,
          headers: auth(fixture.tokens.inspector),
          payload: { ids: [listB.items[1]?.id] },
        });
        expect(onlyOther.statusCode).toBe(200);
        expect(onlyOther.json()).toMatchObject({ deleted: 0 });
        expect(await countPersonnel(db, projectB)).toBe(3);
      });
    });

    it('验收7：来源记录删除后人员保留，source_record_id 置空', async () => {
      await withPersonnelApp(database, 'source_deleted', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const record = await createRecord(handle, fixture.tokens.inspector, projectId, personnelContent(), 'submit');
        const before = await listPersonnel(handle, fixture.tokens.inspector, projectId);
        expect(before.items[0]?.sourceRecordId).toBe(record.id);

        await db.query('DELETE FROM daily_records WHERE id = $1', [record.id]);
        const after = await listPersonnel(handle, fixture.tokens.inspector, projectId);
        expect(after.total).toBe(3);
        expect(after.items.every((item) => item.sourceRecordId === null)).toBe(true);
        // 来源记录已删，监理员只有 update_own 时不能再改这些人员。
        expect(after.items.every((item) => item.canEdit === false)).toBe(true);
      });
    });

    it('验收8：人员写入注入失败时记录状态回滚，不落半截数据', async () => {
      await withPersonnelApp(database, 'rollback', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const draft = await createRecord(handle, fixture.tokens.inspector, projectId, personnelContent(), 'draft');
        await db.query(`
          CREATE OR REPLACE FUNCTION f58_fail_personnel() RETURNS trigger AS $$
          BEGIN
            RAISE EXCEPTION '测试-注入人员写入失败';
          END;
          $$ LANGUAGE plpgsql`);
        await db.query(`
          CREATE TRIGGER f58_fail_personnel_trigger
          BEFORE INSERT ON qualification_personnel
          FOR EACH ROW EXECUTE FUNCTION f58_fail_personnel()`);

        const failed = await handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${draft.id}`,
          headers: auth(fixture.tokens.inspector),
          payload: { recordDate: '2026-11-30', content: personnelContent(), action: 'submit' },
        });
        expect(failed.statusCode).toBe(500);
        expect(failed.json()).toMatchObject({ code: 'INTERNAL_ERROR' });

        const recordRow = await db.query<{ status: string }>(
          'SELECT status FROM daily_records WHERE id = $1',
          [draft.id],
        );
        expect(recordRow.rows[0]?.status).toBe('draft');
        expect(await countPersonnel(db, projectId)).toBe(0);

        const failedCreate = await handle.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(fixture.tokens.inspector),
          payload: {
            groupCode: 'review',
            subType: 'personnel_qualification',
            recordDate: '2026-11-30',
            content: personnelContent(),
            action: 'submit',
          },
        });
        expect(failedCreate.statusCode).toBe(500);
        const count = await db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM daily_records
           WHERE project_id = $1 AND group_code = 'review' AND sub_type = 'personnel_qualification'`,
          [projectId],
        );
        expect(count.rows[0]?.total).toBe(1);
      });
    });

    it('验收9：双向权限、来源归属、外部角色 403 与跨项目/跨公司隔离', async () => {
      await withPersonnelApp(database, 'permissions', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.projectBId;

        // 监理员本人来源：可改。
        await createRecord(handle, fixture.tokens.inspector, projectA, personnelContent(), 'submit');
        const ownRows = await listPersonnel(handle, fixture.tokens.inspector, projectA);
        const own = byName(ownRows.items, '测试-进场人员甲（演示）');
        await patchPersonnel(handle, fixture.tokens.inspector, projectA, own.id, {
          handlingStatus: '监理员本人可改（测试）',
        });

        // 专监来源：监理员只有 update_own，改他人来源 403；总监 update_any 可改。
        await createRecord(handle, fixture.tokens.prof, projectA, personnelContent(), 'submit');
        const profRows = await listPersonnel(handle, fixture.tokens.prof, projectA);
        const others = byName(
          profRows.items.filter((item) => item.sourceRecordId !== own.sourceRecordId),
          '测试-进场人员乙（演示）',
        );
        const inspectorForbidden = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectA)}/${others.id}`,
          headers: auth(fixture.tokens.inspector),
          payload: { handlingStatus: '越权（测试）' },
        });
        expect(inspectorForbidden.statusCode).toBe(403);
        expect(inspectorForbidden.json()).toMatchObject({ code: 'FORBIDDEN' });
        const chiefPatched = await patchPersonnel(handle, fixture.tokens.chief, projectA, others.id, {
          handlingStatus: '总监可改（测试）',
        });
        expect(chiefPatched.handlingStatus).toBe('总监可改（测试）');

        // 只读成员能看不能改；外部角色一律 403。
        await listPersonnel(handle, fixture.tokens.readonlyInspector, projectA);
        const readonlyPatch = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectA)}/${own.id}`,
          headers: auth(fixture.tokens.readonlyInspector),
          payload: { handlingStatus: '只读越权（测试）' },
        });
        expect(readonlyPatch.statusCode).toBe(403);
        for (const token of [fixture.tokens.extOwner, fixture.tokens.extContractor]) {
          const list = await handle.app.inject({
            method: 'GET',
            url: personnelPath(projectA),
            headers: auth(token),
          });
          expect(list.statusCode).toBe(403);
          expect(list.json()).toMatchObject({ code: 'FORBIDDEN' });
          const patch = await handle.app.inject({
            method: 'PATCH',
            url: `${personnelPath(projectA)}/${own.id}`,
            headers: auth(token),
            payload: { handlingStatus: '外部越权（测试）' },
          });
          expect(patch.statusCode).toBe(403);
          const remove = await handle.app.inject({
            method: 'POST',
            url: `${personnelPath(projectA)}/batch-delete`,
            headers: auth(token),
            payload: { ids: [own.id] },
          });
          expect(remove.statusCode).toBe(403);
        }
        const notMember = await handle.app.inject({
          method: 'GET',
          url: personnelPath(projectA),
          headers: auth(fixture.tokens.multi),
        });
        expect(notMember.statusCode).toBe(403);
        const anonymous = await handle.app.inject({ method: 'GET', url: personnelPath(projectA) });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        // 跨项目：B 项目人员不能从 A 项目接口改/删，列表互不可见。
        await createRecord(handle, fixture.tokens.special, projectB, personnelContent(), 'submit');
        const listB = await listPersonnel(handle, fixture.tokens.special, projectB);
        expect(listB.total).toBe(3);
        const listA = await listPersonnel(handle, fixture.tokens.inspector, projectA);
        expect(listA.items.some((item) => item.id === listB.items[0]?.id)).toBe(false);
        const crossProjectPatch = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectA)}/${listB.items[0]?.id}`,
          headers: auth(fixture.tokens.chief),
          payload: { handlingStatus: '跨项目（测试）' },
        });
        expect(crossProjectPatch.statusCode).toBe(404);
        expect(crossProjectPatch.json()).toMatchObject({ code: 'PERSONNEL_NOT_FOUND' });
        const crossProjectDelete = await handle.app.inject({
          method: 'POST',
          url: `${personnelPath(projectA)}/batch-delete`,
          headers: auth(fixture.tokens.chief),
          payload: { ids: [listB.items[0]?.id] },
        });
        expect(crossProjectDelete.statusCode).toBe(200);
        expect(crossProjectDelete.json()).toMatchObject({ deleted: 0 });

        // 跨公司：乙公司人员对甲公司接口不可见；伪造范围也查不到。
        const tenantBPersonnelId = '66666666-6666-4666-8666-666666666666';
        await db.query(
          `INSERT INTO qualification_personnel
             (id, tenant_id, project_id, name, position)
           VALUES ($1, $2, $3, '测试-乙公司人员（演示）', '木工')`,
          [tenantBPersonnelId, fixture.tenantB.tenantId, fixture.tenantB.projectId],
        );
        const tenantBList = await listPersonnel(handle, fixture.tokens.adminB, fixture.tenantB.projectId);
        expect(tenantBList.items.some((item) => item.id === tenantBPersonnelId)).toBe(true);
        const companyAList = await listPersonnel(handle, fixture.tokens.inspector, projectA);
        expect(companyAList.items.some((item) => item.id === tenantBPersonnelId)).toBe(false);
        const crossCompanyPatch = await handle.app.inject({
          method: 'PATCH',
          url: `${personnelPath(projectA)}/${tenantBPersonnelId}`,
          headers: auth(fixture.tokens.chief),
          payload: { handlingStatus: '跨公司（测试）' },
        });
        expect(crossCompanyPatch.statusCode).toBe(404);
        const crossCompanyDelete = await handle.app.inject({
          method: 'POST',
          url: `${personnelPath(projectA)}/batch-delete`,
          headers: auth(fixture.tokens.chief),
          payload: { ids: [tenantBPersonnelId] },
        });
        expect(crossCompanyDelete.statusCode).toBe(200);
        expect(crossCompanyDelete.json()).toMatchObject({ deleted: 0 });
        const tenantBRow = await db.query<{ handling_status: string | null }>(
          'SELECT handling_status FROM qualification_personnel WHERE id = $1',
          [tenantBPersonnelId],
        );
        expect(tenantBRow.rows[0]?.handling_status).toBeNull();

        // 伪造范围（乙公司租户 + 甲公司项目）在数据层也查不到甲公司人员。
        const forged = await listQualificationPersonnel(
          db,
          pScope(fixture.tenantB.tenantId, projectA),
          { page: 1, pageSize: 10 },
          fixture.users.inspectorStaff.id,
        );
        expect(forged.total).toBe(0);

        // 乙公司管理员访问甲公司项目的人员列表一律 403。
        const adminBView = await handle.app.inject({
          method: 'GET',
          url: personnelPath(projectB),
          headers: auth(fixture.tokens.adminB),
        });
        expect(adminBView.statusCode).toBe(403);
      });
    });

    it('同步函数只在人员资格审查内容上工作，其他分组内容不写入', async () => {
      await withPersonnelApp(database, 'sync_guard', async ({ db, fixture }) => {
        const scope = pScope(fixture.tenantA.tenantId, fixture.tenantA.projectAId);
        await syncQualificationPersonnelFromReview(db, scope, '77777777-7777-4777-8777-777777777777', {
          unit: '演示单位（测试）',
        });
        expect(await countPersonnel(db, fixture.tenantA.projectAId)).toBe(0);
      });
    });
  });
});