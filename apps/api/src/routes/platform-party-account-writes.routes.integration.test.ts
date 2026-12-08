/**
 * F-90-2 平台越租户开户与编辑参建单位联系人 API 集成用例。
 *
 * 覆盖：平台管理员（无任何公司成员关系）在显式 `tenantId` 下建单位带首联系人、
 * 一次性口令只回一次且 `Cache-Control: no-store`、成员关系挂在目标公司且为外部联系人、
 * 项目授权正确；带他公司 `X-Tenant-Id` 头也只写目标公司；
 * 加联系人、编辑联系人（姓名/电话/访问位/项目授权）与库内回读；
 * `tenantId` 缺失/非 UUID 400；错租户/错单位/他公司项目/不存在项目 404 且零写入；
 * 建设/施工选未关联项目被拒（与公司侧同码）；主管部门分配项目补建关联；
 * 电话占用（含员工手机号）409「联系电话已存在」；手机号格式边界；
 * body 带口令字段 400；权限矩阵（未登录 401、公司管理员/外部联系人/普通员工 403）；
 * 停用公司 404；响应与日志不含明文手机号、口令或口令摘要。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { randomUUID } from 'node:crypto';

import { redactPhone } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import type { AppHandle } from '../app.ts';
import type { Db } from '../data/db.ts';
import { createParty } from '../data/parties.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { tScope } from '../data/test-scope.ts';
import { type DatabaseSuite, registerDatabaseSuite } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { loginToken, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';
import {
  onlyRow,
  partyAccountWriteSnapshot,
  withPartyAccountApp,
} from './platform-party-account-edit.test-support.ts';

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

const VALID_CREDIT_CODE = '91350100MA0000000X';
const TAG = '（测试）F90-2';

interface Harness {
  readonly app: AppHandle['app'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface AccountBody {
  readonly memberId: string;
  readonly name: string;
  readonly phoneMasked: string | null;
  readonly isActive: boolean;
  readonly partyAccess: number | null;
  readonly projectIds: readonly string[];
  readonly accountStatus: 'opened';
}

interface PartyBody {
  readonly id: string;
  readonly tenantId: string;
  readonly type: string;
  readonly name: string;
  readonly accountStatus: 'opened' | 'unopened';
  readonly projectIds: readonly string[];
}

interface CreatedPartyBody extends PartyBody {
  readonly account?: AccountBody;
  readonly temporaryPassword?: string;
}

interface ContactBody {
  readonly account: AccountBody;
  readonly temporaryPassword?: string;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface UserRow {
  readonly id: string;
  readonly display_name: string;
  readonly is_active: boolean;
  readonly must_change_password: boolean;
  readonly token_version: number;
}

interface MemberRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly kind: string;
  readonly party_id: string | null;
  readonly is_active: boolean;
  readonly party_access: number | null;
}

async function withHarness(
  database: DatabaseSuite,
  suffix: string,
  run: (harness: Harness) => Promise<void>,
): Promise<void> {
  await withPartyAccountApp(database, suffix, BASE_ENV, async ({ app, db, logs }) => {
    const fixture = await seedAccessFixture(db);
    await run({ app, appDb: db, fixture, logs });
  });
}

function authHeaders(token?: string, tenantId?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers.authorization = `Bearer ${token}`;
  }
  if (tenantId !== undefined) {
    headers['x-tenant-id'] = tenantId;
  }
  return headers;
}

interface RequestOptions {
  readonly token?: string;
  readonly tenantHeader?: string;
  readonly extraHeaders?: Record<string, string>;
  readonly payload?: Record<string, unknown>;
}

async function inject(
  h: Harness,
  method: 'POST' | 'PATCH',
  url: string,
  options: RequestOptions = {},
) {
  const headers = {
    ...authHeaders(options.token, options.tenantHeader),
    ...options.extraHeaders,
  };
  return h.app.inject({
    method,
    url,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
}

function createPartyUrl(tenantId?: string): string {
  const params = new URLSearchParams();
  if (tenantId !== undefined) {
    params.set('tenantId', tenantId);
  }
  const text = params.toString();
  return text.length === 0 ? '/platform/parties' : `/platform/parties?${text}`;
}

function contactsUrl(
  partyId: string,
  query: { readonly type?: string; readonly tenantId?: string } = {},
): string {
  const params = new URLSearchParams();
  if (query.type !== undefined) {
    params.set('type', query.type);
  }
  if (query.tenantId !== undefined) {
    params.set('tenantId', query.tenantId);
  }
  return `/platform/parties/${partyId}/contacts?${params.toString()}`;
}

function contactUrl(
  partyId: string,
  memberId: string,
  query: { readonly type?: string; readonly tenantId?: string } = {},
): string {
  const params = new URLSearchParams();
  if (query.type !== undefined) {
    params.set('type', query.type);
  }
  if (query.tenantId !== undefined) {
    params.set('tenantId', query.tenantId);
  }
  return `/platform/parties/${partyId}/contacts/${memberId}?${params.toString()}`;
}

async function fixtureOwnerContactUrl(h: Harness, tenantId: string): Promise<string> {
  const { memberId } = h.fixture.users.extOwner;
  const { party_id } = await onlyRow<{ party_id: string }>(
    h.appDb, 'SELECT party_id FROM tenant_members WHERE id = $1', memberId,
  );
  return contactUrl(party_id, memberId, { type: 'owner', tenantId });
}

async function count(
  db: Db,
  sql: string,
  params: readonly unknown[] = [],
): Promise<number> {
  const result = await db.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? -1;
}

async function userByPhone(db: Db, phone: string): Promise<UserRow | null> {
  const result = await db.query<UserRow>(
    `SELECT id, display_name, is_active, must_change_password, token_version
     FROM users WHERE phone = $1`,
    [phone],
  );
  return result.rows[0] ?? null;
}

async function memberByUserId(db: Db, userId: string): Promise<MemberRow | null> {
  const result = await db.query<MemberRow>(
    `SELECT id, tenant_id, kind, party_id, is_active, party_access
     FROM tenant_members WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0] ?? null;
}

async function activeProjectIds(db: Db, tenantId: string, memberId: string): Promise<string[]> {
  const result = await db.query<{ project_id: string }>(
    `SELECT project_id FROM project_members
     WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE
     ORDER BY project_id`,
    [tenantId, memberId],
  );
  return result.rows.map((row) => row.project_id);
}

async function partyTenantId(db: Db, partyId: string): Promise<string | null> {
  const result = await db.query<{ tenant_id: string }>(
    `SELECT tenant_id FROM parties WHERE id = $1`,
    [partyId],
  );
  return result.rows[0]?.tenant_id ?? null;
}

async function passwordHashLeak(text: string): Promise<boolean> {
  return /\$argon2|\$2[abxy]\$|password_hash|passwordHash/iu.test(text);
}

describe('F-90-2 平台越租户开户与编辑参建单位联系人', () => {
  registerDatabaseSuite('平台越租户参建单位写接口', (database: DatabaseSuite) => {
    it('建单位拒绝地区派生字段，错误码与文案和公司侧一致', async () => {
      await withHarness(database, 'derived_create', async (h) => {
        const { tenantA, users } = h.fixture;
        const token = await loginToken(h.app, users.platformAdmin.phone);
        const companyToken = await loginToken(h.app, tenantA.ownerPhone);
        const payload = { type: 'authority', name: `${TAG}-派生字段`, level: 1 };
        const company = await inject(h, 'POST', '/company/parties', {
          token: companyToken, tenantHeader: tenantA.tenantId, payload,
        });
        const platform = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), { token, payload });
        const companyError = company.json<ErrorBody>();
        const platformError = platform.json<ErrorBody>();
        expect(company.statusCode).toBe(400);
        expect(companyError.code).toBe('INVALID_REQUEST');
        expect(companyError.message).toBe('不接受地区派生字段');
        expect(platform.statusCode).toBe(company.statusCode);
        expect(platformError.code).toBe(companyError.code);
        expect(platformError.message).toBe(companyError.message);
      });
    });

    it('平台管理员建单位带首联系人：口令一次、no-store、挂目标公司、项目授权正确；租户头不生效', async () => {
      await withHarness(database, 'create_ok', async (h) => {
        const { tenantA, tenantB } = h.fixture;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const phone = nextUniqueTestPhone();

        const response = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          extraHeaders: { 'x-tenant-id': tenantB.tenantId },
          payload: {
            type: 'owner',
            name: `${TAG}-建单位带首联系人`,
            creditCode: VALID_CREDIT_CODE,
            projectIds: [tenantA.projectAId],
            firstContact: {
              name: `${TAG}-首联系人`,
              phone,
              projectIds: [tenantA.projectAId],
              partyAccess: 3,
            },
          },
        });

        expect(response.statusCode).toBe(201);
        expect(response.headers['cache-control']).toBe('no-store');
        const body = response.json<CreatedPartyBody>();
        expect(body.tenantId).toBe(tenantA.tenantId);
        expect(body.type).toBe('owner');
        expect(body.accountStatus).toBe('opened');
        expect(body.account).toBeDefined();
        expect(body.account?.phoneMasked).toBe(redactPhone(phone));
        expect(body.account?.projectIds).toEqual([tenantA.projectAId]);
        expect(body.account?.partyAccess).toBe(3);
        expect(body.account?.accountStatus).toBe('opened');
        expect(body.temporaryPassword).toBeDefined();
        expect(body.temporaryPassword!.length).toBeGreaterThanOrEqual(12);

        const text = response.body;
        expect(text.match(/temporaryPassword/gu)).toHaveLength(1);
        expect(text).not.toContain(phone);
        expect(await passwordHashLeak(text)).toBe(false);

        const user = await userByPhone(h.appDb, phone);
        expect(user).not.toBeNull();
        expect(user?.must_change_password).toBe(true);
        const member = await memberByUserId(h.appDb, user!.id);
        expect(member).not.toBeNull();
        expect(member?.tenant_id).toBe(tenantA.tenantId);
        expect(member?.kind).toBe('external');
        expect(member?.party_id).toBe(body.id);
        expect(member?.is_active).toBe(true);
        expect(member?.party_access).toBe(3);
        expect(await activeProjectIds(h.appDb, tenantA.tenantId, member!.id)).toEqual([
          tenantA.projectAId,
        ]);
        expect(await partyTenantId(h.appDb, body.id)).toBe(tenantA.tenantId);

        // 带乙公司 X-Tenant-Id 头也只写 tenantId 指定的甲公司，乙公司没有成员关系。
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [tenantB.tenantId, user!.id],
          ),
        ).toBe(0);

        const logText = h.logs.join('');
        expect(logText).not.toContain(phone);
        expect(logText).not.toContain(body.temporaryPassword!);
        expect(await passwordHashLeak(logText)).toBe(false);
      });
    });

    it('首联系人项目跨公司时回滚单位、开户和合法单位项目', async () => {
      await withHarness(database, 'first_contact_rollback', async (h) => {
        const { tenantA, tenantB, users } = h.fixture;
        const token = await loginToken(h.app, users.platformAdmin.phone);
        const before = await partyAccountWriteSnapshot(h.appDb);
        const response = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: {
            type: 'owner',
            name: `${TAG}-首联系人开户回滚单位`,
            creditCode: VALID_CREDIT_CODE,
            projectIds: [tenantA.projectAId],
            firstContact: {
              name: `${TAG}-首联系人开户回滚`,
              phone: nextUniqueTestPhone(),
              projectIds: [tenantB.projectId],
              partyAccess: 3,
            },
          },
        });
        expect(response.statusCode).toBe(404);
        expect(response.json<ErrorBody>().code).toBe('PARTY_PROJECT_INVALID');
        expect(await partyAccountWriteSnapshot(h.appDb)).toEqual(before);
      });
    });

    it('加联系人与编辑联系人成功，库内回读项目授权与访问位', async () => {
      await withHarness(database, 'add_edit', async (h) => {
        const { tenantA } = h.fixture;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        const created = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: { type: 'authority', name: `${TAG}-主管部门` },
        });
        expect(created.statusCode).toBe(201);
        const party = created.json<PartyBody>();

        const phone = nextUniqueTestPhone();
        const addUrl = contactsUrl(party.id, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        });
        const requestId = 'test-add-contact-log';
        const logStart = h.logs.length;
        const added = await inject(h, 'POST', addUrl, {
          token,
          extraHeaders: { 'x-request-id': requestId },
          payload: {
            name: `${TAG}-联系人甲`,
            phone,
            projectIds: [tenantA.projectAId],
          },
        });
        expect(added.statusCode).toBe(201);
        expect(added.headers['cache-control']).toBe('no-store');
        const addedBody = added.json<ContactBody>();
        expect(addedBody.account.projectIds).toEqual([tenantA.projectAId]);
        expect(addedBody.account.partyAccess).toBe(0);
        expect(addedBody.temporaryPassword).toBeDefined();
        const addLogs = h.logs.slice(logStart);
        expect(addLogs.map((entry) => JSON.parse(entry))).toContainEqual(expect.objectContaining({
          requestId, method: 'POST', statusCode: 201,
        }));
        expect(addLogs.join('')).not.toContain(phone);

        const user = await userByPhone(h.appDb, phone);
        expect(user).not.toBeNull();
        const member = await memberByUserId(h.appDb, user!.id);
        expect(member?.tenant_id).toBe(tenantA.tenantId);
        expect(member?.party_id).toBe(party.id);
        expect(member?.party_access).toBe(0);
        expect(await activeProjectIds(h.appDb, tenantA.tenantId, member!.id)).toEqual([
          tenantA.projectAId,
        ]);
        // 主管部门分配项目时补建单位项目关联。
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM project_parties
             WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
            [tenantA.tenantId, party.id, tenantA.projectAId],
          ),
        ).toBe(1);

        const newPhone = nextUniqueTestPhone();
        const tokenVersionBefore = user!.token_version;
        const edited = await inject(h, 'PATCH', contactUrl(party.id, member!.id, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: {
            name: `${TAG}-联系人甲改`,
            phone: newPhone,
            projectIds: [tenantA.projectBId],
            partyAccess: 5,
          },
        });
        expect(edited.statusCode).toBe(200);
        const editedBody = edited.json<ContactBody>();
        expect(editedBody.account.name).toBe(`${TAG}-联系人甲改`);
        expect(editedBody.account.phoneMasked).toBe(redactPhone(newPhone));
        expect(editedBody.account.partyAccess).toBe(5);
        expect(editedBody.account.projectIds).toEqual([tenantA.projectBId]);
        expect(Object.keys(editedBody)).toEqual(['account']);
        expect(Object.keys(editedBody.account).sort()).toEqual([
          'accountStatus', 'isActive', 'memberId', 'name', 'partyAccess', 'phoneMasked', 'projectIds',
        ]);
        expect(await passwordHashLeak(edited.body)).toBe(false);

        const newUser = await userByPhone(h.appDb, newPhone);
        expect(newUser?.display_name).toBe(`${TAG}-联系人甲改`);
        expect(newUser?.token_version).toBe(tokenVersionBefore + 1);
        expect(await userByPhone(h.appDb, phone)).toBeNull();
        const editedMember = await memberByUserId(h.appDb, newUser!.id);
        expect(editedMember?.party_access).toBe(5);
        expect(await activeProjectIds(h.appDb, tenantA.tenantId, member!.id)).toEqual([
          tenantA.projectBId,
        ]);
        // 集合外的旧项目只撤本人、保留历史行。
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM project_members
             WHERE tenant_id = $1 AND tenant_member_id = $2
               AND project_id = $3 AND is_active = FALSE`,
            [tenantA.tenantId, member!.id, tenantA.projectAId],
          ),
        ).toBe(1);
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM project_parties
             WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
            [tenantA.tenantId, party.id, tenantA.projectBId],
          ),
        ).toBe(1);
      });
    });

    it('tenantId 缺失或非 UUID 一律 400，不落库', async () => {
      await withHarness(database, 'tenant_id_400', async (h) => {
        const { tenantA } = h.fixture;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const somePartyId = randomUUID();
        const attemptName = `${TAG}-缺租户不应创建`;

        const missing = await inject(h, 'POST', createPartyUrl(), {
          token,
          // 即使带合法租户头，缺少显式 tenantId 也必须 400：目标公司不取 X-Tenant-Id。
          tenantHeader: tenantA.tenantId,
          payload: { type: 'authority', name: attemptName },
        });
        expect(missing.statusCode).toBe(400);
        expect(missing.json<ErrorBody>().code).toBe('INVALID_REQUEST');

        const invalid = await inject(h, 'POST', createPartyUrl('not-a-uuid'), {
          token,
          payload: { type: 'authority', name: attemptName },
        });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json<ErrorBody>().code).toBe('INVALID_REQUEST');

        const addMissing = await inject(h, 'POST', contactsUrl(somePartyId, { type: 'authority' }), {
          token,
          payload: { name: `${TAG}-联系人`, phone: nextUniqueTestPhone() },
        });
        expect(addMissing.statusCode).toBe(400);
        expect(addMissing.json<ErrorBody>().code).toBe('INVALID_REQUEST');

        const editInvalid = await inject(
          h,
          'PATCH',
          await fixtureOwnerContactUrl(h, 'bad'),
          { token, payload: { name: `${TAG}-改名` } },
        );
        expect(editInvalid.statusCode).toBe(400);

        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM parties WHERE tenant_id = $1 AND name = $2`,
            [tenantA.tenantId, attemptName],
          ),
        ).toBe(0);
      });
    });

    it('错租户单位、错单位联系人、他公司/不存在项目 404 且零写入；建设选未关联项目被拒', async () => {
      await withHarness(database, 'wrong_target', async (h) => {
        const { tenantA, tenantB } = h.fixture;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        // 乙公司的单位：用甲公司 tenantId 加联系人必须 404，且不建用户。
        const partyB = await createParty(h.appDb, tScope(tenantB.tenantId), {
          type: 'owner',
          name: `${TAG}-乙公司单位`,
          creditCode: VALID_CREDIT_CODE,
        });
        const wrongTenantPhone = nextUniqueTestPhone();
        const wrongTenant = await inject(h, 'POST', contactsUrl(partyB.id, {
          type: 'owner',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: { name: `${TAG}-错租户联系人`, phone: wrongTenantPhone },
        });
        expect(wrongTenant.statusCode).toBe(404);
        expect(await userByPhone(h.appDb, wrongTenantPhone)).toBeNull();

        // 联系人不属于该单位：用另一单位的路径编辑，404 且原值不变。
        const partyA1 = await createParty(h.appDb, tScope(tenantA.tenantId), {
          type: 'authority',
          name: `${TAG}-主管单位甲`,
        });
        const partyA2 = await createParty(h.appDb, tScope(tenantA.tenantId), {
          type: 'authority',
          name: `${TAG}-主管单位乙`,
        });
        const phone = nextUniqueTestPhone();
        const opened = await inject(h, 'POST', contactsUrl(partyA1.id, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: { name: `${TAG}-联系人甲`, phone },
        });
        expect(opened.statusCode).toBe(201);
        const memberId = opened.json<ContactBody>().account.memberId;
        const wrongParty = await inject(h, 'PATCH', contactUrl(partyA2.id, memberId, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: { name: `${TAG}-不应改名` },
        });
        expect(wrongParty.statusCode).toBe(404);
        expect((await userByPhone(h.appDb, phone))?.display_name).toBe(`${TAG}-联系人甲`);

        // 建单位携带他公司/不存在项目：404 且零写入。
        const otherProjectName = `${TAG}-他公司项目不应创建`;
        const beforeInvalidProject = await partyAccountWriteSnapshot(h.appDb);
        const otherProject = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: {
            type: 'owner',
            name: otherProjectName,
            creditCode: VALID_CREDIT_CODE,
            projectIds: [tenantB.projectId],
          },
        });
        expect(otherProject.statusCode).toBe(404);
        expect(otherProject.json<ErrorBody>().code).toBe('PARTY_PROJECT_INVALID');
        expect(await partyAccountWriteSnapshot(h.appDb)).toEqual(beforeInvalidProject);
        const missingProject = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: {
            type: 'owner',
            name: `${TAG}-不存在项目不应创建`,
            creditCode: VALID_CREDIT_CODE,
            projectIds: [randomUUID()],
          },
        });
        expect(missingProject.statusCode).toBe(404);
        expect(missingProject.json<ErrorBody>().code).toBe('PARTY_PROJECT_INVALID');
        expect(await partyAccountWriteSnapshot(h.appDb)).toEqual(beforeInvalidProject);
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM parties WHERE tenant_id = $1 AND name = $2`,
            [tenantA.tenantId, otherProjectName],
          ),
        ).toBe(0);

        // 建设/施工只能选该单位已关联项目：施工新单位未关联，选公司项目被拒且不建用户。
        const contractor = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: { type: 'contractor', name: `${TAG}-施工单位` },
        });
        expect(contractor.statusCode).toBe(201);
        const contractorParty = contractor.json<PartyBody>();
        const unlinkedPhone = nextUniqueTestPhone();
        const unlinked = await inject(h, 'POST', contactsUrl(contractorParty.id, {
          type: 'contractor',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: {
            name: `${TAG}-施工联系人`,
            phone: unlinkedPhone,
            projectIds: [tenantA.projectAId],
          },
        });
        expect(unlinked.statusCode).toBe(404);
        expect(unlinked.json<ErrorBody>().code).toBe('PARTY_PROJECT_INVALID');
        expect(await userByPhone(h.appDb, unlinkedPhone)).toBeNull();
      });
    });

    it('电话占用（含员工手机号）409「联系电话已存在」；格式边界与口令字段 400', async () => {
      await withHarness(database, 'phone_and_strict', async (h) => {
        const { tenantA } = h.fixture;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const party = await createParty(h.appDb, tScope(tenantA.tenantId), {
          type: 'authority',
          name: `${TAG}-撞号主管部门`,
        });

        const owners: readonly { readonly label: string; readonly phone: string }[] = [
          { label: '员工', phone: h.fixture.users.plainUser.phone },
          { label: '平台管理员', phone: h.fixture.users.platformAdmin.phone },
          { label: '其他单位外部账号', phone: h.fixture.users.extOwner.phone },
          { label: '他公司管理员', phone: h.fixture.users.otherTenantAdmin.phone },
        ];
        for (const owner of owners) {
          const response = await inject(h, 'POST', contactsUrl(party.id, {
            type: 'authority',
            tenantId: tenantA.tenantId,
          }), {
            token,
            payload: { name: `${TAG}-撞号-${owner.label}`, phone: owner.phone },
          });
          expect(response.statusCode).toBe(409);
          expect(response.json<ErrorBody>()).toMatchObject({
            code: 'MEMBER_PHONE_EXISTS',
            message: '联系电话已存在',
          });
          expect(response.body).not.toContain(owner.phone);
        }

        const tooShort = '1234';
        const boundaryMax = '12345678901234567890';
        const tooLong = `${boundaryMax}1`;
        for (const badPhone of ['138****0000', '138 0000 0000', 'abc123', tooShort, tooLong]) {
          const response = await inject(h, 'POST', contactsUrl(party.id, {
            type: 'authority',
            tenantId: tenantA.tenantId,
          }), {
            token,
            payload: { name: `${TAG}-格式错误`, phone: badPhone },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<ErrorBody>().code).toBe('INVALID_REQUEST');
        }

        // 下界 5 位与上界 20 位与公司侧一致，均应成功开户。
        for (const boundaryPhone of ['12345', boundaryMax]) {
          const response = await inject(h, 'POST', contactsUrl(party.id, {
            type: 'authority',
            tenantId: tenantA.tenantId,
          }), {
            token,
            payload: { name: `${TAG}-边界-${boundaryPhone}`, phone: boundaryPhone },
          });
          expect(response.statusCode).toBe(201);
        }

        // 口令字段不在任何 body 白名单内：strict 一律 400。
        const passwordInCreate = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: {
            type: 'authority',
            name: `${TAG}-口令字段不应创建`,
            password: '测试-不应接受',
          },
        });
        expect(passwordInCreate.statusCode).toBe(400);
        const passwordInOpen = await inject(h, 'POST', contactsUrl(party.id, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: {
            name: `${TAG}-口令字段`,
            phone: nextUniqueTestPhone(),
            temporaryPassword: '测试-不应接受',
          },
        });
        expect(passwordInOpen.statusCode).toBe(400);
        const passwordInEdit = await inject(
          h,
          'PATCH',
          await fixtureOwnerContactUrl(h, tenantA.tenantId),
          { token, payload: { name: `${TAG}-口令字段`, password: '测试-不应接受' } },
        );
        expect(passwordInEdit.statusCode).toBe(400);
      });
    });

    it('权限：未登录 401；公司管理员、外部联系人、普通员工 403', async () => {
      await withHarness(database, 'auth_matrix', async (h) => {
        const { tenantA } = h.fixture;
        const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const companyAdminToken = await loginToken(h.app, tenantA.ownerPhone);
        const externalToken = await loginToken(h.app, h.fixture.users.extOwner.phone);
        const plainToken = await loginToken(h.app, h.fixture.users.plainUser.phone);

        const created = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token: platformToken,
          payload: { type: 'authority', name: `${TAG}-权限主管部门` },
        });
        expect(created.statusCode).toBe(201);
        const party = created.json<PartyBody>();

        const requests: readonly {
          readonly method: 'POST' | 'PATCH';
          readonly url: string;
          readonly payload: Record<string, unknown>;
        }[] = [
          {
            method: 'POST',
            url: createPartyUrl(tenantA.tenantId),
            payload: { type: 'authority', name: `${TAG}-无权不应创建` },
          },
          {
            method: 'POST',
            url: contactsUrl(party.id, { type: 'authority', tenantId: tenantA.tenantId }),
            payload: { name: `${TAG}-无权联系人`, phone: nextUniqueTestPhone() },
          },
          {
            method: 'PATCH',
            url: await fixtureOwnerContactUrl(h, tenantA.tenantId),
            payload: { name: `${TAG}-无权改名` },
          },
        ];

        for (const request of requests) {
          const anonymous = await inject(h, request.method, request.url, {
            payload: request.payload,
          });
          expect(anonymous.statusCode).toBe(401);
        }

        const denials: readonly { readonly label: string; readonly token: string }[] = [
          { label: '公司管理员', token: companyAdminToken },
          { label: '外部联系人', token: externalToken },
          { label: '普通员工', token: plainToken },
        ];
        for (const denial of denials) {
          for (const request of requests) {
            const response = await inject(h, request.method, request.url, {
              token: denial.token,
              tenantHeader: tenantA.tenantId,
              payload: request.payload,
            });
            expect(response.statusCode).toBe(403);
          }
        }

        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM parties WHERE tenant_id = $1 AND name = $2`,
            [tenantA.tenantId, `${TAG}-无权不应创建`],
          ),
        ).toBe(0);
      });
    });

    it('目标公司已停用时统一 404 且零写入', async () => {
      await withHarness(database, 'tenant_disabled', async (h) => {
        const { tenantA } = h.fixture;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        const created = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: { type: 'authority', name: `${TAG}-停用前主管单位` },
        });
        expect(created.statusCode).toBe(201);
        const party = created.json<PartyBody>();
        const phone = nextUniqueTestPhone();
        const opened = await inject(h, 'POST', contactsUrl(party.id, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: { name: `${TAG}-停用前联系人`, phone },
        });
        expect(opened.statusCode).toBe(201);
        const memberId = opened.json<ContactBody>().account.memberId;

        await h.appDb.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [
          tenantA.tenantId,
        ]);

        const createAttempt = await inject(h, 'POST', createPartyUrl(tenantA.tenantId), {
          token,
          payload: { type: 'authority', name: `${TAG}-停用后不应创建` },
        });
        expect(createAttempt.statusCode).toBe(404);
        expect(createAttempt.json<ErrorBody>().code).toBe('TENANT_NOT_FOUND');

        const newPhone = nextUniqueTestPhone();
        const addAttempt = await inject(h, 'POST', contactsUrl(party.id, {
          type: 'authority',
          tenantId: tenantA.tenantId,
        }), {
          token,
          payload: { name: `${TAG}-停用后联系人`, phone: newPhone },
        });
        expect(addAttempt.statusCode).toBe(404);

        const editAttempt = await inject(
          h,
          'PATCH',
          contactUrl(party.id, memberId, { type: 'authority', tenantId: tenantA.tenantId }),
          { token, payload: { name: `${TAG}-停用后不应改名` } },
        );
        expect(editAttempt.statusCode).toBe(404);

        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM parties WHERE tenant_id = $1 AND name = $2`,
            [tenantA.tenantId, `${TAG}-停用后不应创建`],
          ),
        ).toBe(0);
        expect(await userByPhone(h.appDb, newPhone)).toBeNull();
        expect((await userByPhone(h.appDb, phone))?.display_name).toBe(`${TAG}-停用前联系人`);
      });
    });
  });
});
