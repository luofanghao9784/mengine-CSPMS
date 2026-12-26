import fs from 'node:fs';
import path from 'node:path';

import { resolveCredentialsForbiddenRoot } from './repo-root.ts';

const API_SRC_DB = path.resolve(import.meta.dirname);

export class CredentialsPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialsPathError';
  }
}

function isPathInsideRepository(repoRoot: string, absolutePath: string): boolean {
  const relative = path.relative(repoRoot, absolutePath);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * 校验凭据文件路径：必须是绝对路径、realpath 后位于仓库外、路径本身不是符号链接。
 * `repoRoot` 可注入便于单测。
 */
export function assertCredentialsFileOutsideRepo(
  credentialsFile: string,
  repoRoot: string = resolveCredentialsForbiddenRoot(API_SRC_DB),
): string {
  if (!path.isAbsolute(credentialsFile)) {
    throw new CredentialsPathError('凭据文件必须是绝对路径');
  }

  let resolvedInput: string;
  try {
    resolvedInput = fs.realpathSync.native(path.resolve(credentialsFile));
  } catch {
    // 文件尚不存在时用父目录 realpath + 文件名。
    const parent = path.dirname(path.resolve(credentialsFile));
    const base = path.basename(credentialsFile);
    const realParent = fs.realpathSync.native(parent);
    resolvedInput = path.join(realParent, base);
  }

  let realTarget: string;
  try {
    realTarget = fs.realpathSync.native(resolvedInput);
  } catch {
    realTarget = resolvedInput;
  }

  try {
    const linkStat = fs.lstatSync(resolvedInput);
    if (linkStat.isSymbolicLink()) {
      throw new CredentialsPathError('凭据文件不能是符号链接');
    }
  } catch (error) {
    if (error instanceof CredentialsPathError) {
      throw error;
    }
    // 尚不存在的文件：检查父路径各级不是符号链接。
    let probe = path.dirname(resolvedInput);
    const root = path.parse(probe).root;
    while (probe !== root) {
      const stat = fs.lstatSync(probe);
      if (stat.isSymbolicLink()) {
        throw new CredentialsPathError('凭据文件路径不能经过符号链接');
      }
      probe = path.dirname(probe);
    }
  }

  if (isPathInsideRepository(fs.realpathSync.native(repoRoot), realTarget)) {
    throw new CredentialsPathError('凭据文件必须写在仓库目录之外');
  }

  return realTarget;
}

/** 事务开始前确认父目录存在且可写。 */
export function assertCredentialsParentWritable(credentialsFile: string): void {
  const absolute = path.resolve(credentialsFile);
  const parent = path.dirname(absolute);
  try {
    fs.accessSync(parent, fs.constants.W_OK);
  } catch {
    throw new CredentialsPathError('凭据文件所在目录不存在或不可写');
  }
}