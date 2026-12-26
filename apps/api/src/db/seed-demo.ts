import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { createDb } from '../data/db.ts';
import { createParty, linkPartyToProject, updateParty } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import {
  projectScopeForProvisioning as pScope,
  tenantScopeForProvisioning as tScope,
} from '../permissions/scope.ts';
import { createProject, findProjectById } from '../data/projects.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
} from '../data/tenant-members.ts';
import { createTenant, findTenantByNameForUpdate } from '../data/tenants.ts';
import { bumpTokenVersion, createUser, findUserByPhone } from '../data/users.ts';
import type { ProjectStatus } from '../data/types.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import { runSql } from './commands.ts';
import {
  appendSeedCredentials,
  createSeedCredentialsFile,
  type SeedCredentialEntry,
  readSeedCredentialsFile,
  resolveSeedCredentialsPath,
  rewriteSeedCredentialsFile,
} from './seed-credentials.ts';
import {
  ALL_DEMO_ACCOUNT_KEYS,
  DEMO_ACCOUNT_PHONES,
  DEMO_ACCOUNTS,
  DEMO_TENANT_A_NAME,
  DEMO_TENANT_A_PROJECTS,
  DEMO_TENANT_B_NAME,
  DEMO_TENANT_B_PROJECT,
  type DemoAccountKey,
  demoAccountByKey,
} from './seed-demo-catalog.ts';
import { generateInitialPassword } from './tenant-create.ts';
import { parseDatabaseUrl } from './target.ts';

const MIN_PASSWORD_LENGTH = 16;

async function loadTenantPermissionCodes(db: Db): Promise<readonly string[]> {
  const result = await db.query<{ code: string }>(
    `SELECT code FROM permissions WHERE scope = 'tenant' ORDER BY code`,
  );
  return result.rows.map((row) => row.code);
}

export interface SeedDemoArgv {
  readonly rotatePasswords: boolean;
}

export function parseSeedDemoArgv(argv: readonly string[]): SeedDemoArgv {
  return { rotatePasswords: argv.includes('--rotate-passwords') };
}

interface ProjectIdContext {
  readonly tenantAInProgress: string;
  readonly tenantBInProgress: string;
}

function landingPathForKey(key: DemoAccountKey, projects: ProjectIdContext): string {
  switch (key) {
    case 'a_ext_authority':
    case 'a_ext_contractor':
      return `/projects/${projects.tenantAInProgress}/home`;
    case 'a_ext_owner':
      return '/projects';
    default:
      return demoAccountByKey(key).expectedLandingPath;
  }
}

interface EnsureUserResult {
  readonly userId: string;
  readonly created: boolean;
  readonly plainPassword: string | null;
}

async function ensureUser(
  db: ReturnType<typeof createDb>,
  phone: string,
  displayName: string,
  rotatePasswords: boolean,
): Promise<EnsureUserResult> {
  const existing = await findUserByPhone(db, phone);
  if (existing !== null && !rotatePasswords) {
    return { userId: existing.id, created: false, plainPassword: null };
  }

  const plainPassword = generateInitialPassword(MIN_PASSWORD_LENGTH);
  const passwordHash = await hashPassword(plainPassword);
  if (existing !== null) {
    await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [existing.id, passwordHash]);
    await bumpTokenVersion(db, existing.id);
    return { userId: existing.id, created: false, plainPassword };
  }

  const user = await createUser(db, { phone, displayName, passwordHash });
  return { userId: user.id, created: true, plainPassword };
}

async function findProjectIdByCode(
  db: ReturnType<typeof createDb>,
  tenantId: string,
  code: string,
): Promise<string | null> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM projects WHERE tenant_id = $1 AND code = $2`,
    [tenantId, code],
  );
  return result.rows[0]?.id ?? null;
}

async function advanceProjectToStatus(
  db: ReturnType<typeof createDb>,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: ProjectStatus,
  tenantPermissions: readonly string[],
): Promise<void> {
  const result = await db.query<{ status: ProjectStatus }>(`SELECT status FROM projects WHERE id = $1`, [
    projectId,
  ]);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('项目不存在');
  }
  // 演示数据也用于升级前的库。只选该库实际支持的正向流转，仍逐步校验权限并写状态事件。
  const { rows: chain } = await db.query<{ from: ProjectStatus; to: ProjectStatus }>(
    `SELECT t.from_status AS "from", t.to_status AS "to"
     FROM project_status_transitions t
     JOIN (VALUES
       (1, 'pending_approval', 'negotiating'),
       (2, 'negotiating', 'in_progress'),
       (3, 'in_progress', 'closing'),
       (4, 'closing', 'closed')
     ) AS step(position, from_status, to_status) USING (from_status, to_status)
     ORDER BY step.position`,
  );
  let status = row.status;
  for (const step of chain) {
    if (status === target) {
      return;
    }
    if (step.from === status) {
      await transitionProjectStatus(db, tScope(tenantId), {
        projectId,
        toStatus: step.to,
        actorMemberId,
        actorPermissions: tenantPermissions,
        expectedFromStatus: step.from,
        reason: '测试-演示种子状态推进（演示）',
      });
      status = step.to;
      if (status === target) {
        return;
      }
    }
  }
  if (status !== target) {
    throw new Error(`无法推进到 ${target}，当前 ${status}`);
  }
}

async function ensureTenantMember(
  db: ReturnType<typeof createDb>,
  tenantId: string,
  userId: string,
  kind: 'staff' | 'external',
  roleId: string | null,
  partyId: string | null,
): Promise<string> {
  const existing = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const found = existing.rows[0]?.id;
  if (found !== undefined) {
    return found;
  }
  const member = await addTenantMember(db, tScope(tenantId), {
    userId,
    kind,
    roleId: roleId ?? undefined,
    partyId: partyId ?? undefined,
  });
  return member.id;
}

async function ensureProjectMember(
  db: ReturnType<typeof createDb>,
  tenantId: string,
  projectId: string,
  tenantMemberId: string,
  position: Parameters<typeof addProjectMember>[2]['position'],
): Promise<void> {
  const exists = await db.query<{ id: string }>(
    `SELECT id FROM project_members WHERE project_id = $1 AND tenant_member_id = $2`,
    [projectId, tenantMemberId],
  );
  if (exists.rows[0] !== undefined) {
    return;
  }
  await addProjectMember(db, pScope(tenantId, projectId), {
    tenantMemberId,
    position,
  });
}

async function ensureProjectPartyLink(
  db: ReturnType<typeof createDb>,
  tenantId: string,
  projectId: string,
  partyId: string,
): Promise<void> {
  const exists = await db.query<{ n: number }>(
    `SELECT 1::int AS n FROM project_parties
     WHERE tenant_id = $1 AND project_id = $2 AND party_id = $3`,
    [tenantId, projectId, partyId],
  );
  if (exists.rows[0] !== undefined) {
    return;
  }
  await linkPartyToProject(db, pScope(tenantId, projectId), partyId);
}

async function seedDemoData(
  databaseUrl: string,
  credentialsPath: string,
  rotatePasswords: boolean,
  io: CommandIo,
): Promise<void> {
  const db = createDb(databaseUrl);
  const passwordByKey = new Map<DemoAccountKey, string>();
  const tenantPermissions = await loadTenantPermissionCodes(db);

  try {
    // F-86：纯平台号，只置 is_platform_admin，不创建任何 tenant_members。
    const platformDef = demoAccountByKey('platform_admin');
    const platformUser = await ensureUser(
      db,
      platformDef.phone,
      platformDef.displayName,
      rotatePasswords,
    );
    if (platformUser.plainPassword !== null) {
      passwordByKey.set('platform_admin', platformUser.plainPassword);
    }
    await db.query(`UPDATE users SET is_platform_admin = TRUE WHERE id = $1`, [platformUser.userId]);

    const tenantA = await db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [DEMO_TENANT_A_NAME]);
      const existing = await findTenantByNameForUpdate(tx, DEMO_TENANT_A_NAME);
      return existing ?? (await createTenant(tx, DEMO_TENANT_A_NAME));
    });

    const roleIds = {
      admin: await findRoleIdByCode(db, 'company_admin'),
      user: await findRoleIdByCode(db, 'company_user'),
      readonly: await findRoleIdByCode(db, 'company_readonly'),
      special: await findRoleIdByCode(db, 'company_special'),
    };

    const memberByKey = new Map<DemoAccountKey, string>();

    async function provisionAccount(
      key: DemoAccountKey,
      opts: {
        readonly tenantId: string;
        readonly kind: 'staff' | 'external';
        readonly roleId: string | null;
        readonly partyId?: string | null;
        readonly isOwner?: boolean;
      },
    ): Promise<string> {
      const def = demoAccountByKey(key);
      const user = await ensureUser(db, def.phone, def.displayName, rotatePasswords);
      if (user.plainPassword !== null) {
        passwordByKey.set(key, user.plainPassword);
      }
      if (opts.isOwner === true) {
        const ownerExists = await db.query<{ id: string }>(
          `SELECT id FROM tenant_members WHERE tenant_id = $1 AND is_owner = TRUE LIMIT 1`,
          [opts.tenantId],
        );
        if (ownerExists.rows[0] === undefined) {
          await provisionTenantOwnerMember(db, {
            tenantId: opts.tenantId,
            userId: user.userId,
            adminRoleId: roleIds.admin,
          });
        }
      }
      const memberId = await ensureTenantMember(
        db,
        opts.tenantId,
        user.userId,
        opts.kind,
        opts.roleId,
        opts.partyId ?? null,
      );
      memberByKey.set(key, memberId);
      return memberId;
    }

    const ownerMemberId = await provisionAccount('a_owner', {
      tenantId: tenantA.id,
      kind: 'staff',
      roleId: roleIds.admin,
      isOwner: true,
    });

    await provisionAccount('a_user', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.user });
    await provisionAccount('a_readonly', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.readonly });
    await provisionAccount('a_special', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.special });
    await provisionAccount('a_chief', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.user });
    await provisionAccount('a_prof', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.user });
    await provisionAccount('a_safety', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.user });
    await provisionAccount('a_inspector', { tenantId: tenantA.id, kind: 'staff', roleId: roleIds.user });

    const projectIds = new Map<string, string>();
    for (const def of DEMO_TENANT_A_PROJECTS) {
      let projectId = await findProjectIdByCode(db, tenantA.id, def.code);
      if (projectId === null) {
        const project = await createProject(db, tScope(tenantA.id), {

          code: def.code,
          name: def.name,
          startDate: '2026-01-01',
        });
        projectId = project.id;
      }
      projectIds.set(def.code, projectId);
      const current = await findProjectById(db, tScope(tenantA.id), projectId);
      if (current !== null && current.status !== def.targetStatus) {
        await advanceProjectToStatus(db, tenantA.id, projectId, ownerMemberId, def.targetStatus, tenantPermissions);
      }
    }

    const inProgressId = projectIds.get(DEMO_TENANT_A_PROJECTS[0]!.code)!;
    const secondProjectId = projectIds.get(DEMO_TENANT_A_PROJECTS[1]!.code)!;
    const closingId = projectIds.get(DEMO_TENANT_A_PROJECTS[3]!.code)!;

    const partyByType = new Map<'authority' | 'owner' | 'contractor', string>();
    const partyDefs: ReadonlyArray<{
      readonly type: 'authority' | 'owner' | 'contractor';
      readonly name: string;
      readonly credit: string | null;
      readonly region: string | null;
      readonly contactName: string;
      readonly contactPhone: string;
    }> = [
      {
        type: 'authority',
        name: '测试-主管部门（演示）',
        credit: null,
        region: '演示省/演示市/演示区',
        contactName: '测试-联系人甲（演示）',
        contactPhone: '19900001001',
      },
      {
        type: 'owner',
        name: '测试-建设单位（演示）',
        credit: '91350100MA0000000X',
        region: null,
        contactName: '测试-联系人乙（演示）',
        contactPhone: '19900001002',
      },
      {
        type: 'contractor',
        name: '测试-施工单位（演示）',
        credit: null,
        region: null,
        contactName: '测试-联系人丙（演示）',
        contactPhone: '19900001003',
      },
    ];
    for (const def of partyDefs) {
      const existing = await db.query<{ id: string }>(
        `SELECT id FROM parties WHERE tenant_id = $1 AND name = $2`,
        [tenantA.id, def.name],
      );
      let partyId = existing.rows[0]?.id;
      if (partyId === undefined) {
        const party = await createParty(db, tScope(tenantA.id), {

          type: def.type,
          name: def.name,
          creditCode: def.credit,
          region: def.region,
          contactName: def.contactName,
          contactPhone: def.contactPhone,
        });
        partyId = party.id;
      } else {
        // 已有演示单位就地补齐联系人与地区，避免旧库升级后列表缺少演示字段。
        await updateParty(db, tScope(tenantA.id), partyId, def.type, {
          region: def.region,
          contactName: def.contactName,
          contactPhone: def.contactPhone,
        });
      }
      partyByType.set(def.type, partyId);
    }

    for (const partyId of partyByType.values()) {
      await ensureProjectPartyLink(db, tenantA.id, inProgressId, partyId);
    }
    await ensureProjectPartyLink(db, tenantA.id, secondProjectId, partyByType.get('owner')!);

    await provisionAccount('a_ext_authority', {
      tenantId: tenantA.id,
      kind: 'external',
      roleId: null,
      partyId: partyByType.get('authority'),
    });
    await provisionAccount('a_ext_owner', {
      tenantId: tenantA.id,
      kind: 'external',
      roleId: null,
      partyId: partyByType.get('owner'),
    });
    await provisionAccount('a_ext_contractor', {
      tenantId: tenantA.id,
      kind: 'external',
      roleId: null,
      partyId: partyByType.get('contractor'),
    });

    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_chief')!, 'chief_supervisor');
    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_prof')!, 'prof_supervisor');
    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_safety')!, 'safety_supervisor');
    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_readonly')!, 'inspector');
    await ensureProjectMember(db, tenantA.id, closingId, memberByKey.get('a_chief')!, 'prof_supervisor');
    await ensureProjectMember(db, tenantA.id, secondProjectId, memberByKey.get('a_inspector')!, 'inspector');

    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_ext_authority')!, 'external');
    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_ext_owner')!, 'external');
    await ensureProjectMember(db, tenantA.id, inProgressId, memberByKey.get('a_ext_contractor')!, 'external');
    await ensureProjectMember(db, tenantA.id, secondProjectId, memberByKey.get('a_ext_owner')!, 'external');

    const tenantB = await db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [DEMO_TENANT_B_NAME]);
      const existing = await findTenantByNameForUpdate(tx, DEMO_TENANT_B_NAME);
      return existing ?? (await createTenant(tx, DEMO_TENANT_B_NAME));
    });

    const bOwnerMemberId = await provisionAccount('b_owner', {
      tenantId: tenantB.id,
      kind: 'staff',
      roleId: roleIds.admin,
      isOwner: true,
    });

    let bProjectId = await findProjectIdByCode(db, tenantB.id, DEMO_TENANT_B_PROJECT.code);
    if (bProjectId === null) {
      const created = await createProject(db, tScope(tenantB.id), {

        code: DEMO_TENANT_B_PROJECT.code,
        name: DEMO_TENANT_B_PROJECT.name,
        startDate: '2026-02-01',
      });
      bProjectId = created.id;
    }
    const currentB = await findProjectById(db, tScope(tenantB.id), bProjectId);
    if (currentB !== null && currentB.status !== 'in_progress') {
      await advanceProjectToStatus(db, tenantB.id, bProjectId, bOwnerMemberId, 'in_progress', tenantPermissions);
    }

    const bChiefMemberId = await provisionAccount('b_chief', {
      tenantId: tenantB.id,
      kind: 'staff',
      roleId: roleIds.user,
    });
    await ensureProjectMember(db, tenantB.id, bProjectId, bChiefMemberId, 'chief_supervisor');

    const projectContext: ProjectIdContext = {
      tenantAInProgress: inProgressId,
      tenantBInProgress: bProjectId,
    };

    const newEntries: SeedCredentialEntry[] = [];
    for (const [key, password] of passwordByKey) {
      const def = demoAccountByKey(key);
      newEntries.push({
        key,
        phone: def.phone,
        password,
        expectedLandingPath: landingPathForKey(key, projectContext),
      });
    }

    if (rotatePasswords) {
      const allEntries: SeedCredentialEntry[] = ALL_DEMO_ACCOUNT_KEYS.map((key) => {
        const password = passwordByKey.get(key);
        if (password === undefined) {
          throw new Error(`轮换口令时缺少账号 ${key}`);
        }
        const def = demoAccountByKey(key);
        return {
          key,
          phone: def.phone,
          password,
          expectedLandingPath: landingPathForKey(key, projectContext),
        };
      });
      await rewriteSeedCredentialsFile(credentialsPath, allEntries);
    } else if (newEntries.length > 0) {
      const existingFile = await readSeedCredentialsFile(credentialsPath);
      if (existingFile === null) {
        await createSeedCredentialsFile(credentialsPath, newEntries);
      } else {
        await appendSeedCredentials(credentialsPath, newEntries);
      }
    }

    for (const account of DEMO_ACCOUNTS) {
      io.out(`账号键 ${account.key} 电话 ${account.phone}`);
    }
  } finally {
    await db.close();
  }
}

export async function runDemoSeed(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo,
): Promise<CommandResult> {
  let databaseUrl: string;
  try {
    databaseUrl = parseDatabaseUrl(env['DATABASE_URL']).url;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(message);
    return { exitCode: 1 };
  }

  try {
    await runSql(databaseUrl, 'SELECT 1');
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    io.err(`种子入口执行失败：无法连接数据库（${name}）`);
    return { exitCode: 1 };
  }

  if (env['APP_ENV'] === 'production') {
    io.err('APP_ENV=production 时禁止执行演示种子');
    return { exitCode: 1 };
  }

  if (env['SEED_DEMO_ENABLED'] !== '1') {
    io.out('演示种子未启用（设置 SEED_DEMO_ENABLED=1 后重试）');
    return { exitCode: 0 };
  }

  const credentialsResolved = resolveSeedCredentialsPath(env['SEED_CREDENTIALS_FILE']);
  if ('error' in credentialsResolved) {
    io.err(credentialsResolved.error);
    return { exitCode: 1 };
  }
  const credentialsPath = credentialsResolved.path;

  const flags = parseSeedDemoArgv(argv);

  try {
    await seedDemoData(databaseUrl, credentialsPath, flags.rotatePasswords, io);
    io.out('演示种子写入完成');
    return { exitCode: 0 };
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    const message = error instanceof Error ? error.message : String(error);
    io.err(`演示种子失败：${name} ${message}`);
    return { exitCode: 1 };
  }
}

export function isDemoAccountPhone(phone: string): boolean {
  return DEMO_ACCOUNT_PHONES.has(phone);
}