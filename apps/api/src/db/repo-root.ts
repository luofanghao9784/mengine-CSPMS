import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function findRepoRootByWorkspaceMarker(startDir: string): string {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error('未找到 pnpm-workspace.yaml');
    }
    dir = parent;
  }
}

/**
 * 部署 release 根（无 .git / 可能无 pnpm-workspace.yaml）：
 * 以 `apps/api` 包或 `deploy-meta.env` 为标记。
 */
export function findApplicationInstallRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  for (;;) {
    const deployMeta = path.join(dir, 'deploy-meta.env');
    if (fs.existsSync(deployMeta)) {
      return dir;
    }
    const apiPackageJson = path.join(dir, 'apps/api/package.json');
    if (fs.existsSync(apiPackageJson)) {
      const raw = fs.readFileSync(apiPackageJson, 'utf8');
      if (raw.includes('"@mengine/api"')) {
        return dir;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error('无法定位应用安装根目录');
    }
    dir = parent;
  }
}

/**
 * 凭据文件不得落入的「禁区」根目录：开发仓库根，或部署 release 安装根。
 */
export function resolveCredentialsForbiddenRoot(startDir: string): string {
  try {
    const output = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: startDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const root = output.trim();
    if (root !== '') {
      return path.resolve(root);
    }
  } catch (error: unknown) {
    const note = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[repo-root] git rev-parse 不可用：${note}\n`);
  }

  try {
    return findRepoRootByWorkspaceMarker(startDir);
  } catch (error: unknown) {
    const note = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[repo-root] 未找到工作区标记：${note}，改用应用安装根\n`);
    return findApplicationInstallRoot(startDir);
  }
}

/** @deprecated 使用 resolveCredentialsForbiddenRoot */
export function resolveRepositoryRoot(startDir: string): string {
  return resolveCredentialsForbiddenRoot(startDir);
}