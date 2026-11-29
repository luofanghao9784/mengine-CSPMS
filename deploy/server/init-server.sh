#!/usr/bin/env bash
# 梦擎监理管理系统（演示）测试机一次性初始化脚本（F-27）。
#
# 默认只打印计划，不对系统做任何改动；加 --apply 才会在本地服务器执行写入。
# 写入范围仅限于：/opt/jianli、/var/lib/jianli、/etc/systemd/system/jianli-*、
# 以及安装到 /opt/jianli/config 的独立 Nginx / compose 配置。
#
# 本脚本不以 ssh 连接远端，不在 CI 里执行；由负责人在老板授权后于目标主机手工运行。

set -euo pipefail

# 与 deploy/deploy-test.sh 保持一致
readonly BASE="${JIANLI_BASE:-/opt/jianli}"
readonly DATA="${JIANLI_DATA:-/opt/jianli/data}"
readonly CONFIG_DIR="$BASE/config"
readonly NGINX_PREFIX="$BASE/nginx"
readonly RUNTIME_DIR="$BASE/runtime"
readonly SHARED_ENV="$BASE/shared/.env"
readonly VAR_LIB="/var/lib/jianli"
readonly POSTGRES_DATA="$VAR_LIB/postgres"
readonly API_PORT="4100"
readonly PROXY_PORT="8090"
readonly DB_PORT="15433"
readonly DB_CONTAINER="jianli-postgres"
readonly SERVICE_USER="jianli"
readonly NODE_MAJOR="22"
readonly COMPOSE_FILE="$CONFIG_DIR/docker-compose.jianli.yml"
readonly COMPOSE_UP_CMD="docker compose --env-file $SHARED_ENV -f $COMPOSE_FILE up -d"

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DEPLOY_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
ENV_KEYS_FILE="${JIANLI_ENV_KEYS_FILE:-$REPO_DEPLOY_DIR/env-keys.txt}"

APPLY=0
SHOW_HELP=0

note() {
  printf '[jianli-init] %s\n' "$*"
}

warn() {
  printf '[jianli-init][警告] %s\n' "$*" >&2
}

err() {
  printf '[jianli-init][错误] %s\n' "$*" >&2
}

usage() {
  cat <<'USAGE'
用法：deploy/server/init-server.sh [选项]

不加 --apply 时只输出计划，不创建目录、不安装、不修改 systemd。

选项：
  --apply     执行初始化（需要 root，且仅在经授权的测试机上手工运行）
  -h, --help  显示本说明

退出码：0 完成；1 校验失败；2 参数错误；3 非 root 却指定了 --apply
USAGE
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --apply)
        APPLY=1
        ;;
      -h | --help)
        SHOW_HELP=1
        ;;
      *)
        err "无法识别的参数：$1"
        usage >&2
        exit 2
        ;;
    esac
    shift
  done
}

assert_paths_allowed() {
  case "$BASE" in
    /opt/jianli | /opt/jianli/*) : ;;
    *)
      err "BASE 必须位于 /opt/jianli 之下，当前：$BASE"
      exit 1
      ;;
  esac
  case "$DATA" in
    "$BASE"/*) : ;;
    *)
      err "DATA 必须是 BASE 的子目录，当前：$DATA"
      exit 1
      ;;
  esac
  local forbidden_prefix
  forbidden_prefix=$(printf '/opt/%s' 'mengine')
  if [[ "$BASE" == "${forbidden_prefix}"* ]]; then
    err "禁止写入其它业务在 /opt 下占用的目录前缀"
    exit 1
  fi
}

run_plan() {
  local desc=$1
  shift
  if [ "$APPLY" -eq 1 ]; then
    note "执行：$desc"
    "$@"
  else
    note "计划：$desc"
  fi
}

require_root_if_apply() {
  if [ "$APPLY" -eq 1 ] && [ "$(id -u)" -ne 0 ]; then
    err "加上 --apply 必须以 root 运行"
    exit 3
  fi
}

plan_or_create_user() {
  if id "$SERVICE_USER" >/dev/null 2>&1; then
    note "系统用户 $SERVICE_USER 已存在"
    return 0
  fi
  run_plan "创建系统用户 $SERVICE_USER（无登录 shell）" \
    useradd --system --home "$BASE" --shell /usr/sbin/nologin --create-home "$SERVICE_USER"
}

plan_or_mkdir() {
  local dir=$1
  run_plan "创建目录 $dir" mkdir -p "$dir"
}

plan_or_install_files() {
  local src=$1
  local dest=$2
  local mode=${3:-644}
  if [ ! -f "$src" ]; then
    err "缺少源文件：$src"
    exit 1
  fi
  run_plan "安装 $dest（来自 $(basename -- "$src")）" install -m "$mode" "$src" "$dest"
}

write_env_skeleton() {
  local key line
  if [ ! -f "$ENV_KEYS_FILE" ]; then
    err "找不到 env 键清单：$ENV_KEYS_FILE"
    exit 1
  fi
  if [ "$APPLY" -eq 1 ]; then
    note "执行：补全 $SHARED_ENV 缺失键（不覆盖已有值）"
  else
    note "计划：写入 $SHARED_ENV 骨架（含 deploy/env-keys.txt 全部键名 + 空值，含 DATABASE_URL）"
    note "计划：追加 JIANLI_DB_PASSWORD=（空值，供 docker compose 使用）"
    return 0
  fi
  touch "$SHARED_ENV"
  chown "$SERVICE_USER:$SERVICE_USER" "$SHARED_ENV"
  chmod 600 "$SHARED_ENV"
  if [ ! -s "$SHARED_ENV" ]; then
    {
      printf '# 梦擎监理管理系统（演示）共享环境变量\n'
      printf '# 键值由负责人填写后重启服务；不入库、不进日志。\n'
      printf '# TOKEN_SECRET 须为至少 32 字符的随机值（见 deploy/server/README.md）。\n'
    } >>"$SHARED_ENV"
  fi
  if [ -s "$SHARED_ENV" ]; then
    last_byte=$(tail -c 1 "$SHARED_ENV" 2>/dev/null || true)
    if [ -n "$last_byte" ] && [ "$last_byte" != $'\n' ]; then
      printf '\n' >>"$SHARED_ENV"
    fi
  fi
  while IFS= read -r line; do
    line=${line%$'\r'}
    case "$line" in
      "" | "#"*) continue ;;
    esac
    key=$line
    if ! grep -qE "^[[:space:]]*${key}=" "$SHARED_ENV"; then
      printf '%s=\n' "$key" >>"$SHARED_ENV"
    fi
  done <"$ENV_KEYS_FILE"
  if ! grep -qE '^[[:space:]]*JIANLI_DB_PASSWORD=' "$SHARED_ENV"; then
    printf '\n# 数据库容器口令（演示环境，自行生成随机值）\nJIANLI_DB_PASSWORD=\n' >>"$SHARED_ENV"
  fi
  chown "$SERVICE_USER:$SERVICE_USER" "$SHARED_ENV"
  chmod 600 "$SHARED_ENV"
}

resolve_node_arch_suffix() {
  case "$(uname -m)" in
    x86_64) printf '%s\n' 'x64' ;;
    aarch64) printf '%s\n' 'arm64' ;;
    *)
      err "不支持的 CPU 架构：$(uname -m)（仅支持 x86_64、aarch64）"
      exit 1
      ;;
  esac
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    err "缺少 sha256sum / shasum，无法校验 Node 压缩包"
    exit 1
  fi
}

resolve_node_tarball_version() {
  if ! command -v curl >/dev/null 2>&1; then
    return 1
  fi
  curl -fsSL "https://nodejs.org/dist/index.json" | python3 -c '
import json
import sys

major = sys.argv[1]
data = json.load(sys.stdin)
for item in data:
    version = item.get("version", "")
    if item.get("lts") and version.startswith(f"v{major}."):
        print(version)
        break
' "$NODE_MAJOR"
}

plan_or_install_node() {
  local version arch tarball sums_url sums_file archive_url archive_path expected actual dir
  arch=$(resolve_node_arch_suffix)
  if [ "$APPLY" -eq 1 ]; then
    if ! command -v curl >/dev/null 2>&1; then
      err "缺少 curl，无法下载 Node"
      exit 1
    fi
    if ! command -v tar >/dev/null 2>&1; then
      err "缺少 tar，无法解压 Node"
      exit 1
    fi
    if ! command -v python3 >/dev/null 2>&1; then
      err "缺少 python3，无法解析 Node LTS 版本列表"
      exit 1
    fi
    version=$(resolve_node_tarball_version) || true
    if [ -z "$version" ]; then
      err "在 nodejs.org index.json 中找不到 Node ${NODE_MAJOR}.x LTS"
      exit 1
    fi
    tarball="node-${version}-linux-${arch}.tar.xz"
    sums_url="https://nodejs.org/dist/${version}/SHASUMS256.txt"
    archive_url="https://nodejs.org/dist/${version}/${tarball}"
    sums_file=$(mktemp "${TMPDIR:-/tmp}/jianli-node-shasums.XXXXXX")
    archive_path=$(mktemp "${TMPDIR:-/tmp}/jianli-node-tarball.XXXXXX")
    note "执行：安装 Node $version（linux-${arch}）到 $RUNTIME_DIR"
    curl -fsSL "$sums_url" -o "$sums_file"
    expected=$(awk -v name="$tarball" '$2 == name {print $1; exit}' "$sums_file")
    if [ -z "$expected" ]; then
      rm -f "$sums_file" "$archive_path"
      err "SHASUMS256.txt 中找不到 ${tarball} 的校验行"
      exit 1
    fi
    curl -fsSL "$archive_url" -o "$archive_path"
    actual=$(sha256_file "$archive_path")
    if [ "$expected" != "$actual" ]; then
      rm -f "$sums_file" "$archive_path"
      err "Node 压缩包 sha256 校验失败（期望与 SHASUMS256.txt 不一致）"
      exit 1
    fi
    dir="$RUNTIME_DIR"
    mkdir -p "$dir"
    tar -xJ --strip-components=1 -C "$dir" -f "$archive_path"
    chown -R "$SERVICE_USER:$SERVICE_USER" "$dir"
    rm -f "$sums_file" "$archive_path"
  else
    note "计划：按 uname -m 选择 linux-${arch} 架构，下载 Node ${NODE_MAJOR}.x LTS 官方 tar.xz"
    note "计划：从 nodejs.org 拉取 SHASUMS256.txt，校验通过后再解压到 $RUNTIME_DIR"
    note "计划：不使用系统自带的 Node 18；API 使用 $RUNTIME_DIR/bin/node"
  fi
}

plan_chown_tree() {
  if [ "$APPLY" -eq 1 ]; then
    note "执行：chown -R $SERVICE_USER:$SERVICE_USER $BASE"
    chown -R "$SERVICE_USER:$SERVICE_USER" "$BASE"
    note "执行：chown $SERVICE_USER:$SERVICE_USER $VAR_LIB（不递归 $POSTGRES_DATA，留给容器内 postgres 用户）"
    chown "$SERVICE_USER:$SERVICE_USER" "$VAR_LIB"
  else
    note "计划：chown -R $SERVICE_USER:$SERVICE_USER $BASE"
    note "计划：chown $SERVICE_USER:$SERVICE_USER $VAR_LIB（不对 $POSTGRES_DATA 递归 chown）"
  fi
}

plan_systemd_reload() {
  if [ "$APPLY" -eq 1 ]; then
    note "执行：systemctl daemon-reload"
    systemctl daemon-reload
  else
    note "计划：systemctl daemon-reload（安装 jianli-api.service / jianli-proxy.service 后）"
  fi
}

print_summary() {
  note "端口：API 127.0.0.1:${API_PORT}，代理 ${PROXY_PORT}，Postgres 127.0.0.1:${DB_PORT}"
  note "systemd：jianli-api.service、jianli-proxy.service（未自动 enable/start，见 README）"
  note "容器：$DB_CONTAINER（启动：$COMPOSE_UP_CMD）"
  if [ "$APPLY" -eq 0 ]; then
    note "当前为计划模式：未对系统做任何改动。确认后使用：sudo $0 --apply"
  else
    note "初始化文件已写入；请填写 $SHARED_ENV 后按 README 启动数据库与服务。"
  fi
}

main() {
  parse_args "$@"
  if [ "$SHOW_HELP" -eq 1 ]; then
    usage
    exit 0
  fi

  if [ "${JIANLI_INIT_ENV_ONLY:-0}" = "1" ]; then
    APPLY=1
    assert_paths_allowed
    require_root_if_apply
    plan_or_create_user
    plan_or_mkdir "$BASE/shared"
    write_env_skeleton
    exit 0
  fi

  assert_paths_allowed
  require_root_if_apply

  note "梦擎监理管理系统（演示）测试机初始化"
  note "BASE=$BASE DATA=$DATA APPLY=$APPLY"

  plan_or_create_user

  for dir in "$BASE" "$DATA" "$CONFIG_DIR" "$NGINX_PREFIX/run" \
    "$NGINX_PREFIX/client_body_temp" "$NGINX_PREFIX/proxy_temp" "$NGINX_PREFIX/fastcgi_temp" \
    "$NGINX_PREFIX/uwsgi_temp" "$NGINX_PREFIX/scgi_temp" "$BASE/log" \
    "$BASE/shared" "$BASE/shared/lib" "$BASE/shared/scripts" \
    "$BASE/incoming" "$BASE/releases" "$BASE/backups" "$BASE/deploy-logs" \
    "$VAR_LIB" "$POSTGRES_DATA" "$RUNTIME_DIR"; do
    plan_or_mkdir "$dir"
  done
  note "current 软链由首次发布创建（init 不创建 current 目录，避免 ln 无法覆盖）"

  plan_chown_tree

  write_env_skeleton
  plan_or_install_node

  plan_or_install_files "$SCRIPT_DIR/jianli-api.service" "/etc/systemd/system/jianli-api.service"
  plan_or_install_files "$SCRIPT_DIR/jianli-proxy.service" "/etc/systemd/system/jianli-proxy.service"
  plan_or_install_files "$SCRIPT_DIR/nginx-jianli.conf" "$CONFIG_DIR/nginx-jianli.conf"
  plan_or_install_files "$SCRIPT_DIR/docker-compose.jianli.yml" "$CONFIG_DIR/docker-compose.jianli.yml"
  plan_or_install_files "$ENV_KEYS_FILE" "$CONFIG_DIR/env-keys.txt"

  plan_systemd_reload
  print_summary
}

main "$@"