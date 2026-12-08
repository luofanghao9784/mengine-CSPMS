import { expect } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { createProject } from '../data/projects.ts';
import { addTenantMember, findRoleIdByCode, provisionTenantOwnerMember } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { createUser } from '../data/users.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
import { runCli, type DatabaseSuite } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { scopeFromAccess } from '../permissions/scope.ts';
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';
import { runWithTestCleanup } from './test-cleanup.test-support.ts';

const env: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  TOKEN_SECRET: '测试-假签名材料-0123456789abcdefghijklmnopqrstuvwxyz',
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

const creditCode = '00000000000000000X';

async function seed(db: Db, app: AppHandle['app']) {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const user = (name: string) => createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: `（测试）${name}`,
    passwordHash,
  });

  const platform = await user('平台管理员');
  await db.query('UPDATE users SET is_platform_admin = TRUE WHERE id = $1', [platform.id]);
  const companyAdmin = await user('甲公司管理员');
  const company = await createTenant(db, '（测试）甲公司');
  const otherCompany = await createTenant(db, '（测试）乙公司');
  await provisionTenantOwnerMember(db, {
    tenantId: company.id,
    userId: companyAdmin.id,
    adminRoleId: await findRoleIdByCode(db, 'company_admin'),
  });

  const seedCompany = async (tenantId: string, label: string) => {
    const access = { userId: platform.id, tenantId, permissions: [] };
    const scope = scopeFromAccess(access);
    if (scope.kind !== 'tenant') throw new Error('测试数据缺少公司范围');
    const party = await createParty(db, scope, {
      type: 'owner',
      name: `（测试）${label}建设单位`,
      creditCode,
    });
    const project = await createProject(db, scope, {
      code: `TEST-${label}`,
      name: `（测试）${label}项目`,
      startDate: '2026-01-01',
    });
    const projectScope = scopeFromAccess({ ...access, projectId: project.id });
    if (projectScope.kind !== 'project') throw new Error('测试数据缺少项目范围');
    await linkPartyToProject(db, projectScope, party.id);
    const contact = await user(`${label}联系人`);
    const member = await addTenantMember(db, scope, {
      kind: 'external',
      userId: contact.id,
      partyId: party.id,
    });
    return { tenantId, party, project, contact, member };
  };
  const a = await seedCompany(company.id, '甲');
  const b = await seedCompany(otherCompany.id, '乙');
  const platformToken = await loginToken(app, platform.phone);
  const companyToken = await loginToken(app, companyAdmin.phone);
  const contactToken = await loginToken(app, a.contact.phone);
  return { a, b, platform, companyAdmin, platformToken, companyToken, contactToken };
}

interface PartyAccountApp {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly logs: string[];
}

interface Harness extends PartyAccountApp {
  readonly fixture: Awaited<ReturnType<typeof seed>>;
}

export async function withPartyAccountApp(
  database: DatabaseSuite,
  suffix: string,
  appEnv: ApiEnv,
  run: (h: PartyAccountApp) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  await runWithTestCleanup(async (deferCleanup) => {
    deferCleanup(() => dropSchema(database.config.migrationUrl, schema));
    await createSchema(database.config.migrationUrl, schema);
    expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
    const db = createDb(url);
    deferCleanup(() => db.close());
    const logs: string[] = [];
    const handle = buildApp({ env: appEnv, db, sink: { write: (chunk) => logs.push(chunk) } });
    deferCleanup(() => handle.database.close());
    deferCleanup(() => handle.app.close());
    await handle.app.ready();
    await run({ app: handle.app, db, logs });
  });
}

export async function withPartyEditHarness(
  database: DatabaseSuite,
  suffix: string,
  run: (h: Harness) => Promise<void>,
): Promise<void> {
  await withPartyAccountApp(database, suffix, env, async ({ app, db, logs }) => {
    const fixture = await seed(db, app);
    await run({ app, db, logs, fixture });
  });
}

/** 每条用例独占 schema，快照覆盖目标与非目标公司的全部行。 */
export async function partyAccountWriteSnapshot(db: Db) {
  const [parties, users, members, projectParties, projectMembers, sessions] = await Promise.all([
    db.query('SELECT * FROM parties ORDER BY id'),
    db.query('SELECT * FROM users ORDER BY id'),
    db.query('SELECT * FROM tenant_members ORDER BY id'),
    db.query('SELECT * FROM project_parties ORDER BY tenant_id, project_id, party_id'),
    db.query('SELECT * FROM project_members ORDER BY id'),
    db.query('SELECT * FROM auth_sessions ORDER BY id'),
  ]);
  return {
    parties: parties.rows,
    users: users.rows,
    members: members.rows,
    projectParties: projectParties.rows,
    projectMembers: projectMembers.rows,
    sessions: sessions.rows,
  };
}

export function headers(token?: string, tenantId?: string): Record<string, string> {
  return {
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    ...(tenantId === undefined ? {} : { 'x-tenant-id': tenantId }),
  };
}

export function expectRouteError(
  response: Awaited<ReturnType<Harness['app']['inject']>>,
  status: number,
  code: string,
  message?: string,
): void {
  expect(response.statusCode).toBe(status);
  const body = response.json<{ code: string; message: string }>();
  expect(body.code).toBe(code);
  if (message !== undefined) expect(body.message).toBe(message);
}

export async function onlyRow<Row extends Record<string, unknown>>(
  db: Db,
  sql: string,
  id: string,
): Promise<Row> {
  const { rows } = await db.query<Row>(sql, [id]);
  expect(rows).toHaveLength(1);
  return rows[0]!;
}
