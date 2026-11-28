/**
 * F-18b 集成用例：可进入项目访问的测试种子（演示数据）。
 */

import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createProject } from '../data/projects.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
} from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { createUser } from '../data/users.ts';

export const ACCESS_TEST_PASSWORD = '测试-口令-仅用例';

export interface TenantSeed {
  readonly tenantId: string;
  readonly ownerUserId: string;
  readonly projectAId: string;
  readonly projectBId: string;
}

export interface AccessFixture {
  readonly tenantA: TenantSeed & { readonly ownerPhone: string };
  readonly tenantB: { readonly tenantId: string; readonly adminUserId: string; readonly projectId: string };
  readonly users: {
    readonly multi: { readonly id: string; readonly phone: string };
    readonly external: { readonly id: string; readonly phone: string; readonly memberId: string };
    readonly readonlyInspector: { readonly id: string; readonly phone: string };
    readonly plainUser: { readonly id: string; readonly phone: string };
    readonly chief: { readonly id: string; readonly phone: string };
    readonly otherTenantAdmin: { readonly id: string; readonly phone: string };
  };
}

export async function seedAccessFixture(db: Db): Promise<AccessFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const readonlyRoleId = await findRoleIdByCode(db, 'company_readonly');

  const multiUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-多公司（演示）',
    passwordHash,
  });
  const externalUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-外部联系人（演示）',
    passwordHash,
  });
  const readonlyUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-只读监理员（演示）',
    passwordHash,
  });
  const plainUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-普通用户（演示）',
    passwordHash,
  });
  const chiefUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总监（演示）',
    passwordHash,
  });
  const otherAdmin = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-他租户管理（演示）',
    passwordHash,
  });

  const ownerA = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-租户甲主管理（演示）',
    passwordHash,
  });
  const tenantA = await createTenant(db, `测试-租户甲（演示）-${Date.now()}`);
  await provisionTenantOwnerMember(db, {
    tenantId: tenantA.id,
    userId: ownerA.id,
    adminRoleId,
  });
  await addTenantMember(db, {
    tenantId: tenantA.id,
    userId: multiUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const readonlyStaff = await addTenantMember(db, {
    tenantId: tenantA.id,
    userId: readonlyUser.id,
    kind: 'staff',
    roleId: readonlyRoleId,
  });
  const plainStaff = await addTenantMember(db, {
    tenantId: tenantA.id,
    userId: plainUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const chiefStaff = await addTenantMember(db, {
    tenantId: tenantA.id,
    userId: chiefUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  const projectA = await createProject(db, {
    tenantId: tenantA.id,
    code: '测试-PRJ-A',
    name: '测试-项目甲（演示）',
    startDate: '2026-01-01',
  });
  const projectB = await createProject(db, {
    tenantId: tenantA.id,
    code: '测试-PRJ-B',
    name: '测试-项目乙（演示）',
    startDate: '2026-02-01',
  });

  const party = await createParty(db, {
    tenantId: tenantA.id,
    type: 'owner',
    name: '测试-建设单位（演示）',
  });
  await linkPartyToProject(db, tenantA.id, projectA.id, party.id);

  const externalMember = await addTenantMember(db, {
    tenantId: tenantA.id,
    userId: externalUser.id,
    kind: 'external',
    partyId: party.id,
  });

  await addProjectMember(db, {
    tenantId: tenantA.id,
    projectId: projectA.id,
    tenantMemberId: chiefStaff.id,
    position: 'chief_supervisor',
  });
  await addProjectMember(db, {
    tenantId: tenantA.id,
    projectId: projectA.id,
    tenantMemberId: plainStaff.id,
    position: 'prof_supervisor',
  });
  await addProjectMember(db, {
    tenantId: tenantA.id,
    projectId: projectA.id,
    tenantMemberId: readonlyStaff.id,
    position: 'inspector',
  });
  await addProjectMember(db, {
    tenantId: tenantA.id,
    projectId: projectA.id,
    tenantMemberId: externalMember.id,
    position: 'external',
  });

  const tenantB = await createTenant(db, `测试-租户乙（演示）-${Date.now() + 1}`);
  await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: otherAdmin.id,
    adminRoleId,
  });
  const projectOther = await createProject(db, {
    tenantId: tenantB.id,
    code: '测试-PRJ-乙',
    name: '测试-他租户项目（演示）',
    startDate: '2026-03-01',
  });

  const tenantC = await createTenant(db, `测试-租户丙（演示）-${Date.now() + 2}`);
  const ownerC = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-租户丙主管理（演示）',
    passwordHash,
  });
  await provisionTenantOwnerMember(db, {
    tenantId: tenantC.id,
    userId: ownerC.id,
    adminRoleId,
  });
  await addTenantMember(db, {
    tenantId: tenantC.id,
    userId: multiUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  return {
    tenantA: {
      tenantId: tenantA.id,
      ownerUserId: ownerA.id,
      ownerPhone: ownerA.phone,
      projectAId: projectA.id,
      projectBId: projectB.id,
    },
    tenantB: {
      tenantId: tenantB.id,
      adminUserId: otherAdmin.id,
      projectId: projectOther.id,
    },
    users: {
      multi: { id: multiUser.id, phone: multiUser.phone },
      external: { id: externalUser.id, phone: externalUser.phone, memberId: externalMember.id },
      readonlyInspector: { id: readonlyUser.id, phone: readonlyUser.phone },
      plainUser: { id: plainUser.id, phone: plainUser.phone },
      chief: { id: chiefUser.id, phone: chiefUser.phone },
      otherTenantAdmin: { id: otherAdmin.id, phone: otherAdmin.phone },
    },
  };
}

export async function loginToken(
  app: { inject: (opts: { method: string; url: string; payload?: unknown }) => Promise<{ statusCode: number; json: () => { token?: string } }> },
  phone: string,
): Promise<string> {
  const login = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password: ACCESS_TEST_PASSWORD },
  });
  if (login.statusCode !== 200) {
    throw new Error(`登录失败：${login.statusCode}`);
  }
  const token = login.json().token;
  if (token === undefined) {
    throw new Error('登录响应缺少 token');
  }
  return token;
}