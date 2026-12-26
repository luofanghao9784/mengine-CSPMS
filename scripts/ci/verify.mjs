import { DATABASE_SHARDS, verifySet } from './plan.mjs';

const needs = JSON.parse(process.env.CI_NEEDS);
const type = process.argv[2];
const expected = JSON.parse(needs['shard-plan'].outputs[type]);
const results = [];
const jobs = type === 'database' ? ['test-db', DATABASE_SHARDS, 'files'] : ['e2e', 2, 'cases'];
const [prefix, count, key] = jobs;
if (needs['shard-plan'].result !== 'success') throw new Error('测试清单未成功生成');
for (let i = 1; i <= count; i++) {
  const name = prefix + '-shard-' + i;
  const shard = needs[name];
  if (shard?.result !== 'success') throw new Error(name + ' 未成功');
  const items = JSON.parse(shard.outputs[key]);
  if (!items.length) throw new Error(name + ' 为空');
  results.push(...items);
}
verifySet(expected, results, type);
console.log(`${type}：${results.length} 项全部通过，无重复或遗漏`);
