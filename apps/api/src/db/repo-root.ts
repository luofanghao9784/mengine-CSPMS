import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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
  } catch {
    // 非 git 工作区时退回文件标记查找。
  }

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