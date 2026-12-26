# deploy/server/ — 测试机初始化文件（F-27）

本目录提供在 `mengine-test` 上**一次性初始化**监监理演示环境所需的 systemd、
独立 Nginx、Docker Compose 与 `init-server.sh`。与 `deploy/deploy-test.sh` 一样，
**不在 CI 里对真实服务器执行**；负责人经老板授权后在目标主机手工运行。

端口与路径与 F-25 参数一致：

| 用途 | 值 |
| --- | --- |
| 部署根 | `/opt/jianli` |
| API | `127.0.0.1:4100`（`jianli-api.service`） |
| 反向代理 | `8090`（独立 Nginx，`jianli-proxy.service`） |
| PostgreSQL | 容器 `jianli-postgres`，`127.0.0.1:15433` |
| 数据卷 | `/var/lib/jianli/postgres` |
| 资料文件 | `/opt/jianli/data/files`（属主 `jianli`，权限 `0700`；API 单元 `ProtectSystem=strict` 只放行 `/opt/jianli/data` 可写，故存储目录设在其下；备份时与数据目录一并打包） |

## 文件

| 文件 | 说明 |
| --- | --- |
| `init-server.sh` | 创建用户、目录、env 骨架、安装 Node 22 到 `/opt/jianli/runtime`、安装单元与配置。**默认只打印计划**；`--apply` 才写入。 |
| `jianli-api.service` | API systemd 单元 |
| `jianli-proxy.service` | 独立 Nginx systemd 单元 |
| `nginx-jianli.conf` | 独立 Nginx 配置：`/` 静态 + SPA 回退，`/api/` → `127.0.0.1:4100`（**去掉 `/api/` 前缀**，见下文） |
| `docker-compose.jianli.yml` | `jianli-postgres`（postgres:16） |
| `rollback.md` | 卸载顺序与安装位置 |
| `../test/run-deploy-tests.sh` | 对本目录做语法与静态配置检查（含 nginx -t / systemd-analyze verify） |

## 用法（服务器上，授权后）

```bash
# 1. 只查看计划，无副作用
sudo bash deploy/server/init-server.sh

# 2. 确认后执行
sudo bash deploy/server/init-server.sh --apply
```

`--apply` 后：

1. 编辑 `/opt/jianli/shared/.env`：填写 `APP_ENV=test`、`PORT=4100`、`HOST=127.0.0.1`，
   以及 **至少 32 字符**的 `TOKEN_SECRET`（`openssl rand -base64 48` 生成，勿提交仓库）。
2. 填写 `JIANLI_DB_PASSWORD`（数据库演示口令，假数据环境自行生成）。
3. 填写 `DATABASE_URL`（应用连库，格式见「数据库连接串」）。
4. 启动数据库（**必须**带 `--env-file`，compose 才会读到 `JIANLI_DB_PASSWORD`）：

```bash
docker compose --env-file /opt/jianli/shared/.env \
  -f /opt/jianli/config/docker-compose.jianli.yml up -d
```

5. 部署应用产物到 `/opt/jianli/current`（发布流程见后续 F-26 等任务）。
6. `sudo systemctl enable --now jianli-api.service jianli-proxy.service`

## `/api/` 反代约定

独立 Nginx 的 `location ^~ /api/` 使用 `proxy_pass http://jianli_api/;`（URI 尾部的 `/`），
因此浏览器访问 `/api/foo` 时，API 进程收到的是 `/foo`，**不带** `/api` 前缀。
前端与联调请按此约定发请求。

## 数据库连接串

与 `docker-compose.jianli.yml` 一致（演示账号）：

| 项 | 值 |
| --- | --- |
| 主机 | `127.0.0.1` |
| 端口 | `15433` |
| 库名 | `jianli_demo_db` |
| 用户 | `jianli_demo` |

`DATABASE_URL` 示例格式（口令替换成 `shared/.env` 里的 `JIANLI_DB_PASSWORD`，勿写入仓库）：

```text
postgresql://jianli_demo:<JIANLI_DB_PASSWORD>@127.0.0.1:15433/jianli_demo_db
```

缺 `DATABASE_URL` 时 API 仍能启动，但 `/readyz` 返回 503（F-13）。

### 已知差异（测试环境）

当前 compose 只创建单个超级用户 `jianli_demo`，与 F-13「迁移角色 / 应用角色分离」
（`MIGRATION_DATABASE_URL`、受限应用角色）**尚未对齐**。角色分离留给 F-26 或后续任务；
本阶段验收以演示环境可连库为准。

## 独立 Nginx 说明

与 `mengine-rental-proxy` 同思路：**不修改**系统 `sites-enabled/default`，
单独指定 `-c /opt/jianli/config/nginx-jianli.conf -p /opt/jianli/nginx`，
pid 与日志均在 `/opt/jianli` 下。代理临时目录为 `/opt/jianli/nginx/*_temp`
（`client_body_temp`、`proxy_temp`、`fastcgi_temp`、`uwsgi_temp`、`scgi_temp`），
由 `init-server.sh` 创建，nginx 启动时也会自建；不得落回系统 nginx 的 `/var/lib/nginx`。

PDF 兼容阅读的工作线程随前端构建生成原始脚本和同名 `.js.gz` 文件。
独立 Nginx 需要支持 `gzip_static`，可用 `nginx -V 2>&1 | grep -- --with-http_gzip_static_module` 核对。
已有实例需同步 `nginx-jianli.conf` 才能使用预压缩文件。浏览器不接受 gzip 或压缩文件缺失时，
Nginx 返回原脚本。一年缓存只适用于带内容哈希的工作线程脚本，文档及接口不受影响。

## 共享网关的照片上传和预览

如果 CSPMS 使用共享 Nginx 网关，在该站点的 `/api/` 代理位置分别指定上传请求体和预览响应的临时目录。

```nginx
client_body_temp_path /var/lib/cspms-nginx-body;
proxy_temp_path /var/lib/cspms-nginx-body/proxy 1 2;
```

两个目录应归该网关工作进程的运行用户所有，权限为 `0700`。不要放宽其他 Nginx 实例的目录权限。

验收时用同一测试账号分别上传小图和超过 100 KiB 的照片。重新打开记录，确认缩略图能显示、点击能打开大图。
上传返回 HTML 500 时检查请求体临时文件。后端返回 200 但照片仍显示“重试”时，检查网关是否因响应临时文件写入失败而截断下载。

## 端口冲突检查

初始化前与卸载后，在测试机上执行（与 F-25 README 一致）：

```bash
# 本系统将要使用的端口必须空闲（15433 允许为尚未监听或仅本系统容器）
ss -Hltn
# 或
netstat -ltn
```

期望：

- `8090`、`4100` 初始化前不应被占用。
- `15433` 初始化前空闲；数据库拉起后应仅出现在 `127.0.0.1:15433`。
- **不得**在本系统配置中出现对 `80`、`8080`、`3000`、`4000`、`15432`、`16379`、`18000-18999` 的监听。

静态配置检查（仓库内）：

```bash
bash deploy/test/run-deploy-tests.sh
```

## 不碰清单

与 `deploy/README.md` 相同：不写 `/opt/mengine*`、不启停 `mengine-rental-*` / `mengine-*` 服务、
不动 `mengine-rental-postgres` 等容器、不占禁区端口。

## 双向用例（验收口径）

| 方向 | 说明 |
| --- | --- |
| 正向 | `docker-compose.jianli.yml` 中 Postgres 端口为 `127.0.0.1:15433`；Nginx `location ^~ /api/` 反代到 `127.0.0.1:4100` |
| 反向 | 配置中不得出现 `0.0.0.0:15433` 或 Postgres `ports: "0.0.0.0`；不得监听禁区端口 |

## 本地验证（开发者）

```bash
bash deploy/test/run-deploy-tests.sh
```