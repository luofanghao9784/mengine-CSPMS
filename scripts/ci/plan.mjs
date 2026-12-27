import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

export function verifyVitest(report, cwd, files) {
  const actual = report.testResults.map(result => relative(cwd, result.name));
  verifySet(files, actual, 'Vitest 测试文件');
  let count = 0;
  for (const result of report.testResults) {
    if (!result.assertionResults.length) throw new Error('空测试文件：' + result.name);
    count += result.assertionResults.length;
    for (const item of result.assertionResults) {
      if (item.status !== 'passed' || /未启用：没有可用测试库|缺少 APP_DATABASE_URL|给出明确的跳过原因/u.test(item.fullName)) {
        throw new Error('测试未实际通过：' + item.fullName);
      }
    }
  }
  if (report.numTotalTests !== count || report.numTotalTests !== report.numPassedTests ||
      report.numFailedTests || report.numPendingTests || report.numTodoTests) {
    throw new Error('Vitest 测试计数不匹配');
  }
  return actual;
}

export function runVitest(cwd, files, args) {
  const dir = mkdtempSync(join(tmpdir(), 'vitest-report-'));
  try {
    const output = join(dir, 'results.json');
    execFileSync('pnpm', [...args, '--reporter=default', '--reporter=json', '--outputFile.json=' + output],
      { cwd, stdio: 'inherit' });
    const report = JSON.parse(readFileSync(output, 'utf8'));
    return { actual: verifyVitest(report, cwd, files), passed: report.numPassedTests };
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

export const vitestSuites = {
  shared: { cwd: 'packages/shared', filters: ['--dir', 'src'] },
  web: { cwd: 'apps/web', filters: [] },
  wechat: { cwd: '.', filters: ['apps/wechat/test'] },
  rules: { cwd: '.', filters: ['scripts/test', 'e2e/scripts'] },
};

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
