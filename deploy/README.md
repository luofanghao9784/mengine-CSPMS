# deploy/ — 测试环境部署脚本（F-25 / F-26）

本目录提供测试环境（ssh 别名 `mengine-test`）的部署入口、服务器初始化文件（F-27）与集成测试。

- **`--dry-run`**：只读预检 + 本地打包，不改服务器（行为与 F-25 一致）。
- **正式发布**（`deploy-test.sh` 不带 `--dry-run`）：上传包、sha256 校验、经 `systemd-run` 临时 unit 执行版本化 `remote-deploy.sh`、冒烟；失败自动回滚。
- **回滚**：`rollback-test.sh --to <提交前 7 位>`。

不在本仓库对真实服务器执行命令；CI 与本地均使用桩 ssh / 桩服务器。

## 文件

| 文件 | 说明 |
| --- | --- |
| `deploy-test.sh` | 本地部署入口：`--dry-run` 或正式发布。 |
| `remote-deploy.sh` | 服务器上发布执行体（位于 `shared/scripts/<commit>/`）。 |
| `rollback-test.sh` | 本地触发远端回滚。 |
| `lib/` | 共用函数（路径校验、current 原子切换、Prisma 迁移 CLI、冒烟、锁）。 |
| `env-keys.txt` | 服务器 `shared/.env` 必需键（只列键名）。 |
| `server/` | F-27 初始化：systemd、nginx、compose（见 `server/README.md`）。 |
| `test/` | 桩环境与 `run-deploy-tests.sh`。 |

## 参数

与 F-25 相同，见 `deploy-test.sh --help`。发布额外支持：

| 参数 | 作用 |
| --- | --- |
| `--force` | **不**把迁移查询失败当作「无迁移」；仅影响其它可跳过项 |
| `--seed` | 执行种子；无迁移时也会先 `pg_dump` 备份 |

数据库备份与恢复仅允许 **`jianli-postgres`** / 用户 **`jianli_demo`** / 库 **`jianli_demo_db`**（见 `lib/db-constants.sh`）。

Compose 启动必须带 `--env-file /opt/jianli/shared/.env`（见 `deploy/server/README.md`）。

## 服务器目录布局（init-server + 发布）

| 路径 | 用途 |
| --- | --- |
| `/opt/jianli/incoming/` | 上传的 `.tar.gz` 与 `.sha256` |
| `/opt/jianli/releases/<UTC>-<commit>/` | 解压后的 release 根（含 `apps/*/dist`） |
| `/opt/jianli/current` | **软链**指向当前 release（init 不建目录；首次发布会把遗留目录迁走） |
| `/opt/jianli/backups/` | `pg_dump` SQL（文件名含 commit 前缀） |
| `/opt/jianli/deploy-logs/` | 发布日志与 `systemd-run` 单元 `.log` / `.exit` |
| `/opt/jianli/shared/scripts/<commit>/` | 当次上传的 `remote-deploy.sh` 与 `lib/*` |
| `/opt/jianli/shared/migrate-tools/prisma` | 迁移 CLI（Prisma 为 devDependency，生产 `node_modules` 不含） |
| `/opt/jianli/runtime/bin` | Node（加入远端 `PATH`） |

## 判断是否有待执行迁移

在 release 根目录（已对齐 F-27，无 `source/` 子目录）：

```bash
cd /opt/jianli/releases/<最新>
DATABASE_URL="$MIGRATION_DATABASE_URL" /opt/jianli/shared/migrate-tools/prisma migrate status
```

- 输出含待应用迁移 → 先 `pg_dump`，再 `prisma migrate deploy`；**任一步失败且已尝试迁移**则按备份恢复（`ON_ERROR_STOP=1`）。
- 查询失败 → 中止发布（`--force` 也不当作无迁移）。

## 正式发布流程（摘要）

1. 预检（`incoming`、`releases`、`shared/lib`、`migrate-tools` 等目录存在；端口/容器）。
2. 打包并 `scp` 到 `incoming/`；脚本上传到 `shared/scripts/<commit>/`；`migrate-tools/prisma` 同步到 `shared/migrate-tools/`。
3. `systemd-run --unit=jianli-deploy-*`（无 `--scope`）在远端执行 `remote-deploy.sh`，`PATH` 含 `/opt/jianli/runtime/bin`；本机轮询 `.exit`，超时报「状态未知」并给出 unit 与日志路径。
4. 校验 sha256 → 解压 → 生产依赖 → 迁移 → 原子切 `current` → 启停 → 冒烟。

## 冒烟（无账号密码）

- `http://127.0.0.1:4100/healthz`、`/readyz`
- `http://127.0.0.1:8090/` 与前端静态资源（经 F-27 独立 Nginx）

## 本地验证

```bash
bash deploy/test/run-deploy-tests.sh
```

## 同主机「不碰」清单

路径：`/opt/mengine*`；服务：`mengine-*`、`postgresql@18-mengine`；详见 F-25。

服务账号只允许写 `/opt/jianli`、`jianli-*` 单元、`jianli-postgres`。

## 测试机初始化（F-27）

`deploy/server/init-server.sh`（默认只打印计划，`--apply` 才写入）。**不**创建 `current` 目录。详见 `deploy/server/README.md`。