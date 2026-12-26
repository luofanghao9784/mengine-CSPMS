import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import type { PartyType } from './types.ts';

// 只核对本人发起的重置事件。重置前后比较事件编号，既不读取口令，也不把旧的强制改密状态算成新操作。
export async function readResetMarker(
  db: Db, scope: TenantScope | PlatformAdminScope, actor: string, memberId: string,
  contact?: { partyId: string; type: PartyType; tenantId: string },
) {
  const tenantId = scope.kind === 'tenant' ? scope.tenantId : contact?.tenantId;
  const result = await db.query<{ id: string }>(
    `SELECT e.id FROM auth_events e
     JOIN users u ON u.id = e.target_user_id
     JOIN tenant_members m ON m.user_id = u.id
     JOIN tenants t ON t.id = m.tenant_id
     LEFT JOIN roles r ON r.id = m.role_id
     LEFT JOIN parties p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE e.actor_user_id = $1 AND e.event_type = 'password_reset' AND m.id = $2
       AND u.must_change_password AND u.is_active AND NOT u.is_platform_admin AND u.id <> $1
       AND m.is_active AND m.deleted_at IS NULL AND t.is_active
       AND ($3::uuid IS NULL OR m.tenant_id = $3)
       AND (($4::uuid IS NULL AND m.kind = 'staff' AND m.party_id IS NULL
             AND ($3::uuid IS NOT NULL OR m.is_owner OR r.code = 'company_admin'))
         OR (m.kind = 'external' AND m.party_id = $4 AND p.type = $5 AND p.deleted_at IS NULL))
     ORDER BY e.created_at DESC, e.id DESC LIMIT 1`,
    [actor, memberId, tenantId ?? null, contact?.partyId ?? null, contact?.type ?? null],
  );
  return { marker: result.rows[0]?.id ?? null };
}

export async function readProjectVerification(
  db: Db, scope: ProjectScope, operation: string, ids: string[], actor: string, canUpdateAny: boolean,
) {
  const target = [scope.tenantId, scope.projectId, ids[0], actor];
  if (operation === 'instant_decide') {
    const result = await db.query<{ decision: string; eventId: string | null }>(
      `SELECT f.approval_status AS decision, e.id AS "eventId"
       FROM notice_contact_forms f
       JOIN approval_logs a ON a.tenant_id=f.tenant_id AND a.project_id=f.project_id
         AND a.target_type='notice_contact_form' AND a.target_id=f.id AND a.decision=f.approval_status
       LEFT JOIN project_events e ON e.tenant_id=f.tenant_id AND e.project_id=f.project_id
         AND e.source_id=f.id AND e.source_type=f.kind
       WHERE f.tenant_id=$1 AND f.project_id=$2 AND f.id=$3 AND a.decided_by_user_id=$4`,
      target,
    );
    return result.rows[0] ?? null;
  }
  if (operation === 'record_upload' || operation === 'record_attachment_delete') {
    const result = await db.query(
      `SELECT id, slot, size_bytes::int AS "sizeBytes", file_name AS "fileName"
       FROM record_attachments WHERE tenant_id=$1 AND project_id=$2 AND id=$3 AND uploaded_by_user_id=$4`,
      target,
    );
    return { file: result.rows[0] ?? null };
  }
  if (operation === 'hazard_upload' || operation === 'hazard_upload_delete' || operation === 'archive_delete') {
    const result = await db.query(
      `SELECT f.id, f.folder_code AS "folderCode", f.size_bytes::int AS "sizeBytes", f.file_name AS "fileName",
              (s.document_file_id IS NOT NULL) AS staged
       FROM document_files f
       LEFT JOIN hazard_upload_staging s ON s.tenant_id=f.tenant_id AND s.project_id=f.project_id
         AND s.document_file_id=f.id AND s.uploaded_by_user_id=$4
       WHERE f.tenant_id=$1 AND f.project_id=$2 AND f.id=$3 AND f.uploaded_by_user_id=$4`,
      target,
    );
    return { file: result.rows[0] ?? null };
  }
  // 不依赖默认列表的日期、分组和页码。表名只来自固定映射，编号作为绑定参数传入。
  const table = operation === 'records_delete' ? 'daily_records'
    : operation === 'weekly_delete' ? 'weekly_reports' : operation === 'monthly_delete' ? 'monthly_reports' : null;
  if (!table) return null;
  const result = await db.query<{ remaining: number }>(
    `SELECT count(*)::int AS remaining FROM ${table}
     WHERE tenant_id=$1 AND project_id=$2 AND id=ANY($3::uuid[]) AND ($4::boolean OR created_by_user_id=$5)`,
    [scope.tenantId, scope.projectId, ids, canUpdateAny, actor],
  );
  return { remaining: result.rows[0]!.remaining };
}
