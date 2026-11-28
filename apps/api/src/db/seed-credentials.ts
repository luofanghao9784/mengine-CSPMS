import { constants } from 'node:fs';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';

import {
  assertCredentialsFileOutsideRepo,
  assertCredentialsParentWritable,
} from './credentials-path.ts';

export interface SeedCredentialEntry {
  readonly key: string;
  readonly phone: string;
  readonly password: string;
  readonly expectedLandingPath: string;
}

export interface SeedCredentialsDocument {
  readonly version: 1;
  readonly accounts: readonly SeedCredentialEntry[];
}

function parseDocument(raw: string): SeedCredentialsDocument {
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('version' in parsed) ||
    !('accounts' in parsed)
  ) {
    throw new Error('凭据文件格式无效');
  }
  const version = (parsed as { version: unknown }).version;
  const accounts = (parsed as { accounts: unknown }).accounts;
  if (version !== 1 || !Array.isArray(accounts)) {
    throw new Error('凭据文件格式无效');
  }
  const out: SeedCredentialEntry[] = [];
  for (const item of accounts) {
    if (
      typeof item !== 'object' ||
      item === null ||
      typeof (item as SeedCredentialEntry).key !== 'string' ||
      typeof (item as SeedCredentialEntry).phone !== 'string' ||
      typeof (item as SeedCredentialEntry).password !== 'string' ||
      typeof (item as SeedCredentialEntry).expectedLandingPath !== 'string'
    ) {
      throw new Error('凭据文件账号项格式无效');
    }
    out.push(item as SeedCredentialEntry);
  }
  return { version: 1, accounts: out };
}

export async function readSeedCredentialsFile(credentialsPath: string): Promise<SeedCredentialsDocument | null> {
  try {
    const raw = await readFile(credentialsPath, 'utf8');
    return parseDocument(raw);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function serializeDocument(doc: SeedCredentialsDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

async function writeFileSecure(targetPath: string, body: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tempPath = `${targetPath}.tmp-${process.pid}`;
  const handle = await open(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
  try {
    await handle.writeFile(body, { encoding: 'utf8' });
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tempPath, targetPath);
}

/** 首次写入；文件已存在时拒绝。 */
export async function createSeedCredentialsFile(
  credentialsPath: string,
  accounts: readonly SeedCredentialEntry[],
): Promise<void> {
  const absolute = assertCredentialsFileOutsideRepo(credentialsPath);
  assertCredentialsParentWritable(absolute);
  const handle = await open(absolute, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await handle.writeFile(serializeDocument({ version: 1, accounts }), { encoding: 'utf8' });
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** 合并追加仅新增的账号键；已有键保持不变。 */
export async function appendSeedCredentials(
  credentialsPath: string,
  newEntries: readonly SeedCredentialEntry[],
): Promise<void> {
  const absolute = assertCredentialsFileOutsideRepo(credentialsPath);
  assertCredentialsParentWritable(absolute);
  const existing = await readSeedCredentialsFile(absolute);
  const merged = new Map<string, SeedCredentialEntry>();
  for (const entry of existing?.accounts ?? []) {
    merged.set(entry.key, entry);
  }
  for (const entry of newEntries) {
    if (!merged.has(entry.key)) {
      merged.set(entry.key, entry);
    }
  }
  await writeFileSecure(absolute, serializeDocument({ version: 1, accounts: [...merged.values()] }));
}

/** 全量重写（轮换口令用）。 */
export async function rewriteSeedCredentialsFile(
  credentialsPath: string,
  accounts: readonly SeedCredentialEntry[],
): Promise<void> {
  const absolute = assertCredentialsFileOutsideRepo(credentialsPath);
  assertCredentialsParentWritable(absolute);
  await writeFileSecure(absolute, serializeDocument({ version: 1, accounts }));
}

export function resolveSeedCredentialsPath(
  credentialsFile: string | undefined,
): { readonly path: string } | { readonly error: string } {
  if (credentialsFile === undefined || credentialsFile.trim() === '') {
    return { error: '未设置 SEED_CREDENTIALS_FILE：演示种子需要凭据文件绝对路径' };
  }
  try {
    return { path: assertCredentialsFileOutsideRepo(credentialsFile) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: message };
  }
}