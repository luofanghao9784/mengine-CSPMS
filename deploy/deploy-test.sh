#!/usr/bin/env bash
# F-25：梦擎监理管理系统测试环境部署入口（骨架）。
#
# 当前只实现 --dry-run，做两件事：
#   1. 只读预检：ssh 连通、远端 hostname、服务器 env 文件的键名是否齐全（只比对键名，
#      不读取也不打印值）、目录与端口占用、数据库容器状态、目标版本是否存在；
#   2. 本地打包：git archive + 构建产物，归一化元信息后压成可复现的 tar.gz，并输出 sha256。
#
# 不带 --dry-run 时走正式发布分支（F-26）：上传、校验、远端 systemd-run 执行 remote-deploy.sh。
# --dry-run 仍只做只读预检与打包，远端命令只有 hostname / 键名 / ss / docker inspect 等探测。
#
# 同主机上属于别的系统、绝不能碰的路径、服务、容器、端口和数据库实例，清单见 deploy/README.md。

set -euo pipefail

# ---------------------------------------------------------------------------
# 参数化变量（集中在此处维护）
# 下面这些值是负责人对测试机只读勘查后的建议值，服务器上尚未占用；
# 执行初始化（本脚本暂未实现）前必须再复核一遍。
# ---------------------------------------------------------------------------
HOST="${DEPLOY_HOST:-mengine-test}"                             # ssh 别名：必须是 ~/.ssh/config 里的专用别名，不带账号和地址
EXPECTED_HOSTNAME="${DEPLOY_EXPECTED_HOSTNAME:-mengine-test}"   # 远端 hostname 必须等于它，否则拒绝继续
BASE="${DEPLOY_BASE:-/opt/jianli}"                              # 部署根目录（本系统专用，必须在 /opt/jianli 之下）
DATA="${DEPLOY_DATA:-/opt/jianli/data}"                         # 持久化数据目录
SERVICE_PREFIX="jianli"                                         # 服务名前缀：jianli-api / jianli-web / jianli-proxy
API_PORT="${DEPLOY_API_PORT:-4100}"                             # API 监听端口
PROXY_PORT="${DEPLOY_PROXY_PORT:-8090}"                         # 反向代理监听端口
DB_CONTAINER="jianli-postgres"                                  # 数据库容器名
DB_PORT="${DEPLOY_DB_PORT:-15433}"                              # 数据库端口，只应监听 127.0.0.1
ENV_FILE="${DEPLOY_ENV_FILE:-$BASE/shared/.env}"                # 服务器上的 env 文件；只读键名，不读值
SSH_TIMEOUT="${DEPLOY_SSH_TIMEOUT:-10}"                         # ssh 连接超时（秒）

# 打包时纳入的构建产物（相对仓库根目录）
ARTIFACT_DIRS=(
  "packages/shared/dist"
  "apps/api/dist"
  "apps/web/dist"
)

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
ENV_KEYS_FILE="$SCRIPT_DIR/env-keys.txt"

DRY_RUN=0
DO_BUILD=0
DO_FORCE=0
DO_SEED=0
DO_REQUIRE_LOGIN_SMOKE=1
export DO_REQUIRE_LOGIN_SMOKE
SHOW_HELP=0
VERSION="HEAD"
OUTPUT_DIR=""
COMMIT=""
PKG_SOURCE_ROOT=""
PKG_SOURCE_COMMIT=""
FAILURES=0

TMP_WORK=$(mktemp -d "${TMPDIR:-/tmp}/mengine-deploy.XXXXXX")
PKG_WORKTREE=""
cleanup() {
  if [ -n "${PKG_WORKTREE:-}" ]; then
    git -C "$REPO_ROOT" worktree remove -f "$PKG_WORKTREE" 2>/dev/null || rm -rf "$PKG_WORKTREE"
    PKG_WORKTREE=""
  fi
  rm -rf "$TMP_WORK"
}
trap cleanup EXIT

note() {
  printf '[预检] %s\n' "$*"
}

warn() {
  printf '[警告] %s\n' "$*" >&2
}

err() {
  printf '[失败] %s\n' "$*" >&2
}

record_failure() {
  FAILURES=$((FAILURES + 1))
  err "$*"
}

usage() {
  cat <<'USAGE'
用法：deploy/deploy-test.sh [--dry-run] [选项]

  --dry-run              只读预检 + 本地打包，不改动服务器
  （不带 --dry-run）      正式发布：预检、打包、上传、远端发布与冒烟

选项：
  --version <ref>        目标版本（git 提交、分支或标签），默认 HEAD
  --build                打包前先在仓库根目录执行 pnpm build
  --output-dir <dir>     打包产物输出目录，默认 ${TMPDIR:-/tmp}/mengine-cspms-deploy
  --force                传给远端：跳过部分非关键校验
  --seed                 发布后执行 db:seed（演示数据）
  --require-login-smoke  冒烟必须做登录检查（测试环境默认开启）
  --no-require-login-smoke  凭据文件缺失时跳过登录冒烟
  -h, --help             显示本说明

环境变量（上传）：
  DEPLOY_UPLOAD_CHUNK_KB  正整数（单位 KB，如 64）时按块上传并核对大小后续传；
                          不设则用 scp，行为与原来一致
  DEPLOY_CHUNK_RETRIES    分块上传单块失败的重试次数，默认 20
  DEPLOY_CHUNK_TIMEOUT    单次上传 ssh 调用的超时（秒，正整数），默认 90；
                          超时按失败处理，进入该块的重试

退出码：0 成功；1 失败；2 参数错误
USAGE
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dry-run)
        DRY_RUN=1
        ;;
      --build)
        DO_BUILD=1
        ;;
      --version)
        if [ "$#" -lt 2 ]; then
          err "--version 缺少参数"
          usage >&2
          exit 2
        fi
        VERSION=$2
        shift
        ;;
      --version=*)
        VERSION=${1#--version=}
        ;;
      --output-dir)
        if [ "$#" -lt 2 ]; then
          err "--output-dir 缺少参数"
          usage >&2
          exit 2
        fi
        OUTPUT_DIR=$2
        shift
        ;;
      --output-dir=*)
        OUTPUT_DIR=${1#--output-dir=}
        ;;
      --force)
        DO_FORCE=1
        export DO_FORCE
        ;;
      --seed)
        DO_SEED=1
        export DO_SEED
        ;;
      --require-login-smoke)
        DO_REQUIRE_LOGIN_SMOKE=1
        export DO_REQUIRE_LOGIN_SMOKE
        ;;
      --no-require-login-smoke)
        DO_REQUIRE_LOGIN_SMOKE=0
        export DO_REQUIRE_LOGIN_SMOKE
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

require_commands() {
  local cmd
  local missing=0
  for cmd in git tar gzip mktemp awk; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      err "缺少必需命令：$cmd"
      missing=1
    fi
  done
  [ "$missing" -eq 0 ]
}

check_host_alias() {
  if [ -z "$HOST" ]; then
    record_failure "HOST 不能为空，需要 ~/.ssh/config 里的专用别名"
    return 0
  fi
  if [ "${HOST#-}" != "$HOST" ]; then
    record_failure "HOST 不能以 - 开头：$HOST"
    return 0
  fi
  # 只接受别名：不允许 user@host、host:port、IP、路径这些形式，避免脚本里出现账号或地址。
  if [[ "$HOST" == *[!A-Za-z0-9._-]* ]]; then
    record_failure "HOST 必须是 ~/.ssh/config 里的专用别名（只允许字母、数字、点、下划线、连字符）：$HOST"
  fi
}

check_base_layout() {
  case "$BASE" in
    /opt/jianli | /opt/jianli/*) : ;;
    *) record_failure "BASE 必须位于 /opt/jianli 之下（本系统专用目录），当前：$BASE" ;;
  esac
  case "$DATA" in
    "$BASE"/*) : ;;
    *) record_failure "DATA 必须是 BASE 下的子目录，当前：$DATA" ;;
  esac
  if [ "$API_PORT" = "$PROXY_PORT" ] || [ "$API_PORT" = "$DB_PORT" ] || [ "$PROXY_PORT" = "$DB_PORT" ]; then
    record_failure "API_PORT / PROXY_PORT / DB_PORT 不允许重复：$API_PORT / $PROXY_PORT / $DB_PORT"
  fi
}

check_version() {
  case "$VERSION" in
    "" | -*)
      record_failure "版本号不合法：'$VERSION'"
      return 0
      ;;
  esac
  local resolved
  if ! resolved=$(git -C "$REPO_ROOT" rev-parse --verify --quiet "${VERSION}^{commit}" 2>/dev/null); then
    record_failure "目标版本不存在：$VERSION（仓库里找不到对应提交，先 git fetch）"
    return 0
  fi
  COMMIT=$resolved
  note "目标版本存在：$VERSION -> $COMMIT"
}

check_packaging_tools() {
  local tar_version
  tar_version=$(tar --version 2>/dev/null | head -n 1 || true)
  case "$tar_version" in
    *GNU\ tar*) : ;;
    *) record_failure "需要 GNU tar（用于 --sort / --mtime 生成可复现的打包结果），当前：${tar_version:-未知}" ;;
  esac
}

check_artifacts() {
  local rel root=${1:-${PKG_SOURCE_ROOT:-$REPO_ROOT}}
  local -a missing=()
  for rel in "${ARTIFACT_DIRS[@]}"; do
    if [ ! -d "$root/$rel" ]; then
      missing+=("$rel")
    fi
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    record_failure "缺少构建产物：${missing[*]}；请先执行 pnpm build，或给本脚本加 --build"
  fi
}

build_package_source_at() {
  local root=$1
  note "非 HEAD 版本：在临时 worktree 安装依赖并构建"
  if ! (cd "$root" && CI=true pnpm install --frozen-lockfile); then
    record_failure '临时 worktree 内 pnpm install --frozen-lockfile 失败'
    return 1
  fi
  if ! (cd "$root" && pnpm build); then
    record_failure '临时 worktree 内 pnpm build 失败'
    return 1
  fi
  return 0
}

resolve_package_source_root() {
  local head
  head=$(git -C "$REPO_ROOT" rev-parse HEAD)
  if [ -n "${PKG_SOURCE_COMMIT:-}" ] && [ "$PKG_SOURCE_COMMIT" = "$COMMIT" ] && [ -n "${PKG_SOURCE_ROOT:-}" ] && [ -d "$PKG_SOURCE_ROOT" ]; then
    return 0
  fi
  PKG_SOURCE_ROOT=""
  PKG_SOURCE_COMMIT=""
  if [ "$COMMIT" = "$head" ]; then
    if [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
      record_failure '工作区不干净：目标版本为 HEAD 时必须先提交或 stash 后再打包'
      return 1
    fi
    PKG_SOURCE_ROOT=$REPO_ROOT
    PKG_SOURCE_COMMIT=$COMMIT
    note '打包源：当前 HEAD 工作区'
    return 0
  fi
  if [ "$DO_BUILD" -ne 1 ]; then
    record_failure "目标版本 $VERSION 不是当前 HEAD：请 checkout 该提交并加 --build，或拒绝非 HEAD 打包"
    return 1
  fi
  local wt="$TMP_WORK/version-worktree"
  if ! git -C "$REPO_ROOT" worktree add --detach "$wt" "$COMMIT" >/dev/null 2>&1; then
    record_failure "无法为 $COMMIT 创建临时 worktree"
    return 1
  fi
  PKG_WORKTREE=$wt
  if ! build_package_source_at "$wt"; then
    return 1
  fi
  PKG_SOURCE_ROOT=$wt
  PKG_SOURCE_COMMIT=$COMMIT
  note "打包源：临时 worktree（$COMMIT，已 install + build）"
  return 0
}

# 远端命令统一带上探测标识作为第一行（对 shell 而言是空操作），便于测试桩识别；
# 所有远端命令都必须只读。
remote_script() {
  printf ': "MENGINE_PROBE=%s"\n%s' "$1" "$2"
}

# 唯一一处 ssh 调用：其余检查都从这里走，方便评审与静态检查。
# 只用别名，不在命令行里拼 user@host；BatchMode 保证不会卡在交互式密码提示上。
run_remote() {
  ssh -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" -o StrictHostKeyChecking=yes "$HOST" "$(remote_script "$1" "$2")"
}

probe_hostname() {
  run_remote hostname 'hostname'
}

probe_env_keys() {
  local env_file_q
  env_file_q=$(printf '%q' "$ENV_FILE")
  # 只输出键名：sed 只把「行首可选空白 + 键」作为替换结果打印，等号后的值不进入输出；
  # 不含等号的行不会被匹配，env 的值不会离开服务器。
  run_remote env-keys "if [ ! -f $env_file_q ]; then echo '__ENV_FILE_MISSING__'; exit 0; fi
sed -nE 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=.*/\1/p' $env_file_q"
}

probe_dirs() {
  local body=""
  local spec label target q
  for spec in \
    "base=$BASE" \
    "data=$DATA" \
    "incoming=$BASE/incoming" \
    "releases=$BASE/releases" \
    "backups=$BASE/backups" \
    "deploy_logs=$BASE/deploy-logs" \
    "shared_lib=$BASE/shared/lib" \
    "shared_scripts=$BASE/shared/scripts"; do
    label=${spec%%=*}
    target=${spec#*=}
    q=$(printf '%q' "$target")
    body+="if [ -d $q ]; then echo '${label}=dir'; elif [ -e $q ]; then echo '${label}=other'; else echo '${label}=missing'; fi"$'\n'
  done
  run_remote dirs "$body"
}

probe_ports() {
  run_remote ports 'if command -v ss >/dev/null 2>&1; then ss -Hltn; elif command -v netstat >/dev/null 2>&1; then netstat -ltn; else echo "__NO_PORT_TOOL__"; fi'
}

probe_container() {
  run_remote container "if ! command -v docker >/dev/null 2>&1; then echo 'container=no-docker'
elif docker inspect --format '{{.State.Running}}' $DB_CONTAINER 2>/dev/null | grep -qx true; then echo 'container=running'
elif docker inspect --format '{{.State.Running}}' $DB_CONTAINER >/dev/null 2>&1; then echo 'container=stopped'
else echo 'container=missing'; fi"
}

probe_current_kind() {
  local q
  q=$(printf '%q' "$BASE/current")
  run_remote current-kind "if [ -L $q ]; then echo symlink; elif [ -d $q ]; then echo directory; elif [ -e $q ]; then echo other; else echo missing; fi"
}

probe_smoke_json_tool() {
  run_remote smoke-json 'if command -v node >/dev/null 2>&1; then echo node; elif command -v jq >/dev/null 2>&1; then echo jq; else echo missing; fi'
}

check_remote_smoke_json_tool() {
  local output
  if ! output=$(probe_smoke_json_tool); then
    record_failure '读取服务器 node/jq 状态失败（登录冒烟依赖）'
    return 0
  fi
  output=${output//$'\r'/}
  output=${output//$'\n'/}
  case "$output" in
    node) note '登录冒烟依赖：目标机有 node' ;;
    jq) note '登录冒烟依赖：目标机有 jq' ;;
    missing) record_failure '登录冒烟需要目标机已安装 node 或 jq' ;;
    *) record_failure "无法识别的 smoke-json 探测输出：${output:-空}" ;;
  esac
}

probe_jianli_api_unit() {
  run_remote systemd-api "if systemctl list-unit-files --no-legend jianli-api.service 2>/dev/null | grep -q '^jianli-api.service'; then
  systemctl is-enabled jianli-api 2>/dev/null || echo disabled
else
  echo missing
fi"
}

extract_listening_ports() {
  awk '{
    for (i = 1; i <= NF; i += 1) {
      token = $i
      if (token ~ /:[0-9]+$/) {
        sub(/^.*:/, "", token)
        print token
      }
    }
  }' | sort -u
}

port_listed() {
  grep -qx -- "$2" <<<"$1"
}

check_remote_host() {
  local output
  if ! output=$(probe_hostname); then
    record_failure "ssh 连接失败：无法以专用别名 $HOST 登录，请检查 ~/.ssh/config、known_hosts 与网络"
    return 1
  fi
  output=${output//$'\r'/}
  output=${output//$'\n'/}
  if [ -z "$output" ]; then
    record_failure "ssh 已连通但没读到远端 hostname，拒绝继续"
    return 1
  fi
  if [ "$output" != "$EXPECTED_HOSTNAME" ]; then
    record_failure "目标主机 hostname 为 $output，不是预期主机 $EXPECTED_HOSTNAME，拒绝继续（只允许部署到测试机）"
    return 1
  fi
  note "主机校验通过：$HOST -> $output"
  return 0
}

check_remote_env_keys() {
  local line
  local -a required=()
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      "" | "#"*) continue ;;
    esac
    required+=("$line")
  done <"$ENV_KEYS_FILE"

  local keys_output
  if ! keys_output=$(probe_env_keys); then
    record_failure "读取服务器 env 键名失败（$ENV_FILE）"
    return 0
  fi
  if grep -q '__ENV_FILE_MISSING__' <<<"$keys_output"; then
    record_failure "服务器上不存在 env 文件 $ENV_FILE；必需键全部缺失：${required[*]}"
    return 0
  fi

  local -a present=()
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    if [ -n "$line" ]; then
      present+=("$line")
    fi
  done <<<"$keys_output"

  local key found
  local -a missing=()
  for key in "${required[@]}"; do
    found=0
    for line in "${present[@]}"; do
      if [ "$line" = "$key" ]; then
        found=1
        break
      fi
    done
    if [ "$found" -eq 0 ]; then
      missing+=("$key")
    fi
  done

  if [ "${#missing[@]}" -gt 0 ]; then
    record_failure "服务器 env 文件缺少必需键（只比对键名，未读取任何值）：${missing[*]}"
    return 0
  fi
  note "env 键名齐全：${#required[@]} 个必需键都在（未读取值）"
}

check_remote_dirs() {
  local output line
  if ! output=$(probe_dirs); then
    record_failure "读取服务器目录状态失败"
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      base=dir) note "部署根目录 $BASE 已存在" ;;
      base=missing) note "部署根目录 $BASE 尚不存在（初始化时创建）" ;;
      base=other) record_failure "$BASE 已存在但不是目录，拒绝继续" ;;
      data=dir) note "数据目录 $DATA 已存在" ;;
      data=missing) note "数据目录 $DATA 尚不存在（初始化时创建）" ;;
      data=other) record_failure "$DATA 已存在但不是目录，拒绝继续" ;;
      incoming=dir | releases=dir | backups=dir | deploy_logs=dir | shared_lib=dir | shared_scripts=dir)
        note "目录 $line（发布/初始化时创建或已存在）"
        ;;
      incoming=missing | releases=missing | backups=missing | deploy_logs=missing | shared_lib=missing | shared_scripts=missing)
        note "目录 $line 尚不存在（init-server 或首次发布会创建）"
        ;;
      incoming=other | releases=other | backups=other | deploy_logs=other | shared_lib=other | shared_scripts=other)
        record_failure "目录状态异常：$line"
        ;;
      "") : ;;
      *) record_failure "无法识别的目录检查输出：$line" ;;
    esac
  done <<<"$output"
}

check_remote_ports() {
  local output ports
  if ! output=$(probe_ports); then
    record_failure "读取服务器监听端口失败"
    return 0
  fi
  if grep -q '__NO_PORT_TOOL__' <<<"$output"; then
    record_failure "服务器上既没有 ss 也没有 netstat，无法做端口占用检查"
    return 0
  fi
  ports=$(printf '%s\n' "$output" | extract_listening_ports)

  if port_listed "$ports" "$API_PORT"; then
    record_failure "API 端口 $API_PORT 已被占用，预检不通过"
  else
    note "API 端口 $API_PORT 空闲"
  fi
  if port_listed "$ports" "$PROXY_PORT"; then
    record_failure "代理端口 $PROXY_PORT 已被占用，预检不通过"
  else
    note "代理端口 $PROXY_PORT 空闲"
  fi
  if port_listed "$ports" "$DB_PORT"; then
    note "数据库端口 $DB_PORT 已在监听（应为数据库容器）"
  else
    note "数据库端口 $DB_PORT 尚未监听"
  fi
}

check_remote_container() {
  local output
  if ! output=$(probe_container); then
    record_failure "读取数据库容器状态失败（$DB_CONTAINER）"
    return 0
  fi
  case "$output" in
    container=running) note "数据库容器 $DB_CONTAINER 正在运行" ;;
    container=missing) note "数据库容器 $DB_CONTAINER 尚不存在（初始化时创建）" ;;
    container=stopped) record_failure "数据库容器 $DB_CONTAINER 存在但未运行" ;;
    container=no-docker) warn "服务器上没有 docker 命令，跳过数据库容器检查" ;;
    *) record_failure "无法识别的容器检查输出：${output//$'\n'/ }" ;;
  esac
}

print_plan() {
  note "计划（dry-run 不执行）：systemd 单元 $SERVICE_PREFIX-api / $SERVICE_PREFIX-web / $SERVICE_PREFIX-proxy"
  note "计划（dry-run 不执行）：发布目录 $BASE，持久化数据目录 $DATA，env 文件 $ENV_FILE"
  note "计划（dry-run 不执行）：反向代理监听 $PROXY_PORT，API 监听 127.0.0.1:$API_PORT，数据库容器 $DB_CONTAINER 绑定 127.0.0.1:$DB_PORT"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    err "缺少 sha256sum / shasum，无法计算打包校验值"
    return 1
  fi
}

package_and_report() {
  local commit_time commit_iso stage bundle target name sha rel src_root
  if ! resolve_package_source_root; then
    return 1
  fi
  src_root=$PKG_SOURCE_ROOT
  commit_time=$(git -C "$REPO_ROOT" log -1 --format=%ct "$COMMIT")
  commit_iso=$(git -C "$REPO_ROOT" log -1 --format=%cI "$COMMIT")
  stage="$TMP_WORK/package"
  bundle="$stage/bundle"
  mkdir -p "$bundle/source" "$bundle/artifacts"

  note "导出源码：git archive $COMMIT"
  git -C "$REPO_ROOT" archive --format=tar "$COMMIT" | tar -x -C "$bundle/source"

  for rel in "${ARTIFACT_DIRS[@]}"; do
    mkdir -p "$bundle/artifacts/$(dirname -- "$rel")"
    cp -a "$src_root/$rel/." "$bundle/artifacts/$rel/"
  done

  # manifest 只写可从仓库与工具链确定性推导的信息，不写打包时间，避免同一提交出现不同摘要。
  {
    printf 'version=%s\n' "$VERSION"
    printf 'commit=%s\n' "$COMMIT"
    printf 'commit_time=%s\n' "$commit_iso"
    printf 'node=%s\n' "$(node --version 2>/dev/null || printf 'unknown')"
    printf 'pnpm=%s\n' "$(pnpm --version 2>/dev/null || printf 'unknown')"
    printf 'artifacts=%s\n' "${ARTIFACT_DIRS[*]}"
  } >"$bundle/deploy-manifest.txt"

  name="mengine-cspms-${COMMIT:0:12}.tar.gz"
  target="$OUTPUT_DIR/$name"
  # 归一化 mtime / 属主 / 成员顺序，并让 gzip 不写时间戳，保证同一提交重复打包摘要一致。
  tar --sort=name --mtime="@$commit_time" --owner=0 --group=0 --numeric-owner --format=gnu \
    -cf - -C "$bundle" . | gzip -n -9 >"$target"
  sha=$(sha256_of "$target")
  printf '%s  %s\n' "$sha" "$name" >"$target.sha256"

  note "打包产物：$target"
  note "sha256：$sha"
  printf 'package=%s\nsha256=%s\n' "$target" "$sha"
}

main() {
  parse_args "$@"

  if [ "$SHOW_HELP" -eq 1 ]; then
    usage
    exit 0
  fi

  if [ "$DRY_RUN" -ne 1 ]; then
    if [ -z "$OUTPUT_DIR" ]; then
      OUTPUT_DIR="${TMPDIR:-/tmp}/mengine-cspms-deploy"
    fi
    mkdir -p "$OUTPUT_DIR"
    OUTPUT_DIR=$(cd "$OUTPUT_DIR" && pwd)
    export DEPLOY_POLL_ATTEMPTS="${DEPLOY_POLL_ATTEMPTS:-25}"
    export SMOKE_HEALTHZ_MAX_WAIT="${SMOKE_HEALTHZ_MAX_WAIT:-60}"
    # shellcheck source=lib/local-release.sh
    source "$SCRIPT_DIR/lib/local-release.sh"
    if run_deploy_release; then
      note "发布流程结束"
      exit 0
    fi
    err "发布流程失败"
    exit 1
  fi

  if [ -z "$OUTPUT_DIR" ]; then
    OUTPUT_DIR="${TMPDIR:-/tmp}/mengine-cspms-deploy"
  fi
  mkdir -p "$OUTPUT_DIR"
  OUTPUT_DIR=$(cd "$OUTPUT_DIR" && pwd)

  if ! require_commands; then
    err "缺少必需命令，已中止，未做任何事。"
    exit 1
  fi

  check_host_alias
  check_base_layout
  check_version
  resolve_package_source_root || true
  check_packaging_tools
  if [ "$DO_BUILD" -ne 1 ]; then
    check_artifacts
  fi

  if check_remote_host; then
    check_remote_env_keys
    check_remote_dirs
    check_remote_ports
    check_remote_container
    check_remote_smoke_json_tool
  fi

  print_plan

  if [ "$FAILURES" -ne 0 ]; then
    err "预检未通过：共 $FAILURES 项问题。已中止，未打包、未改动服务器。"
    exit 1
  fi

  if [ "$DO_BUILD" -eq 1 ]; then
    if ! resolve_package_source_root; then
      err "无法解析打包源，已中止。"
      exit 1
    fi
    note "本地构建：pnpm build"
    (cd "$PKG_SOURCE_ROOT" && pnpm build)
    check_artifacts "$PKG_SOURCE_ROOT"
    if [ "$FAILURES" -ne 0 ]; then
      err "构建后仍缺少产物，已中止。"
      exit 1
    fi
  fi

  package_and_report
  note "dry-run 完成：服务器未被改动。"
}

main "$@"
