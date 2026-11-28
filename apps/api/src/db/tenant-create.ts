import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { hashPassword } from '../auth/password.ts';
import { createDb } from '../data/db.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { createUser, findUserByPhone } from '../data/users.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';
import type { CommandIo, CommandResult } from './commands.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

export interface TenantCreateArgv {
  readonly name: string;
  readonly ownerPhone: string;
  readonly ownerName: string;
  readonly credentialsFile: string;
  readonly confirmProduction: boolean;
}

function parseTenantCreateArgv(argv: readonly string[]): TenantCreateArgv | { error: string } {
  const map = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (!token.startsWith('--')) {
      continue;
    }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      if (key === 'confirm-production') {
        map.set(key, 'true');
        continue;
      }
      return { error: `缺少参数：--${key}` };
    }
    map.set(key, next);
    index += 1;
  }

  const name = map.get('name');
  const ownerPhone = map.get('owner-phone');
  const ownerName = map.get('owner-name');
  const credentialsFile = map.get('credentials-file');
  if (name === undefined || ownerPhone === undefined || ownerName === undefined || credentialsFile === undefined) {
    return { error: '用法：tenant:create --name <租户名> --owner-phone <电话> --owner-name <姓名> --credentials-file <绝对路径> [--confirm-production]' };
  }

  return {
    name,
    ownerPhone,
    ownerName,
    credentialsFile,
    confirmProduction: map.get('confirm-production') === 'true',
  };
}

function assertCredentialsFileOutsideRepo(filePath: string): void {
  const resolved = path.resolve(filePath);
  const relative = path.relative(REPO_ROOT, resolved);
  if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    throw new Error('凭据文件必须写在仓库目录之外');
  }
}

function generateInitialPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = randomBytes(24);
  let out = '';
  for (let index = 0; index < 20; index += 1) {
    const byte = bytes[index] ?? 0;
    out += alphabet[byte % alphabet.length]!;
  }
  return `测试-${out}-演示口令`;
}

export async function runTenantCreate(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo,
): Promise<CommandResult> {
  const parsed = parseTenantCreateArgv(argv);
  if ('error' in parsed) {
    io.err(parsed.error);
    return { exitCode: 2 };
  }

  const appEnv = env['APP_ENV'];
  if (appEnv === 'production' && !parsed.confirmProduction) {
    io.err('APP_ENV=production 时必须显式传入 --confirm-production');
    return { exitCode: 1 };
  }

  let databaseUrl: string;
  try {
    const target = parseDatabaseUrl(env['DATABASE_URL']);
    assertProductionDatabaseUrlWithoutSchema(target.url, appEnv);
    databaseUrl = target.url;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(message);
    return { exitCode: 1 };
  }

  try {
    assertCredentialsFileOutsideRepo(parsed.credentialsFile);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(message);
    return { exitCode: 1 };
  }

  const db = createDb(databaseUrl);
  const initialPassword = generateInitialPassword();
  let wroteNewPassword = true;
  try {
    const passwordHash = await hashPassword(initialPassword);
    const adminRoleId = await findRoleIdByCode(db, 'company_admin');
    await db.transaction(async (tx) => {
      const existing = await findUserByPhone(tx, parsed.ownerPhone);
      let ownerUser = existing;
      if (ownerUser === null) {
        ownerUser = await createUser(tx, {
          phone: parsed.ownerPhone,
          displayName: parsed.ownerName,
          passwordHash,
        });
      } else {
        wroteNewPassword = false;
      }

      const tenant = await createTenant(tx, parsed.name);
      await addTenantMember(tx, {
        tenantId: tenant.id,
        userId: ownerUser.id,
        kind: 'staff',
        roleId: adminRoleId,
        isOwner: true,
      });
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    const message = error instanceof Error ? error.message : String(error);
    io.err(`开租户失败：${name} ${message}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }

  const body = wroteNewPassword
    ? `phone=${parsed.ownerPhone}\npassword=${initialPassword}\n`
    : `phone=${parsed.ownerPhone}\npassword=(演示-沿用已有口令，未重置)\n`;
  await writeFile(parsed.credentialsFile, body, { encoding: 'utf8', mode: 0o600 });
  await chmod(parsed.credentialsFile, 0o600);

  io.out('已写入凭据文件');
  return { exitCode: 0 };
}