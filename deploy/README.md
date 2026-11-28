# deploy/ — 测试环境部署脚本（F-25）

本目录放测试环境（主机别名 `mengine-test`）的部署入口与说明。**当前阶段只实现 `--dry-run`**：
只做只读预检和本地打包，不对服务器做任何写操作。初始化、发布、回滚等分支尚未实现，
调用时一律报「未实现」并以退出码 3 结束。

## 文件

| 文件 | 说明 |
| --- | --- |
| `deploy-test.sh` | 盒子上的部署入口。目前只支持 `--dry-run`。 |
| `env-keys.txt` | 服务器 env 文件里**必需的环境变量键**清单，只列键名，不含值。 |
| `test/` | ssh 桩（`fake-ssh/ssh`）与用例脚本（`run-deploy-tests.sh`）。 |

## 参数

参数全部集中在 `deploy-test.sh` 头部。带 `DEPLOY_` 前缀的可以用环境变量覆盖，其余是脚本内常量。
下面的值是负责人对 `mengine-test` 只读勘查后的**建议值**，服务器上尚未占用。
**执行初始化（脚本暂未实现）前必须再复核一遍**，包括端口是否仍空闲、目录是否仍为空、
数据库容器是否仍不存在。

| 变量 | 覆盖用的环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `HOST` | `DEPLOY_HOST` | `mengine-test` | ssh 别名，必须写在 `~/.ssh/config` 里，只允许字母数字点下划线连字符。不接受 `user@host`、`host:port`、IP 或路径。 |
| `EXPECTED_HOSTNAME` | `DEPLOY_EXPECTED_HOSTNAME` | `mengine-test` | 远端 `hostname` 必须等于它，否则拒绝继续。 |
| `BASE` | `DEPLOY_BASE` | `/opt/jianli` | 部署根目录，必须位于 `/opt/jianli` 之下。 |
| `DATA` | `DEPLOY_DATA` | `/opt/jianli/data` | 持久化数据目录，必须是 `BASE` 下的子目录。 |
| `API_PORT` | `DEPLOY_API_PORT` | `4100` | API 端口，只监听 `127.0.0.1`。 |
| `PROXY_PORT` | `DEPLOY_PROXY_PORT` | `8090` | 反向代理端口。 |
| `DB_PORT` | `DEPLOY_DB_PORT` | `15433` | 数据库端口，只应监听 `127.0.0.1`。 |
| `ENV_FILE` | `DEPLOY_ENV_FILE` | `$BASE/shared/.env` | 服务器上的 env 文件。预检只比对键名。 |
| `SSH_TIMEOUT` | `DEPLOY_SSH_TIMEOUT` | `10` | ssh 连接超时（秒）。 |
| `SERVICE_PREFIX` | （常量） | `jianli` | 服务名前缀：`jianli-api`、`jianli-web`、`jianli-proxy`。 |
| `DB_CONTAINER` | （常量） | `jianli-postgres` | 数据库容器名。 |

## `--dry-run` 做什么

1. **本地前置检查**：必需命令（`git`、`tar`、`gzip`、`awk`、`sha256sum`/`shasum`）、GNU tar、
   参数合法性（`BASE`/`DATA` 层级、三个端口互不重复）、目标版本在仓库里是否存在。
2. **ssh 连通性**：用 `BatchMode=yes` 连 `HOST`，失败直接报错退出，不会卡在密码提示上。
3. **主机身份**：读远端 `hostname`，必须等于 `EXPECTED_HOSTNAME`，否则拒绝继续（防止连错机器）。
4. **env 键名**：在服务器上只取出 `ENV_FILE` 里 `KEY=` 的键名部分做比对，**值不离开服务器**，
   本地日志也不打印值。缺键时只列出缺失的键名。
5. **目录与端口**：`BASE`、`DATA` 是否存在或是普通文件；`API_PORT`/`PROXY_PORT` 是否已被占用；
   `DB_PORT` 是否已监听；数据库容器是否在运行。
6. **打包**：`git archive` 导出目标版本源码，加上构建产物（`packages/shared/dist`、`apps/api/dist`、
   `apps/web/dist`；加 `--build` 时先跑 `pnpm build`），把 mtime/属主/成员顺序归一化后用
   `gzip -n` 压缩，输出 `mengine-cspms-<提交前 12 位>.tar.gz` 与同名 `.sha256`。
   同一提交重复打包，sha256 一致。

预检过程**全部只读**：远端只跑 `hostname`、键名提取、`test -d/-e`、`ss -Hltn`/`netstat -ltn`、
`docker inspect`，没有任何写文件、建目录、动服务或传文件的命令。测试里的 ssh 桩会拦截
任何看起来像写操作的远端命令，这一条由用例兜住。

```bash
# 预检 + 打包（产物默认写到 $TMPDIR/mengine-cspms-deploy）
deploy/deploy-test.sh --dry-run

# 指定版本、先构建、指定输出目录
deploy/deploy-test.sh --dry-run --build --version main --output-dir /tmp/out
```

退出码：`0` 预检通过并已打包；`1` 预检或打包失败；`2` 参数错误；`3` 非 `--dry-run` 被拒绝。

## 日志与密钥

- 日志只输出键名、路径、端口、状态，不输出任何 env 的值。
- 脚本里没有任何账号、密码或演示账号；仓库里也不存服务器地址与账号，只存 ssh 别名。
- 服务器的 env 文件不入库（`.gitignore` 已排除 `.env*`，只放行 `.env.example`）。
- `env-keys.txt` 只写键名。它与 `apps/api/.env.example` 里标「必填」的键双向对齐，由用例守着：
  改了那边漏写这边，或者这边要求了一个不存在的键，用例都会失败。

## 同主机「不碰」清单

`mengine-test` 上还有别的系统在跑。本目录的脚本、以及后续所有部署动作，**都不得写**下列任何一项：

- 路径：`/opt/mengine*`（含 `/opt/mengine-rental*` 等所有前缀匹配），一律只读或完全不碰。
- systemd 服务：`mengine-api`、`mengine-engine`、`mengine-web`、`mengine-rental-*`。
- Docker 容器：`mengine-rental-postgres`、`mengine-rental-redis`。
- 端口：`80`、`8080`、`3000`、`4000`、`18xxx`（18000-18999 整段）、`15432`、`16379`。
- 数据库实例：`postgresql@18-mengine`（含其数据目录、配置、systemd 单元与集群工具调用）。

自查方式：`deploy/test/run-deploy-tests.sh` 里有静态用例，对 `deploy-test.sh` 做 grep，
出现上述路径、服务名、容器名、端口或写命令就判失败。

另：本系统只使用 `BASE=/opt/jianli` 这一个根目录，与上面的路径没有交集；如果以后有人把
`BASE` 改到 `mengine*` 前缀下，脚本的前置检查会直接拒绝。

## 本地验证

```bash
bash deploy/test/run-deploy-tests.sh      # shellcheck + 预检场景用例 + 打包可复现性
```

CI 在 `lint` job 里新增一个步骤执行同一个脚本（只新增这一个步骤，不改现有步骤行为）。

## 测试机初始化文件（F-27）

`deploy/server/` 提供 systemd、独立 Nginx、Docker Compose 与 `init-server.sh`
（默认只打印计划，`--apply` 才写入）。说明见 `deploy/server/README.md`。

## 后续（本 PR 不做）

- 初始化：`deploy/server/init-server.sh --apply`（经授权后在测试机执行）；发布与回滚脚本仍待 F-26 等任务。
- 发布：上传包、校验 sha256、切换软链、重启服务、冒烟检查、失败回滚。
- 这些动作落地前，需要先在测试机上复核本文的参数建议值，并单独评审。
