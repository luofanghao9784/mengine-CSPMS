import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import { PLATFORM_USER_EDITABLE_ROLE_CODES } from './platform-user-policy.ts';
import { findRoleIdByCode } from './tenant-members.ts';
import { createUser, setUserActive } from './users.ts';

/**
 * F-91-2 平台管理员在选定公司创建全新用户的数据写入。
 *
 * 「一行 = 一个公司内部员工成员关系」。平台没有 `TenantScope`，因此这里不调用
 * `addTenantMember`、不伪造公司范围对象，而是用窄的
 * `PlatformAdminScope` 声明调用来源，并在同一事务里：
 *   1. 锁目标公司行并复核存在且启用；
 *   2. 创建全新 `users`（必须改密、不接收请求里的口令/平台标记/owner）；
 *      选停用时同一事务把新账号也写成停用，避免「成员停用但账号仍可登录」；
 *   3. 写姓名之外的证件尾号；
 *   4. 直接写入该公司的 `staff` 成员关系（固定非主管理员、`party_id NULL`）。
 *
 * 手机号不做「先查再分支」：并发与各种占用方统一由 `users_phone_key` 兜底，
 * 命中该约束才转为对外冲突；其他唯一约束照常抛出，不误报成手机号冲突。
 */

export type PlatformCreatableRoleCode = (typeof PLATFORM_USER_EDITABLE_ROLE_CODES)[number];

export interface CreatePlatformUserInput {
  readonly tenantId: string;
  readonly phone: string;
  readonly name: string;
  readonly roleCode: PlatformCreatableRoleCode;
  /** 可选的身份证后 6 位；`null` 表示不保存。 */
  readonly idCardLast6: string | null;
  /**
   * 成员关系是否启用。停用时成员关系与账号在同一事务内一起停用：
   * 新账号只有这一条成员关系，等价于「没有任何其他可用归属」，账号不可登录。
   */
  readonly isActive: boolean;
  /** 已哈希的一次性口令；明文只在路由层生成并一次性返回，不得进入本层。 */
  readonly passwordHash: string;
}

export interface CreatedPlatformUser {
  readonly memberId: string;
}

export type CreatePlatformUserOutcome =
  | { readonly kind: 'created'; readonly member: CreatedPlatformUser }
  | { readonly kind: 'tenantNotFound' }
  | { readonly kind: 'tenantInactive' }
  | { readonly kind: 'phoneExists' };

function isUniqueViolationError(error: unknown): error is {
  readonly code: '23505';
  readonly constraint?: unknown;
  readonly message?: unknown;
} {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === '23505'
  );
}

/** 只按约束名判断手机号全局唯一冲突；不读取 pg DETAIL（可能含电话明文）。 */
function isUsersPhoneUniqueViolation(error: {
  readonly constraint?: unknown;
  readonly message?: unknown;
}): boolean {
  if (error.constraint === 'users_phone_key') {
    return true;
  }
  return typeof error.message === 'string' && error.message.includes('users_phone_key');
}

export async function createPlatformUser(
  db: Db,
  scope: PlatformAdminScope,
  input: CreatePlatformUserInput,
): Promise<CreatePlatformUserOutcome> {
  // 平台写动作跨越所有公司；范围参数只声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  try {
    return await db.transaction(async (tx) => {
      // FOR SHARE 与公司启停/删除的 FOR UPDATE 互斥：提交前公司保持校验时的状态，
      // 不会出现「刚校验启用、写入时公司已停用」的孤立创建。
      const tenant = await tx.query<{ is_active: boolean }>(
        `SELECT is_active FROM tenants WHERE id = $1 FOR SHARE`,
        [input.tenantId],
      );
      const tenantRow = tenant.rows[0];
      if (tenantRow === undefined) {
        return { kind: 'tenantNotFound' } as const;
      }
      if (!tenantRow.is_active) {
        return { kind: 'tenantInactive' } as const;
      }

      const roleId = await findRoleIdByCode(tx, input.roleCode);
      const user = await createUser(tx, {
        phone: input.phone,
        displayName: input.name,
        passwordHash: input.passwordHash,
        mustChangePassword: true,
      });
      if (input.idCardLast6 !== null) {
        await tx.query(`UPDATE users SET id_card_last6 = $2 WHERE id = $1`, [
          user.id,
          input.idCardLast6,
        ]);
      }

      // 选停用创建时，新账号只有下面这一条成员关系且随创建停用，等价于没有可用归属；
      // 无可用归属时账号一并停用，登录等认证闸门只看 users.is_active。
      if (!input.isActive) {
        await setUserActive(tx, user.id, false);
      }

      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner, party_id, is_active)
         VALUES ($1, $2, 'staff', $3, FALSE, NULL, $4)
         RETURNING id`,
        [input.tenantId, user.id, roleId, input.isActive],
      );
      const memberId = inserted.rows[0]?.id;
      if (memberId === undefined) {
        throw new Error('创建平台用户失败：没有返回成员行');
      }
      return { kind: 'created', member: { memberId } } as const;
    });
  } catch (error) {
    if (isUniqueViolationError(error) && isUsersPhoneUniqueViolation(error)) {
      return { kind: 'phoneExists' };
    }
    throw error;
  }
}

