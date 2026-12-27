# 岚云监理管理系统（Lanyun CSPMS）

英文短名：Lanyun CSPMS；英文全称：Construction Supervision Project Management System。

岚云监理管理系统是一套工程监理业务管理系统：覆盖监理公司的人员与项目管理、项目现场的日常监理记录、总监审批、危大工程管理、事件提醒、资料归档与台账查询。本项目参照一套第三方监理管理系统的功能做重新实现，**仅参照功能与流程，不复用其代码、数据或素材**。

> 本仓库为私有仓库。文档均已脱敏：不含参照系统账号、真实人名、手机号、单位名和项目名。

## 系统结构

参照系统分为「公司端（管理端）」和「项目端（监理作业端）」两套前端、共用一个后端。岚云监理管理系统是否沿用这种分层、两端的菜单与数据范围如何划分，**正在评估优化，方案确定前不固化**（见 `docs/` 中后续补充的层级方案）。

功能范围（来自参照系统，按模块逐步实现）：

- 公司侧：项目监理总览、公司用户、项目、主管部门/建设单位/施工单位账号、施工人员、公司知识库。
- 项目侧：首页看板、每日记录（约 40 种表单）、周报/月报/期报、总监审批、危大管理、事件提醒、资料上传与归档、全域搜索、台账查询、规范查询。

前端使用侧边栏布局；具体的路由与应用拆分待层级方案确定后再定。

## 技术栈（以首批任务落地为准）

- 前端：Vite + React 19 + TypeScript + Tailwind CSS 4 + shadcn/ui（base-nova）+ Lucide 图标；少量 React Bits 风格动效（尊重 `prefers-reduced-motion`）。主色为工地橙，中性色为石板灰。
- 后端：Node.js（22 LTS）+ TypeScript，REST 接口，统一错误格式。
- 数据库：PostgreSQL 16，迁移版本化；测试库可重复重置。
- 包管理与结构：pnpm workspace（`apps/web`、`apps/api`、`packages/*`）。
- 测试：Vitest（单元/接口）、Playwright（端到端，后续批次）。
- 代码检查：oxlint（warning 视为失败）、TypeScript 严格模式。

## 开发流程摘要

完整规则见 `AGENTS.md`，要点：

1. 一个 PR 只做一件可独立验收的事，改动控制在可评审规模；开工前写清范围、禁止项、验收表和双向权限用例。
2. 开发由 Cloud Agent 完成，PR 以草稿方式提出；推送前自查验收表并做影响面检查（blast-radius）。
3. CI 全绿 + 独立审核账号批准后 squash 合并。CI 只在 PR 和推送 `main` 时运行。
4. 每批合并后部署测试环境，做冒烟检查；失败自动回滚。
5. 只用编造的假数据；不得把参照系统的任何真实数据、截图、账号带入仓库。
6. 提交信息、PR 描述、审核评论一律简体中文。

## 本地开发

需要 Node.js 22 LTS（见 `.nvmrc`）和 pnpm 12（见根 `package.json` 的 `packageManager`，当前为 12.23.0）。

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

以上检查在仓库根目录执行。`pnpm test` 运行共享包、Web、API 单元测试和微信小程序专项测试。单跑小程序用 `pnpm test:wechat`，测试使用模拟微信宿主加载真实页面，不读取本机服务地址。`design/` 不参与工作区检查。

在暂存新文件后运行 `node scripts/ci/check-plan.mjs`，核对 Git 跟踪的测试文件是否都被收集。各组 Vitest 实际报告须与文件清单一致，空文件、跳过、待办和计数不符均会失败。CI 对业务改动缺少同端测试给出提示，具体改动与用例是否对应仍需审查。`pnpm e2e` 默认跑全量浏览器测试，CI 用 `E2E_SHARD=1/2` 和 `E2E_SHARD=2/2` 分配到两个独立测试库，再校验实际通过的用例标识。CI 复用 Ubuntu 24.04 运行库，按架构和 Playwright 版本缓存无头 Chromium 及中文字体。每次运行都会验证浏览器能启动。编排脚本会核对服务退出状态，服务提前退出或关闭报错时任务失败。页面截图任务仅在设置 `E2E_SCREENSHOT_DIR` 后注册。

前端开发服务器：

```bash
pnpm --filter web dev
```

`apps/web` 目前是 Vite + React 19 + TypeScript + Tailwind CSS 4 + shadcn/ui 脚手架，首页挂的是 F-08 的应用外壳（`AppShell`：可折叠侧栏 248/64px、顶栏用户菜单占位、内容区），导航数据由外部注入，当前只有一份两个占位项的假配置；`/components` 是开发用示例页（含 F-06 组件、F-07 动效与 F-08 外壳区块），生产构建不含该页。整站路由层级与业务页面待层级方案确定后再接入。根目录暂不提供聚合的 `pnpm dev`。

后端（`apps/api`）是 Fastify + TypeScript 骨架：`GET /healthz`（进程存活）与 `GET /readyz`（进程就绪，含数据库连通检查），没有鉴权和业务接口。启动前需要环境变量，键与示例值见 `apps/api/.env.example`（`.env` 不入库）：

- `TOKEN_TTL_SECONDS`：普通登录的令牌有效期，默认 3600 秒；
- `TOKEN_REMEMBER_TTL_SECONDS`：勾选「记住登录」时的令牌与会话有效期，默认 604800 秒（7 天），不得超过 7 天上限。

前端令牌存储：勾选「记住登录」写 `localStorage`（7 天），不勾选写 `sessionStorage`（同一标签页刷新仍有效，关闭标签即失效）；任何情况下都不存密码。

```bash
cp apps/api/.env.example apps/api/.env
pnpm dev:api                  # 开发模式：node --conditions=development --watch，直接跑 TS 源码
pnpm build && pnpm start:api  # 先构建，再用 dist 产物启动
```

`apps/api` 通过包名 `@mengine/shared` 引用共用模块，不再用相对路径深入别的包。该包的 `exports` 有两条路径：

- 带 `--conditions=development`（`pnpm dev:api`）时解析到 `packages/shared/src/index.ts`，改 shared 源码不用先构建；
- 默认解析到 `packages/shared/dist/index.js`，所以 `start:api` 前必须先 `pnpm build`。

`pnpm build` 用 pnpm 的依赖拓扑排序，`packages/shared` 会先于 `apps/api` 构建。验证方法：删掉各包 `dist` 后执行全量构建，再启动：

```bash
rm -rf packages/shared/dist apps/api/dist
pnpm build
APP_ENV=test PORT=3100 pnpm start:api   # /healthz 应返回 200
```

`APP_ENV`、`PORT` 为必需项，缺失或取值非法时进程以非 0 退出码结束，错误信息只报变量名与原因，不回显变量的值。所有响应都带 `x-request-id`，非 2xx 响应统一为 `{ code, message, requestId }`。运行期出现未处理的 Promise 拒绝时，进程记一条脱敏后的 error 日志并以退出码 1 结束，不带着未知状态继续服务。

## 数据库

PostgreSQL 16。迁移用 **Prisma Migrate**（选型理由见下），迁移文件版本化，不接受手改库。

### 一条命令起库并迁移

```bash
pnpm db:setup     # 起本地库（127.0.0.1:55432）→ 等健康检查 → 跑迁移
```

只想起库、或起完自己跑迁移：

```bash
pnpm db:up        # 只起库并等健康检查通过
pnpm db:migrate   # 执行迁移（已应用的会跳过，可重复执行）
pnpm db:down      # 停库（保留数据卷）
```

`pnpm db:setup` / `db:up` 需要本机装好 Docker。本地库由 `docker-compose.dev.yml` 定义：**只绑 `127.0.0.1`**，端口 `55432`，账号口令全是 `local-dev-only-*` 的本地假值——仓库里不放任何真实连接串，CI 与部署环境一律由环境变量注入。

### 迁移与种子脚本

根目录与 `apps/api` 下都有同名脚本，行为一致：

| 脚本 | 作用 | 约束 |
| --- | --- | --- |
| `pnpm db:migrate` | 执行待应用的迁移 | 可重复执行；只追加，不破坏数据 |
| `pnpm db:reset` | 清空 schema 后重放全部迁移 | **只允许库名以 `_test` 结尾**，否则直接拒绝且不建任何连接 |
| `pnpm db:seed` | 占位种子入口 | 幂等；当前没有业务表，只校验连通性、不写数据 |
| `pnpm db:check` | 检查迁移可在空库重放 | 有测试库时真跑两遍（第二遍必须没有待应用迁移）并清理自己的 schema |

`db:reset` 的库名判定只看**库名**，不看 `APP_ENV`：环境变量可能配错，库名是硬边界。指向非测试库时进程以非 0 退出码结束并打印拒绝原因，这条路径有单元测试与真实入口测试两个方向。

### 连接串：迁移角色与应用角色分开

两个角色职责不同，连接串也分开：

| 变量 | 角色 | 权限 |
| --- | --- | --- |
| `MIGRATION_DATABASE_URL` | `mengine_migrator` | 库属主，负责 DDL：建 schema、跑迁移 |
| `DATABASE_URL` | `mengine_app` | 应用运行期角色：`CONNECT` + `public` 的 `USAGE`，**没有** `CREATE` |

约定：应用角色**不是**超级用户、**不是**库属主，因此不能 `DROP DATABASE`，也不能在 `public` 里建表；业务表一律由迁移角色创建。这条边界有真实数据库用例双向验证（有权限能做 / 无权限做不了），本地初始化脚本见 `docker/postgres/init/`。

### `readyz` 与数据库

`GET /readyz` 会真的探活数据库：

- 库可连：`200`，`{ status: "ready", checks: { process: "up", database: "up" } }`；
- 库连不上：`503`，统一错误格式 `{ code: "DATABASE_UNAVAILABLE", message, requestId }`；
- 未配置 `DATABASE_URL`：`503`，`message` 明确写「数据库未配置」，便于区分「没配」和「连不上」。

响应与日志都不含连接串、口令、驱动错误原文；探活失败只以枚举原因（`not-configured` / `unreachable`）记一条 warn 日志。未配置数据库时进程仍能启动，只是 `/readyz` 不就绪。

### 迁移工具选型：Prisma Migrate

| 维度 | Prisma Migrate 7 | Drizzle Kit 0.31 |
| --- | --- | --- |
| 脚本命名 | 自带 `migrate deploy` / `migrate status`，与手册的 `db:migrate` / `db:seed` 命名一致 | 需要自己拼 `generate` + `migrate` 两步，`db:seed` 也得自己写 |
| 空基线迁移 | 一条只有注释的 `migration.sql` 即可建立 `_prisma_migrations` 与版本链 | 靠 schema 快照 diff 生成，空基线要手工造目录 |
| 重放与幂等 | `migrate deploy` 天然幂等，已应用迁移跳过 | `migrate` 也幂等，但两套目录/日志文件增加理解成本 |
| 并发隔离 | 迁移按 `?schema=` 作用域，advisory lock 按 schema 生效；两组测试并发互不影响（已验证） | 同样支持，但没有 schema 级版本表的现成语义 |
| 依赖 | `prisma`（含 schema-engine），pnpm 12 需在 `pnpm-workspace.yaml` 的 `allowBuilds` 批准其 postinstall | `drizzle-kit` 会拉入 esbuild，同样需要批准构建脚本 |

选 Prisma 的主要原因是**脚本与语义直接对上手册**：`db:migrate` 就是 `migrate deploy`，`db:seed` 由 `prisma.config.ts` 的 `migrations.seed` 声明，空基线迁移是一条普通 SQL 文件，重放脚本能原样复用。代价是 Prisma 7 起连接串必须写在 `prisma.config.ts`（不再是 `schema.prisma` 的 `url`），且 `prisma migrate reset` 在代理环境会被自带拦截拒绝——因此 `db:reset` 改为自己执行 `DROP SCHEMA` + `CREATE SCHEMA` 再 `deploy`，语义等价且行为完全可控。

迁移从空基线 `prisma/migrations/00000000000000_baseline`（仅注释、无 DDL）起按任务递增；F-15a 起已落地租户、用户、权限目录与公司成员等业务表（见 `20261128160000_f15a_tenants_users_roles`）。

### 测试库隔离

每次测试运行使用**独立 schema**（`test_<随机十六进制>`），跑完即删。相比独立库，schema 方案不用为每次运行建库删库、也不会撞上 `pg_database` 的并发限制，两组测试并发跑时互不可见。实现见 `apps/api/src/db/test-database.ts`。

CI 把 `*.integration.test.ts` 和使用 `registerDatabaseSuite` 的混合文件只放入数据库任务。五个分片按 `scripts/ci/db-seconds.json` 记录的独占测试库文件耗时（秒）分配，新增文件暂估 30 秒。更新耗时时应使用无库级锁竞争的样本。每个分片在迁移前复制一个已授权的空库，两个 Vitest 进程各用一个库，长文件优先执行。同一用例内的并发迁移仍使用同一库，保留真实的迁移锁检查。

本地复现时，在仓库根目录配置独立的 `TEST_DATABASE_URL`、`APP_DATABASE_URL` 后运行 `node scripts/ci/run-api.mjs 1`（编号 1 到 5）。设置 `CI_SECOND_DATABASE` 为同一 PostgreSQL 实例上另一个授权相同的空测试库名，即可启用双库并行。两个库名均须以 `_test` 结尾。未设置时仍可单库运行。缺少数据库、出现占位用例、跳过或漏跑均报错。单独在 `apps/api` 运行 `pnpm test` 仍按环境变量注册全部测试，未配置数据库时只检查跳过原因。

需要在本地跑数据库用例时：

```bash
pnpm db:setup
cd apps/api
TEST_DATABASE_URL='postgresql://mengine_migrator:local-dev-only-migrator@127.0.0.1:55432/mengine_test' \
APP_DATABASE_URL='postgresql://mengine_app:local-dev-only-app@127.0.0.1:55432/mengine_test' \
pnpm test
```

## 目录约定（目标）

```
apps/web      前端应用
apps/api      后端接口
packages/     共享类型、共享脱敏函数等
deploy/       测试环境部署脚本与说明
docs/         口径说明、验收表（脱敏）
```

## 测试环境

地址与演示账号不写进仓库，见内部笔记；演示账号由种子数据生成，只用假数据。

## 许可证

本项目以 [Apache License 2.0](LICENSE) 开源。
