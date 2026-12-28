import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFiles, splitDatabase, verifySet, verifyVitest } from '../ci/plan.mjs';

describe('CI 覆盖检查', () => {
  it('拒绝空清单、数量相同但漏跑、重复执行和未计划的文件', () => {
    expect(() => verifySet([], [], '测试')).toThrow();
    expect(() => verifySet(['a', 'b'], ['a', 'a'], '测试')).toThrow();
    expect(() => verifySet(['a'], ['a', 'a'], '测试')).toThrow();
    expect(() => verifySet(['a'], ['b'], '测试')).toThrow();
    expect(() => verifySet(['a', 'b'], ['b', 'a'], '测试')).not.toThrow();
  });

  it('混合权限文件只进数据库分片，纯单测单独运行', () => {
    const mixed = 'src/permissions/role-matrix.test.ts';
    const integration = 'src/db/roles.integration.test.ts';
    const unit = 'src/db/test-database.test.ts';
    expect(apiFiles([mixed, integration, unit])).toEqual({ unit: [unit], database: [mixed, integration] });
  });

  it('五分片按耗时分配，新增文件也不能漏跑', () => {
    const groups = splitDatabase(['a', 'b', 'c', 'd', 'e', 'new'], { a: 60, b: 60, c: 60, d: 60, e: 30 });
    expect(groups.map(group => group.seconds)).toEqual([60, 60, 60, 60, 60]);
    expect(groups.flatMap(group => group.files).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'new']);
  });

  it('完整 CI 仅用于 main 的 PR 和北京时间每日凌晨三点的计划任务', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const triggers = workflow.split('permissions:')[0];
    expect(triggers).toMatch(/^  pull_request:\n    branches:\n      - main$/mu);
    expect(triggers).toContain("  schedule:\n    - cron: '0 19 * * *'");
    expect(triggers).not.toMatch(/^  push:/mu);
    expect(workflow).toContain('group: ci-${{ github.workflow }}-${{ github.event_name }}-');
    const jobs = workflow.split('\njobs:\n')[1];
    expect(jobs.match(/^  [a-z0-9-]+:$/gmu)).toHaveLength(15);
  });

  it('推送到 main 只执行构建和基础功能检查，不启动全量测试', () => {
    const workflow = readFileSync('.github/workflows/main-smoke.yml', 'utf8');
    expect(workflow).toMatch(/^  push:\n    branches:\n      - main$/mu);
    expect(workflow).not.toMatch(/^  (pull_request|schedule):/mu);
    expect(workflow).toContain('run: pnpm build');
    expect(workflow).toContain('pnpm --filter @mengine/api exec vitest run src/app.test.ts');
    expect(workflow).toContain('pnpm --filter @mengine/web exec vitest run src/app/app-router.test.tsx');
    expect(workflow).not.toMatch(/pnpm (test|e2e)\b|run-api\.mjs|services:/u);
  });

  it('工作流声明全部数据库分片，汇总必须等待每一组', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const jobs = [...workflow.matchAll(/^  (test-db-shard-\d+):$/gmu)].map(match => match[1]);
    const groups = splitDatabase(['a', 'b', 'c', 'd', 'e']);
    expect(jobs).toEqual(groups.map((_, index) => 'test-db-shard-' + (index + 1)));
    expect(workflow).toContain('needs: [shard-plan, ' + jobs.join(', ') + ']');
  });

  it('第五组成功才允许汇总，失败、缺失或重复文件都拒绝', () => {
    const files = ['a', 'b', 'c', 'd', 'e'];
    const needs = { 'shard-plan': { result: 'success', outputs: { database: JSON.stringify(files) } } };
    for (const [index, file] of files.entries()) {
      needs['test-db-shard-' + (index + 1)] = { result: 'success', outputs: { files: JSON.stringify([file]) } };
    }
    const verify = () => spawnSync(process.execPath, ['scripts/ci/verify.mjs', 'database'], {
      env: { ...process.env, CI_NEEDS: JSON.stringify(needs) },
    }).status;
    expect(verify()).toBe(0);
    const fifth = needs['test-db-shard-5'];
    fifth.result = 'failure';
    expect(verify()).toBe(1);
    fifth.result = 'success';
    fifth.outputs.files = JSON.stringify(['a']);
    expect(verify()).toBe(1);
    delete needs['test-db-shard-5'];
    expect(verify()).toBe(1);
  });
});

describe('数据库分片内的并行隔离', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('TEST_DATABASE_URL', 'postgresql://fake_migrator@localhost/first_test?sslmode=disable');
    vi.stubEnv('APP_DATABASE_URL', 'postgresql://fake_app@localhost/first_test');
    vi.stubEnv('CI_SECOND_DATABASE', 'second_test');
    vi.stubEnv('VITEST_POOL_ID', '2');
    vi.stubEnv('MIGRATION_DATABASE_URL', '');
    vi.stubEnv('DATABASE_URL', '');
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([['1', 'first_test'], ['2', 'second_test']])('进程 %s 的四个连接都指向 %s，保留角色和参数', async (id, name) => {
    vi.stubEnv('VITEST_POOL_ID', id);
    await import('../ci/db-worker.mjs');
    const migrator = 'postgresql://fake_migrator@localhost/' + name + '?sslmode=disable';
    const app = 'postgresql://fake_app@localhost/' + name;
    expect(process.env.TEST_DATABASE_URL).toBe(migrator);
    expect(process.env.MIGRATION_DATABASE_URL).toBe(migrator);
    expect(process.env.APP_DATABASE_URL).toBe(app);
    expect(process.env.DATABASE_URL).toBe(app);
  });

  it.each([
    ['CI_SECOND_DATABASE', 'first_test'],
    ['CI_SECOND_DATABASE', 'a'.repeat(63) + '_test'],
    ['APP_DATABASE_URL', 'postgresql://fake_app@localhost/first_test?database=other_test'],
    ['CI_SECOND_DATABASE', 'production'],
    ['CI_SECOND_DATABASE', 'second?db=prod_test'],
    ['TEST_DATABASE_URL', 'postgresql://fake_migrator@localhost/production'],
    ['APP_DATABASE_URL', 'postgresql://fake_app@localhost/another_test'],
    ['VITEST_POOL_ID', '3'],
  ])('拒绝无效的 %s 配置 %s', async (key, value) => {
    vi.stubEnv(key, value);
    await expect(import('../ci/db-worker.mjs')).rejects.toThrow(/测试库|进程/u);
  });
});

describe('Vitest 实际执行报告', () => {
  function report() {
    return {
      testResults: [{ name: '/test/a.test.ts', assertionResults: [{ status: 'passed', fullName: '测试-正常' }] }],
      numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
    };
  }

  it('只接受清单完整、计数一致且确实通过的用例', () => {
    const check = value => verifyVitest(value, '/test', ['a.test.ts']);
    expect(check(report())).toEqual(['a.test.ts']);
    expect(() => check({ ...report(), testResults: [] })).toThrow();
    expect(() => check({ ...report(), numTotalTests: 2, numPassedTests: 2 })).toThrow();
    const empty = report();
    empty.testResults[0].assertionResults = [];
    expect(() => check(empty)).toThrow();
  });

  it.each(['pending', 'skipped', 'todo', 'failed'])('即使同文件已有通过项也拒绝 %s', status => {
    const value = report();
    value.testResults[0].assertionResults.push({ status, fullName: '测试-异常' });
    value.numTotalTests = 2;
    expect(() => verifyVitest(value, '/test', ['a.test.ts'])).toThrow('测试-异常');
  });
});
