import { randomInt } from 'node:crypto';
import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { access, open, unlink } from 'node:fs/promises';

import { hashPassword } from '../auth/password.ts';
import { createDb } from '../data/db.ts';
import { DATA_ERROR_CODES, DataError } from '../data/errors.ts';
import { decideReuseExistingUser } from '../data/member-rules.ts';
import {
  findRoleIdByCode,
  provisionTenantOwnerMember,
  userHasExternalMembership,
} from '../data/tenant-members.ts';
import { createTenant, findTenantByNameForUpdate, tenantHasActiveOwner } from '../data/tenants.ts';
import { createUser, findUserByPhone } from '../data/users.ts';
import {
  assertCredentialsFileOutsideRepo,
  assertCredentialsParentWritable,
} from './credentials-path.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';
import type { CommandIo, CommandResult } from './commands.ts';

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
    return {
      error:
        '用法：tenant:create --name <租户名> --owner-phone <电话> --owner-name <姓名> --credentials-file <绝对路径> [--confirm-production]',
    };
  }

  return {
    name,
    ownerPhone,
    ownerName,
    credentialsFile,
    confirmProduction: map.get('confirm-production') === 'true',
  };
}

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const INITIAL_PASSWORD_LENGTH = 20;

export function generateInitialPassword(length: number = INITIAL_PASSWORD_LENGTH): string {
  let out = '';
  for (let index = 0; index < length; index += 1) {
    out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)]!;
  }
  return out;
}

/** 仅删除本命令刚用 `wx` 创建的凭据文件。 */
async function removeCredentialsFileCreatedByThisRun(credentialsPath: string): Promise<void> {
  try {
    await unlink(credentialsPath);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return;
    }
    throw error;
  }
}

async function writeCredentials(
  handle: FileHandle,
  phone: string,
  password: string,
  wroteNewPassword: boolean,
): Promise<void> {
  const body = wroteNewPassword
    ? `# 演示环境初始凭据（测试数据）\nphone=${phone}\npassword=${password}\n`
    : `# 演示环境：复用已有账号（测试数据）\nphone=${phone}\npassword=(沿用已有口令，未重置)\n`;
  await handle.writeFile(body, { encoding: 'utf8' });
  await handle.sync();
}

type ProvisionOutcome =
  | { readonly kind: 'exists' }
  | { readonly kind: 'created'; readonly wroteNewPassword: boolean; readonly initialPassword: string };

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

  let credentialsPath: string;
  try {
    credentialsPath = assertCredentialsFileOutsideRepo(parsed.credentialsFile);
    assertCredentialsParentWritable(credentialsPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(message);
    return { exitCode: 1 };
  }

  try {
    await access(credentialsPath);
    io.err('凭据文件已存在，拒绝覆盖');
    return { exitCode: 1 };
  } catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      const message = error instanceof Error ? error.message : String(error);
      io.err(message);
      return { exitCode: 1 };
    }
  }

  const db = createDb(databaseUrl);
  const initialPassword = generateInitialPassword();
  const credentials = { handle: null as FileHandle | null, created: false };

  try {
    const outcome = await db.transaction(async (tx): Promise<ProvisionOutcome> => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [parsed.name]);

      const existing = await findTenantByNameForUpdate(tx, parsed.name);
      if (existing !== null && (await tenantHasActiveOwner(tx, existing.id))) {
        return { kind: 'exists' };
      }

      let wroteNewPassword = true;
      const existingUser = await findUserByPhone(tx, parsed.ownerPhone);
      let ownerUser = existingUser;
      if (ownerUser === null) {
        const passwordHash = await hashPassword(initialPassword);
        ownerUser = await createUser(tx, {
          phone: parsed.ownerPhone,
          displayName: parsed.ownerName,
          passwordHash,
          // F-94e：命令行为新租户创建的首任主管理员首次登录必须强制改密。
          mustChangePassword: true,
        });
      } else {
        wroteNewPassword = false;
        if (!ownerUser.isActive) {
          throw new DataError(DATA_ERROR_CODES.userInactive, '指定电话的用户已停用，不能设为主管理员');
        }
        // F-97-2：外部单位联系人账号不得反向开为主管理员；在任何写入前判定。
        const decision = decideReuseExistingUser({
          userExists: true,
          hasExternalMembership: await userHasExternalMembership(tx, ownerUser.id),
          alreadyCompanyMember: false,
        });
        if (decision.kind === 'reject_external_membership') {
          throw new DataError(
            DATA_ERROR_CODES.memberPhoneExists,
            '指定电话的用户已是外部单位联系人，不能设为主管理员',
          );
        }
        await tx.query(`UPDATE users SET display_name = $2 WHERE id = $1`, [ownerUser.id, parsed.ownerName]);
      }

      const tenant = existing ?? (await createTenant(tx, parsed.name));
      const adminRoleId = await findRoleIdByCode(tx, 'company_admin');
      await provisionTenantOwnerMember(tx, {
        tenantId: tenant.id,
        userId: ownerUser.id,
        adminRoleId,
      });

      const handle = await open(
        credentialsPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o600,
      );
      credentials.handle = handle;
      credentials.created = true;
      try {
        await writeCredentials(handle, parsed.ownerPhone, initialPassword, wroteNewPassword);
      } catch (writeError) {
        await handle.close();
        credentials.handle = null;
        credentials.created = false;
        await removeCredentialsFileCreatedByThisRun(credentialsPath);
        throw writeError;
      }

      return { kind: 'created', wroteNewPassword, initialPassword };
    });

    if (outcome.kind === 'exists') {
      io.out('租户已存在');
      return { exitCode: 0 };
    }

    io.out('已写入凭据文件');
    return { exitCode: 0 };
  } catch (error) {
    if (credentials.handle !== null) {
      await credentials.handle.close();
      credentials.handle = null;
    }
    if (credentials.created) {
      await removeCredentialsFileCreatedByThisRun(credentialsPath);
      credentials.created = false;
    }

    const name = error instanceof Error ? error.name : typeof error;
    const message = error instanceof Error ? error.message : String(error);
    io.err(`开租户失败：${name} ${message}`);
    return { exitCode: 1 };
  } finally {
    if (credentials.handle !== null) {
      await credentials.handle.close();
    }
    await db.close();
  }
}