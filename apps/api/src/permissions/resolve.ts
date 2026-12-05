import type { ProjectRoleCode, TenantRoleCode } from '@mengine/shared';

import type { Db } from '../data/db.ts';
import { findProjectByIdGlobal } from '../data/projects.ts';
import { findActiveProjectMemberForUser } from '../data/project-access.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { findUserById } from '../data/users.ts';
import { effectiveProjectPermissions } from './effective-project-permissions.ts';
import { tenantPermissionsForMember } from './tenant-permissions.ts';

export interface TenantAccess {
  readonly tenantId: string;
  readonly memberId: string;
  readonly kind: 'staff' | 'external';
  readonly role: string | null;
  readonly isOwner: boolean;
  readonly permissions: readonly string[];
}

export type ProjectAccessVia = 'member' | 'company_admin';

export interface ProjectAccess {
  readonly projectId: string;
  readonly tenantId: string;
  readonly tenantMemberId: string;
  readonly via: ProjectAccessVia;
  readonly role: string | null;
  readonly position: string | null;
  readonly permissions: readonly string[];
}

export async function resolveTenantAccess(
  db: Db,
  userId: string,
  tenantId: string,
): Promise<TenantAccess | null> {
  const user = await findUserById(db, userId);
  if (user === null || !user.isActive) {
    return null;
  }

  const member = await findActiveTenantMemberForUser(db, userId, tenantId);
  if (member === null) {
    return null;
  }

  const permissions = tenantPermissionsForMember(member.kind, member.roleCode);
  return {
    tenantId: member.tenantId,
    memberId: member.id,
    kind: member.kind,
    role: member.roleCode,
    isOwner: member.isOwner,
    permissions,
  };
}

export async function resolveProjectAccess(
  db: Db,
  userId: string,
  projectId: string,
): Promise<ProjectAccess | null> {
  const user = await findUserById(db, userId);
  if (user === null || !user.isActive) {
    return null;
  }

  const project = await findProjectByIdGlobal(db, projectId);
  if (project === null) {
    return null;
  }

  const tenantMember = await findActiveTenantMemberForUser(db, userId, project.tenantId);
  if (tenantMember === null) {
    return null;
  }

  const projectMember = await findActiveProjectMemberForUser(db, userId, projectId);

  const tenantRoleCode =
    tenantMember.kind === 'staff' && tenantMember.roleCode !== null
      ? (tenantMember.roleCode as TenantRoleCode)
      : null;

  const isActiveProjectMember = projectMember !== null;
  const isExternalMember = tenantMember.kind === 'external';

  const effective = effectiveProjectPermissions({
    accessAllowed: true,
    tenantRoleCode,
    projectRoleCode:
      projectMember?.roleCode !== undefined
        ? (projectMember.roleCode as ProjectRoleCode)
        : null,
    isActiveProjectMember,
    isExternalMember,
    externalPartyType: projectMember?.partyType ?? null,
    externalPartyAccess: projectMember?.partyAccess ?? null,
  });

  if (effective === null) {
    return null;
  }

  const via: ProjectAccessVia = isActiveProjectMember ? 'member' : 'company_admin';

  return {
    projectId: project.id,
    tenantId: project.tenantId,
    tenantMemberId: tenantMember.id,
    via,
    role: projectMember?.roleCode ?? null,
    position: projectMember?.position ?? null,
    permissions: effective,
  };
}