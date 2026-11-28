/**
 * 规则检查测试用的临时 git 仓库夹具。
 *
 * 每个用例在系统临时目录里建一个独立仓库：先提交基准分支 main，
 * 再在特性分支上写改动并提交，之后就能拿到真实的 diff 交给 check-rules。
 * 所有内容都是编造的假数据，只用于测试。
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * @param {Record<string, string>} baseFiles 基准分支 main 的文件内容
 * @param {Record<string, string | null>} changes 特性分支上的改动，null 表示删除文件
 */
export function createRepo(baseFiles, changes = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rules-check-fixture-'));
  git(dir, ['init', '--quiet', '--initial-branch=main']);
  git(dir, ['config', 'user.name', '测试-规则检查']);
  git(dir, ['config', 'user.email', 'rules-check@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);

  writeAll(dir, baseFiles);
  git(dir, ['add', '--all']);
  git(dir, ['commit', '--quiet', '--message', '测试-基准提交']);

  git(dir, ['checkout', '--quiet', '-b', 'feat/test-change']);
  writeAll(dir, changes);
  git(dir, ['add', '--all']);
  git(dir, ['commit', '--quiet', '--allow-empty', '--message', '测试-改动提交']);

  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function writeAll(dir, files) {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(dir, file);
    if (content === null) {
      rmSync(target, { force: true });
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}
