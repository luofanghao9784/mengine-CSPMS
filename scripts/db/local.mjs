/**
 * 本地开发库编排：`db:up` / `db:down` / `db:setup`（F-13）。
 *
 * 只操作 `docker-compose.dev.yml`（仅本地），不碰任何部署配置。
 * `db:setup` 是验收表第 5 条要的「一条命令起库并跑通迁移」。
 *
 * 端口固定 127.0.0.1:55432，与 `apps/api/.env.example` 里的示例值一致。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMPOSE_FILE = path.join(REPO_ROOT, 'docker-compose.dev.yml');

/** 本地连接串：全是假值，只对 127.0.0.1 本地的容器有效。 */
export const LOCAL_MIGRATION_URL =
  'postgresql://mengine_migrator:local-dev-only-migrator@127.0.0.1:55432/mengine_test';

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    });
    child.once('error', (error) => {
      reject(error instanceof Error ? error : new Error(String(error)));
    });
    child.once('close', (code) => resolve(code ?? 1));
  });
}

/** 起库并等健康检查通过（`--wait`），然后把迁移跑一次。 */
async function setup() {
  const up = await run('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d', '--wait']);
  if (up !== 0) {
    process.stderr.write('起本地数据库失败：请确认已安装 Docker 且守护进程在运行\n');
    return up;
  }
  // 迁移走 apps/api 自己的 db:migrate，保证本地与 CI 用的是同一条命令。
  return run('pnpm', ['--filter', '@mengine/api', 'db:migrate'], {
    DATABASE_URL: LOCAL_MIGRATION_URL,
  });
}

async function main(argv) {
  switch (argv[0]) {
    case 'up':
      return run('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d', '--wait']);
    case 'down':
      return run('docker', ['compose', '-f', COMPOSE_FILE, 'down']);
    case 'setup':
      return setup();
    default:
      process.stderr.write('用法：node scripts/db/local.mjs <up|down|setup>\n');
      return 2;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`本地数据库脚本失败：${message}\n`);
    process.exitCode = 1;
  });
