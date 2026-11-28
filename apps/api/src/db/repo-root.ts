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
      throw new Error('无法定位仓库根目录');
    }
    dir = parent;
  }
}

/** 定位 monorepo 根目录：优先 git，否则向上查找 `pnpm-workspace.yaml`。 */
export function resolveRepositoryRoot(startDir: string): string {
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
    process.stderr.write(`[repo-root] git rev-parse 不可用，改用 pnpm-workspace.yaml 查找：${note}\n`);
    return findRepoRootByWorkspaceMarker(startDir);
  }

  return findRepoRootByWorkspaceMarker(startDir);
}