import { redactPhone, type ProjectPermissionCode, type ProjectRoleCode } from '@mengine/shared';

import type { Db } from '../data/db.ts';
import { listActiveProjectMembershipsForUser } from '../data/project-access.ts';
import { listActiveTenantMembershipsForUser } from '../data/tenant-access.ts';
import { findUserById } from '../data/users.ts';
import { computeLanding } from './compute-landing.ts';
import { effectiveProjectPermissions } from './effective-project-permissions.ts';
import { listVisibleProjects, scopeFromActiveMembership } from './scope.ts';
import { tenantPermissionsForMember } from './tenant-permissions.ts';

export interface MeUser {
  readonly id: string;
  readonly displayName: string;
  readonly phoneMasked: string;
  readonly isPlatformAdmin: boolean;
  /** F-94：为 true 时前端进入强制改密页，守卫只放行改密/登出/me。 */
  readonly mustChangePassword: boolean;
}

export interface MeTenant {
  readonly tenantId: string;
  readonly tenantName: string;
  readonly kind: 'staff' | 'external';
  readonly role: string | null;
  readonly isOwner: boolean;
  readonly permissions: readonly string[];
}

export interface MeProject {
  readonly projectId: string;
  readonly tenantId: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
  readonly via: 'member' | 'company_admin';
  readonly role: string | null;
  readonly position: string | null;
}

export interface MeResponse {
  readonly user: MeUser;
  readonly tenants: readonly MeTenant[];
  readonly projects: readonly MeProject[];
  readonly landing: { readonly path: string };
}

export async function buildMeResponse(db: Db, userId: string): Promise<MeResponse | null> {
  const user = await findUserById(db, userId);
  if (user === null || !user.isActive) {
    return null;
  }

  const memberships = await listActiveTenantMembershipsForUser(db, userId);
  const tenants: MeTenant[] = memberships.map((m) => ({
    tenantId: m.tenantId,
    tenantName: m.tenantName,
    kind: m.kind,
    role: m.roleCode,
    isOwner: m.isOwner,
    permissions: [...tenantPermissionsForMember(m.kind, m.roleCode)],
  }));

  const memberProjects = await listActiveProjectMembershipsForUser(db, userId);
  const projectById = new Map<string, MeProject>();
  const projectPermissionsById = new Map<string, readonly ProjectPermissionCode[]>();

  for (const entry of memberProjects) {
    if (entry.member.memberKind === 'external') {
      const effective = effectiveProjectPermissions({
        accessAllowed: true,
        tenantRoleCode: null,
        projectRoleCode: entry.member.roleCode as ProjectRoleCode,
        isActiveProjectMember: true,
        isExternalMember: true,
        externalPartyType: entry.member.partyType,
        externalPartyAccess: entry.member.partyAccess,
      });
      if (effective === null || effective.length === 0) {
        continue;
      }
      projectPermissionsById.set(entry.project.id, effective);
    }
    projectById.set(entry.project.id, {
      projectId: entry.project.id,
      tenantId: entry.project.tenantId,
      code: entry.project.code,
      name: entry.project.name,
      status: entry.project.status,
      via: 'member',
      role: entry.member.roleCode,
      position: entry.member.position,
    });
  }

  for (const membership of memberships) {
    // F-97-4：外部账号没有「公司管理员可见项目」这一路径；补充循环必须跳过。
    if (membership.kind === 'external') {
      continue;
    }
    const scope = scopeFromActiveMembership(membership);
    const visible = await listVisibleProjects(db, scope, {
      userId,
      kind: membership.kind,
      roleCode: membership.roleCode,
    });
    for (const project of visible) {
      if (projectById.has(project.id)) {
        continue;
      }
      projectById.set(project.id, {
        projectId: project.id,
        tenantId: project.tenantId,
        code: project.code,
        name: project.name,
        status: project.status,
        via: 'company_admin',
        role: null,
        position: null,
      });
    }
  }

  const projects = [...projectById.values()];

  const landing = computeLanding({
    isPlatformAdmin: user.isPlatformAdmin,
    tenants,
    projects: projects.map((project) => {
      const permissions = projectPermissionsById.get(project.projectId);
      return permissions === undefined
        ? { projectId: project.projectId }
        : { projectId: project.projectId, permissions };
    }),
  });

  return {
    user: {
      id: user.id,
      displayName: user.displayName,
      phoneMasked: redactPhone(user.phone) ?? '***',
      isPlatformAdmin: user.isPlatformAdmin,
      mustChangePassword: user.mustChangePassword,
    },
    tenants,
    projects,
    landing,
  };
}