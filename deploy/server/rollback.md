# 回滚与卸载（梦擎监理管理系统测试环境）

本文说明在经授权的测试机上**撤销 F-27 初始化**时涉及的安装位置与建议顺序。
本仓库不包含自动回滚脚本；执行前需负责人与老板审批，并确认不会触动
`deploy/README.md` 中的「不碰」清单（其它业务系统）。

## 安装位置一览

| 类型 | 路径或名称 |
| --- | --- |
| 部署根目录 | `/opt/jianli`（含 `current`、`config`、`runtime`、`nginx`、`log`、`shared`、`data`） |
| 独立 Node 22 | `/opt/jianli/runtime` |
| 共享 env | `/opt/jianli/shared/.env`（不入库） |
| 演示种子凭据 | `/opt/jianli/shared/credentials/demo-seed.json`（`0600`，不入库；发布 `--seed` 后生成） |
| Nginx 独立实例 | 配置 `/opt/jianli/config/nginx-jianli.conf`，前缀 `/opt/jianli/nginx`；代理临时目录为 `/opt/jianli/nginx/*_temp`（由 `init-server.sh` 创建，nginx 启动时也会自建） |
| systemd 单元 | `/etc/systemd/system/jianli-api.service`、`/etc/systemd/system/jianli-proxy.service` |
| PostgreSQL 数据 | 宿主机卷 `/var/lib/jianli/postgres`，容器 `jianli-postgres` |
| Compose 文件 | `/opt/jianli/config/docker-compose.jianli.yml` |

## 建议卸载顺序（手工）

1. **停止并禁用应用与代理**
   - `sudo systemctl stop jianli-proxy.service jianli-api.service`
   - `sudo systemctl disable jianli-proxy.service jianli-api.service`
2. **停止数据库容器**
   - `docker compose --env-file /opt/jianli/shared/.env -f /opt/jianli/config/docker-compose.jianli.yml down`
   - 若需清空数据：同上命令加 `-v`（仅删除 `jianli-postgres` 相关卷映射目录，勿动其它容器）
3. **移除 systemd 单元**
   - `sudo rm -f /etc/systemd/system/jianli-api.service /etc/systemd/system/jianli-proxy.service`
   - `sudo systemctl daemon-reload`
4. **删除专用目录（确认无其它用途后）**
   - `sudo rm -rf /opt/jianli`
   - `sudo rm -rf /var/lib/jianli`
5. **系统用户（可选）**
   - `sudo userdel -r jianli`（仅在确认家目录仅为 `/opt/jianli` 且无残留进程时使用）

## 未初始化时的状态

仅跑过 `deploy/deploy-test.sh --dry-run` 或 `init-server.sh`（无 `--apply`）时，
服务器不应存在上表中的写入；若发现残留，按上序清理并记录原因。

## 端口释放检查

卸载后在本机执行：

```bash
ss -Hltn | awk '{print $4}' | grep -E ':(4100|8090|15433)$' || true
```

无输出表示 4100 / 8090 / 15433 已不再被本系统监听。
不打听 `80`、`8080`、`3000`、`4000`、`15432`、`16379`、`18xxx` 段——它们归属其它系统。

## 演示凭据轮换与冒烟

- 发布带 `--seed` 时会设置 `SEED_DEMO_ENABLED=1` 与 `SEED_CREDENTIALS_FILE`（默认 `/opt/jianli/shared/credentials/demo-seed.json`）。
- 仅轮换口令而不重跑全量种子：在 `current` 指向的 release 根目录执行  
  `SEED_DEMO_ENABLED=1 SEED_CREDENTIALS_FILE=/opt/jianli/shared/credentials/demo-seed.json pnpm --filter @mengine/api db:seed -- --rotate-passwords`
- 发布后远端 `remote-deploy.sh` 冒烟会走登录检查；失败会触发与 F-26 相同的自动回滚路径。