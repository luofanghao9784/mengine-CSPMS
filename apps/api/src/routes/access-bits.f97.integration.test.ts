/**
 * F-97-4：外部单位账号访问位裁剪项目权限的集成用例。
 *
 * 使用与 F-18b 相同的种子与临时 schema；每个用例结束清理 schema。
 */

import { randomUUID } from 'node:crypto';

import {
  EXTERNAL_AUTHORITY_OWNER_PERMISSION_CODES,
  EXTERNAL_CONTRACTOR_PERMISSION_CODES,
  PROJECT_PERMISSION_CODES,
} from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb } from '../data/db.ts';
import { linkPartyToProject } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import {
  findActiveProjectMemberForUser,
  listActiveProjectMembershipsForUser,
} from '../data/project-access.ts';
import {
  findActiveTenantMemberForUser,
  listActiveTenantMembershipsForUser,
} from '../data/tenant-access.ts';
import type { Db } from '../data/db.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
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
import { pScope } from '../data/test-scope.ts';
import { loginToken, seedAccessFixture } from './access-test-seed.ts';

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

interface MeBody {
  tenants: { tenantId: string; kind: string; role: string | null; permissions: string[] }[];
  projects: { projectId: string; via: string; role: string | null }[];
  landing: { path: string };
}

interface AccessBody {
  via: string;
  role: string | null;
  permissions: string[];
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function memberRow(
  db: Db,
  tenantId: string,
  userId: string,
): Promise<{ id: string; partyId: string }> {
  const result = await db.query<{ id: string; party_id: string | null }>(
    `SELECT id, party_id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const row = result.rows[0];
  if (row === undefined || row.party_id === null) {
    throw new Error('测试种子缺少外部成员或单位');
  }
  return { id: row.id, partyId: row.party_id };
}

async function setPartyAccess(
  db: Db,
  tenantId: string,
  userId: string,
  bits: number | null,
): Promise<void> {
  await db.query(
    `UPDATE tenant_members SET party_access = $3 WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId, bits],
  );
}

async function setPartyActive(db: Db, partyId: string, active: boolean): Promise<void> {
  await db.query(`UPDATE parties SET is_active = $2, deleted_at = NULL WHERE id = $1`, [
    partyId,
    active,
  ]);
}

async function setPartyDeleted(db: Db, partyId: string): Promise<void> {
  await db.query(`UPDATE parties SET is_active = FALSE, deleted_at = NOW() WHERE id = $1`, [
    partyId,
  ]);
}

async function setMemberActive(db: Db, memberId: string, active: boolean): Promise<void> {
  await db.query(
    `UPDATE tenant_members SET is_active = $2, deleted_at = NULL WHERE id = $1`,
    [memberId, active],
  );
}

async function setMemberDeleted(db: Db, memberId: string): Promise<void> {
  await db.query(
    `UPDATE tenant_members SET is_active = FALSE, deleted_at = NOW() WHERE id = $1`,
    [memberId],
  );
}

function authHeaders(token: string, tenantId?: string): Record<string, string> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (tenantId !== undefined) {
    headers['x-tenant-id'] = tenantId;
  }
  return headers;
}

const ORDERED_OWNER_CAP = PROJECT_PERMISSION_CODES.filter((code) =>
  (EXTERNAL_AUTHORITY_OWNER_PERMISSION_CODES as readonly string[]).includes(code),
);
const ORDERED_CONTRACTOR_CAP = PROJECT_PERMISSION_CODES.filter((code) =>
  (EXTERNAL_CONTRACTOR_PERMISSION_CODES as readonly string[]).includes(code),
);

function expectedReadStatus(bit: number, bits: number): number {
  return (bits & bit) !== 0 ? 200 : 403;
}

describe('F-97-4 外部访问位裁剪项目权限', () => {
  registerDatabaseSuite('访问位与有效条件', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '主管/建设账号 8 种组合：勾选读取成功、未勾选 403、写操作一律 403、零权限项目不出现',
      async () => {
        const schema = `${config.schema}_f97_bits`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const projectId = fixture.tenantA.projectAId;
          const roles = [
            { name: '主管部门', phone: fixture.users.extAuthority.phone, userId: fixture.users.extAuthority.id },
            { name: '建设单位', phone: fixture.users.extOwner.phone, userId: fixture.users.extOwner.id },
          ];

          for (const role of roles) {
            const token = await loginToken(handle.app, role.phone);
            for (let bits = 0; bits <= 7; bits += 1) {
              await setPartyAccess(db, fixture.tenantA.tenantId, role.userId, bits);
              const headers = authHeaders(token);

              const home = await handle.app.inject({
                method: 'GET',
                url: `/projects/${projectId}/home`,
                headers,
              });
              expect(home.statusCode, `${role.name} bits=${bits} home`).toBe(
                expectedReadStatus(1, bits),
              );

              const archive = await handle.app.inject({
                method: 'GET',
                url: `/projects/${projectId}/archive/folders`,
                headers,
              });
              expect(archive.statusCode, `${role.name} bits=${bits} archive`).toBe(
                expectedReadStatus(2, bits),
              );

              const events = await handle.app.inject({
                method: 'GET',
                url: `/projects/${projectId}/events`,
                headers,
              });
              expect(events.statusCode, `${role.name} bits=${bits} events`).toBe(
                expectedReadStatus(4, bits),
              );

              const access = await handle.app.inject({
                method: 'GET',
                url: `/projects/${projectId}/access`,
                headers,
              });
              expect(access.statusCode, `${role.name} bits=${bits} access`).toBe(
                bits === 0 ? 403 : 200,
              );

              const upload = await handle.app.inject({
                method: 'POST',
                url: `/projects/${projectId}/archive/files`,
                headers,
              });
              expect(upload.statusCode, `${role.name} bits=${bits} upload`).toBe(403);

              const processEvent = await handle.app.inject({
                method: 'POST',
                url: `/projects/${projectId}/events/${randomUUID()}/handle`,
                headers,
              });
              expect(processEvent.statusCode, `${role.name} bits=${bits} handle`).toBe(403);

              const removeFile = await handle.app.inject({
                method: 'DELETE',
                url: `/projects/${projectId}/archive/files/${randomUUID()}`,
                headers,
              });
              expect(removeFile.statusCode, `${role.name} bits=${bits} delete`).toBe(403);

              if (bits === 0) {
                const me = await handle.app.inject({
                  method: 'GET',
                  url: '/auth/me',
                  headers,
                });
                const body = me.json<MeBody>();
                expect(body.projects, `${role.name} 零权限项目`).toHaveLength(0);
                expect(body.landing.path).toBe('/projects');
              }
            }
            await setPartyAccess(db, fixture.tenantA.tenantId, role.userId, 7);
          }
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'NULL 历史账号行为不变；施工单位只有首页',
      async () => {
        const schema = `${config.schema}_f97_null`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const projectId = fixture.tenantA.projectAId;
          const cases = [
            {
              name: '建设单位',
              phone: fixture.users.extOwner.phone,
              role: 'ext_owner',
              permissions: ORDERED_OWNER_CAP,
            },
            {
              name: '主管部门',
              phone: fixture.users.extAuthority.phone,
              role: 'ext_authority',
              permissions: ORDERED_OWNER_CAP,
            },
            {
              name: '施工单位',
              phone: fixture.users.extContractor.phone,
              role: 'ext_contractor',
              permissions: ORDERED_CONTRACTOR_CAP,
            },
          ];

          for (const item of cases) {
            const token = await loginToken(handle.app, item.phone);
            const me = await handle.app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: authHeaders(token),
            });
            const body = me.json<MeBody>();
            expect(me.statusCode).toBe(200);
            expect(body.tenants).toHaveLength(1);
            expect(body.tenants[0]?.kind).toBe('external');
            expect(body.projects.map((project) => project.projectId)).toEqual([projectId]);
            expect(body.projects[0]?.role).toBe(item.role);
            expect(body.landing.path).toBe(`/projects/${projectId}/home`);

            const access = await handle.app.inject({
              method: 'GET',
              url: `/projects/${projectId}/access`,
              headers: authHeaders(token),
            });
            expect(access.statusCode).toBe(200);
            const accessBody = access.json<AccessBody>();
            expect(accessBody.via).toBe('member');
            expect(accessBody.permissions).toEqual(item.permissions);
          }
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '单位停用/软删、关系停用/软删：不产生外部授权，员工不受影响',
      async () => {
        const schema = `${config.schema}_f97_invalid`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const tenantId = fixture.tenantA.tenantId;
          const projectId = fixture.tenantA.projectAId;
          const ext = await memberRow(db, tenantId, fixture.users.extOwner.id);
          await setPartyAccess(db, tenantId, fixture.users.extOwner.id, 7);
          const token = await loginToken(handle.app, fixture.users.extOwner.phone);
          const staffToken = await loginToken(handle.app, fixture.users.plainUser.phone);

          const conditions = [
            {
              name: '单位停用',
              apply: () => setPartyActive(db, ext.partyId, false),
              restore: () => setPartyActive(db, ext.partyId, true),
            },
            {
              name: '单位软删',
              apply: () => setPartyDeleted(db, ext.partyId),
              restore: () => setPartyActive(db, ext.partyId, true),
            },
            {
              name: '关系停用',
              apply: () => setMemberActive(db, ext.id, false),
              restore: () => setMemberActive(db, ext.id, true),
            },
            {
              name: '关系软删',
              apply: () => setMemberDeleted(db, ext.id),
              restore: () => setMemberActive(db, ext.id, true),
            },
          ];

          for (const condition of conditions) {
            await condition.apply();

            const me = await handle.app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: authHeaders(token),
            });
            const body = me.json<MeBody>();
            expect(me.statusCode, condition.name).toBe(200);
            expect(body.tenants, condition.name).toHaveLength(0);
            expect(body.projects, condition.name).toHaveLength(0);

            const access = await handle.app.inject({
              method: 'GET',
              url: `/projects/${projectId}/access`,
              headers: authHeaders(token),
            });
            expect(access.statusCode, condition.name).toBe(403);

            const home = await handle.app.inject({
              method: 'GET',
              url: `/projects/${projectId}/home`,
              headers: authHeaders(token),
            });
            expect(home.statusCode, condition.name).toBe(403);

            const staffMe = await handle.app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: authHeaders(staffToken),
            });
            const staffBody = staffMe.json<MeBody>();
            expect(staffBody.tenants.map((tenant) => tenant.tenantId), condition.name).toContain(
              tenantId,
            );
            expect(
              staffBody.projects.map((project) => project.projectId),
              condition.name,
            ).toContain(projectId);

            await condition.restore();
          }
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '仅有 project_parties、无个人 project_members 的联系人不可进入，补充查询不回加',
      async () => {
        const schema = `${config.schema}_f97_party_only`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const tenantId = fixture.tenantA.tenantId;
          const projectId = fixture.tenantA.projectAId;
          await setPartyAccess(db, tenantId, fixture.users.extOwner.id, 7);
          const member = await memberRow(db, tenantId, fixture.users.extOwner.id);
          const link = await db.query<{ party_id: string }>(
            `SELECT party_id FROM project_parties WHERE tenant_id = $1 AND project_id = $2`,
            [tenantId, projectId],
          );
          expect(link.rows.some((row) => row.party_id === member.partyId)).toBe(true);
          await db.query(
            `DELETE FROM project_members WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3`,
            [tenantId, projectId, member.id],
          );

          const token = await loginToken(handle.app, fixture.users.extOwner.phone);
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(token),
          });
          const body = me.json<MeBody>();
          expect(body.tenants).toHaveLength(1);
          expect(body.projects).toHaveLength(0);
          expect(body.landing.path).toBe('/projects');

          const access = await handle.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/access`,
            headers: authHeaders(token),
          });
          expect(access.statusCode).toBe(403);

          const home = await handle.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/home`,
            headers: authHeaders(token),
          });
          expect(home.statusCode).toBe(403);
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '落点：只开归档/只开事件进对应页；员工、公司管理员、平台管理员回归',
      async () => {
        const schema = `${config.schema}_f97_landing`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const tenantId = fixture.tenantA.tenantId;
          const projectId = fixture.tenantA.projectAId;
          const ext = await memberRow(db, tenantId, fixture.users.extOwner.id);
          const extToken = await loginToken(handle.app, fixture.users.extOwner.phone);

          const landingFor = async (bits: number): Promise<string> => {
            await setPartyAccess(db, tenantId, fixture.users.extOwner.id, bits);
            const me = await handle.app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: authHeaders(extToken),
            });
            return me.json<MeBody>().landing.path;
          };

          expect(await landingFor(1)).toBe(`/projects/${projectId}/home`);
          expect(await landingFor(2)).toBe(`/projects/${projectId}/archive`);
          expect(await landingFor(4)).toBe(`/projects/${projectId}/events`);
          expect(await landingFor(7)).toBe(`/projects/${projectId}/home`);
          expect(await landingFor(0)).toBe('/projects');

          await setPartyAccess(db, tenantId, fixture.users.extOwner.id, 7);
          // 外部成员加入项目前，其所属单位必须先与该项目建立 project_parties 关联，
          // 否则 project_members 的 (project, party) 外键会拒绝插入。
          await linkPartyToProject(db, pScope(tenantId, fixture.tenantA.projectBId), ext.partyId);
          await addProjectMember(db, pScope(tenantId, fixture.tenantA.projectBId), {
            tenantMemberId: ext.id,
            position: 'external',
          });
          const multiMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(extToken),
          });
          const multiBody = multiMe.json<MeBody>();
          expect(multiBody.projects).toHaveLength(2);
          expect(multiBody.landing.path).toBe('/projects');

          const readonlyToken = await loginToken(handle.app, fixture.users.readonlyInspector.phone);
          const readonlyMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(readonlyToken),
          });
          expect(readonlyMe.json<MeBody>().landing.path).toBe('/company/overview');

          const adminToken = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          const adminMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(adminToken),
          });
          expect(adminMe.json<MeBody>().landing.path).toBe('/company/overview');

          const platformToken = await loginToken(handle.app, fixture.users.platformAdmin.phone);
          const platformMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(platformToken),
          });
          expect(platformMe.json<MeBody>().landing.path).toBe('/platform/home/users');
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '外部账号访问 /company/* 业务接口 403；公司管理员仍可访问',
      async () => {
        const schema = `${config.schema}_f97_company`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const tenantId = fixture.tenantA.tenantId;
          const externals = [
            fixture.users.extOwner.phone,
            fixture.users.extAuthority.phone,
            fixture.users.extContractor.phone,
          ];

          for (const phone of externals) {
            const token = await loginToken(handle.app, phone);
            const members = await handle.app.inject({
              method: 'GET',
              url: '/company/members',
              headers: authHeaders(token, tenantId),
            });
            expect(members.statusCode).toBe(403);
            const projects = await handle.app.inject({
              method: 'GET',
              url: '/company/projects',
              headers: authHeaders(token, tenantId),
            });
            expect(projects.statusCode).toBe(403);
          }

          const adminToken = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          const adminMembers = await handle.app.inject({
            method: 'GET',
            url: '/company/members',
            headers: authHeaders(adminToken, tenantId),
          });
          expect(adminMembers.statusCode).toBe(200);
          const adminProjects = await handle.app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: authHeaders(adminToken, tenantId),
          });
          expect(adminProjects.statusCode).toBe(200);
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '数据层 find 与 list 对单位/关系失效使用同一有效条件',
      async () => {
        const schema = `${config.schema}_f97_consistency`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        try {
          const fixture = await seedAccessFixture(db);
          const tenantId = fixture.tenantA.tenantId;
          const projectId = fixture.tenantA.projectAId;
          const ext = await memberRow(db, tenantId, fixture.users.extOwner.id);
          await setPartyAccess(db, tenantId, fixture.users.extOwner.id, 7);

          const assertExternalAbsent = async (label: string): Promise<void> => {
            expect(
              await findActiveTenantMemberForUser(db, fixture.users.extOwner.id, tenantId),
              label,
            ).toBeNull();
            expect(
              (await listActiveTenantMembershipsForUser(db, fixture.users.extOwner.id)).some(
                (membership) => membership.tenantId === tenantId,
              ),
              label,
            ).toBe(false);
            expect(
              await findActiveProjectMemberForUser(db, fixture.users.extOwner.id, projectId),
              label,
            ).toBeNull();
            expect(
              (await listActiveProjectMembershipsForUser(db, fixture.users.extOwner.id)).some(
                (entry) => entry.project.id === projectId,
              ),
              label,
            ).toBe(false);
          };

          const assertStaffPresent = async (label: string): Promise<void> => {
            const staffMember = await findActiveTenantMemberForUser(
              db,
              fixture.users.plainUser.id,
              tenantId,
            );
            expect(staffMember, label).not.toBeNull();
            expect(
              (await listActiveTenantMembershipsForUser(db, fixture.users.plainUser.id)).some(
                (membership) => membership.tenantId === tenantId,
              ),
              label,
            ).toBe(true);
            expect(
              await findActiveProjectMemberForUser(db, fixture.users.plainUser.id, projectId),
              label,
            ).not.toBeNull();
            expect(
              (await listActiveProjectMembershipsForUser(db, fixture.users.plainUser.id)).some(
                (entry) => entry.project.id === projectId,
              ),
              label,
            ).toBe(true);
          };

          expect(
            await findActiveTenantMemberForUser(db, fixture.users.extOwner.id, tenantId),
          ).not.toBeNull();
          expect(
            (await listActiveTenantMembershipsForUser(db, fixture.users.extOwner.id)).some(
              (membership) => membership.tenantId === tenantId,
            ),
          ).toBe(true);
          expect(
            await findActiveProjectMemberForUser(db, fixture.users.extOwner.id, projectId),
          ).not.toBeNull();

          await setPartyActive(db, ext.partyId, false);
          await assertExternalAbsent('单位停用');
          await assertStaffPresent('单位停用');
          await setPartyActive(db, ext.partyId, true);

          await setPartyDeleted(db, ext.partyId);
          await assertExternalAbsent('单位软删');
          await assertStaffPresent('单位软删');
          await setPartyActive(db, ext.partyId, true);

          await setMemberActive(db, ext.id, false);
          await assertExternalAbsent('关系停用');
          await assertStaffPresent('关系停用');
          await setMemberActive(db, ext.id, true);

          await setMemberDeleted(db, ext.id);
          await assertExternalAbsent('关系软删');
          await assertStaffPresent('关系软删');
          await setMemberActive(db, ext.id, true);

          const extMember = await findActiveProjectMemberForUser(
            db,
            fixture.users.extOwner.id,
            projectId,
          );
          expect(extMember?.partyAccess).toBe(7);
          expect(extMember?.memberKind).toBe('external');
          expect(extMember?.partyType).toBe('owner');
        } finally {
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});