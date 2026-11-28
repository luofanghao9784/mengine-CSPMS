# deploy/ — 测试环境部署脚本（F-25 / F-26）

本目录提供测试环境（ssh 别名 `mengine-test`）的部署入口、服务器初始化文件（F-27）与集成测试。

- **`--dry-run`**：只读预检 + 本地打包，不改服务器（行为与 F-25 一致）。
- **正式发布**（`deploy-test.sh` 不带 `--dry-run`）：上传包、sha256 校验、经 `systemd-run` 执行 `remote-deploy.sh`、冒烟；失败自动回滚。
- **回滚**：`rollback-test.sh --to <提交前 7 位>`。

不在本仓库对真实服务器执行命令；CI 与本地均使用桩 ssh / 桩服务器。

## 文件

| 文件 | 说明 |
| --- | --- |
| `deploy-test.sh` | 本地部署入口：`--dry-run` 或正式发布。 |
| `remote-deploy.sh` | 服务器上由 `systemd-run` 启动的发布执行体。 |
| `rollback-test.sh` | 本地触发远端回滚。 |
| `lib/` | 共用函数（路径校验、冒烟、本地编排）。 |
| `env-keys.txt` | 服务器 `shared/.env` 必需键（只列键名）。 |
| `server/` | F-27 初始化：systemd、nginx、compose（见 `server/README.md`）。 |
| `test/` | 桩环境与 `run-deploy-tests.sh`。 |

## 参数

与 F-25 相同，见 `deploy-test.sh` 头部。发布额外支持 `--force`、`--seed`。

数据库备份与恢复使用 F-27 compose 账号 **`jianli_demo`**、库 **`jianli_demo_db`**：

```bash
docker exec jianli-postgres pg_dump -U jianli_demo -d jianli_demo_db ...
docker exec -i jianli-postgres psql -U jianli_demo -d jianli_demo_db <备份.sql
```

Compose 启动必须带 `--env-file /opt/jianli/shared/.env`（见 `deploy/server/README.md`）。

## 判断是否有待执行迁移

在 release 源码目录（解压后的 `.../source`）执行：

```bash
cd /opt/jianli/current/source   # 或对应 release 目录下的 source
DATABASE_URL="$MIGRATION_DATABASE_URL" pnpm --filter @mengine/api exec prisma migrate status
```

- 输出含 **`Database schema is up to date!`** → 无待执行迁移；发布时**跳过** `db:migrate` 与 `pg_dump` 备份。
- 输出含 **待应用迁移** 描述 → 先 `pg_dump`，再 `pnpm --filter @mengine/api db:migrate`；冒烟失败时**恢复备份**并切回旧 `current`。

与 `pnpm db:migrate`（`prisma migrate deploy`）行为一致，详见仓库根 `README.md`「数据库」一节。

## 正式发布流程（摘要）

1. 预检（端口已监听、容器运行、env 键齐全）。
2. 打包并 `scp` 到 `$BASE/incoming/`，同步 `remote-deploy.sh` 与 `lib/` 到 `$BASE/shared/`。
3. `systemd-run` 执行 `remote-deploy.sh`：校验 sha256 → 解压 →（按需）备份与迁移 → 切 `current` → 启停服务 → 冒烟。
4. 保留最近 **10** 份 SQL 备份、**3** 个 release 目录；日志在 `$BASE/deploy-logs/`。

## 冒烟（无账号密码）

- `http://127.0.0.1:4100/healthz`、`/readyz`
- `http://127.0.0.1:8090/` 与前端静态资源（经 F-27 独立 Nginx）

## `--dry-run` 做什么

与 F-25 相同：只读预检 + 可复现打包；见原 F-25 说明及下列命令。

```bash
deploy/deploy-test.sh --dry-run
deploy/deploy-test.sh --dry-run --build --version main --output-dir /tmp/out
```

```bash
deploy/deploy-test.sh --build --version main    # 正式发布（需已初始化 server/）
deploy/rollback-test.sh --to 1a2b3c4
```

退出码：`0` 成功；`1` 失败；`2` 参数错误。

## 同主机「不碰」清单

`mengine-test` 上还有别的系统在跑。所有脚本**都不得写**：

- 路径：`/opt/mengine*`
- 服务：`mengine-*`、`postgresql@18-mengine`
- 容器/端口：见 F-25 清单

服务账号只允许写 `/opt/jianli`、`jianli-*` 单元、`jianli-postgres`（集成测试覆盖）。

## 本地验证

```bash
bash deploy/test/run-deploy-tests.sh
```

CI 在 `lint` job 执行同一脚本（F-25 约定）。

## 测试机初始化（F-27）

`deploy/server/init-server.sh`（默认只打印计划，`--apply` 才写入）。详见 `deploy/server/README.md`。