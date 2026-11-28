/**
 * `docker-compose.dev.yml` 与初始化 SQL 的静态检查（F-13）。
 *
 * CI 里没有 Docker，起不了容器；但「只绑回环」「本地假口令」「角色分离」
 * 这些约定必须被真实检查，否则很容易被后来的改动悄悄破坏。
 * 这里直接读文件断言，不依赖 Docker。
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const COMPOSE_PATH = path.join(REPO_ROOT, 'docker-compose.dev.yml');
const INIT_DIR = path.join(REPO_ROOT, 'docker', 'postgres', 'init');

async function readCompose(): Promise<string> {
  return readFile(COMPOSE_PATH, 'utf8');
}

describe('docker-compose.dev.yml', () => {
  it('使用 PostgreSQL 16 镜像', async () => {
    expect(await readCompose()).toContain('image: postgres:16');
  });

  it('端口只绑定 127.0.0.1，不对外暴露', async () => {
    const text = await readCompose();

    // 抓 ports 段下所有 "主机:容器" 映射，逐个检查主机部分。
    const mappings = [...text.matchAll(/^\s+-\s+'([^']+)'\s*$/gmu)]
      .map((match) => match[1] ?? '')
      .filter((value) => value.includes(':') && !value.startsWith('./'));

    expect(mappings.length).toBeGreaterThan(0);
    for (const mapping of mappings) {
      expect(mapping.startsWith('127.0.0.1:')).toBe(true);
    }
  });

  it('没有任何真实主机名、域名或非本地地址', async () => {
    const text = await readCompose();

    expect(text).not.toMatch(/@(?!127\.0\.0\.1)[a-z0-9.-]+\.(?:com|cn|net|org)/iu);
    expect(text).not.toMatch(/https?:\/\//u);
    expect(text).not.toMatch(/\b(?:prod|staging|生产|测试环境地址)\b/u);
  });

  it('口令是带明确本地标记的假值', async () => {
    const text = await readCompose();

    expect(text).toContain('local-dev-only-migrator');
    // 口令值必须带 local-dev-only 前缀，一眼能看出是本地假值。
    const passwordLines = text
      .split('\n')
      .filter((line) => line.includes('PASSWORD') || line.includes('password'));
    expect(passwordLines.length).toBeGreaterThan(0);
    for (const line of passwordLines) {
      expect(line).toContain('local-dev-only');
    }
  });

  it('挂载初始化脚本目录，且声明数据卷', async () => {
    const text = await readCompose();

    expect(text).toContain('/docker-entrypoint-initdb.d:ro');
    expect(text).toMatch(/^volumes:/mu);
    expect(text).toContain('postgres-dev-data:');
  });
});

describe('docker/postgres/init 初始化脚本', () => {
  it('建立迁移角色与应用角色，且应用角色不是超级用户', async () => {
    const roles = await readFile(path.join(INIT_DIR, '01-roles.sql'), 'utf8');

    expect(roles).toContain('CREATE ROLE mengine_app LOGIN');
    expect(roles).toContain('NOSUPERUSER');
    expect(roles).toContain('NOCREATEDB');
    // 应用角色不能建对象：public schema 只给 USAGE。
    expect(roles).toContain('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    expect(roles).toContain('GRANT USAGE ON SCHEMA public TO mengine_app');
    expect(roles).not.toContain('GRANT CREATE ON SCHEMA public TO mengine_app');
    // 只允许 NOSUPERUSER；出现 "SUPERUSER"（无 NO 前缀）就说明给了超级用户权限。
    expect(roles).not.toMatch(/(?<!NO)SUPERUSER\s*;/u);
  });

  it('测试库名以 _test 结尾，符合 db:reset 的允许条件', async () => {
    const testDb = await readFile(path.join(INIT_DIR, '02-test-database.sql'), 'utf8');

    expect(testDb).toContain('CREATE DATABASE mengine_test');
    expect(testDb).not.toMatch(/CREATE DATABASE (?!mengine_test)\w+/u);
  });

  it('初始化脚本里没有真实凭据，口令都带本地假值标记', async () => {
    for (const file of ['01-roles.sql', '02-test-database.sql']) {
      const sql = await readFile(path.join(INIT_DIR, file), 'utf8');
      const passwordLines = sql.split('\n').filter((line) => line.includes('PASSWORD'));
      for (const line of passwordLines) {
        expect(line).toContain('local-dev-only');
      }
    }
  });
});
