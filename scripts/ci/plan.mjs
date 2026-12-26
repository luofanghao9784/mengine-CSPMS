import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import seconds from './db-seconds.json' with { type: 'json' };

export function verifySet(expected, actual, name) {
  const wanted = new Set(expected);
  const seen = new Set(actual);
  const missing = expected.filter(id => !seen.has(id));
  const extra = actual.filter(id => !wanted.has(id));
  if (!expected.length || wanted.size !== expected.length || seen.size !== actual.length ||
      missing.length || extra.length) {
    throw new Error(`${name} 为空、重复或不匹配，缺少 ${missing.join(',')}，多出 ${extra.join(',')}`);
  }
}

export const DATABASE_SHARDS = 5;

export function databaseSeconds(file, durations = seconds) {
  return durations[file] ?? 30;
}

// 使用独占测试库时的文件耗时，避免把等待其他文件释放迁移锁的时间算进去。
export function splitDatabase(files, durations = seconds) {
  const groups = Array.from({ length: DATABASE_SHARDS }, () => ({ seconds: 0, files: [] }));
  const cost = file => databaseSeconds(file, durations);
  for (const file of [...files].sort((a, b) => cost(b) - cost(a))) {
    const group = groups.reduce((best, next) => next.seconds < best.seconds ? next : best);
    group.files.push(file);
    group.seconds += cost(file);
  }
  return groups;
}

export function apiFiles(files) {
  const database = [];
  const unit = [];
  for (const file of files) {
    // 权限矩阵等混合文件也要在有数据库的任务中完整执行一次。
    const needsDb = file.includes('.integration.') ||
      /\bregisterDatabaseSuite\s*\(/u.test(readFileSync(join('apps/api', file), 'utf8'));
    if (needsDb) database.push(file);
    else unit.push(file);
  }
  return { unit, database };
}

export function listVitest(cwd, args = []) {
  const output = execFileSync('pnpm', ['exec', 'vitest', 'list', '--filesOnly', ...args],
    { cwd, encoding: 'utf8' });
  return output.split(/\r?\n/u).filter(Boolean).map(file => relative(cwd, resolve(cwd, file))).sort();
}

// 同一份清单用于分配及核验。按顺序交替分配，连续的深链刷新场景会均分给两个任务。
export function browserCases(report) {
  const cases = [];
  function visit(suite, parents) {
    const titles = [...parents, suite.title];
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        cases.push({
          id: test.projectId + '/' + spec.id,
          file: spec.file,
          title: [`[${test.projectName}]`, ...titles, spec.title].join(' › '),
          test,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, titles);
  }
  for (const suite of report.suites) visit(suite, []);
  return cases;
}

export function listBrowser() {
  const output = execFileSync('pnpm', ['exec', 'playwright', 'test', '-c', 'e2e/playwright.config.ts',
    '--list', '--reporter=json'], { encoding: 'utf8' });
  return browserCases(JSON.parse(output));
}
