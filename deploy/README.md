# deploy/ — 测试环境部署脚本（F-25 / F-26）

本目录提供测试环境（ssh 别名 `mengine-test`）的部署入口、服务器初始化文件（F-27）与集成测试。

- **`--dry-run`**：只读预检 + 本地打包，不改服务器（行为与 F-25 一致）。
- **正式发布**（`deploy-test.sh` 不带 `--dry-run`）：上传包、sha256 校验、经 `systemd-run` 临时 unit 执行版本化 `remote-deploy.sh`、冒烟；失败自动回滚。
- **回滚**：`rollback-test.sh --to <提交前 7 位>` / `--release <目录名>` / `--previous`。

不在本仓库对真实服务器执行命令；CI 与本地均使用桩 ssh / 桩服务器。

## 文件

| 文件 | 说明 |
| --- | --- |
| `deploy-test.sh` | 本地部署入口：`--dry-run` 或正式发布。 |
| `remote-deploy.sh` | 服务器上发布执行体（位于 `shared/scripts/<commit>/`）。 |
| `rollback-test.sh` | 本地触发远端回滚。 |
| `lib/` | 共用函数（路径校验、current 原子切换、Prisma 迁移、冒烟、锁）。 |
| `env-keys.txt` | 服务器 `shared/.env` 必需键（只列键名）。 |
| `server/` | F-27 初始化：systemd、nginx、compose（见 `server/README.md`）。 |
| `test/` | 桩环境与 `run-deploy-tests.sh`（桩文件**不得**上传到服务器）。 |

## 环境变量（与 `deploy-test.sh --help` 一致）

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `DEPLOY_HOST` | `mengine-test` | ssh 主机别名 |
| `DEPLOY_BASE` | `/opt/jianli` | 部署根目录 |
| `DEPLOY_DATA` | `$DEPLOY_BASE/data` | 数据目录 |
| `DEPLOY_ENV_FILE` | `$DEPLOY_BASE/shared/.env` | 共享 env（仅键名预检） |
| `DEPLOY_API_PORT` | `4100` | API 端口 |
| `DEPLOY_PROXY_PORT` | `8090` | 代理端口 |
| `DEPLOY_DB_PORT` | `15433` | Postgres 端口 |
| `DEPLOY_DB_CONTAINER` | `jianli-postgres` | 数据库容器 |
| `DEPLOY_PG_USER` | `jianli_demo` | PG 用户 |
| `DEPLOY_PG_DB` | `jianli_demo_db` | PG 库名 |
| `DEPLOY_SSH_TIMEOUT` | `10` | ssh 超时（秒） |
| `DEPLOY_POLL_ATTEMPTS` | `1200` | 远端发布轮询次数（默认约 40 分钟，`×` `DEPLOY_POLL_INTERVAL`） |
| `DEPLOY_POLL_INTERVAL` | `2` | 轮询间隔（秒） |
| `SMOKE_HEALTHZ_MAX_WAIT` | `60` | 冒烟前等待 API `/healthz` 的最长时间（秒） |
| `DEPLOY_SEED_CREDENTIALS_FILE` | `/opt/jianli/shared/credentials/demo-seed.json` | F-21 演示种子写入的凭据 JSON（不入库） |
| `DEPLOY_UPLOAD_CHUNK_KB` | 未设置 | 设为正整数（单位 KB，如 `64`）时按块上传并可续传；不设则用 `scp` |
| `DEPLOY_CHUNK_RETRIES` | `20` | 分块上传单块失败的重试次数 |
| `DEPLOY_CHUNK_RETRY_DELAY` | `1` | 分块重试间隔（秒） |
| `DEPLOY_CHUNK_TIMEOUT` | `90` | 单次上传 ssh 调用的超时（秒，正整数）；超时按失败处理并进入该块重试 |

发布额外 CLI 参数：

| 参数 | 作用 |
| --- | --- |
| `--force` | **不**把迁移查询失败当作「无迁移」 |
| `--seed` | 执行种子（`SEED_DEMO_ENABLED=1` + `SEED_CREDENTIALS_FILE`）；无迁移时也会先 `pg_dump` 备份 |
| `--require-login-smoke` | 凭据文件缺失时登录冒烟判失败（`deploy-test.sh` 默认开启） |
| `--no-require-login-smoke` | 凭据文件缺失时跳过登录冒烟 |

数据库备份与恢复仅允许 **`jianli-postgres`** / 用户 **`jianli_demo`** / 库 **`jianli_demo_db`**（见 `lib/db-constants.sh`）。

Compose 启动必须带 `--env-file /opt/jianli/shared/.env`（见 `deploy/server/README.md`）。

## 服务器目录布局（init-server + 发布）

| 路径 | 用途 |
| --- | --- |
| `/opt/jianli/incoming/` | 上传的 `.tar.gz` 与 `.sha256` |
| `/opt/jianli/releases/<UTC>-<commit>/` | 解压后的 release 根（含 `apps/*/dist`、`deploy-meta.env`） |
| `/opt/jianli/current` | **软链**指向当前 release（init 可留空目录；首次发布会改名为 `current.dir-backup-*`） |
| `/opt/jianli/backups/` | `pg_dump` SQL |
| `/opt/jianli/deploy-logs/` | 发布日志与 `systemd-run` 单元 `.log` / `.exit` |
| `/opt/jianli/shared/scripts/<commit>/` | 当次上传的 `remote-deploy.sh` 与 `lib/*` |
| `/opt/jianli/runtime/bin` | Node 22（远端 `PATH` 首位） |

## 文件清理定时任务（F-67）

清理在 **API 服务进程内**执行，不改系统 cron、不加 systemd 单元/定时器、不改 nginx。两个变量都有默认值，
**不是部署必需键**（`env-keys.txt` 不新增条目）：

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `FILE_ORPHAN_GRACE_MINUTES` | `60` | 孤儿文件宽限，分钟，最小 5。只删最后修改时间早于「当前时间 − 宽限」的孤儿文件，避免误删刚上传、还没入库的文件。手工命令与定时任务共用。 |
| `FILE_CLEANUP_INTERVAL_MINUTES` | `60` | 定时清理间隔，分钟；`0` 关闭。`APP_ENV=test` 时进程默认不启动定时器。 |

`APP_ENV=test` 的测试环境需在本项目 `.env` 显式写 `FILE_CLEANUP_INTERVAL_MINUTES=60`（或其它大于 `0` 的分钟数）才会启用定时清理；未显式设置时即使默认值是 60 也不启动。该键仍为选填，`env-keys.txt` 不新增必需键。

每轮依次执行三项：危大暂存附件清理（超过 24 小时未转正）、记录附件暂存清理（超过 24 小时未转正）、
事件/文件孤儿清理（库表里没有任何 `storage_key` 记录的文件，且超过宽限）。用 PostgreSQL
advisory lock 保证同一时刻只有一个进程在清理；服务启动后先等 1–5 分钟再跑第一次。每轮只输出一条 info
日志（三项删除条数、耗时），错误日志只有错误名，不含文件名、存储键或路径。

手工命令仍然保留，行为除宽限外不变（宽限只作用于孤儿清理）：

```bash
pnpm --filter @mengine/api hazard:cleanup-uploads
pnpm --filter @mengine/api record:cleanup-uploads
pnpm --filter @mengine/api event:cleanup-attachments
```

## 弱网分块续传（F-60）

测试机网络只走中继时带宽约 4–7 KB/s，超过约 0.5 MB 的单次 `scp` 可能被远端断开。此时给发布命令设置按块大小（单位 KB）：

```bash
DEPLOY_UPLOAD_CHUNK_KB=64 bash deploy/deploy-test.sh
```

- 每个文件按块写成 `<远端路径>.partNNNNN`，每块写完立即核对远端大小；单块失败按 `DEPLOY_CHUNK_RETRIES`（默认 20）重试。
- 单次上传 ssh 调用带保活（`ServerAliveInterval=5`、`ServerAliveCountMax=3`）与超时（`DEPLOY_CHUNK_TIMEOUT`，默认 90 秒，须为正整数）。中继链路会出现「连接不断开但不再传数据」，保活让 ssh 自己发现死连接，`timeout` 保证单次调用有界；超时按失败处理，进入该块的重试。主机上没有 `timeout` 命令时退化为不包，并打一条告警。
- 已存在且大小正确的分块直接跳过，断线后重新执行即可续传。
- 全部分块传完后在远端合并、删除分块，并比对远端与本地 `sha256`；不一致即失败。
- 任一步失败都会返回非 0、尽力删除远端残留分块，本地中止发布（不会触发远端部署）；远端 `remote-deploy.sh` 的 sha256 校验仍是最后一道防线。
- **不设** `DEPLOY_UPLOAD_CHUNK_KB` 时仍用 `scp`（经 `retry_network`），行为与 F-26 一致。
- 每个上传（安装包、`.sha256`、`remote-deploy.sh`、8 个 `lib/*.sh`）都单独检查退出码，失败时日志会点名文件并立即中止。

## 判断是否有待执行迁移

在 release 根（`pnpm install --prod` 之后）：

```bash
/opt/jianli/runtime/bin/node apps/api/node_modules/prisma/build/index.js migrate status
```

（工作目录为 release 根，`DATABASE_URL` / `MIGRATION_DATABASE_URL` 来自 `shared/.env`。）

- 有待执行迁移 → 先 `pg_dump`，再 `migrate deploy`；失败且已动库则按备份恢复（`ON_ERROR_STOP=1`）。
- 查询失败 → 中止发布（`--force` 也不当作无迁移）。

## 正式发布流程（摘要）

1. 预检（`incoming`、`releases`、`backups`、`shared/scripts` 等；**不**要求预上传的 migrate-tools）。
2. 打包并 `scp` 到 `incoming/`；脚本上传到 `shared/scripts/<commit>/`。
3. `systemd-run --unit=jianli-deploy-*`（无 `--scope`）执行 `remote-deploy.sh`；`systemd-run` 立即失败则本地立刻报错；失败时可 ssh `tail` 远端日志。
4. 校验 Node 22 与 sha256 → 解压 → `pnpm install --prod` → 迁移 → 写 `deploy-meta.env` → 原子切 `current` → 启停 → 冒烟。

## 冒烟

- 先轮询 `http://127.0.0.1:4100/healthz`（默认最多 60 秒，见 `SMOKE_HEALTHZ_MAX_WAIT`），再测 `/readyz`
- `http://127.0.0.1:8090/` 首页解析 `/assets/*.js`，校验 `Content-Type` 含 `javascript`
- **登录冒烟（F-29）**：从 `DEPLOY_SEED_CREDENTIALS_FILE` 读取 `a_owner` 的电话号与口令（由 `node` 或 `jq` 解析，预检会检查目标机是否已安装其一）；`POST /api/auth/login`（经代理 `/api/`）与 `GET /api/auth/me` 校验 `landing.path` 为 `/company/overview`；错误口令应返回 401 / `INVALID_CREDENTIALS`。口令经标准输入传给 `curl --data @-`，不出现在命令行参数；日志不打印口令与令牌。
- 凭据文件不存在：带 `--require-login-smoke`（或 `deploy-test.sh` 默认）时冒烟失败；否则打印「未找到演示凭据文件，跳过登录冒烟」并继续。

### 演示凭据文件

- 默认路径：`/opt/jianli/shared/credentials/demo-seed.json`（权限 `0600`，属主 `jianli`；由 `remote-deploy.sh --seed` 在种子执行后设置）。若服务器上仍有旧路径 `shared/seed-credentials.json`，可一次性迁移：`mkdir -p "$BASE/shared/credentials" && mv -f "$BASE/shared/seed-credentials.json" "$BASE/shared/credentials/demo-seed.json"`（再 `chown jianli:jianli` 与 `chmod 600`）。
- 内容由 F-21 `db:seed` 写入；**不入库、不进日志**。
- 轮换口令（测试环境）：在 release 根执行  
  `SEED_DEMO_ENABLED=1 SEED_CREDENTIALS_FILE=/opt/jianli/shared/credentials/demo-seed.json pnpm --filter @mengine/api db:seed -- --rotate-passwords`  
  （会更新库内哈希并覆写凭据 JSON。）

## 可选国内镜像（默认关闭）

仅对本项目生效；在**测试机** `shared/.env` 或执行发布时的环境里按需设置（未设置则走默认 registry，行为与 F-26 一致）：

| 变量 | 含义 |
| --- | --- |
| `JIANLI_PNPM_REGISTRY` | pnpm / npm registry，例如 `https://registry.npmmirror.com` |
| `JIANLI_DOCKER_MIRROR` | 文档用途：compose 拉镜像前需在机器侧单独配置镜像加速；脚本**不**修改 `/etc/docker/daemon.json`、**不**重启 docker |

远端 `remote-deploy.sh` 在 `pnpm install --prod` 时若检测到 `JIANLI_PNPM_REGISTRY`，仅通过 `npm_config_registry` 环境变量作用于当次安装，**不**写入 `~/.npmrc`。

## 本地验证

```bash
bash deploy/test/run-deploy-tests.sh
```

## 同主机「不碰」清单

路径：`/opt/mengine*`；服务：`mengine-*`、`postgresql@18-mengine`；详见 F-25。

服务账号只允许写 `/opt/jianli`、`jianli-*` 单元、`jianli-postgres`。

## 测试机初始化（F-27）

`deploy/server/init-server.sh`（默认只打印计划，`--apply` 才写入）。**不**创建 `current` 软链；`shared/.env` 仅补缺失键、不覆盖已有值。详见 `deploy/server/README.md`。