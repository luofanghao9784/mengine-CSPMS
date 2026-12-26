import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type pg from 'pg';
import { openPromise } from 'yauzl';

import { createArchiveZipStream } from '../files/archive-batch.ts';
import { resolveStoragePath } from '../files/storage.ts';

export interface Reference {
  size: string | null;
  digest: string | null;
  references: number;
}

// 沿用附件清理的存储键发现规则。原图、印章等只匹配同前缀的属性，不能套用水印图的摘要。
export async function attachmentIndex(client: pg.Client) {
  const columns = await client.query<{ relation: string; key: string; size: string; digest: string }>(
    `WITH fields AS (
       SELECT c.table_name,c.column_name FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema,table_name)
       WHERE c.table_schema='public' AND t.table_type='BASE TABLE'
     )
     SELECT format('public.%I',k.table_name) AS relation,quote_ident(k.column_name) AS key,
            coalesce(quote_ident(s.column_name),'NULL') AS size,
            coalesce(quote_ident(h.column_name),'NULL') AS digest
     FROM fields k
     LEFT JOIN fields s ON s.table_name=k.table_name AND s.column_name=regexp_replace(k.column_name,'storage_key$','size_bytes')
     LEFT JOIN fields h ON h.table_name=k.table_name AND h.column_name=regexp_replace(k.column_name,'storage_key$','sha256')
     WHERE k.column_name ~ '(^|_)storage_key$'`,
  );
  if (!columns.rows.length) throw new Error('缺少附件索引');
  const query = columns.rows.map(({ relation, key, size, digest }) =>
    `SELECT ${key} AS key,${size}::text AS size,${digest}::text AS digest FROM ${relation} WHERE ${key} IS NOT NULL`,
  ).join(' UNION ALL ');
  const result = await client.query<{ key: string; size: string | null; digest: string | null }>(query);
  const files = new Map<string, Reference>();
  for (const { key, size, digest } of result.rows) {
    if (!/^[\w-]+\/[\w-]+\/[\w-]+$/.test(key) || key.startsWith('tmp/')) throw new Error('附件存储键无效');
    const prior = files.get(key);
    if ((prior?.size && size && prior.size !== size) || (prior?.digest && digest && prior.digest !== digest)) {
      throw new Error('相同存储键的附件登记信息不一致');
    }
    files.set(key, { size: size ?? prior?.size ?? null, digest: digest ?? prior?.digest ?? null,
      references: (prior?.references ?? 0) + 1 });
  }
  return files;
}

export async function checksum(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

interface Fingerprint {
  bytes: number;
  sha256: string;
}

// 在实际压入 ZIP 时计算摘要。文件若在快照之后被清理、替换或截断，本轮整包作废。
export async function packBackup(work: string, storage: string, files: Map<string, Reference>) {
  const root = files.size ? await realpath(storage) : storage;
  const archive = join(work, 'backup.zip');
  const sql = join(work, 'snapshot.sql');
  const manifest = join(work, 'manifest.json');
  const expected = new Map<string, Fingerprint>();
  const sources = new Map<string, string>();
  const mtime = new Date();
  const entries = [{ entryName: 'snapshot.sql', absolutePath: sql, mtime }];
  for (const key of files.keys()) {
    const absolutePath = resolveStoragePath(root, key);
    sources.set(absolutePath, key);
    entries.push({ entryName: 'files/' + key, absolutePath, mtime });
  }
  entries.push({ entryName: 'manifest.json', absolutePath: manifest, mtime });
  let attachmentBytes = 0;

  async function* read(path: string) {
    if (path === manifest) {
      const data = Buffer.from(JSON.stringify({ version: 1, files: Object.fromEntries(expected) }));
      expected.set('manifest.json', { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
      yield data;
      return;
    }
    const key = sources.get(path);
    if (key && await realpath(path) !== path) throw new Error('附件路径包含链接');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size) throw new Error('附件或数据库快照不可用');
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        bytes += chunk.length;
        hash.update(chunk);
        yield chunk;
      }
      const sha256 = hash.digest('hex');
      const ref = key && files.get(key);
      if (bytes !== info.size || (ref && ref.size !== null && ref.size !== String(bytes)) ||
          (ref && ref.digest !== null && ref.digest !== sha256)) {
        throw new Error('原文件与登记信息不一致');
      }
      if (key) attachmentBytes += bytes;
      expected.set(key ? 'files/' + key : 'snapshot.sql', { bytes, sha256 });
    } finally {
      await handle.close();
    }
  }

  const zip = createArchiveZipStream(entries, { openReadStream: path => Readable.from(read(path)) });
  await pipeline(zip.stream, createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
  if (expected.size !== files.size + 2) throw new Error('附件未完整写入备份包');
  return { archive, expected, attachmentBytes };
}

// 仅解出本轮生成、且与内存清单一一对应的条目，校验落盘后的文件再执行恢复。
export async function unpackBackup(archive: string, expected: Map<string, Fingerprint>, destination: string) {
  const zip = await openPromise(archive, { lazyEntries: true, autoClose: false, strictFileNames: true });
  const remaining = new Map(expected);
  try {
    if (zip.entryCount !== expected.size) throw new Error('备份条目数量不符');
    for await (const entry of zip.eachEntry()) {
      const ref = remaining.get(entry.fileName);
      if (!ref || ref.bytes !== entry.uncompressedSize) throw new Error('备份条目无效');
      const target = resolveStoragePath(destination, entry.fileName);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const stream = await zip.openReadStreamPromise(entry);
      await pipeline(stream, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
      if (await checksum(target) !== ref.sha256) throw new Error('恢复文件内容不符');
      remaining.delete(entry.fileName);
    }
    if (remaining.size) throw new Error('恢复缺少原文件');
  } finally {
    zip.close();
  }
}
