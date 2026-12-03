/**
 * F-67 事件/文件孤儿清理集成用例（真实数据库 + 真实文件）。
 *
 * 覆盖验收 1（宽限内不删）、2（超过宽限才删）、3（四类库记录引用都不删，
 * 含以后新增一张带 storage_key 的表）、4（顶层 tmp/ 不删）、10（输出不含文件名/
 * 存储键/路径）、11（三个手工命令可正常执行）。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createDb, type Db } from '../data/db.ts';
import {
  STORAGE_CLEANUP_SCOPE,
  listKnownStorageKeys,
} from '../data/event-attachments.ts';
import type { AccessFixture } from '../routes/access-test-seed.ts';
import { seedAccessFixture } from '../routes/access-test-seed.ts';
import { isMissingFileError } from './cleanup-common.ts';
import { cleanupOrphanAttachments } from './event-attachment-cleanup.ts';
import { connectPg, type DatabaseSuite, registerDatabaseSuite, runCli } from './test-support.ts';
import { dropSchema, withSchema } from './test-database.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const SAMPLE_CONTENT = Buffer.from('演示附件（测试）', 'utf8');
const SHA256 = createHash('sha256').update(SAMPLE_CONTENT).digest('hex');

interface CleanupContext {
  readonly db: Db;
  readonly url: string;
  readonly migrationUrl: string;
  readonly storageDir: string;
  readonly schema: string;
  readonly fixture: AccessFixture;
}

async function withCleanup(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: CleanupContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f67-${suffix}-`));
  const db = createDb(url);
  try {
    const fixture = await seedAccessFixture(db);
    await fn({
      db,
      url,
      migrationUrl: database.config.migrationUrl,
      storageDir,
      schema,
      fixture,
    });
  } finally {
    await db.close();
    await rm(storageDir, { recursive: true, force: true });
    await dropSchema(database.config.migrationUrl, schema);
  }
}

function storageKey(context: CleanupContext): string {
  return `${context.fixture.tenantA.tenantId}/${context.fixture.tenantA.projectAId}/${randomUUID()}`;
}

async function writeStoredFile(
  context: CleanupContext,
  key: string,
  ageMs: number,
): Promise<void> {
  const fullPath = path.join(context.storageDir, key);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, SAMPLE_CONTENT);
  const seconds = (Date.now() - ageMs) / 1000;
  await utimes(fullPath, seconds, seconds);
}

async function storedFileExists(context: CleanupContext, key: string): Promise<boolean> {
  try {
    return (await stat(path.join(context.storageDir, key))).isFile();
  } catch (error) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

/** 造一条事件附件所需的完整链路：每日记录 → 通知单 → 事件 → 附件。 */
async function insertEventAttachment(context: CleanupContext, key: string): Promise<void> {
  const { db, fixture } = context;
  const tenantId = fixture.tenantA.tenantId;
  const projectId = fixture.tenantA.projectAId;
  const userId = fixture.users.chief.id;

  const record = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, 'construction', 'environment', '2026-04-01',
             '{"weatherOk":true}'::jsonb, '演示记录（测试）', 'submitted', $3)
     RETURNING id`,
    [tenantId, projectId, userId],
  );
  const recordId = record.rows[0]?.id;
  if (recordId === undefined) throw new Error('插入每日记录失败');

  const form = await db.query<{ id: string }>(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc,
        reason, content, archive, is_quality, is_safety, approval_status, created_by_user_id)
     VALUES ($1, $2, $3, 'notice', '2026-04-01', '演示单位（测试）', NULL,
             '演示事由（测试）', '演示内容（测试）', false, true, false, 'approved', $4)
     RETURNING id`,
    [tenantId, projectId, recordId, userId],
  );
  const formId = form.rows[0]?.id;
  if (formId === undefined) throw new Error('插入通知单失败');

  const event = await db.query<{ id: string }>(
    `INSERT INTO project_events
       (tenant_id, project_id, source_type, source_id, name, content,
        is_quality, is_safety, status, submitted_at, due_at)
     VALUES ($1, $2, 'notice', $3, '通知单 2026.04.01', '演示事由（测试）',
             true, false, 0, NOW(), NOW())
     RETURNING id`,
    [tenantId, projectId, formId],
  );
  const eventId = event.rows[0]?.id;
  if (eventId === undefined) throw new Error('插入事件失败');

  await db.query(
    `INSERT INTO project_event_attachments
       (tenant_id, project_id, event_id, kind, file_name, storage_key,
        size_bytes, sha256, mime_type, uploaded_by_user_id)
     VALUES ($1, $2, $3, 'reply_file', '演示回复（测试）.pdf', $4, $5, $6,
             'application/pdf', $7)`,
    [tenantId, projectId, eventId, key, SAMPLE_CONTENT.length, SHA256, userId],
  );
}

async function insertDocumentFile(context: CleanupContext, key: string): Promise<void> {
  await context.db.query(
    `INSERT INTO document_files
       (tenant_id, project_id, folder_code, file_name, original_name, extension,
        mime_type, size_bytes, sha256, storage_key, publication, uploaded_by_user_id)
     VALUES ($1, $2, 'f44-leaf-01', '演示归档（测试）', '演示归档（测试）.pdf', 'pdf',
             'application/pdf', $3, $4, $5, 'internal', $6)`,
    [
      context.fixture.tenantA.tenantId,
      context.fixture.tenantA.projectAId,
      SAMPLE_CONTENT.length,
      SHA256,
      key,
      context.fixture.users.chief.id,
    ],
  );
}

async function insertRecordAttachment(context: CleanupContext, key: string): Promise<void> {
  await context.db.query(
    `INSERT INTO record_attachments
       (tenant_id, project_id, slot, file_name, storage_key, size_bytes, sha256,
        mime_type, uploaded_by_user_id)
     VALUES ($1, $2, 'notice_image', '演示图片（测试）.jpg', $3, $4, $5,
             'image/jpeg', $6)`,
    [
      context.fixture.tenantA.tenantId,
      context.fixture.tenantA.projectAId,
      key,
      SAMPLE_CONTENT.length,
      SHA256,
      context.fixture.users.chief.id,
    ],
  );
}

async function insertMemberSignatureReference(
  context: CleanupContext,
  key: string,
): Promise<void> {
  await context.db.query(
    `UPDATE tenant_members
     SET signature_storage_key = $3
     WHERE tenant_id = $1 AND user_id = $2`,
    [context.fixture.tenantA.tenantId, context.fixture.users.plainUser.id, key],
  );
}

/** 新建一张带 storage_key 的表并插入引用，模拟以后新增的带文件表。 */
async function insertProbeReference(context: CleanupContext, key: string): Promise<void> {
  const admin = await connectPg(withSchema(context.migrationUrl, context.schema));
  try {
    await admin.query(
      'CREATE TABLE IF NOT EXISTS storage_key_probe (id integer PRIMARY KEY, storage_key text NOT NULL)',
    );
    await admin.query('INSERT INTO storage_key_probe (id, storage_key) VALUES (1, $1)', [key]);
  } finally {
    await admin.end();
  }
}

/** 带前缀的存储键列也要被结构识别，模拟以后新增 `signature_storage_key` 这类列。 */
async function insertPrefixedProbeReference(
  context: CleanupContext,
  key: string,
): Promise<void> {
  const admin = await connectPg(withSchema(context.migrationUrl, context.schema));
  try {
    await admin.query(
      'CREATE TABLE IF NOT EXISTS signature_storage_key_probe ' +
        '(id integer PRIMARY KEY, signature_storage_key text NOT NULL)',
    );
    await admin.query(
      'INSERT INTO signature_storage_key_probe (id, signature_storage_key) VALUES (1, $1)',
      [key],
    );
  } finally {
    await admin.end();
  }
}

function cleanupEnv(context: CleanupContext): Record<string, string | undefined> {
  return {
    APP_ENV: 'test',
    DATABASE_URL: context.url,
    FILE_STORAGE_DIR: context.storageDir,
  };
}

describe('F-67 事件附件孤儿清理', () => {
  registerDatabaseSuite('事件附件孤儿清理', (database: DatabaseSuite) => {
    it('验收1/2/4：宽限内与顶层 tmp/ 不删，超过宽限的孤儿才删', async () => {
      await withCleanup(database, 'grace', async (context) => {
        const recentKey = storageKey(context);
        const oldKey = storageKey(context);
        const tmpKey = `tmp/${randomUUID()}.part`;
        await writeStoredFile(context, recentKey, 10 * MINUTE_MS);
        await writeStoredFile(context, oldKey, 2 * HOUR_MS);
        await writeStoredFile(context, tmpKey, 2 * HOUR_MS);

        const outcome = await cleanupOrphanAttachments(context.db, cleanupEnv(context));

        expect(outcome.deletedCount).toBe(1);
        expect(outcome.failureCount).toBe(0);
        expect(await storedFileExists(context, recentKey)).toBe(true);
        expect(await storedFileExists(context, tmpKey)).toBe(true);
        expect(await storedFileExists(context, oldKey)).toBe(false);
      });
    });

    it('验收3：事件附件、资料、记录附件、成员签名、新表与带前缀列引用都不删', async () => {
      await withCleanup(database, 'known', async (context) => {
        const eventKey = storageKey(context);
        const documentKey = storageKey(context);
        const recordKey = storageKey(context);
        const memberSignatureKey = storageKey(context);
        const probeKey = storageKey(context);
        const prefixedProbeKey = storageKey(context);
        await insertEventAttachment(context, eventKey);
        await insertDocumentFile(context, documentKey);
        await insertRecordAttachment(context, recordKey);
        await insertMemberSignatureReference(context, memberSignatureKey);
        await insertProbeReference(context, probeKey);
        await insertPrefixedProbeReference(context, prefixedProbeKey);
        const allKeys = [
          eventKey,
          documentKey,
          recordKey,
          memberSignatureKey,
          probeKey,
          prefixedProbeKey,
        ];
        for (const key of allKeys) {
          await writeStoredFile(context, key, 2 * HOUR_MS);
        }

        const known = await listKnownStorageKeys(context.db, STORAGE_CLEANUP_SCOPE);
        expect(new Set(known)).toEqual(new Set(allKeys));

        const outcome = await cleanupOrphanAttachments(context.db, cleanupEnv(context));

        expect(outcome.deletedCount).toBe(0);
        expect(outcome.failureCount).toBe(0);
        for (const key of allKeys) {
          expect(await storedFileExists(context, key)).toBe(true);
        }
      });
    });

    it('验收10/11：三个手工命令都能执行，输出只有条数、不含存储键与路径', async () => {
      await withCleanup(database, 'cli', async (context) => {
        const oldKey = storageKey(context);
        await writeStoredFile(context, oldKey, 2 * HOUR_MS);
        const env = { ...cleanupEnv(context), FILE_ORPHAN_GRACE_MINUTES: '60' };

        const eventResult = await runCli(['event:cleanup-attachments'], env);
        expect(eventResult.code).toBe(0);
        expect(eventResult.output.trim()).toBe('已清理事件附件孤儿文件 1 个');
        expect(eventResult.output).not.toContain(oldKey);
        expect(eventResult.output).not.toContain(context.storageDir);

        const hazardResult = await runCli(['hazard:cleanup-uploads'], env);
        expect(hazardResult.code).toBe(0);
        expect(hazardResult.output.trim()).toBe('已清理危大未保存附件 0 个');

        const recordResult = await runCli(['record:cleanup-uploads'], env);
        expect(recordResult.code).toBe(0);
        expect(recordResult.output.trim()).toBe('已清理记录图片暂存 0 个');

        expect(await storedFileExists(context, oldKey)).toBe(false);
      });
    });

    it('宽限环境变量非法时手工命令失败，错误只含变量名与原因', async () => {
      await withCleanup(database, 'badgrace', async (context) => {
        const result = await runCli(['event:cleanup-attachments'], {
          ...cleanupEnv(context),
          FILE_ORPHAN_GRACE_MINUTES: 'abc',
        });
        expect(result.code).toBe(1);
        expect(result.output).toContain('FILE_ORPHAN_GRACE_MINUTES');
        expect(result.output).not.toContain('abc');
      });
    });
  });
});