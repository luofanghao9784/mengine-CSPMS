/**
 * F-91-1 平台用户名册的行级操作规则（纯函数，不访问数据库）。
 *
 * 一行 = 一个公司内部员工成员关系。规则只依据调用方读到的行快照和
 * 「该用户在其他公司是否是公司管理员/主管理员」判断，不依赖请求里的角色、
 * 租户头或前端按钮；后续写接口复用同一函数，并在写入事务里重新读取状态复核。
 */

/** 三档可在本页编辑的普通公司角色；`company_admin` 单独按管理员行处理。 */
export const PLATFORM_USER_EDITABLE_ROLE_CODES = [
  'company_special',
  'company_user',
  'company_readonly',
] as const;

export interface PlatformUserTargetSnapshot {
  /** 该成员关系绑定的角色代码；无角色时传 `null`。 */
  readonly roleCode: string | null;
  /** 是否该公司的首任主管理员（`tenant_members.is_owner`）。 */
  readonly isOwner: boolean;
  /** 该成员关系是否启用。 */
  readonly memberActive: boolean;
  /** 该全局用户是否启用。 */
  readonly userActive: boolean;
  /** 所属公司是否启用。 */
  readonly tenantActive: boolean;
  /** 该用户在其他公司是否存在公司管理员/主管理员成员关系。 */
  readonly adminInOtherCompany: boolean;
}

export interface PlatformUserCapabilities {
  readonly canEdit: boolean;
  readonly canEditGlobalProfile: boolean;
  readonly canToggle: boolean;
  readonly canDelete: boolean;
  readonly canResetPassword: boolean;
}

/** 后续写接口按动作名复用同一判断，避免各自重写角色与状态条件。 */
export const PLATFORM_USER_ACTIONS = [
  'edit',
  'editGlobalProfile',
  'toggle',
  'delete',
  'resetPassword',
] as const;

export type PlatformUserAction = (typeof PLATFORM_USER_ACTIONS)[number];

export interface PlatformUserTargetActions {
  readonly capabilities: PlatformUserCapabilities;
  readonly actions: readonly PlatformUserAction[];
}

const NONE: PlatformUserCapabilities = {
  canEdit: false,
  canEditGlobalProfile: false,
  canToggle: false,
  canDelete: false,
  canResetPassword: false,
};

function allActive(snapshot: PlatformUserTargetSnapshot): boolean {
  return snapshot.memberActive && snapshot.userActive && snapshot.tenantActive;
}

function isEditableRole(roleCode: string | null): boolean {
  return (
    roleCode !== null &&
    (PLATFORM_USER_EDITABLE_ROLE_CODES as readonly string[]).includes(roleCode)
  );
}

/**
 * 计算一行可做的动作。
 *
 * - 公司管理员（含主管理员）：只可能重置密码，且目标成员、用户、公司均启用；其余全 false。
 * - 三档普通角色且不是主管理员：可编辑、可启停；删除仅在成员关系仍启用时开放；
 *   其他公司有管理员/主管理员时不允许借普通行改全局资料；不允许重置密码。
 * - 其他角色或没有角色：全部 false。
 */
export function platformUserCapabilities(
  snapshot: PlatformUserTargetSnapshot,
): PlatformUserCapabilities {
  if (snapshot.roleCode === 'company_admin' || snapshot.isOwner) {
    return {
      ...NONE,
      canResetPassword: allActive(snapshot),
    };
  }

  if (isEditableRole(snapshot.roleCode) && !snapshot.isOwner) {
    return {
      canEdit: true,
      canEditGlobalProfile: !snapshot.adminInOtherCompany,
      canToggle: true,
      canDelete: snapshot.memberActive,
      canResetPassword: false,
    };
  }

  return { ...NONE };
}

function actionAllowed(
  capabilities: PlatformUserCapabilities,
  action: PlatformUserAction,
): boolean {
  switch (action) {
    case 'edit':
      return capabilities.canEdit;
    case 'editGlobalProfile':
      return capabilities.canEditGlobalProfile;
    case 'toggle':
      return capabilities.canToggle;
    case 'delete':
      return capabilities.canDelete;
    case 'resetPassword':
      return capabilities.canResetPassword;
  }
}

/** 「该目标可做哪些动作」：写接口可直接按动作名判断，并与能力位保持一致。 */
export function platformUserTargetActions(
  snapshot: PlatformUserTargetSnapshot,
): PlatformUserTargetActions {
  const capabilities = platformUserCapabilities(snapshot);
  return {
    capabilities,
    actions: PLATFORM_USER_ACTIONS.filter((action) => actionAllowed(capabilities, action)),
  };
}

export function platformUserCan(
  snapshot: PlatformUserTargetSnapshot,
  action: PlatformUserAction,
): boolean {
  return actionAllowed(platformUserCapabilities(snapshot), action);
}