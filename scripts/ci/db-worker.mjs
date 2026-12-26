// 两个 Vitest 进程各用一个测试库，文件内的并发迁移仍经过真实的库级锁。
import { assertIdentifier, isTestDatabaseName, parseDatabaseUrl } from '../../apps/api/src/db/target.ts';

const { VITEST_POOL_ID: slot, CI_SECOND_DATABASE: second } = process.env;
if (slot !== '1' && slot !== '2') throw new Error('未知的数据库测试进程');
const migration = parseDatabaseUrl(process.env.TEST_DATABASE_URL);
const app = parseDatabaseUrl(process.env.APP_DATABASE_URL);
if (!migration.isTestDatabase || migration.database !== app.database ||
    migration.host !== app.host || migration.port !== app.port) {
  throw new Error('迁移角色和应用角色必须指向同一测试库');
}
if (!second || second.length > 63 || !isTestDatabaseName(second) || second === migration.database) {
  throw new Error('第二个测试库必须独立且以 _test 结尾');
}
assertIdentifier(second, '第二个测试库名');

const migratorUrl = new URL(migration.url);
const appUrl = new URL(app.url);
if (migratorUrl.searchParams.has('database') || appUrl.searchParams.has('database')) {
  throw new Error('不允许用查询参数覆盖测试库名');
}
if (slot === '2') {
  migratorUrl.pathname = '/' + second;
  appUrl.pathname = '/' + second;
}
process.env.TEST_DATABASE_URL = migratorUrl.href;
process.env.MIGRATION_DATABASE_URL = migratorUrl.href;
process.env.APP_DATABASE_URL = appUrl.href;
process.env.DATABASE_URL = appUrl.href;
