import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';

import pg from 'pg';

import { attachmentIndex } from './attachments.ts';

const run = promisify(execFile);
const localEnv = { LC_ALL: 'C', PATH: '/usr/bin:/bin' };

async function counts(client: pg.Client) {
  const result = await client.query(`SELECT
    (SELECT count(*) FROM public.tenants) AS tenants,
    (SELECT count(*) FROM public.users) AS users,
    (SELECT count(*) FROM public.projects) AS projects,
    (SELECT count(*) FROM public.daily_records) AS records,
    (SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL) AS migrations`);
  return result.rows[0] as Record<string, string>;
}

// 导出和对账读取相同的只读快照，备份期间新增的业务记录不会导致误报。
export async function dumpSnapshot(bin: string, url: URL, source: pg.Client, file: string) {
  await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const snapshot = (await source.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    const expected = { counts: await counts(source), files: await attachmentIndex(source) };
    await run(join(bin, 'pg_dump'), [
      '--no-password', '--no-owner', '--no-privileges', '--no-tablespaces', '--no-subscriptions',
      '--no-publications', '--lock-wait-timeout=5s', '--snapshot', snapshot, '--file', file,
    ], {
      env: {
        ...localEnv, PGCONNECT_TIMEOUT: '5', PGHOST: url.hostname, PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGSSLMODE: url.searchParams.get('sslmode') ?? 'prefer',
      },
      timeout: 10 * 60_000,
    });
    return expected;
  } finally {
    await source.query('ROLLBACK');
  }
}

// 每次创建独立实例，仅开放私有 Unix 套接字。恢复命令不接受目标连接串，也不继承业务库环境。
export async function verifyRestore(bin: string, file: string, expected: Awaited<ReturnType<typeof dumpSnapshot>>) {
  const socket = await mkdtemp('/tmp/cspms-restore-');
  const data = join(socket, 'cluster');
  const control = join(bin, 'pg_ctl');
  const options = { env: localEnv, timeout: 60_000 };
  let started = false;
  try {
    await run(join(bin, 'initdb'), [
      '-D', data, '-U', 'verifier', '--auth-local=trust', '--auth-host=reject', '--locale=C', '-E', 'UTF8',
    ], options);
    await appendFile(join(data, 'postgresql.conf'),
      `\nlisten_addresses = ''\nunix_socket_directories = '${socket}'\nunix_socket_permissions = 0700\n`);
    await run(control, ['-D', data, '-l', '/dev/null', '-w', 'start'], options);
    started = true;
    const connect = { host: socket, port: 5432, connectionTimeoutMillis: 5000, query_timeout: 30_000 };
    const admin = new pg.Client({ ...connect, user: 'verifier', database: 'postgres' });
    await admin.connect();
    try {
      await admin.query('CREATE ROLE restore_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE');
      await admin.query('CREATE DATABASE restore_test OWNER restore_user');
    } finally {
      await admin.end();
    }
    await run(join(bin, 'psql'), [
      '-X', '-q', '-w', '-h', socket, '-p', '5432', '-U', 'restore_user', '-d', 'restore_test',
      '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-f', file,
    ], { env: localEnv, timeout: 10 * 60_000 });
    const restored = new pg.Client({ ...connect, user: 'restore_user', database: 'restore_test' });
    await restored.connect();
    try {
      const actual = await counts(restored);
      if (!isDeepStrictEqual(actual, expected.counts) || !isDeepStrictEqual(await attachmentIndex(restored), expected.files)) {
        throw new Error('恢复数据与备份快照不一致');
      }
    } finally {
      await restored.end();
    }
  } finally {
    if (started) await run(control, ['-D', data, '-m', 'fast', '-w', 'stop'], options);
    await rm(socket, { recursive: true, force: true });
  }
}
