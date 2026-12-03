/**
 * 资料文件本地存储（F-44）。
 *
 * 安全口径：
 * - 正式路径由服务端生成 `<tenantId>/<projectId>/<随机 UUID>`，用户文件名不进路径；
 * - 读写前用 `resolveStoragePath` 校验最终路径仍在存储根目录内；
 * - 先写存储根目录下的临时文件，边写边算 sha256 与大小，超限立即中止并删除临时文件。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export class FileTooLargeError extends Error {
  constructor() {
    super('文件超过大小上限');
    this.name = 'FileTooLargeError';
  }
}

export class EmptyFileError extends Error {
  constructor() {
    super('文件内容为空');
    this.name = 'EmptyFileError';
  }
}

export class StoragePathError extends Error {
  constructor() {
    super('存储路径不合法');
    this.name = 'StoragePathError';
  }
}

export interface StagedArchiveFile {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  /** 读取临时文件开头的字节，用于提交前做文件头校验。 */
  readHead(length?: number): Promise<Buffer>;
  /** 写入正式路径；成功后临时文件不再存在。 */
  commit(): Promise<void>;
  /** 放弃本次上传，删除临时文件。 */
  abort(): Promise<void>;
}

/** 把相对存储键解析为绝对路径，并保证仍在根目录内。 */
export function resolveStoragePath(rootDir: string, storageKey: string): string {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, storageKey);
  if (target === root || !target.startsWith(`${root}${path.sep}`)) {
    throw new StoragePathError();
  }
  return target;
}

/** 生成正式存储键（相对路径）：`<tenantId>/<projectId>/<随机 UUID>`。 */
export function createStorageKey(tenantId: string, projectId: string): string {
  return `${tenantId}/${projectId}/${randomUUID()}`;
}

/** F-49 公司知识库存储键：`<tenantId>/kb/<随机 UUID>`。 */
export function createKnowledgeStorageKey(tenantId: string): string {
  return `${tenantId}/kb/${randomUUID()}`;
}

/** F-95e 公司成员电子签名存储键：`<tenantId>/sig/<随机 UUID>`；用户文件名不进路径。 */
export function createMemberSignatureStorageKey(tenantId: string): string {
  return `${tenantId}/sig/${randomUUID()}`;
}

/** F-96e 项目电子章存储键：`<tenantId>/seal/<随机 UUID>`；用户文件名不进路径。 */
export function createProjectSealStorageKey(tenantId: string): string {
  return `${tenantId}/seal/${randomUUID()}`;
}

export interface StageArchiveFileInput {
  readonly rootDir: string;
  readonly storageKey: string;
  readonly stream: AsyncIterable<Buffer | Uint8Array>;
  readonly maxBytes: number;
}

export async function stageArchiveFile(
  input: StageArchiveFileInput,
): Promise<StagedArchiveFile> {
  const finalPath = resolveStoragePath(input.rootDir, input.storageKey);
  const tempDir = path.join(path.resolve(input.rootDir), 'tmp');
  await mkdir(tempDir, { recursive: true });
  await mkdir(path.dirname(finalPath), { recursive: true });

  const tempPath = path.join(tempDir, `${randomUUID()}.part`);
  const handle = await open(tempPath, 'wx', 0o600);
  const hash = createHash('sha256');
  let sizeBytes = 0;

  try {
    for await (const chunk of input.stream) {
      const buffer = Buffer.from(chunk);
      sizeBytes += buffer.length;
      if (sizeBytes > input.maxBytes) {
        throw new FileTooLargeError();
      }
      hash.update(buffer);
      await handle.write(buffer);
    }
    if (sizeBytes === 0) {
      throw new EmptyFileError();
    }
    await handle.sync();
    await handle.close();
  } catch (error) {
    await handle.close();
    await rm(tempPath, { force: true });
    throw error;
  }

  return {
    storageKey: input.storageKey,
    sizeBytes,
    sha256: hash.digest('hex'),
    readHead: async (length = 8) => {
      const handle = await open(tempPath, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
    commit: async () => {
      await rename(tempPath, finalPath);
    },
    abort: async () => {
      await rm(tempPath, { force: true });
    },
  };
}

/** 读取临时文件开头的若干字节，用于文件头校验。 */
export async function readStorageHead(
  rootDir: string,
  storageKey: string,
  length = 8,
): Promise<Buffer> {
  const finalPath = resolveStoragePath(rootDir, storageKey);
  const handle = await open(finalPath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function readStoredFile(rootDir: string, storageKey: string): Promise<Buffer> {
  return readFile(resolveStoragePath(rootDir, storageKey));
}

/**
 * 删除正式存储文件；文件已不存在视为成功。
 * F-52 危大暂存孤儿清理与取消删除复用；路径仍由 resolveStoragePath 校验在根目录内。
 */
export async function removeStoredFile(rootDir: string, storageKey: string): Promise<void> {
  await rm(resolveStoragePath(rootDir, storageKey), { force: true });
}