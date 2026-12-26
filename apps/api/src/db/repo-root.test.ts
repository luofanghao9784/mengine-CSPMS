import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { assertCredentialsFileOutsideRepo } from './credentials-path.ts';
import { findApplicationInstallRoot, resolveCredentialsForbiddenRoot } from './repo-root.ts';

const INSTALL_ROOT = path.join(os.tmpdir(), 'mengine-fake-release-r2');

function prepareReleaseLayout(): void {
  fs.rmSync(INSTALL_ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.join(INSTALL_ROOT, 'apps/api/dist/db'), { recursive: true });
  fs.writeFileSync(
    path.join(INSTALL_ROOT, 'apps/api/package.json'),
    JSON.stringify({ name: '@mengine/api', version: '0.0.0' }),
  );
  fs.writeFileSync(path.join(INSTALL_ROOT, 'deploy-meta.env'), 'COMMIT_SHA=测试-演示\n');
}

afterEach(() => {
  fs.rmSync(INSTALL_ROOT, { recursive: true, force: true });
});

describe('resolveCredentialsForbiddenRoot（部署 release 布局）', () => {
  it('无 git / 无 pnpm-workspace 时以应用安装根为禁区', () => {
    prepareReleaseLayout();
    const moduleDir = path.join(INSTALL_ROOT, 'apps/api/dist/db');
    expect(resolveCredentialsForbiddenRoot(moduleDir)).toBe(INSTALL_ROOT);
    expect(findApplicationInstallRoot(moduleDir)).toBe(INSTALL_ROOT);
  });

  it('/opt/jianli/shared 类路径在 release 根外允许', () => {
    prepareReleaseLayout();
    const sharedDir = path.join(fs.realpathSync.native(os.tmpdir()), 'mengine-opt-jianli-shared-r2');
    fs.mkdirSync(sharedDir, { recursive: true });
    const creds = path.join(sharedDir, 'owner-creds.txt');
    expect(assertCredentialsFileOutsideRepo(creds, INSTALL_ROOT)).toBe(creds);
    fs.rmSync(sharedDir, { recursive: true, force: true });
  });

  it('release 内 apps/api 路径仍被拒绝', () => {
    prepareReleaseLayout();
    const inside = path.join(INSTALL_ROOT, 'apps/api/测试凭据.txt');
    expect(() => assertCredentialsFileOutsideRepo(inside, INSTALL_ROOT)).toThrow();
  });
});