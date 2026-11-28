import { defineConfig } from 'prisma/config';

/**
 * Prisma CLI 配置（F-13）。
 *
 * Prisma 7 起连接串不再写在 schema.prisma 里，统一从这里读环境变量。
 * 仓库里不放任何真实连接串：本地值写在 apps/api/.env（不入库），
 * 密钥与测试环境地址由部署环境注入。
 *
 * DATABASE_URL 缺省时这里给空串，让 Prisma 自己报「缺连接串」并退出非 0，
 * 而不是让配置模块在加载阶段抛一个看不出原因的异常。
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // 占位种子入口：本任务没有业务表，脚本只校验连通性，可重复执行。
    seed: 'node src/db/cli.ts seed',
  },
  datasource: {
    url: process.env['DATABASE_URL'] ?? '',
  },
});
