import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiFiles, listBrowser, listVitest, splitDatabase, verifySet, vitestSuites } from './plan.mjs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0')
  .filter(file => /\.(test|spec)\.[cm]?[jt]sx?$/u.test(file));
const api = listVitest('apps/api', ['--dir', 'src']);
const { unit, database } = apiFiles(api);
const groups = splitDatabase(database);
verifySet(api, [...unit, ...groups.flatMap(group => group.files)], 'API 分组');
if (!unit.length || groups.some(group => !group.files.length)) throw new Error('存在空 API 分片');
const collected = api.map(file => 'apps/api/' + file);
for (const { cwd, filters } of Object.values(vitestSuites)) {
  const files = listVitest(cwd, filters);
  collected.push(...files.map(file => join(cwd, file)));
}
const dir = mkdtempSync(join(tmpdir(), 'ci-plan-'));
try {
  process.env.SEED_CREDENTIALS_FILE = join(dir, 'credentials.json');
  writeFileSync(process.env.SEED_CREDENTIALS_FILE, '{"version":1,"accounts":[]}');
  const cases = listBrowser();
  const ids = cases.map(item => item.id);
  verifySet(ids, ids, '浏览器用例');
  if (ids.length < 2) throw new Error('浏览器用例不足以分成两组');
  const specs = new Set(cases.map(item => item.file));
  verifySet(files, [...collected, ...Array.from(specs, name => 'e2e/tests/' + name)], '仓库测试发现');
  console.log(`共 ${files.length} 个测试文件，API 单元 ${unit.length}，数据库 ${database.length}，浏览器 ${ids.length} 条`);
  console.table(groups.map(group => ({ files: group.files.length, seconds: group.seconds })));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `database=${JSON.stringify(database)}\nbrowser=${JSON.stringify(ids)}\n`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
