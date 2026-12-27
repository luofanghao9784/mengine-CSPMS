import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserCases, listBrowser, verifySet } from '../../scripts/ci/plan.mjs';

export function prepareShard(shard, dir) {
  if (!['1/2', '2/2'].includes(shard)) throw new Error('无效浏览器分片：' + shard);
  const selected = listBrowser().filter((_, index) => index % 2 === Number(shard[0]) - 1);
  if (!selected.length) throw new Error('浏览器分片为空');
  const list = join(dir, 'tests.txt');
  const report = join(dir, 'report.json');
  writeFileSync(list, selected.map(item => item.title).join('\n'));
  return { list, report, expected: selected.map(item => item.id) };
}

export function verifyShard({ report, expected }) {
  const cases = browserCases(JSON.parse(readFileSync(report, 'utf8')));
  const ids = cases.map(item => item.id);
  verifySet(expected, ids, '浏览器用例');
  for (const { test, title } of cases) {
    if (test.expectedStatus !== 'passed' || test.results.length !== 1 || test.results[0].status !== 'passed') {
      throw new Error('用例未一次通过：' + title);
    }
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'cases=' + JSON.stringify(ids) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `浏览器 ${ids.length} 条通过\n`);
}
