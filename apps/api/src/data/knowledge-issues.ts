import { access } from 'node:fs/promises';

import { resolveStoragePath, type StagedArchiveFile } from '../files/storage.ts';
import type { TenantScope } from '../permissions/scope.ts';
import { audit } from './platform-system.ts';
import { containsLikePattern } from './archive-search.ts';
import type { Db } from './db.ts';
import { KNOWLEDGE_PLATFORM_FOLDER_CODE } from './knowledge-catalog.ts';
import type { PlatformKnowledgeFileRecord } from './platform-knowledge-files.ts';

export const INBOX = 'platform-inbox';

export class IssueError extends Error {
  readonly status: 403 | 404 | 409;

  constructor(status: 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

const today = "(now() AT TIME ZONE 'Asia/Shanghai')::date";
const readTime = `to_char(r.read_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export async function issueHistory(db: Db, fileId: string) {
  const file = (await db.query<{ revision: string; originalName: string; today: string }>(
    `SELECT sha256 AS revision,original_name AS "originalName",${today} AS today FROM platform_knowledge_files WHERE id=$1 AND folder_code<>$2`,
    [fileId, KNOWLEDGE_PLATFORM_FOLDER_CODE],
  )).rows[0];
  if (!file) throw new IssueError(404, '请选择国标共享目录以外的文件');
  const companies = await db.query<{ id: string; name: string }>(
    'SELECT id,name FROM tenants WHERE is_active ORDER BY name,id',
  );
  const versions = await db.query(
    `SELECT i.id,i.version,i.original_name AS "originalName",i.issued_at AS "issuedAt",
            i.issuer_name AS "issuerName",i.ended_at AS "endedAt",i.ended_by_name AS "endedByName",
            i.end_kind AS "endKind",i.sha256=$2 AS "matchesFile",
            json_agg(json_build_object('tenantId',r.tenant_id,'name',r.tenant_name,
              'readAt',${readTime},'readerName',r.reader_name,'dueOn',r.due_on,
              'addedAt',r.added_at,'sender',r.sender_name,'pending',d.pending,'needsFollowup',d.needs_followup,
              'followups',coalesce((
                SELECT json_agg(json_build_object('id',f.id::text,'at',f.created_at,'actor',u.display_name,
                  'note',f.note,'reviewOn',f.review_on) ORDER BY f.id DESC)
                FROM platform_knowledge_followups f JOIN users u ON u.id=f.actor_id WHERE f.recipient_id=r.id
              ),'[]')) ORDER BY d.needs_followup DESC NULLS LAST, d.pending DESC NULLS LAST,
                r.read_at NULLS FIRST,r.due_on,r.tenant_name,r.id) AS recipients
     FROM platform_knowledge_issues i JOIN platform_knowledge_recipients r ON r.issue_id=i.id
     LEFT JOIN platform_knowledge_delivery d ON d.recipient_id=r.id
     WHERE i.file_id=$1 GROUP BY i.id ORDER BY i.version DESC`,
    [fileId, file.revision],
  );
  return { ...file, companies: companies.rows, versions: versions.rows };
}

type IssueInput = {
  revision: string;
  latestId: string | null;
  replace: boolean;
  tenantIds: string[];
  dueOn?: string;
  recipientCount?: number;
};

interface Replacement {
  staged: StagedArchiveFile;
  originalName: string;
  extension: string;
  mimeType: string;
}

type Writer = { userId: string; tokenVersion: number };

async function lockSource(tx: Db, fileId: string, writer: Writer) {
  const user = (await tx.query<{ name: string; today: string }>(
    `SELECT display_name AS name,${today} AS today FROM users WHERE id=$1 AND is_active AND is_platform_admin
       AND coalesce(platform_role,'admin') IN ('admin','knowledge') AND token_version=$2 FOR SHARE`,
    [writer.userId,writer.tokenVersion],
  )).rows[0];
  if (!user) throw new IssueError(403, '没有发文权限');
  const file = (await tx.query<{ folder: string; sha256: string; storageKey: string; name: string }>(
    'SELECT folder_code AS folder,file_name AS name,sha256,storage_key AS "storageKey" FROM platform_knowledge_files WHERE id=$1 FOR UPDATE',
    [fileId],
  )).rows[0];
  if (!file) throw new IssueError(404, '文件不存在');
  if (file.folder === KNOWLEDGE_PLATFORM_FOLDER_CODE) throw new IssueError(409, '国标目录已对全部公司共享，不能定向发文');
  return { actor: user.name, today: user.today, file };
}

async function checkRecipients(tx: Db, tenantIds: string[], dueOn: string | undefined, today: string) {
  if (dueOn && dueOn < today) throw new IssueError(409, '确认截止日期不能早于今天');
  const companies = await tx.query(
    'SELECT id FROM tenants WHERE id=ANY($1::uuid[]) AND is_active ORDER BY id FOR SHARE', [tenantIds],
  );
  if (!companies.rows.length || companies.rows.length !== tenantIds.length) {
    throw new IssueError(409, '接收公司已停用、不存在或重复，请重新选择');
  }
}

async function checkOriginal(storageDir: string, key: string) {
  try {
    await access(resolveStoragePath(storageDir, key));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new IssueError(409, '原文件缺失，无法发文');
    throw error;
  }
}

export async function publishIssue(
  db: Db, fileId: string, writer: Writer, input: IssueInput, storageDir: string, replacement?: Replacement,
) {
  return db.transaction(async (tx) => {
    const { userId } = writer;
    const { actor, file, today } = await lockSource(tx, fileId, writer);
    const latest = (await tx.query<{ id: string; version: number; active: boolean; sha256: string }>(
      `SELECT id,version,ended_at IS NULL AS active,sha256 FROM platform_knowledge_issues
       WHERE file_id=$1 ORDER BY version DESC LIMIT 1 FOR UPDATE`, [fileId],
    )).rows[0];
    if (file.sha256 !== input.revision || (latest?.id ?? null) !== input.latestId ||
        (latest?.active ?? false) !== input.replace) {
      throw new IssueError(409, '文件或发文状态已变更，请重新打开核对');
    }
    if (latest?.active && latest.sha256 === (replacement?.staged.sha256 ?? file.sha256)) {
      throw new IssueError(409, '文件内容与当前版本相同，请选择新版文件');
    }
    await checkRecipients(tx, input.tenantIds, input.dueOn, today);
    if (latest?.active && input.recipientCount !== undefined) {
      const count = await tx.query('SELECT count(*)::int AS total FROM platform_knowledge_recipients WHERE issue_id=$1', [latest.id]);
      if (count.rows[0]!.total !== input.recipientCount) throw new IssueError(409, '接收范围已变更，请重新核对');
    }
    if (replacement) {
      const { staged, originalName, extension, mimeType } = replacement;
      await tx.query(
        `UPDATE platform_knowledge_files
         SET original_name=$2, extension=$3, mime_type=$4, size_bytes=$5, storage_key=$6, sha256=$7,
             uploaded_by_user_id=$8, created_at=clock_timestamp()
         WHERE id=$1`,
        [fileId, originalName, extension, mimeType, staged.sizeBytes, staged.storageKey, staged.sha256, userId],
      );
    } else {
      await checkOriginal(storageDir, file.storageKey);
    }
    if (latest?.active) {
      await tx.query(
        `UPDATE platform_knowledge_issues SET ended_at=clock_timestamp(),ended_by=$2,
           ended_by_name=$3,end_kind='replaced' WHERE id=$1`, [latest.id, userId, actor],
      );
    }
    const version = (latest?.version ?? 0) + 1;
    const issue = (await tx.query<{ id: string }>(
      `INSERT INTO platform_knowledge_issues
         (file_id,version,file_name,original_name,extension,mime_type,size_bytes,storage_key,sha256,issued_by,issuer_name)
       SELECT id,$2,file_name,original_name,extension,mime_type,size_bytes,storage_key,sha256,$3,$4
       FROM platform_knowledge_files WHERE id=$1 RETURNING id`,
      [fileId, version, userId, actor],
    )).rows[0]!;
    await tx.query(
      `INSERT INTO platform_knowledge_recipients(issue_id,tenant_id,tenant_name,due_on)
       SELECT $1,id,name,$3 FROM tenants WHERE id=ANY($2::uuid[])`, [issue.id, input.tenantIds, input.dueOn],
    );
    await audit(tx,userId,{ action: latest?.active ? '文件换版' : '发布文件', target: file.name, targetId: fileId,
      detail: `第 ${version} 版 · ${input.tenantIds.length} 家` });
    // 校验、写记录都成功后再提交文件。原件移动失败时事务整体回滚，旧版仍然有效。
    if (replacement) await replacement.staged.commit();
    return { id: issue.id, version };
  });
}

export async function withdrawIssue(db: Db, fileId: string, issueId: string, writer: Writer) {
  await db.transaction(async (tx) => {
    const { actor, file } = await lockSource(tx, fileId, writer);
    const result = await tx.query(
      `UPDATE platform_knowledge_issues SET ended_at=clock_timestamp(),ended_by=$3,ended_by_name=$4,end_kind='withdrawn'
       WHERE file_id=$1 AND id=$2 AND ended_at IS NULL`, [fileId, issueId, writer.userId, actor],
    );
    if (!result.rowCount) throw new IssueError(409, '该版本已失效，请重新打开核对');
    await audit(tx,writer.userId,{ action: '撤回发文', target: file.name, targetId: fileId });
  });
}

type DeliveryInput =
  | { action: 'supplement'; tenantIds: string[]; dueOn?: string }
  | { action: 'follow'; tenantId: string; revision: string | null; note: string; reviewOn: string };

export async function updateDelivery(
  db: Db, fileId: string, issueId: string, writer: Writer, input: DeliveryInput, storageDir: string,
) {
  return db.transaction(async (tx) => {
    const { actor, today, file } = await lockSource(tx, fileId, writer);
    const issue = (await tx.query(
      `SELECT version,storage_key FROM platform_knowledge_issues
       WHERE file_id=$1 AND id=$2 AND ended_at IS NULL FOR UPDATE`, [fileId,issueId],
    )).rows[0];
    if (!issue) throw new IssueError(409, '该版本已失效，请重新打开核对');
    const event = { target: file.name, targetId: fileId };
    if (input.action === 'supplement') {
      await checkRecipients(tx, input.tenantIds, input.dueOn, today);
      // 始终使用已发版本的原件，在线编辑后的草稿不随补发流出。
      await checkOriginal(storageDir, issue.storage_key);
      const result = await tx.query(
        `INSERT INTO platform_knowledge_recipients(issue_id,tenant_id,tenant_name,due_on,added_at,added_by,sender_name)
         SELECT $1,id,name,$3,clock_timestamp(),$4,$5 FROM tenants WHERE id=ANY($2::uuid[])
         ON CONFLICT (issue_id,tenant_id) DO NOTHING`,
        [issueId,input.tenantIds,input.dueOn,writer.userId,actor],
      );
      if (result.rowCount !== input.tenantIds.length) throw new IssueError(409, '接收公司已收到此版本，请重新核对');
      await audit(tx,writer.userId,{ ...event, action: '补发文件', detail: `第 ${issue.version} 版 · ${result.rowCount} 家` });
    } else {
      if (input.reviewOn <= today) throw new IssueError(409, '下次跟进须晚于今天');
      const row = (await tx.query(
        `SELECT r.id,r.tenant_name,(SELECT id::text FROM platform_knowledge_followups
           WHERE recipient_id=r.id ORDER BY id DESC LIMIT 1) AS revision
         FROM platform_knowledge_recipients r JOIN tenants t ON t.id=r.tenant_id
         WHERE r.issue_id=$1 AND r.tenant_id=$2 AND t.is_active AND r.read_at IS NULL
         FOR SHARE OF t FOR UPDATE OF r`, [issueId,input.tenantId],
      )).rows[0];
      if (!row || row.revision !== input.revision) throw new IssueError(409, '回执或跟进已变化，请重新核对');
      await tx.query(
        'INSERT INTO platform_knowledge_followups(recipient_id,actor_id,note,review_on) VALUES ($1,$2,$3,$4)',
        [row.id,writer.userId,input.note,input.reviewOn],
      );
      await audit(tx,writer.userId,{ ...event, action: '回执跟进',
        detail: `第 ${issue.version} 版 · ${row.tenant_name} · ${input.reviewOn} 跟进` });
    }
    return { version: issue.version };
  });
}

// 接收范围只从已鉴权的公司上下文获得，发文版本号对应独立文件链接。
const receivedFrom = `FROM platform_knowledge_issues i JOIN platform_knowledge_recipients r ON r.issue_id=i.id
  JOIN tenants t ON t.id=r.tenant_id AND t.is_active
  WHERE r.tenant_id=$1 AND i.ended_at IS NULL`;

const snapshotFields = `i.id,'platform-inbox' AS "folderCode",i.file_name AS "fileName",i.original_name AS "originalName",
    i.extension,i.mime_type AS "mimeType",i.size_bytes::int AS "sizeBytes",i.sha256,i.storage_key AS "storageKey",
    'kb_company' AS publication,ARRAY[]::text[] AS keywords,i.issued_by AS "uploadedByUserId",
    NULL AS "sourceProjectId",i.issued_at AS "updatedAt"`;
const receivedFields = `SELECT ${snapshotFields},coalesce(r.sender_name,i.issuer_name) AS "uploadedByName",
  coalesce(r.added_at,i.issued_at) AS "createdAt",r.download_count AS "downloadCount",
  json_build_object('version',i.version,'dueOn',r.due_on,'overdue',r.due_on<${today} AND r.read_at IS NULL,'readAt',${readTime},'readerName',r.reader_name) AS receipt`;

export async function inboxCounts(db: Db, scope: TenantScope) {
  const result = await db.query<{ count: number; unread: number }>(
    `SELECT count(*)::int AS count,count(*) FILTER (WHERE r.read_at IS NULL)::int AS unread ${receivedFrom}`,
    [scope.tenantId],
  );
  return result.rows[0]!;
}

export async function inboxFiles(db: Db, scope: TenantScope, query: {
  from?: string; to?: string; keyword?: string; page: number; pageSize: number;
}) {
  const filter = `${receivedFrom}
    AND ($2::date IS NULL OR (coalesce(r.added_at,i.issued_at) AT TIME ZONE 'Asia/Shanghai')::date >= $2)
    AND ($3::date IS NULL OR (coalesce(r.added_at,i.issued_at) AT TIME ZONE 'Asia/Shanghai')::date <= $3)
    AND ($4::text IS NULL OR i.file_name ILIKE $4)`;
  const params = [scope.tenantId, query.from ?? null, query.to ?? null, query.keyword ? containsLikePattern(query.keyword) : null];
  const count = await db.query<{ total: number }>(`SELECT count(*)::int AS total ${filter}`, params);
  const files = await db.query<PlatformKnowledgeFileRecord>(
    `${receivedFields} ${filter} ORDER BY (r.read_at IS NULL) DESC,r.due_on,coalesce(r.added_at,i.issued_at) DESC,i.id
     LIMIT $5 OFFSET $6`, [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  return { items: files.rows, total: count.rows[0]!.total };
}

export async function receivedIssue(db: Db, scope: TenantScope, issueId: string) {
  const result = await db.query<PlatformKnowledgeFileRecord>(
    `${receivedFields} ${receivedFrom} AND i.id=$2`, [scope.tenantId, issueId],
  );
  return result.rows[0] ?? null;
}

export async function issuedOriginal(db: Db, issueId: string) {
  const result = await db.query<PlatformKnowledgeFileRecord>(
    `SELECT ${snapshotFields},i.issuer_name AS "uploadedByName",i.issued_at AS "createdAt",0 AS "downloadCount" FROM platform_knowledge_issues i WHERE i.id=$1`, [issueId],
  );
  return result.rows[0] ?? null;
}

export async function acknowledgeIssue(db: Db, scope: TenantScope, issueId: string, userId: string) {
  return db.transaction(async (tx) => {
    const admin = (await tx.query<{ name: string }>(
      `SELECT u.display_name AS name FROM users u
       JOIN tenant_members m ON m.user_id=u.id JOIN roles role ON role.id=m.role_id
       WHERE u.id=$1 AND u.is_active AND m.tenant_id=$2 AND m.is_active
         AND m.kind='staff' AND role.code='company_admin' FOR SHARE OF u,m`,
      [userId, scope.tenantId],
    )).rows[0];
    if (!admin) return null;
    const record = await tx.query(
      `SELECT i.id ${receivedFrom} AND i.id=$2 FOR SHARE OF i,t`, [scope.tenantId, issueId],
    );
    if (!record.rowCount) return null;
    await tx.query(
      `UPDATE platform_knowledge_recipients SET read_at=clock_timestamp(),read_by=$3,reader_name=$4
       WHERE issue_id=$1 AND tenant_id=$2 AND read_at IS NULL`,
      [issueId, scope.tenantId, userId, admin.name],
    );
    return receivedIssue(tx, scope, issueId);
  });
}
