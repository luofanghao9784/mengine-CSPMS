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
import { pScope, tScope } from '../data/test-scope.ts';

export const ACCESS_TEST_PASSWORD = '测试-口令-仅用例';

export interface AccessFixture {
  readonly tenantA: {
    readonly tenantId: string;
    readonly tenantName: string;
    readonly ownerUserId: string;
    readonly ownerPhone: string;
    readonly projectAId: string;
    readonly projectBId: string;
  };
  readonly tenantC: {
    readonly tenantId: string;
    readonly tenantName: string;
  };
  readonly tenantB: { readonly tenantId: string; readonly adminUserId: string; readonly projectId: string };
  readonly members: {
    readonly plainProjectMemberId: string;
    readonly chiefProjectMemberId: string;
  };
  readonly users: {
    readonly multi: { readonly id: string; readonly phone: string };
    readonly extOwner: { readonly id: string; readonly phone: string; readonly memberId: string };
    readonly extAuthority: { readonly id: string; readonly phone: string };
    readonly extContractor: { readonly id: string; readonly phone: string };
    readonly readonlyInspector: { readonly id: string; readonly phone: string };
    readonly inspectorStaff: { readonly id: string; readonly phone: string };
    readonly plainUser: { readonly id: string; readonly phone: string };
    readonly chief: { readonly id: string; readonly phone: string };
    readonly safetySupervisor: { readonly id: string; readonly phone: string };
    readonly specialUser: { readonly id: string; readonly phone: string };
    readonly otherTenantAdmin: { readonly id: string; readonly phone: string };
    readonly platformAdmin: { readonly id: string; readonly phone: string };
  };
}

export async function seedAccessFixture(db: Db): Promise<AccessFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const readonlyRoleId = await findRoleIdByCode(db, 'company_readonly');
  const specialRoleId = await findRoleIdByCode(db, 'company_special');

  const multiUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-多公司（演示）',
    passwordHash,
  });
  const extOwnerUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-建设单位外部（演示）',
    passwordHash,
  });
  const extAuthorityUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-主管部门外部（演示）',
    passwordHash,
  });
  const extContractorUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-施工单位外部（演示）',
    passwordHash,
  });
  const readonlyUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-只读监理员（演示）',
    passwordHash,
  });
  const plainUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-普通专监（演示）',
    passwordHash,
  });
  const chiefUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总监（演示）',
    passwordHash,
  });
  const safetyUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-安监专监（演示）',
    passwordHash,
  });
  const inspectorStaffUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-普通监理员（演示）',
    passwordHash,
  });
  const specialUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-特殊用户（演示）',
    passwordHash,
  });
  const otherAdmin = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-他租户管理（演示）',
    passwordHash,
  });
  const platformAdmin = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-平台管理员（演示）',
    passwordHash,
  });
  // 纯平台号：只置标记，不挂任何 tenant_members。
  await db.query(`UPDATE users SET is_platform_admin = TRUE WHERE id = $1`, [platformAdmin.id]);

  const ownerA = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-租户甲主管理（演示）',
    passwordHash,
  });
  const tenantAName = `测试-租户甲（演示）-${Date.now()}`;
  const tenantA = await createTenant(db, tenantAName);
  await provisionTenantOwnerMember(db, {
    tenantId: tenantA.id,
    userId: ownerA.id,
    adminRoleId,
  });
  await addTenantMember(db, tScope(tenantA.id), {

    userId: multiUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const readonlyStaff = await addTenantMember(db, tScope(tenantA.id), {

    userId: readonlyUser.id,
    kind: 'staff',
    roleId: readonlyRoleId,
  });
  const plainStaff = await addTenantMember(db, tScope(tenantA.id), {

    userId: plainUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const chiefStaff = await addTenantMember(db, tScope(tenantA.id), {

    userId: chiefUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const safetyStaff = await addTenantMember(db, tScope(tenantA.id), {

    userId: safetyUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const inspectorStaff = await addTenantMember(db, tScope(tenantA.id), {

    userId: inspectorStaffUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const specialStaff = await addTenantMember(db, tScope(tenantA.id), {

    userId: specialUser.id,
    kind: 'staff',
    roleId: specialRoleId,
  });

  const projectA = await createProject(db, tScope(tenantA.id), {

    code: '测试-PRJ-A',
    name: '测试-项目甲（演示）',
    startDate: '2026-01-01',
  });
  const projectB = await createProject(db, tScope(tenantA.id), {

    code: '测试-PRJ-B',
    name: '测试-项目乙（演示）',
    startDate: '2026-02-01',
  });

  const partyOwner = await createParty(db, tScope(tenantA.id), {

    type: 'owner',
    name: '测试-建设单位（演示）',
  });
  const partyAuthority = await createParty(db, tScope(tenantA.id), {

    type: 'authority',
    name: '测试-主管部门（演示）',
  });
  const partyContractor = await createParty(db, tScope(tenantA.id), {

    type: 'contractor',
    name: '测试-施工单位（演示）',
  });
  await linkPartyToProject(db, pScope(tenantA.id, projectA.id), partyOwner.id);
  await linkPartyToProject(db, pScope(tenantA.id, projectA.id), partyAuthority.id);
  await linkPartyToProject(db, pScope(tenantA.id, projectA.id), partyContractor.id);

  const extOwnerMember = await addTenantMember(db, tScope(tenantA.id), {

    userId: extOwnerUser.id,
    kind: 'external',
    partyId: partyOwner.id,
  });
  const extAuthorityMember = await addTenantMember(db, tScope(tenantA.id), {

    userId: extAuthorityUser.id,
    kind: 'external',
    partyId: partyAuthority.id,
  });
  const extContractorMember = await addTenantMember(db, tScope(tenantA.id), {

    userId: extContractorUser.id,
    kind: 'external',
    partyId: partyContractor.id,
  });

  const chiefPm = await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: chiefStaff.id,
    position: 'chief_supervisor',
  });
  const plainPm = await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: plainStaff.id,
    position: 'prof_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: readonlyStaff.id,
    position: 'inspector',
  });
  await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: safetyStaff.id,
    position: 'safety_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: inspectorStaff.id,
    position: 'inspector',
  });
  await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: extOwnerMember.id,
    position: 'external',
  });
  await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: extAuthorityMember.id,
    position: 'external',
  });
  await addProjectMember(db, pScope(tenantA.id, projectA.id), {

    tenantMemberId: extContractorMember.id,
    position: 'external',
  });
  await addProjectMember(db, pScope(tenantA.id, projectB.id), {

    tenantMemberId: specialStaff.id,
    position: 'inspector',
  });

  const tenantB = await createTenant(db, `测试-租户乙（演示）-${Date.now() + 1}`);
  await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: otherAdmin.id,
    adminRoleId,
  });
  const projectOther = await createProject(db, tScope(tenantB.id), {

    code: '测试-PRJ-乙',
    name: '测试-他租户项目（演示）',
    startDate: '2026-03-01',
  });

  const tenantCName = `测试-租户丙（演示）-${Date.now() + 2}`;
  const tenantC = await createTenant(db, tenantCName);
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
  await addTenantMember(db, tScope(tenantC.id), {

    userId: multiUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  return {
    tenantA: {
      tenantId: tenantA.id,
      tenantName: tenantAName,
      ownerUserId: ownerA.id,
      ownerPhone: ownerA.phone,
      projectAId: projectA.id,
      projectBId: projectB.id,
    },
    tenantC: {
      tenantId: tenantC.id,
      tenantName: tenantCName,
    },
    tenantB: {
      tenantId: tenantB.id,
      adminUserId: otherAdmin.id,
      projectId: projectOther.id,
    },
    members: {
      plainProjectMemberId: plainPm.id,
      chiefProjectMemberId: chiefPm.id,
    },
    users: {
      multi: { id: multiUser.id, phone: multiUser.phone },
      extOwner: { id: extOwnerUser.id, phone: extOwnerUser.phone, memberId: extOwnerMember.id },
      extAuthority: { id: extAuthorityUser.id, phone: extAuthorityUser.phone },
      extContractor: { id: extContractorUser.id, phone: extContractorUser.phone },
      readonlyInspector: { id: readonlyUser.id, phone: readonlyUser.phone },
      inspectorStaff: { id: inspectorStaffUser.id, phone: inspectorStaffUser.phone },
      plainUser: { id: plainUser.id, phone: plainUser.phone },
      chief: { id: chiefUser.id, phone: chiefUser.phone },
      safetySupervisor: { id: safetyUser.id, phone: safetyUser.phone },
      specialUser: { id: specialUser.id, phone: specialUser.phone },
      otherTenantAdmin: { id: otherAdmin.id, phone: otherAdmin.phone },
      platformAdmin: { id: platformAdmin.id, phone: platformAdmin.phone },
    },
  };
}

export async function loginToken(
  app: { inject: (opts: { method: string; url: string; payload?: unknown; headers?: Record<string, string> }) => Promise<{ statusCode: number; json: () => { token?: string } }> },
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