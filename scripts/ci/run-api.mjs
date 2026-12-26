import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { apiFiles, listVitest, splitDatabase, verifySet } from './plan.mjs';

const target = process.argv[2];
const cwd = 'apps/api';
const { unit, database } = apiFiles(listVitest(cwd, ['--dir', 'src']));
const groups = splitDatabase(database);
const files = target === 'unit' ? unit : groups[Number(target) - 1]?.files;
if (!files?.length) throw new Error('API 测试分片为空或未指定');
if (target !== 'unit' && (!process.env.TEST_DATABASE_URL || !process.env.APP_DATABASE_URL)) {
  throw new Error('数据库分片必须同时配置测试库和应用角色');
}

const dir = mkdtempSync(join(tmpdir(), 'api-report-'));
try {
  const output = join(dir, 'results.json');
  const parallel = target !== 'unit' && process.env.CI_SECOND_DATABASE !== undefined;
  const config = parallel ? ['--config', '../../scripts/ci/vitest-db.mjs'] : [];
  execFileSync('pnpm', ['exec', 'vitest', 'run', ...config, '--dir', 'src', ...files,
    '--reporter=default', '--reporter=json', '--outputFile.json=' + output], { cwd, stdio: 'inherit' });
  const report = JSON.parse(readFileSync(output, 'utf8'));
  const actual = report.testResults.map(result => relative(cwd, result.name));
  verifySet(files, actual, 'API 测试文件');
  for (const result of report.testResults) {
    if (!result.assertionResults.length) throw new Error('空测试文件：' + result.name);
    for (const item of result.assertionResults) {
      if (item.status !== 'passed' || /未启用：没有可用测试库|缺少 APP_DATABASE_URL|给出明确的跳过原因/u.test(item.fullName)) {
        throw new Error('测试未实际通过：' + item.fullName);
      }
    }
  }
  if (report.numTotalTests <= 0 || report.numTotalTests !== report.numPassedTests ||
      report.numFailedTests || report.numPendingTests || report.numTodoTests) {
    throw new Error('API 测试计数不匹配');
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'files=' + JSON.stringify(actual) + '\n');
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `API ${target}：${actual.length} 个文件，${report.numPassedTests} 条通过\n`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
