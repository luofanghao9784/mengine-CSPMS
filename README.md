# 梦擎监理管理系统（mengine-CSPMS）

英文名：Mengine Construction Supervision Project Management System，简称 mengine-CSPMS。

梦擎监理管理系统是一套工程监理业务管理系统：覆盖监理公司的人员与项目管理、项目现场的日常监理记录、总监审批、危大工程管理、事件提醒、资料归档与台账查询。本项目参照一套第三方监理管理系统的功能做重新实现，**仅参照功能与流程，不复用其代码、数据或素材**。

> 本仓库为私有仓库。文档均已脱敏：不含参照系统账号、真实人名、手机号、单位名和项目名。

## 系统结构

参照系统分为「公司端（管理端）」和「项目端（监理作业端）」两套前端、共用一个后端。梦擎监理管理系统是否沿用这种分层、两端的菜单与数据范围如何划分，**正在评估优化，方案确定前不固化**（见 `docs/` 中后续补充的层级方案）。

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

以上检查都在仓库根目录执行，并递归跑 `apps/*` 与 `packages/*`。`packages/shared`、`apps/web` 与 `apps/api` 已有用例，会真实执行。`design/` 已在 `pnpm-workspace.yaml` 里显式排除，lint 配置也忽略该目录，根脚本不会扫描它。

前端开发服务器：

```bash
pnpm --filter web dev
```

`apps/web` 目前是 Vite + React 19 + TypeScript + Tailwind CSS 4 + shadcn/ui 脚手架，只有显示系统名的占位页；路由方案（hash / browser）与业务页面待层级方案确定后再接入。根目录暂不提供聚合的 `pnpm dev`。

后端（`apps/api`）是 Fastify + TypeScript 骨架：只有 `GET /healthz`（进程存活）与 `GET /readyz`（进程就绪，数据库检查预留），不连数据库，也没有鉴权和业务接口。启动前需要环境变量，键与示例值见 `apps/api/.env.example`（`.env` 不入库）：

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
