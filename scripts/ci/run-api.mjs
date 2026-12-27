import { appendFileSync } from 'node:fs';
import { apiFiles, listVitest, runVitest, splitDatabase } from './plan.mjs';

const target = process.argv[2];
const cwd = 'apps/api';
const { unit, database } = apiFiles(listVitest(cwd, ['--dir', 'src']));
const groups = splitDatabase(database);
const files = target === 'unit' ? unit : groups[Number(target) - 1]?.files;
if (!files?.length) throw new Error('API 测试分片为空或未指定');
if (target !== 'unit' && (!process.env.TEST_DATABASE_URL || !process.env.APP_DATABASE_URL)) {
  throw new Error('数据库分片必须同时配置测试库和应用角色');
}

const parallel = target !== 'unit' && process.env.CI_SECOND_DATABASE !== undefined;
const config = parallel ? ['--config', '../../scripts/ci/vitest-db.mjs'] : [];
const { actual, passed } = runVitest(cwd, files, ['exec', 'vitest', 'run', ...config, '--dir', 'src', ...files]);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, 'files=' + JSON.stringify(actual) + '\n');
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `API ${target}：${actual.length} 个文件，${passed} 条通过\n`);
}
