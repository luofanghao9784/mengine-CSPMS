import { statfs } from 'node:fs/promises';

import type { Db } from './db.ts';
import { audit } from './platform-system.ts';

export async function recordIncident(db: Db, source: string, area: string, tenantId?: string) {
  await db.query(
    `INSERT INTO platform_incidents(source,area,tenant_id,customer)
     VALUES ($1,$2,$3,(SELECT name FROM tenants WHERE id=$3))
     ON CONFLICT (source,coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE resolved_at IS NULL
     DO UPDATE SET occurrences=platform_incidents.occurrences+1,last_at=clock_timestamp(),revision=gen_random_uuid()`,
    [source, area, tenantId],
  );
}

async function operator(tx: Db, userId: string, version: number) {
  const result = await tx.query<{ name: string }>(
    `SELECT display_name AS name FROM users WHERE id=$1 AND is_platform_admin AND is_active
       AND coalesce(platform_role,'admin') IN ('admin','maintenance') AND token_version=$2 FOR SHARE`,
    [userId, version],
  );
  return result.rows[0]?.name;
}

export async function handleIncident(db: Db, userId: string, version: number, id: string,
  input: { action: 'start'; revision: string } | { action: 'resolve'; revision: string; verification: string }) {
  return db.transaction(async (tx) => {
    const name = await operator(tx, userId, version);
    if (!name) return false;
    const result = await tx.query(
      `SELECT area,customer,handler_id,monitor_failure FROM platform_incidents
       WHERE id=$1 AND revision=$2 AND resolved_at IS NULL FOR UPDATE`, [id, input.revision],
    );
    const issue = result.rows[0];
    if (!issue) return false;
    const target = [issue.customer, issue.area].filter(Boolean).join(' · ');
    if (input.action === 'start') {
      if (issue.handler_id) return false;
      await tx.query(
        `UPDATE platform_incidents SET handler_id=$2,handler=$3,started_at=clock_timestamp(),
         revision=gen_random_uuid() WHERE id=$1`, [id, userId, name],
      );
      await audit(tx, userId, { action: '开始处理', target, targetId: id });
    } else {
      if (!issue.handler_id || issue.monitor_failure != null) return false;
      await tx.query(
        `UPDATE platform_incidents SET resolved_at=clock_timestamp(),verification=$2,
         revision=gen_random_uuid() WHERE id=$1`, [id, input.verification],
      );
      await audit(tx, userId, { action: '验证恢复', target, targetId: id, detail: input.verification });
    }
    return true;
  });
}

export async function readHealth(db: Db, resolved: boolean, page: number) {
  const result = await db.query(
    `WITH matching AS (
       SELECT id,revision,area,customer,first_at AS "firstAt",last_at AS "lastAt",occurrences,handler,
              started_at AS "startedAt",resolved_at AS "resolvedAt",i.verification,
              coalesce(callback.review_on,report.review_on) AS "reviewOn",
              CASE WHEN callback.incident_id IS NOT NULL THEN 'returned'
                   WHEN callback.outcome='scheduled' THEN 'scheduled'
                   WHEN callback.outcome IS NOT NULL THEN 'verified' END AS "callbackState",
              previous.verification AS "previousVerification",
              monitor_failure IS NOT NULL AS automatic,
              CASE WHEN monitor_failure IS NOT NULL THEN monitor_failure
                   WHEN source LIKE 'followup:%' THEN report.technical_summary WHEN source LIKE 'check:%' THEN (
                SELECT detail FROM platform_checks c WHERE c.area=i.area AND c.checked_at<=i.first_at ORDER BY c.id DESC LIMIT 1
              ) END AS reported,
              CASE WHEN resolved_at IS NOT NULL AND monitor_failure IS NOT NULL THEN '系统'
                   WHEN resolved_at IS NOT NULL THEN (
                SELECT actor_name FROM platform_audit a WHERE a.target_id=i.id AND a.action='验证恢复' ORDER BY a.id DESC LIMIT 1
              ) END AS verifier
       FROM platform_incidents i
       LEFT JOIN LATERAL (
         SELECT f.technical_summary,f.review_on,f.callback_incident_id FROM tenant_followups f
         WHERE f.incident_id=i.id AND f.tenant_id=i.tenant_id
       ) report ON true
       LEFT JOIN LATERAL (
         SELECT prior.verification FROM platform_incidents prior
         WHERE prior.id=report.callback_incident_id AND prior.tenant_id=i.tenant_id
       ) previous ON true
       LEFT JOIN LATERAL (
         SELECT f.incident_id,f.outcome,f.review_on FROM tenant_followups f
         WHERE f.callback_incident_id=i.id AND f.tenant_id=i.tenant_id ORDER BY f.created_at DESC,f.id DESC LIMIT 1
       ) callback ON true
       WHERE (resolved_at IS NOT NULL)=$1
     ), slice AS (
       SELECT * FROM matching ORDER BY coalesce("resolvedAt","lastAt") DESC,id LIMIT 10 OFFSET $2
     )
     SELECT now() AS at,(SELECT count(*)::int FROM login_attempts WHERE key_type='phone' AND locked_until>now()) AS locked,
       (SELECT count(*)::int FROM office_edit_rooms WHERE failed) AS "saveFailures",
       (SELECT count(*)::int FROM platform_incidents WHERE resolved_at IS NULL) AS open,
       (SELECT json_object_agg(target, json_build_object(
          'state', CASE WHEN checked_at < now() - interval '3 minutes' THEN 'stale' ELSE state END,
          'checkedAt', checked_at, 'latency', latency_ms, 'backupAt', backup_at, 'bytes', backup_bytes,
          'verifiedAt', verified_at, 'restoreFailed', restore_failed,
          'attachmentCount', attachment_count, 'attachmentBytes', attachment_bytes
        )) FROM platform_monitors) AS monitors,
       (SELECT json_build_object('enabled', enabled, 'pending', pending, 'lastSentAt', last_sent_at,
          'stale', updated_at < now() - interval '3 minutes') FROM platform_alert_delivery) AS delivery,
       (SELECT count(*)::int FROM matching) AS total,
       (SELECT coalesce(json_agg(slice ORDER BY coalesce("resolvedAt","lastAt") DESC,id),'[]') FROM slice) AS items`, [resolved, (page - 1) * 10],
  );
  return result.rows[0];
}

export async function readStorage(db: Db, directory: string, page: number, query: string) {
  // 同一存储键可能同时用于发文、换版、审批快照，仅按现存索引计一次。
  const result = await db.query(
    `WITH objects AS (
       SELECT tenant_id,storage_key,size_bytes,created_at FROM document_files
       UNION ALL SELECT tenant_id,storage_key,size_bytes,created_at FROM record_attachments
       UNION ALL SELECT tenant_id,storage_key,size_bytes,created_at FROM approval_attachment_history
       UNION ALL SELECT tenant_id,storage_key,size_bytes,created_at FROM project_event_attachments
       UNION ALL SELECT tenant_id,storage_key,size_bytes,created_at FROM site_photos
       UNION ALL SELECT NULL,storage_key,size_bytes,created_at FROM platform_knowledge_files
       UNION ALL SELECT NULL,storage_key,size_bytes,issued_at FROM platform_knowledge_issues
     ), files AS (
       SELECT tenant_id,storage_key,max(size_bytes) AS bytes,min(created_at) AS at
       FROM objects GROUP BY tenant_id,storage_key
     ), totals AS (
       SELECT tenant_id,count(*) AS files,sum(bytes) AS bytes,
              coalesce(sum(bytes) FILTER (WHERE at>=now()-interval '7 days'),0) AS recent,
              coalesce(sum(bytes) FILTER (WHERE at>=now()-interval '14 days' AND at<now()-interval '7 days'),0) AS prior
       FROM files GROUP BY tenant_id
     ), owners AS (
       SELECT id,name FROM tenants UNION ALL SELECT NULL,'平台知识库'
     ), grouped AS (
       SELECT id,name,coalesce(files,0) AS files,coalesce(bytes,0) AS bytes,
              coalesce(recent,0) AS recent,coalesce(prior,0) AS prior,
              coalesce(recent>=104857600 AND recent>=prior*2,false) AS growth
       FROM owners LEFT JOIN totals ON owners.id IS NOT DISTINCT FROM totals.tenant_id
       WHERE strpos(lower(name),lower($1))>0
     ), slice AS (
       SELECT * FROM grouped ORDER BY growth DESC,bytes DESC,name,id LIMIT 10 OFFSET $2
     )
     SELECT coalesce(sum(files),0)::float8 AS files,coalesce(sum(bytes),0)::float8 AS bytes,
        coalesce(sum(recent),0)::float8 AS recent,(SELECT count(*)::int FROM grouped) AS total,
        (SELECT coalesce(json_agg(slice ORDER BY growth DESC,bytes DESC,name,id),'[]') FROM slice) AS items
     FROM totals`,
    [query, (page - 1) * 10],
  );
  const disk = await statfs(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'EACCES') return null;
    throw error;
  });
  return { ...result.rows[0], free: disk ? disk.bavail * disk.bsize : null, capacity: disk ? disk.blocks * disk.bsize : null };
}
