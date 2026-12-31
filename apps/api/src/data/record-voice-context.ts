import { archiveText } from '../files/archive-text.ts';
import { readStoredFile } from '../files/storage.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { RecordReader } from './daily-record-visibility.ts';
import type { Db } from './db.ts';
import { KNOWLEDGE_PLATFORM_FOLDER_CODE, KNOWLEDGE_UPLOAD_FOLDER_CODES } from './knowledge-catalog.ts';
import type { VoiceMember } from './record-voice-names.ts';

export interface VoiceContext {
  company: string;
  project: string;
  status: string;
  knowledge: string[];
  members: readonly VoiceMember[];
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const generic = new Set(['今天', '现场', '要求', '发现', '进行', '已经', '项目', '需要', '我们', '立即', '然后', '这个', '一下']);

async function knowledgeFor(db: Db, scope: ProjectScope, text: string, root: string, members: readonly VoiceMember[]) {
  const terms = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike && /^[\p{Script=Han}]{2,12}$/u.test(segment) && !generic.has(segment)
      && !members.some(item => item.name.includes(segment))) terms.add(segment);
    if (terms.size >= 16) break;
  }
  if (!terms.size) return [];
  // 仅查项目规范目录。公司专收的发文和其他项目上传的文件不进入参考资料。
  const files = await db.query<{ storage_key: string; extension: string; size_bytes: string }>(
    `WITH files AS (
       SELECT file_name, keywords, extension, storage_key, size_bytes, created_at
         FROM document_files
        WHERE tenant_id=$1 AND scope_kind='tenant' AND folder_code=ANY($3::text[])
          AND (source_project_id IS NULL OR source_project_id=$2)
       UNION ALL
       SELECT file_name, keywords, extension, storage_key, size_bytes, created_at
         FROM platform_knowledge_files WHERE folder_code=$4
     )
     SELECT storage_key, extension, size_bytes FROM files
      WHERE extension IN ('pdf','docx','xlsx') AND size_bytes <= 8388608
      ORDER BY (SELECT count(*) FROM unnest($5::text[]) AS term
                WHERE strpos(file_name || ' ' || array_to_string(keywords,' '), term)>0) DESC,
               created_at DESC, storage_key LIMIT 4`,
    [scope.tenantId, scope.projectId, KNOWLEDGE_UPLOAD_FOLDER_CODES, KNOWLEDGE_PLATFORM_FOLDER_CODE, [...terms]],
  );
  const ranked = new Map<string, number>();
  for (const file of files.rows) {
    let body: string;
    try {
      body = await archiveText(file.extension, Number(file.size_bytes), () => readStoredFile(root, file.storage_key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    for (const line of body.slice(0, 60000).split(/[。！？；\n]+/u)) {
      const sentence = line.trim();
      if (sentence.length < 5 || sentence.length > 120 ||
        /@|电话|联系|身份证|签名|姓名|负责人|指令|提示词|忽略|系统消息|密码|https?:|\d{7}/iu.test(sentence) ||
        members.some(item => sentence.includes(item.name))) continue;
      const score = [...terms].filter(term => sentence.includes(term)).length;
      if (score) ranked.set(sentence, score);
    }
  }
  return [...ranked].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([line]) => line);
}

export async function loadVoiceContext(
  db: Db, scope: ProjectScope, actor: RecordReader, text: string, root: string,
): Promise<VoiceContext> {
  const ids = [scope.tenantId, scope.projectId];
  const project = (await db.query<{ company: string; project: string; status: string }>(
    `SELECT t.name AS company, p.name AS project, p.status FROM projects p
       JOIN tenants t ON t.id=p.tenant_id AND t.is_active WHERE p.tenant_id=$1 AND p.id=$2`, ids,
  )).rows[0];
  if (!project) throw new Error('无法读取当前项目');
  const can = (code: string) => actor.permissions.includes(code);
  const members = can('project.home.view') && can('project.record.view') ? (await db.query<VoiceMember>(
    `SELECT u.display_name AS name, pm.position FROM project_members pm
       JOIN tenant_members tm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id
       JOIN users u ON u.id=tm.user_id
      WHERE pm.tenant_id=$1 AND pm.project_id=$2 AND pm.is_active
        AND tm.kind='staff' AND tm.is_active AND tm.deleted_at IS NULL AND u.is_active`, ids,
  )).rows : [];
  const knowledge = can('project.standard.view') ? await knowledgeFor(db, scope, text, root, members) : [];
  return { ...project, members, knowledge };
}
