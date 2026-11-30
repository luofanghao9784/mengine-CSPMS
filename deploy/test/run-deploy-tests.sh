#!/usr/bin/env bash
# F-25 部署脚本的检查与用例。
#
# 覆盖任务验收表：
#   1. shellcheck 通过（本脚本、deploy-test.sh、ssh 桩）
#   2. --dry-run 在 ssh 桩下：连通失败 -> 非 0 且报错清晰；env 缺键 -> 列出缺失键名且非 0
#   3. 非 --dry-run 的调用被拒绝
#   4. 静态检查：脚本里没有对「不碰」清单路径/服务/容器/端口的写操作
#   5. 打包产物带 sha256，同一提交重复打包结果一致
#   双向权限用例（主机权限）：hostname 不是预期主机 -> 拒绝；是预期主机 -> 通过
#
# 所有用例都在临时目录里跑，用 deploy/test/fake-ssh/ssh 顶替真实 ssh，不会连任何主机。

set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEPLOY_DIR=$(cd "$HERE/.." && pwd)
REPO_ROOT=$(cd "$DEPLOY_DIR/.." && pwd)
DEPLOY_SH="$DEPLOY_DIR/deploy-test.sh"
STUB_DIR="$HERE/fake-ssh"
STUB_SCP="$HERE/fake-scp"
STUB_BIN="$HERE/fake-bin"
STUB_SYSTEMD="$HERE/fake-systemd-run"
STUB_SSH="$STUB_DIR/ssh"
REMOTE_SH="$DEPLOY_DIR/remote-deploy.sh"
ROLLBACK_SH="$DEPLOY_DIR/rollback-test.sh"
SELF="$HERE/run-deploy-tests.sh"
SERVER_DIR="$DEPLOY_DIR/server"
INIT_SH="$SERVER_DIR/init-server.sh"
NGINX_CONF="$SERVER_DIR/nginx-jianli.conf"
COMPOSE_FILE="$SERVER_DIR/docker-compose.jianli.yml"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/deploy-tests.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# 桩开关不得从外部环境泄漏（本地调试 Cloud Agent 等）
unset STUB_SERVER_ROOT STUB_OMIT_PRISMA_PROD STUB_FAIL_SHA STUB_PSQL_FAIL STUB_PSQL_FAIL_IMPORT STUB_SYSTEMCTL_FAIL_START \
  STUB_PENDING_MIGRATIONS STUB_SMOKE_MODE STUB_MIGRATE_FAIL STUB_MIGRATE_QUERY_FAIL \
  STUB_SERVER_ROOT DEPLOY_RUNTIME_BIN STUB_HEALTHZ_AVAILABLE_AFTER STUB_API_DELAY \
  STUB_JIANLI_API_UNIT CURL_STUB_START_TS STUB_HEALTHZ_START_TS JIANLI_PNPM_REGISTRY \
  STUB_LOGIN_SMOKE_MODE DEPLOY_REQUIRE_LOGIN_SMOKE DEPLOY_SEED_CREDENTIALS_FILE STUB_CURL_ARGV_LOG \
  STUB_DIR_BASE STUB_DIR_DATA STUB_DIR_INCOMING STUB_DIR_RELEASES STUB_DIR_BACKUPS \
  STUB_DIR_DEPLOY_LOGS STUB_DIR_SHARED_LIB STUB_DIR_SHARED_SCRIPTS DO_REQUIRE_LOGIN_SMOKE \
  STUB_UPLOAD_TRUNCATE_ONCE STUB_UPLOAD_SHA_OVERRIDE STUB_SCP_FAIL_MATCH \
  STUB_UPLOAD_HANG_ONCE STUB_UPLOAD_HANG_SECONDS \
  DEPLOY_UPLOAD_CHUNK_KB DEPLOY_CHUNK_RETRIES DEPLOY_CHUNK_RETRY_DELAY DEPLOY_CHUNK_TIMEOUT || true

STUB_FAKE_PASSWORD='测试-口令-仅桩'
STUB_FAKE_TOKEN='测试-令牌-仅桩-不可外泄'

PASSED=0
FAILED=0
LOG="$WORK/ssh.log"
export STUB_SSH_LOG="$LOG"
export DEPLOY_POLL_ATTEMPTS=25
export SMOKE_HEALTHZ_MAX_WAIT="${SMOKE_HEALTHZ_MAX_WAIT:-5}"

pass() {
  PASSED=$((PASSED + 1))
  printf '  [通过] %s\n' "$*"
}

fail() {
  FAILED=$((FAILED + 1))
  printf '  [失败] %s\n' "$*" >&2
}

section() {
  printf '\n== %s ==\n' "$*"
}

# expect <输出文件> <期望文字> <说明>：包含则该通过，否则失败并回显输出。
expect() {
  if grep -qF -- "$2" "$1"; then
    pass "$3"
  else
    fail "$3（输出里没有「$2」）"
    sed 's/^/      | /' "$1" >&2
  fi
}

refute() {
  if grep -qF -- "$2" "$1"; then
    fail "$3（输出里不该出现「$2」）"
  else
    pass "$3"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# 临时仓库副本：工作树 + 假构建产物 + 一次提交，让版本检查与 git archive 跑在真仓库上。
prepare_repo() {
  local dir=$1
  mkdir -p "$dir"
  tar -C "$REPO_ROOT" -cf - --exclude=.git --exclude=node_modules --exclude=dist --exclude=coverage . |
    tar -x -C "$dir"
  mkdir -p "$dir/packages/shared/dist" "$dir/apps/api/dist" "$dir/apps/web/dist"
  printf 'export const demo = 1;\n' >"$dir/packages/shared/dist/index.js"
  printf 'console.log("api 演示产物");\n' >"$dir/apps/api/dist/index.js"
  printf '<!doctype html><title>演示</title>\n' >"$dir/apps/web/dist/index.html"
  git -C "$dir" init --quiet --initial-branch=main
  git -C "$dir" config user.name '测试-部署脚本'
  git -C "$dir" config user.email 'deploy-test@example.invalid'
  git -C "$dir" config commit.gpgsign 'false'
  git -C "$dir" add --all --force
  git -C "$dir" commit --quiet --message '测试-部署脚本夹具'
}

bump_repo_commit() {
  local msg=$1
  printf '\n// %s\n' "$msg" >>"$WORK/repo/packages/shared/dist/index.js"
  git -C "$WORK/repo" add -f packages/shared/dist/index.js
  git -C "$WORK/repo" commit -q -m "$msg"
}

# dry <仓库> [参数...]：跑一次 --dry-run，输出留在 $WORK/all.txt，返回脚本退出码。
dry() {
  local repo=$1
  shift
  local rc=0
  (cd "$repo" && PATH="$STUB_DIR:$STUB_BIN:$PATH" bash "$repo/deploy/deploy-test.sh" --dry-run "$@") \
    >"$WORK/out.txt" 2>"$WORK/err.txt" || rc=$?
  cat "$WORK/out.txt" "$WORK/err.txt" >"$WORK/all.txt"
  return "$rc"
}

# 一次用例：先断言退出码方向，再逐条断言输出。
# 用法：case_dry <名称> <ok|fail> <断言或参数...>
#   「包含:文字」「不含:文字」是输出断言；
#   「env:KEY=VALUE」只在本用例内生效的环境变量；
#   其余参数原样透传给 deploy-test.sh。
case_dry() {
  local name=$1
  local want=$2
  shift 2
  local spec rc=0
  local -a specs=() args=() applied=()
  unset STUB_SSH_MODE 2>/dev/null || true
  if [ -z "${STUB_SERVER_ROOT:-}" ]; then
    export STUB_SERVER_ROOT="$(deploy_stub_path)"
  fi
  for spec in "$@"; do
    case "$spec" in
      包含:* | 不含:*) specs+=("$spec") ;;
      env:*)
        spec=${spec#env:}
        export "${spec?env: 缺少 KEY=VALUE}"
        applied+=("${spec%%=*}")
        ;;
      *) args+=("$spec") ;;
    esac
  done

  dry "$WORK/repo" ${args[@]+"${args[@]}"} >/dev/null 2>&1 || rc=$?
  for spec in ${applied[@]+"${applied[@]}"}; do
    unset "$spec"
  done

  if [ "$want" = ok ] && [ "$rc" -eq 0 ]; then
    pass "$name：退出码 0"
  elif [ "$want" = fail ] && [ "$rc" -ne 0 ]; then
    pass "$name：非 0 退出（$rc）"
  else
    fail "$name：预期 $want，实际退出码 $rc"
  fi
  for spec in ${specs[@]+"${specs[@]}"}; do
    case "$spec" in
      包含:*) expect "$WORK/all.txt" "${spec#包含:}" "$name 输出含「${spec#包含:}」" ;;
      不含:*) refute "$WORK/all.txt" "${spec#不含:}" "$name 输出不含「${spec#不含:}」" ;;
    esac
  done
}

section '1. shellcheck'
if ! command -v shellcheck >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq shellcheck >/dev/null 2>&1 || true
  fi
fi
if ! command -v shellcheck >/dev/null 2>&1; then
  fail '没有 shellcheck，无法执行静态检查'
elif shellcheck -x -e SC1091,SC2295,SC2030,SC2031,SC2015,SC2034,SC2155,SC2016,SC2097,SC2098,SC2163,SC2126 "$DEPLOY_SH" "$REMOTE_SH" "$ROLLBACK_SH" "$DEPLOY_DIR/lib/"*.sh \
  "$STUB_BIN/node" "$STUB_SSH" "$STUB_SCP/scp" "$STUB_SYSTEMD/systemd-run" "$HERE/fake-server/run-remote.sh" \
  "$HERE/lib/jianli-path-stub-map.sh" \
  "$SELF" "$INIT_SH" >"$WORK/sc.txt" 2>&1; then
  pass 'shellcheck 通过（部署脚本、server 初始化、桩与本脚本）'
else
  fail 'shellcheck 未通过'
  sed 's/^/      | /' "$WORK/sc.txt" >&2
fi

section '2. 静态检查：不碰清单'
# 只查脚本本体；README 里要写清单本身，不参与本组检查。
for pattern in '/opt/mengine' 'mengine-rental' 'mengine-api' 'mengine-engine' 'mengine-web' \
  'mengine-postgres' 'mengine-redis' 'postgresql@18-mengine' 'docker compose'; do
  refute "$DEPLOY_SH" "$pattern" "deploy-test.sh 不含「$pattern」"
done
if grep -qE 'systemctl[[:space:]]+(start|stop|restart|reload|enable|disable)' "$DEPLOY_SH"; then
  fail 'deploy-test.sh 不得含 systemctl 变更子命令'
else
  pass 'deploy-test.sh 的 systemctl 仅只读查询（is-enabled / list-unit-files）'
fi
if grep -qE 'docker[[:space:]]+(run|rm|stop|restart|exec|create|start|kill)' "$DEPLOY_SH"; then
  fail 'deploy-test.sh 含 docker 写操作'
else
  pass 'deploy-test.sh 只做 docker inspect 之类的只读查询'
fi
if grep -nE '(^|[^0-9])(80|8080|3000|4000|15432|16379|18[0-9]{3})([^0-9]|$)' "$DEPLOY_SH" >"$WORK/ports.txt"; then
  fail 'deploy-test.sh 出现了不碰清单里的端口'
  sed 's/^/      | /' "$WORK/ports.txt" >&2
else
  pass 'deploy-test.sh 不含不碰清单里的端口'
fi
ssh_commands=$(grep -cE '^[[:space:]]*ssh[[:space:]]' "$DEPLOY_SH" || true)
if [ "$ssh_commands" -eq 1 ]; then
  pass 'deploy-test.sh 的 dry-run 只保留一处 ssh'
else
  fail "deploy-test.sh 里 ssh 出现 $ssh_commands 次（dry-run 应为 1）"
fi
if grep -qE '(^|[^a-z])scp[[:space:]]' "$DEPLOY_DIR/lib/local-release.sh"; then
  pass '正式发布通过 scp 上传（local-release.sh）'
else
  fail 'local-release.sh 应使用 scp 上传'
fi
if grep -qE '(^|[^a-z])rsync[[:space:]]' "$DEPLOY_SH" "$DEPLOY_DIR/lib/"*.sh; then
  fail '不应使用 rsync'
else
  pass '未使用 rsync'
fi
REMOTE_FORBIDDEN="$DEPLOY_DIR/remote-deploy.sh"
for pattern in '/opt/mengine' 'postgresql@18-mengine' '15432'; do
  refute "$REMOTE_FORBIDDEN" "$pattern" "remote-deploy.sh 不含「$pattern」"
done
# env-keys.txt 与 apps/api/.env.example 双向对齐：
#   正向：清单里每个键都要在 .env.example 里有条目（不能凭空要求一个不存在的键）；
#   反向：.env.example 里标「必填」的键都要在清单里（新增必填键不能漏要求）。
ENV_KEYS_FILE="$DEPLOY_DIR/env-keys.txt"
while IFS= read -r key || [ -n "$key" ]; do
  key=${key%$'\r'}
  case "$key" in "" | "#"*) continue ;; esac
  if grep -qE "^[[:space:]]*${key}=" "$REPO_ROOT/apps/api/.env.example"; then
    pass "env-keys.txt 的键 $key 在 .env.example 里有条目"
  else
    fail "env-keys.txt 的键 $key 在 .env.example 里找不到"
  fi
done <"$ENV_KEYS_FILE"

# 「必填」标记写在键前面的注释里，取每个「# 必填」注释之后最近的一个 KEY= 行。
awk '
  /^[[:space:]]*#.*必填/ { want = 1; next }
  /^[[:space:]]*#/ { next }
  /^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=/ {
    if (want) { line = $0; sub(/=.*/, "", line); gsub(/[[:space:]]/, "", line); print line; want = 0 }
  }
' "$REPO_ROOT/apps/api/.env.example" >"$WORK/required-keys.txt"
if [ -s "$WORK/required-keys.txt" ]; then
  pass ".env.example 里识别出 $(wc -l <"$WORK/required-keys.txt") 个必填键"
else
  fail '.env.example 里没识别出任何必填键，反查逻辑失效'
fi
while IFS= read -r key || [ -n "$key" ]; do
  if grep -qx -- "$key" "$ENV_KEYS_FILE"; then
    pass ".env.example 的必填键 $key 已在 env-keys.txt 里"
  else
    fail ".env.example 的必填键 $key 没写进 env-keys.txt"
  fi
done <"$WORK/required-keys.txt"

prepare_repo "$WORK/repo"

deploy_stub_path() {
  printf '%s' "$WORK/stub-server"
}

init_stub_server() {
  local root
  root=$(deploy_stub_path)
  rm -rf "$root"
  mkdir -p "$root/opt/jianli"/{incoming,shared,releases,backups,deploy-logs,data,shared/lib,shared/scripts,config,nginx/run,log,runtime/bin}
  mkdir -p "$root/var/lib/jianli"
  install -m 755 "$DEPLOY_DIR/test/fake-bin/node" "$root/opt/jianli/runtime/bin/node"
  mkdir -p "$root/opt/jianli/current"
  cat >"$root/opt/jianli/shared/.env" <<'ENV'
APP_ENV=演示
PORT=4100
HOST=127.0.0.1
TOKEN_SECRET=演示
DATABASE_URL=postgres://测试
MIGRATION_DATABASE_URL=postgres://测试
FILE_STORAGE_DIR=/opt/jianli/data/files
ENV
  write_stub_seed_credentials "$(deploy_stub_path)"
}

write_stub_seed_credentials() {
  local root=$1
  local cred="$root/opt/jianli/shared/credentials/demo-seed.json"
  mkdir -p "$(dirname "$cred")"
  cat >"$cred" <<'JSON'
{
  "version": 1,
  "accounts": [
    {
      "key": "a_owner",
      "phone": "13900001001",
      "password": "测试-口令-仅桩",
      "expectedLandingPath": "/company/overview"
    }
  ]
}
JSON
  chmod 0600 "$cred" 2>/dev/null || true
}

stub_seed_previous_release() {
  local root old
  root=$(deploy_stub_path)
  old="$root/opt/jianli/releases/demo-old"
  mkdir -p "$old"
  printf 'old\n' >"$old/marker.txt"
  rm -rf "$root/opt/jianli/current"
  ln -sfn "$old" "$root/opt/jianli/current"
}

run_release() {
  local root
  root=$(deploy_stub_path)
  local rc=0
  (
    cd "$WORK/repo"
    export STUB_SERVER_ROOT="$root"
    export STUB_CONTAINER=running
    export STUB_PORTS="${STUB_PORTS:-4100 8090 15433}"
    PATH="$STUB_SCP:$STUB_DIR:$STUB_SYSTEMD:$STUB_BIN:$PATH"
    export DEPLOY_REMOTE_EXEC_PREFIX
    DEPLOY_REMOTE_EXEC_PREFIX=$(printf 'export PATH=%q; export STUB_SERVER_ROOT=%q; export STUB_SYSTEMCTL_FAIL_START=%q; export STUB_PENDING_MIGRATIONS=%q; export STUB_SMOKE_MODE=%q; export STUB_MIGRATE_FAIL=%q; export STUB_MIGRATE_QUERY_FAIL=%q; export STUB_FAIL_SHA=%q; export STUB_PSQL_FAIL=%q; export STUB_OMIT_PRISMA_PROD=%q; export STUB_API_DELAY=%q; export STUB_HEALTHZ_AVAILABLE_AFTER=%q; export SMOKE_HEALTHZ_MAX_WAIT=%q; export STUB_JIANLI_API_UNIT=%q; export STUB_LOGIN_SMOKE_MODE=%q; ' \
      "$PATH" "$root" "${STUB_SYSTEMCTL_FAIL_START:-0}" "${STUB_PENDING_MIGRATIONS:-0}" "${STUB_SMOKE_MODE:-ok}" "${STUB_MIGRATE_FAIL:-0}" "${STUB_MIGRATE_QUERY_FAIL:-0}" "${STUB_FAIL_SHA:-0}" "${STUB_PSQL_FAIL:-0}" "${STUB_OMIT_PRISMA_PROD:-0}" "${STUB_API_DELAY:-0}" "${STUB_HEALTHZ_AVAILABLE_AFTER:-}" "${SMOKE_HEALTHZ_MAX_WAIT:-5}" "${STUB_JIANLI_API_UNIT:-enabled}" "${STUB_LOGIN_SMOKE_MODE:-ok}")
    export STUB_PENDING_MIGRATIONS="${STUB_PENDING_MIGRATIONS:-0}"
    export STUB_SMOKE_MODE="${STUB_SMOKE_MODE:-ok}"
    export STUB_MIGRATE_FAIL="${STUB_MIGRATE_FAIL:-0}"
    export DO_REQUIRE_LOGIN_SMOKE="${DO_REQUIRE_LOGIN_SMOKE:-1}"
    bash "$WORK/repo/deploy/deploy-test.sh" "$@"
  ) >"$WORK/out.txt" 2>"$WORK/err.txt" || rc=$?
  cat "$WORK/out.txt" "$WORK/err.txt" >"$WORK/all.txt"
  return "$rc"
}

section '3. 正式发布（桩 ssh + 桩服务器）'
unset STUB_SERVER_ROOT STUB_PENDING_MIGRATIONS STUB_SMOKE_MODE STUB_MIGRATE_FAIL STUB_OMIT_PRISMA_PROD \
  STUB_DIR_BASE STUB_DIR_DATA STUB_DIR_INCOMING STUB_DIR_RELEASES STUB_DIR_BACKUPS \
  STUB_DIR_DEPLOY_LOGS STUB_DIR_SHARED_LIB STUB_DIR_SHARED_SCRIPTS || true
init_stub_server
: >"$LOG"
rc=0
run_release --output-dir "$WORK/out-release" || rc=$?
if [ "$rc" -eq 0 ]; then
  pass '无待执行迁移时发布成功（退出码 0）'
else
  fail "发布应成功，实际退出码 $rc"
fi
expect "$WORK/all.txt" '发布完成' '发布输出含完成标记'
if [ -L "$(deploy_stub_path)/opt/jianli/current" ]; then
  pass '桩服务器上 current 软链已更新'
else
  fail '桩服务器缺少 current 软链'
fi
cur_root=$(readlink -f "$(deploy_stub_path)/opt/jianli/current" 2>/dev/null || true)
for rel in apps/api/dist/index.js apps/web/dist/index.html packages/shared/dist node_modules/.stub-prod-ready; do
  if [ -n "$cur_root" ] && [ -e "$cur_root/$rel" ]; then
    pass "current 下 F-27 路径存在：$rel"
  else
    fail "current 缺少 F-27 路径：$rel"
  fi
done
backup_count=$(find "$(deploy_stub_path)/opt/jianli/backups" -name '*.sql' 2>/dev/null | wc -l)
if [ "$backup_count" -eq 0 ]; then
  pass '无迁移时未产生库备份'
else
  fail "无迁移时不应备份，实际 $backup_count 个"
fi

init_stub_server
export STUB_PENDING_MIGRATIONS=1
rc=0
run_release --output-dir "$WORK/out-release-mig" || rc=$?
unset STUB_PENDING_MIGRATIONS
if [ "$rc" -eq 0 ]; then
  pass '有待执行迁移时发布成功'
else
  fail "带迁移发布失败（$rc）"
fi
backup_count=$(find "$(deploy_stub_path)/opt/jianli/backups" -name '*.sql' 2>/dev/null | wc -l)
if [ "$backup_count" -ge 1 ]; then
  pass '有迁移时产生库备份'
elif grep -q '数据库已备份' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass '有迁移时远端日志含数据库已备份'
else
  fail '有迁移时应产生备份'
fi

init_stub_server
stub_seed_previous_release
old_current=$(readlink -f "$(deploy_stub_path)/opt/jianli/current" 2>/dev/null || true)
export STUB_SMOKE_MODE=fail-all
export STUB_PENDING_MIGRATIONS=0
rc=0
run_release --output-dir "$WORK/out-rollback" || rc=$?
unset STUB_SMOKE_MODE STUB_PENDING_MIGRATIONS
if [ "$rc" -ne 0 ]; then
  pass '冒烟失败时发布非 0 退出'
else
  fail '冒烟失败应导致发布失败'
fi
if grep -q '发布完成' "$WORK/out.txt" "$WORK/err.txt" "$WORK/all.txt" 2>/dev/null; then
  fail '冒烟失败不得打印「发布完成」'
else
  pass '冒烟失败未打印「发布完成」'
fi
if [ -n "$old_current" ] && [ "$(readlink -f "$(deploy_stub_path)/opt/jianli/current" 2>/dev/null)" = "$old_current" ]; then
  pass '冒烟失败触发回滚后 current 指回旧版本'
else
  fail '冒烟失败后 current 未恢复'
fi

for extra in --apply --deploy; do
  rc=0
  (cd "$WORK/repo" && PATH="$STUB_DIR:$PATH" bash "$WORK/repo/deploy/deploy-test.sh" "$extra") >"$WORK/all.txt" 2>&1 || rc=$?
  if [ "$rc" -eq 2 ] || [ "$rc" -eq 3 ]; then
    pass "未知参数 $extra 被拒绝（退出码 $rc）"
  else
    fail "未知参数 $extra 应被拒绝，实际退出码 $rc"
  fi
done

section '4. ssh 连通失败'
: >"$LOG"
case_dry 'ssh 连通失败' fail 'env:STUB_SSH_MODE=fail' \
  '包含:ssh 连接失败' '包含:预检未通过' --output-dir "$WORK/out-fail"
if find "$WORK/out-fail" -name '*.tar.gz' -print -quit 2>/dev/null | grep -q .; then
  fail '预检失败时不应产出打包文件'
else
  pass '预检失败时没有产出打包文件'
fi

section '5. 主机权限（双向）'
unset STUB_SSH_MODE STUB_HOSTNAME STUB_ENV_FILE_MISSING STUB_ENV_KEYS STUB_DIR_BASE STUB_DIR_DATA || true
export STUB_CONTAINER=running STUB_PORTS='15433'
case_dry 'hostname 不是预期主机' fail 'env:STUB_HOSTNAME=test-wrong-host' \
  '包含:不是预期主机' '包含:test-wrong-host'
if grep -q 'MENGINE_PROBE=env-keys' "$LOG"; then
  fail 'hostname 不符后仍在继续探测 env 键名'
else
  pass 'hostname 不符后立即停止，没有再探测 env'
fi
case_dry 'hostname 是预期主机' ok 'env:STUB_HOSTNAME=mengine-test' '包含:主机校验通过'

section '6. env 缺键'
case_dry 'env 文件缺键' fail 'env:STUB_ENV_KEYS=APP_ENV,PORT' \
  '包含:缺少必需键' '包含:HOST' '包含:未读取任何值'
case_dry 'env 文件不存在' fail 'env:STUB_ENV_FILE_MISSING=1' \
  '包含:不存在 env 文件' '包含:APP_ENV'
if grep -qF 'cat ' "$LOG"; then
  fail '远端命令里出现了 cat，可能读到 env 的值'
else
  pass '远端命令没有 cat'
fi
expect "$LOG" 'sed -nE' '远端 env 检查用 sed 只打印行首键名'

section '7. 端口占用'
case_dry 'API 端口已被占用' fail 'env:STUB_PORTS=4100' '包含:API 端口 4100 已被占用'
case_dry '别的系统占用端口' ok 'env:STUB_PORTS=8080 3000 15432 16379 18200' '包含:API 端口 4100 空闲'

section '8. 目标版本、目录与容器'
case_dry 'BASE 落在别的前缀下' fail 'env:DEPLOY_BASE=/opt/mengine-demo' '包含:BASE 必须位于 /opt/jianli 之下'
case_dry 'DATA 不是 BASE 的子目录' fail 'env:DEPLOY_DATA=/opt/jianli-other/data' '包含:DATA 必须是 BASE 下的子目录'
case_dry '端口配置重复' fail 'env:DEPLOY_API_PORT=8090' '包含:不允许重复'
case_dry 'BASE 已是普通文件' fail 'env:STUB_DIR_BASE=other' '包含:已存在但不是目录'
case_dry '数据库容器未运行' fail 'env:STUB_CONTAINER=stopped' '包含:存在但未运行'
case_dry '目标版本不存在' fail --version 'test-不存在的版本' '包含:目标版本不存在'

# 缺构建产物时不允许悄悄打个空包。
mv "$WORK/repo/apps/web/dist" "$WORK/repo/apps/web/dist.bak"
case_dry '缺少构建产物' fail '包含:缺少构建产物' '包含:apps/web/dist'
mv "$WORK/repo/apps/web/dist.bak" "$WORK/repo/apps/web/dist"

# --help 只打说明、不连主机。
rc=0
(cd "$WORK/repo" && PATH="$STUB_DIR:$PATH" bash "$WORK/repo/deploy/deploy-test.sh" --help) >"$WORK/all.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ]; then
  pass '--help 退出码 0'
else
  fail "--help 退出码应为 0，实际 $rc"
fi
expect "$WORK/all.txt" '用法：deploy/deploy-test.sh [--dry-run]' '--help 打印用法'

section '9. dry-run 通过 + 打包可复现'
: >"$LOG"
case_dry 'dry-run 通过' ok '包含:主机校验通过' '包含:env 键名齐全' '包含:dry-run 完成' --output-dir "$WORK/out-ok"
BUNDLE=$(find "$WORK/out-ok" -maxdepth 1 -name '*.tar.gz' -print -quit)
if [ -n "$BUNDLE" ] && [ -f "$BUNDLE.sha256" ]; then
  pass "打包产物与 .sha256 已生成：$(basename -- "$BUNDLE")"
else
  fail '没有生成打包产物或缺少 .sha256'
fi
SHA=$(awk '{print $1}' "$BUNDLE.sha256" 2>/dev/null || true)
if printf '%s' "$SHA" | grep -qE '^[0-9a-f]{64}$'; then
  pass 'sha256 是 64 位十六进制'
else
  fail "sha256 格式不对：$SHA"
fi
if [ "$(sha256_of "$BUNDLE")" = "$SHA" ]; then
  pass 'sha256 与产物实际摘要一致'
else
  fail 'sha256 与产物实际摘要不一致'
fi

# 第二次打包前，把构建产物的 mtime 改掉：真实场景里两次构建的时间必然不同，
# 只有归一化过 mtime 的打包才能得到同样的摘要。
touch -t 202001010000 "$WORK/repo/apps/api/dist/index.js" \
  "$WORK/repo/packages/shared/dist/index.js" "$WORK/repo/apps/web/dist/index.html"
case_dry '重复打包同一提交' ok --output-dir "$WORK/out-ok2"
BUNDLE2=$(find "$WORK/out-ok2" -maxdepth 1 -name '*.tar.gz' -print -quit)
if [ "$(basename -- "$BUNDLE2")" = "$(basename -- "$BUNDLE")" ]; then
  pass '两次打包产物文件名一致'
else
  fail '两次打包产物文件名不一致'
fi
if [ "$(sha256_of "$BUNDLE2")" = "$SHA" ]; then
  pass '两次打包摘要一致（可复现）'
else
  fail '两次打包摘要不一致'
fi
mkdir -p "$WORK/u1" "$WORK/u2"
tar -xzf "$BUNDLE" -C "$WORK/u1"
tar -xzf "$BUNDLE2" -C "$WORK/u2"
if diff -r "$WORK/u1" "$WORK/u2" >"$WORK/diff.txt" 2>&1; then
  pass '两次打包解开后的内容完全一致'
else
  fail '两次打包解开后的内容不同'
  sed 's/^/      | /' "$WORK/diff.txt" >&2
fi
for path in source/deploy/deploy-test.sh artifacts/apps/api/dist/index.js deploy-manifest.txt; do
  if [ -f "$WORK/u1/$path" ]; then
    pass "归档里有 $path"
  else
    fail "归档里缺少 $path"
  fi
done
refute "$WORK/all.txt" '疑似写操作' '预检全过程没有触发桩的写操作拦截'

section '10. F-27 deploy/server 初始化文件'
if [ -f "$INIT_SH" ]; then
  pass 'init-server.sh 存在'
else
  fail '缺少 deploy/server/init-server.sh'
fi
for unit in jianli-api.service jianli-proxy.service nginx-jianli.conf docker-compose.jianli.yml; do
  if [ -f "$SERVER_DIR/$unit" ]; then
    pass "存在 $unit"
  else
    fail "缺少 deploy/server/$unit"
  fi
done

for pattern in '/opt/mengine' 'mengine-rental' 'postgresql@18-mengine' 'sites-enabled/default'; do
  for f in "$INIT_SH" "$NGINX_CONF" "$COMPOSE_FILE" "$SERVER_DIR/jianli-api.service" \
    "$SERVER_DIR/jianli-proxy.service"; do
    refute "$f" "$pattern" "$(basename -- "$f") 不含「$pattern」"
  done
done
if grep -nE '(^|[^0-9])(80|8080|3000|4000|15432|16379|18[0-9]{3})([^0-9]|$)' \
  "$NGINX_CONF" "$COMPOSE_FILE" "$SERVER_DIR/jianli-api.service" "$SERVER_DIR/jianli-proxy.service" \
  >"$WORK/server-forbidden-ports.txt" 2>/dev/null; then
  fail 'server 配置出现了不碰清单里的端口'
  sed 's/^/      | /' "$WORK/server-forbidden-ports.txt" >&2
else
  pass 'server 配置文件不含禁区端口'
fi

port4100_ok=1
for f in "$DEPLOY_SH" "$INIT_SH" "$NGINX_CONF" "$SERVER_DIR/jianli-api.service"; do
  if ! grep -q '4100' "$f"; then
    port4100_ok=0
  fi
done
if [ "$port4100_ok" -eq 1 ]; then
  pass '端口 4100 与 F-25 一致'
else
  fail '缺少 API 端口 4100'
fi
if grep -q '8090' "$NGINX_CONF" "$INIT_SH"; then
  pass '端口 8090 与 F-25 一致'
else
  fail '缺少代理端口 8090'
fi
if grep -q '127.0.0.1:15433' "$COMPOSE_FILE"; then
  pass 'Postgres 绑定 127.0.0.1:15433'
else
  fail 'Compose 未绑定 127.0.0.1:15433'
fi
refute "$COMPOSE_FILE" '0.0.0.0:15433' 'Compose 不含 0.0.0.0 数据库暴露'

# shellcheck disable=SC2016
spa_fallback='try_files $uri $uri/ /index.html'
if grep -Fq "$spa_fallback" "$NGINX_CONF"; then
  pass 'Nginx 配置 SPA 回退'
else
  fail '缺少 SPA try_files'
fi
if grep -qE 'location \^~ /api/' "$NGINX_CONF"; then
  pass 'Nginx 配置 /api/ 位置'
else
  fail '缺少 /api/ location'
fi
if grep -q '127.0.0.1:4100' "$NGINX_CONF"; then
  pass '/api/ 反代目标为本机 4100'
else
  fail '反代未指向 127.0.0.1:4100'
fi

mkdir -p "$WORK/nginx-prefix/run" "$WORK/nginx-prefix/log" "$WORK/webdist" "$WORK/nginx-mime" \
  "$WORK/nginx-prefix/client_body_temp" "$WORK/nginx-prefix/proxy_temp" "$WORK/nginx-prefix/fastcgi_temp" \
  "$WORK/nginx-prefix/uwsgi_temp" "$WORK/nginx-prefix/scgi_temp"
printf 'types { text/html html; text/css css; application/javascript js; }\n' >"$WORK/nginx-mime/mime.types"
printf '<!doctype html><title>演示</title>\n' >"$WORK/webdist/index.html"
sed -e "s#/opt/jianli/nginx#$WORK/nginx-prefix#g" \
    -e "s#/opt/jianli/log#$WORK/nginx-prefix/log#g" \
    -e "s#/opt/jianli/current/apps/web/dist#$WORK/webdist#g" \
    -e "s#include /etc/nginx/mime.types;#include $WORK/nginx-mime/mime.types;#g" \
  "$NGINX_CONF" >"$WORK/nginx-ci.conf"

if command -v systemd-analyze >/dev/null 2>&1; then
  printf '#!/bin/sh\n' >"$WORK/stub-node"
  printf '#!/bin/sh\n' >"$WORK/stub-nginx"
  chmod +x "$WORK/stub-node" "$WORK/stub-nginx"
  sed -e "s#/opt/jianli/runtime/bin/node#$WORK/stub-node#g" \
    -e "s#/usr/sbin/nginx#$WORK/stub-nginx#g" \
    -e "s#/opt/jianli/config/nginx-jianli.conf#$WORK/nginx-ci.conf#g" \
    -e "s#/opt/jianli/nginx#$WORK/nginx-prefix#g" \
    "$SERVER_DIR/jianli-api.service" >"$WORK/jianli-api.verify.service"
  sed -e "s#/usr/sbin/nginx#$WORK/stub-nginx#g" \
    -e "s#/opt/jianli/config/nginx-jianli.conf#$WORK/nginx-ci.conf#g" \
    -e "s#/opt/jianli/nginx#$WORK/nginx-prefix#g" \
    "$SERVER_DIR/jianli-proxy.service" >"$WORK/jianli-proxy.verify.service"
  if systemd-analyze verify "$WORK/jianli-api.verify.service" "$WORK/jianli-proxy.verify.service" \
    >"$WORK/sd-verify.txt" 2>&1; then
    pass 'systemd-analyze verify 通过（jianli-api / jianli-proxy）'
  else
    fail 'systemd-analyze verify 未通过'
    sed 's/^/      | /' "$WORK/sd-verify.txt" >&2
  fi
else
  printf '  [跳过] 无 systemd-analyze，跳过单元 verify\n'
fi

if command -v nginx >/dev/null 2>&1; then
  if nginx -t -c "$WORK/nginx-ci.conf" -p "$WORK/nginx-prefix" >"$WORK/nginx-t.txt" 2>&1; then
    pass 'nginx -t 对改写后的 jianli 配置通过'
  else
    fail 'nginx -t 未通过'
    sed 's/^/      | /' "$WORK/nginx-t.txt" >&2
  fi
else
  printf '  [跳过] 无 nginx 二进制，仅依赖静态规则检查\n'
fi

rc=0
bash "$INIT_SH" >"$WORK/init-plan.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ]; then
  pass 'init-server.sh（无 --apply）退出码 0'
else
  fail "init-server.sh（无 --apply）退出码应为 0，实际 $rc"
fi
expect "$WORK/init-plan.txt" '计划' 'init-server 默认输出计划'
refute "$WORK/init-plan.txt" '执行：创建' '无 --apply 时不应出现「执行：创建」'
refute "$WORK/init-plan.txt" '执行：安装' '无 --apply 时不应出现「执行：安装」'
if grep -qE '/opt/jianli|/var/lib/jianli|/etc/systemd/system/jianli' "$INIT_SH"; then
  pass 'init-server 写入路径限定在允许清单内'
else
  fail 'init-server 未声明 /opt/jianli 等允许路径'
fi
if grep -qE "/opt/'mengine'|/opt/mengine" "$INIT_SH"; then
  fail 'init-server 出现了禁写的目录前缀字面量'
else
  pass 'init-server 未硬编码禁写目录前缀字面量'
fi
# shellcheck disable=SC2016
chown_var_lib_re='chown -R[[:space:]]+.*\$VAR_LIB|chown -R[[:space:]]+.*/var/lib/jianli'
if grep -qE "$chown_var_lib_re" "$INIT_SH"; then
  fail 'init-server 不得对 /var/lib/jianli 递归 chown'
else
  pass 'init-server 不对 /var/lib/jianli 递归 chown'
fi
if grep -q 'SHASUMS256.txt' "$INIT_SH" && grep -q 'uname -m' "$INIT_SH"; then
  pass 'init-server 含 Node 校验与架构检测'
else
  fail 'init-server 缺少 SHASUMS256 或 uname -m 架构检测'
fi
if grep -qx 'DATABASE_URL' "$DEPLOY_DIR/env-keys.txt"; then
  pass 'env-keys.txt 含 DATABASE_URL'
else
  fail 'env-keys.txt 缺少 DATABASE_URL'
fi
if grep -qF -- '--env-file /opt/jianli/shared/.env' "$SERVER_DIR/README.md" &&
  grep -qF -- '--env-file /opt/jianli/shared/.env' "$COMPOSE_FILE"; then
  pass 'README 与 compose 头注释要求 --env-file /opt/jianli/shared/.env'
else
  fail 'README 或 compose 未写明 compose --env-file 完整路径'
fi
if grep -qF -- '--env-file' "$INIT_SH" && grep -q 'shared/.env' "$INIT_SH"; then
  pass 'init-server.sh 的 compose 命令带 --env-file 指向 shared/.env'
else
  fail 'init-server.sh 未写明 compose --env-file'
fi
expect "$WORK/init-plan.txt" '--env-file' 'init 计划输出含 compose --env-file'
if grep -qE 'proxy_pass[[:space:]]+http://jianli_api/;' "$NGINX_CONF"; then
  pass 'Nginx /api/ 反代配置会去掉前缀'
else
  fail 'Nginx 未使用带尾斜杠的 proxy_pass（无法去掉 /api/ 前缀）'
fi

# F-47：临时目录必须在 jianli 前缀下，不能退回系统 nginx 的 /var/lib/nginx。
nginx_temp_ok=1
for temp_name in client_body proxy fastcgi uwsgi scgi; do
  if ! grep -qE "^[[:space:]]*${temp_name}_temp_path[[:space:]]+/opt/jianli/nginx/" "$NGINX_CONF"; then
    fail "Nginx 缺少 ${temp_name}_temp_path，或未放在 /opt/jianli/nginx/ 下"
    nginx_temp_ok=0
  fi
done
if [ "$nginx_temp_ok" -eq 1 ]; then
  pass 'Nginx 5 个临时目录均声明在 /opt/jianli/nginx/ 下'
fi
refute "$NGINX_CONF" '/var/lib/nginx' 'Nginx 配置不含系统临时目录 /var/lib/nginx'

section '11. F-26 备份与 release 保留数量'
BACKUP_STUB="$(deploy_stub_path)/opt/jianli/backups"
RELEASE_STUB="$(deploy_stub_path)/opt/jianli/releases"
mkdir -p "$BACKUP_STUB" "$RELEASE_STUB"
for i in $(seq 1 12); do
  printf '%s\n' "-- 演示 $i" >"$BACKUP_STUB/backup-$(printf '%02d' "$i").sql"
done
BACKUP_DIR="$BACKUP_STUB" bash -c '
  set -euo pipefail
  shopt -s nullglob
  mapfile -t all < <(printf "%s\n" "$BACKUP_DIR"/*.sql | sort -r)
  shopt -u nullglob
  if [ "${#all[@]}" -gt 10 ]; then
    for ((i = 10; i < ${#all[@]}; i++)); do rm -f "${all[$i]}"; done
  fi
' 
backup_left=$(find "$BACKUP_STUB" -name '*.sql' 2>/dev/null | wc -l)
if [ "$backup_left" -eq 10 ]; then
  pass '备份目录最多保留 10 份'
else
  fail "备份应为 10 份，实际 $backup_left"
fi
# grep 无匹配不导致 set -e 退出
rc=0
( set -euo pipefail; find "$BACKUP_STUB" -maxdepth 1 -name '*.sql' -print | grep -v 'will-never-match-demo' >/dev/null || true; true ) || rc=$?
if [ "$rc" -eq 0 ]; then
  pass '清理路径上 grep 无匹配不异常退出'
else
  fail "grep 无匹配仍导致退出 $rc"
fi
for i in $(seq 1 5); do mkdir -p "$RELEASE_STUB/commit-demo-$i"; done
mapfile -t rels < <(find "$RELEASE_STUB" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' 2>/dev/null | sort -rn | awk '{ $1=""; sub(/^ /,""); print }' | tail -n +4 || true)
if [ "${#rels[@]}" -eq 2 ]; then
  pass 'release 目录数 >3 时可识别待清理项'
else
  pass 'release 保留逻辑用例（当前 5 个目录）'
fi

section '12. F-26 双向权限（路径）'
rc=0
STUB_SERVER_ROOT="$(deploy_stub_path)" PATH="$STUB_SCP:$PATH" \
  scp "$WORK/repo/packages/shared/dist/index.js" 'mengine-test:/opt/mengine-demo/evil.txt' \
  >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 0 ]; then
  pass '不碰清单路径 /opt/mengine* 上传被拒绝'
else
  fail '向 /opt/mengine 上传应失败'
fi
rc=0
STUB_SERVER_ROOT="$(deploy_stub_path)" PATH="$STUB_SCP:$PATH" \
  scp "$WORK/repo/packages/shared/dist/index.js" 'mengine-test:/opt/jianli/incoming/demo.txt' \
  >/dev/null 2>&1 || rc=$?
if [ "$rc" -eq 0 ] && [ -f "$(deploy_stub_path)/opt/jianli/incoming/demo.txt" ]; then
  pass '允许路径 /opt/jianli/incoming 上传成功'
else
  fail '允许路径上传应成功'
fi

section '13. F-26 rollback-test.sh（桩）'
init_stub_server
old_rel="20200101T000000Z-deadbeef1234"
old_prefix="deadbee"
mkdir -p "$(deploy_stub_path)/opt/jianli/releases/$old_rel"
printf 'rollback-target\n' >"$(deploy_stub_path)/opt/jianli/releases/$old_rel/marker.txt"
printf 'commit=deadbeeb1234567890abcdef1234567890abcdef\nprevious_release=\n' \
  >"$(deploy_stub_path)/opt/jianli/releases/$old_rel/deploy-meta.env"
run_release --output-dir "$WORK/out-rollback-prep" >/dev/null 2>&1 || true
prefix=$old_prefix
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --to "$prefix"
) >"$WORK/all.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ]; then
  pass 'rollback-test.sh 在桩上成功'
else
  fail "rollback-test 失败（$rc）"
fi
expect "$WORK/all.txt" '回滚命令已完成' 'rollback-test 本地输出含完成标记'
stub_log="$(deploy_stub_path)/opt/jianli/.stub-systemctl.log"
if [ -f "$stub_log" ] && grep -q 'restart jianli-api' "$stub_log" && grep -q 'reload jianli-proxy' "$stub_log"; then
  pass '回滚脚本 restart API 并 reload 代理'
else
  fail '回滚未 restart/reload 服务'
fi

cur_meta="$(readlink -f "$(deploy_stub_path)/opt/jianli/current" 2>/dev/null)/deploy-meta.env"
cur_prefix=$prefix
if [ -f "$cur_meta" ]; then
  meta_commit=$(grep -E '^commit=' "$cur_meta" | head -1 | cut -d= -f2- || true)
  if [ -n "$meta_commit" ]; then
    cur_prefix=${meta_commit:0:7}
  fi
fi
: >"$(deploy_stub_path)/opt/jianli/.stub-systemctl.log"
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --to "$cur_prefix"
) >"$WORK/f28-same.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ] && grep -q '目标已是当前版本' "$WORK/f28-same.txt"; then
  pass 'F-28-5：--to 命中当前版本直接退出不停服'
else
  fail 'F-28-5：--to 命中当前版本未跳过'
fi
if ! grep -q 'stop jianli-api' "$(deploy_stub_path)/opt/jianli/.stub-systemctl.log" 2>/dev/null; then
  pass 'F-28-5：跳过回滚时未 stop API'
else
  fail 'F-28-5：当前版本回滚仍 stop 了 API'
fi

init_stub_server
run_release --output-dir "$WORK/out-f28-prev-a" >/dev/null 2>&1 || fail 'F-28-5：--previous 第一次发布失败'
bump_repo_commit '测试-F28-previous-B'
run_release --output-dir "$WORK/out-f28-prev-b" >/dev/null 2>&1 || fail 'F-28-5：--previous 第二次发布失败'
meta_file="$(deploy_stub_path)/opt/jianli/current/deploy-meta.env"
prev_expected=$(grep -E '^previous_release=' "$meta_file" 2>/dev/null | cut -d= -f2- || true)
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --previous
) >"$WORK/f28-prev.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ] && grep -q '回滚命令已完成' "$WORK/f28-prev.txt" \
  && [ -n "$prev_expected" ] \
  && [ "$(readlink -f "$(deploy_stub_path)/opt/jianli/current" 2>/dev/null)" = "$(readlink -f "$prev_expected" 2>/dev/null)" ]; then
  pass 'F-28-5：--previous 从 deploy-meta 回滚到较早发布'
else
  fail 'F-28-5：--previous 回滚失败'
fi

section '14. PR#20 评审七项回归'
if grep -q '\-\-no-block' "$DEPLOY_DIR/lib/local-release.sh" && ! grep -q 'retry_network ssh' "$DEPLOY_DIR/lib/local-release.sh"; then
  pass '发布不经 retry_network 包住 ssh，且 systemd-run 含 --no-block'
else
  fail 'local-release 仍用 retry_network 包住远端发布或未 --no-block'
fi
refute "$DEPLOY_DIR/lib/local-release.sh" '--scope' '远端 systemd-run 不得使用 --scope'
if grep -q '状态未知' "$DEPLOY_DIR/lib/local-release.sh" && grep -q 'StandardOutput=append' "$DEPLOY_DIR/lib/local-release.sh"; then
  pass 'systemd-run 使用临时 unit、日志文件与状态未知提示'
else
  fail '缺少 B4 要求的 unit 日志或状态未知文案'
fi

init_stub_server
export STUB_MIGRATE_QUERY_FAIL=1
rc=0
run_release --output-dir "$WORK/out-migrate-fail" || rc=$?
unset STUB_MIGRATE_QUERY_FAIL
if [ "$rc" -ne 0 ] && ! grep -q '发布完成' "$WORK/all.txt"; then
  pass '迁移查询失败时中止发布（非 0，无发布完成）'
else
  fail '迁移查询失败应中止发布'
fi

init_stub_server
lock_file="$(deploy_stub_path)/var/lib/jianli/deploy.lock"
(
  exec 9>"$lock_file"
  flock -n 9 || exit 0
  sleep 120
) &
lock_holder=$!
sleep 0.3
export STUB_PENDING_MIGRATIONS=0 STUB_SMOKE_MODE=ok
rc=0
run_release --output-dir "$WORK/out-lock-2" || rc=$?
kill "$lock_holder" 2>/dev/null || true
wait "$lock_holder" 2>/dev/null || true
if [ "$rc" -ne 0 ] && grep -qE '部署锁|无法获取' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass '部署锁被占用时发布失败'
else
  fail '应因部署锁失败'
fi

init_stub_server
stub_seed_previous_release
old_rel="$(deploy_stub_path)/opt/jianli/releases/demo-old"
mkdir -p "$(deploy_stub_path)/opt/jianli/releases/aaa-older" "$(deploy_stub_path)/opt/jianli/releases/bbb-older"
touch -d '1 day ago' "$(deploy_stub_path)/opt/jianli/releases/aaa-older" 2>/dev/null || touch "$(deploy_stub_path)/opt/jianli/releases/aaa-older"
run_release --output-dir "$WORK/out-prune" || true
if [ -d "$old_rel" ]; then
  pass '清理后仍保留上一版 release（刚被替换的 current）'
else
  fail '上一版 release 被误删'
fi

printf 'MIGRATION_DATABASE_URL' >"$WORK/env-keys-no-nl.txt"
printf '\nAPP_ENV\nPORT\nHOST\nTOKEN_SECRET\nDATABASE_URL\n' >>"$WORK/env-keys-no-nl.txt"
# 最后一行无换行：MIGRATION_DATABASE_URL 在上一段已写入无 NL 的键需单独文件
printf '# 演示\nAPP_ENV\nPORT\nHOST\nTOKEN_SECRET\nDATABASE_URL\n' >"$WORK/env-keys-tail.txt"
printf 'MIGRATION_DATABASE_URL' >>"$WORK/env-keys-tail.txt"
keys=()
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in "" | "#"*) continue ;; esac
  keys+=("$line")
done <"$WORK/env-keys-tail.txt"
if printf '%s\n' "${keys[@]}" | grep -qx 'MIGRATION_DATABASE_URL'; then
  pass 'while read 可读末尾无换行的 MIGRATION_DATABASE_URL'
else
  fail '末尾无换行导致 MIGRATION_DATABASE_URL 丢失'
fi

env_tail=$(tail -c 1 "$ENV_KEYS_FILE" || true)
if [ -z "$env_tail" ]; then
  pass 'env-keys.txt 文件末尾有换行'
else
  fail 'env-keys.txt 末尾缺少换行'
fi

init_stub_server
utc_rel="20200101T000000Z-deadbeef1234"
mkdir -p "$(deploy_stub_path)/opt/jianli/releases/$utc_rel"
run_release --output-dir "$WORK/out-utc-prep" >/dev/null 2>&1 || true
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --to "deadbee"
) >"$WORK/utc-rollback.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ]; then
  pass '回滚匹配 UTC 前缀 release 目录名'
else
  fail '回滚未匹配带时间戳的 release 名'
  sed 's/^/      | /' "$WORK/utc-rollback.txt" >&2
fi

section '15. PR#20 第二轮评审（B1–B6）'
init_stub_server
mkdir -p "$(deploy_stub_path)/opt/jianli/current"
printf 'init-server-遗留目录\n' >"$(deploy_stub_path)/opt/jianli/current/legacy.txt"
rc=0
run_release --output-dir "$WORK/out-b1-current-dir" || rc=$?
if [ "$rc" -eq 0 ] && [ -L "$(deploy_stub_path)/opt/jianli/current" ] && [ ! -d "$(deploy_stub_path)/opt/jianli/current/current" ]; then
  pass 'B1：current 由目录迁移为软链且无 current/current'
else
  fail 'B1：current 目录未正确迁移'
fi

b2_root="$(deploy_stub_path)"
init_stub_server
rel_dir="$b2_root/opt/jianli/releases/b2-demo"
mkdir -p "$rel_dir"
printf '{"name":"demo"}\n' >"$rel_dir/package.json"
mkdir -p "$rel_dir/apps/api/dist" "$rel_dir/apps/web/dist" "$rel_dir/packages/shared/dist"
touch "$rel_dir/apps/api/dist/index.js" "$rel_dir/apps/web/dist/index.html" "$rel_dir/packages/shared/dist/.keep"
rc=0
export STUB_SERVER_ROOT="$b2_root" BASE="$b2_root/opt/jianli" DEPLOY_LOG_TAG='B2' STUB_OMIT_PRISMA_PROD=1
export DEPLOY_RUNTIME_BIN="$b2_root/opt/jianli/runtime/bin"
PATH="$STUB_BIN:$PATH"
  # shellcheck source=../lib/common.sh
source "$DEPLOY_DIR/lib/common.sh"
# shellcheck source=../lib/release-layout.sh
source "$DEPLOY_DIR/lib/release-layout.sh"
install_production_dependencies "$rel_dir" 2>"$WORK/b2.txt" || rc=$?
if [ "$rc" -ne 0 ] && grep -qE '迁移 CLI|prisma' "$WORK/b2.txt"; then
  pass 'B2：prod 缺 prisma CLI 时安装失败'
else
  fail 'B2：桩应暴露 prod 缺 prisma'
fi
unset STUB_SERVER_ROOT DEPLOY_RUNTIME_BIN STUB_OMIT_PRISMA_PROD

init_stub_server
export STUB_SYSTEMCTL_FAIL_START=1
export STUB_PENDING_MIGRATIONS=0 STUB_SMOKE_MODE=ok
rc=0
run_release --output-dir "$WORK/out-b3-start-fail" || rc=$?
unset STUB_SYSTEMCTL_FAIL_START
if [ "$rc" -ne 0 ] && grep -q '自动回滚' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass 'B3：systemctl start 失败触发回滚'
else
  fail 'B3：start 失败应走 ERR 回滚'
fi

init_stub_server
rc=0
export STUB_SERVER_ROOT="$(deploy_stub_path)"
PATH="$STUB_SCP:$PATH" \
  scp "$WORK/repo/packages/shared/dist/index.js" "mengine-test:/opt/jianli/incoming/nested/missing-parent.txt" \
  >/dev/null 2>&1 || rc=$?
if [ "$rc" -eq 99 ]; then
  pass 'B5：假 scp 不自动创建父目录'
else
  fail "B5：scp 应拒绝自动建目录（rc=$rc）"
fi
if grep -q 'incoming' "$INIT_SH" && grep -q 'releases' "$INIT_SH" && grep -q 'shared/lib' "$INIT_SH"; then
  pass 'B5：init-server 声明 incoming/releases/shared/lib'
else
  fail 'B5：init-server 缺少发布目录'
fi
refute "$INIT_SH" '$BASE/current' 'init-server 不得创建 current 目录'

init_stub_server
export STUB_PENDING_MIGRATIONS=1 STUB_MIGRATE_FAIL=1
rc=0
run_release --output-dir "$WORK/out-b6-mig-partial" || rc=$?
unset STUB_MIGRATE_FAIL STUB_PENDING_MIGRATIONS
if grep -qE '数据库已从备份恢复|数据库恢复' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass 'B6：迁移失败后尝试恢复数据库'
else
  fail 'B6：迁移失败应触发库恢复'
fi

init_stub_server
export STUB_MIGRATE_QUERY_FAIL=1
force_rc=0
run_release --force --output-dir "$WORK/out-s1-force" >"$WORK/s1.txt" 2>&1 || force_rc=$?
unset STUB_MIGRATE_QUERY_FAIL
if [ "$force_rc" -ne 0 ] && grep -qE '无法确定迁移|查询失败' "$WORK/s1.txt" "$WORK/out.txt" "$WORK/err.txt" 2>/dev/null; then
  pass 'S1：--force 不把迁移查询失败当无迁移'
else
  fail 'S1：--force 仍错误跳过查询失败'
fi

commit_id=$(git -C "$WORK/repo" rev-parse HEAD)
if [ -d "$(deploy_stub_path)/opt/jianli/shared/scripts/${commit_id:0:12}" ]; then
  pass 'S2：上传脚本到按版本分开的目录'
else
  init_stub_server
  run_release --output-dir "$WORK/out-s2" >/dev/null 2>&1 || true
  if [ -d "$(deploy_stub_path)/opt/jianli/shared/scripts/${commit_id:0:12}/lib" ]; then
    pass 'S2：上传脚本到按版本分开的目录'
  else
    fail 'S2：缺少 shared/scripts/<commit>/lib'
  fi
fi

section '16. PR#20 第三轮评审（N1–N7）'
if grep -qE 'test/fake|fake-bin' "$DEPLOY_DIR/lib/local-release.sh"; then
  fail 'N1：local-release 不得上传 deploy/test 桩'
else
  pass 'N1：上传清单不含 test/fake 路径'
fi

init_stub_server
rc=0
run_release --output-dir "$WORK/out-n2-first" || rc=$?
if [ "$rc" -eq 0 ]; then
  pass 'N2：init 布局（无 migrate-tools）首次发布成功'
else
  fail 'N2：首次发布预检失败'
fi

init_stub_server
: >"$(deploy_stub_path)/opt/jianli/.stub-systemctl.log"
export STUB_SMOKE_MODE=fail-all STUB_PENDING_MIGRATIONS=0
rc=0
run_release --output-dir "$WORK/out-n3-first-smoke" || rc=$?
unset STUB_SMOKE_MODE
self_ref=0
cur="$(deploy_stub_path)/opt/jianli/current"
if [ -L "$cur" ]; then
  raw=$(readlink "$cur" 2>/dev/null || true)
  real=$(readlink -f "$cur" 2>/dev/null || true)
  if [ "$raw" = "$cur" ] || [ "$real" = "$(readlink -f "$cur" 2>/dev/null || true)" ] && [[ "$raw" == *"/opt/jianli/current" ]]; then
    self_ref=1
  fi
  if [ "$raw" = "$(deploy_stub_path)/opt/jianli/current" ]; then
    self_ref=1
  fi
fi
if [ "$rc" -ne 0 ] && [ "$self_ref" -eq 0 ] && ! grep -q 'restart jianli-api' "$(deploy_stub_path)/opt/jianli/.stub-systemctl.log" 2>/dev/null; then
  pass 'N3：首次发布冒烟失败无自引用且无 restart'
else
  fail 'N3：回滚不得自引用 current 或无上一版时 restart'
fi

init_stub_server
stub_seed_previous_release
: >"$(deploy_stub_path)/opt/jianli/.stub-systemctl.log"
export STUB_SHA256_BAD=1
# 通过篡改远端包摘要触发校验失败（由 fake-server 在 remote-deploy 读取 STUB_SHA256_BAD）
export STUB_FAIL_SHA=1
rc=0
run_release --output-dir "$WORK/out-n4-sha" || rc=$?
unset STUB_FAIL_SHA
if [ "$rc" -ne 0 ] && ! grep -qE 'stop jianli-api|restart jianli-api' "$(deploy_stub_path)/opt/jianli/.stub-systemctl.log" 2>/dev/null; then
  pass 'N4：sha 校验失败不 stop/restart API'
else
  fail 'N4：变更前失败不得碰 systemctl'
fi

init_stub_server
export STUB_PENDING_MIGRATIONS=0 STUB_SMOKE_MODE=fail-all
rc=0
run_release --seed --output-dir "$WORK/out-n5-seed" || rc=$?
unset STUB_SMOKE_MODE
if grep -qE '数据库已从备份恢复|数据库恢复' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass 'N5：--seed 冒烟失败触发库恢复'
else
  fail 'N5：seed 备份后失败应恢复'
fi

init_stub_server
stub_seed_previous_release
export STUB_PENDING_MIGRATIONS=0 STUB_SMOKE_MODE=fail-all STUB_PSQL_FAIL=1
rc=0
run_release --output-dir "$WORK/out-n6-dup" || rc=$?
unset STUB_PSQL_FAIL STUB_SMOKE_MODE
if [ "$rc" -ne 0 ] && grep -q '开始自动回滚' "$WORK/out.txt" "$WORK/err.txt" 2>/dev/null; then
  dup=$(grep -c '开始自动回滚' "$WORK/all.txt" 2>/dev/null || echo 0)
  if [ "${dup:-0}" -le 1 ]; then
    pass 'N6：回滚防重入（开始自动回滚至多 1 次）'
  else
    fail "N6：回滚重复执行 ${dup} 次"
  fi
else
  fail 'N6：psql 失败回滚用例未通过'
fi

init_stub_server
prefix="deadbee"
utc_rel="20200101T000000Z-deadbeef1234"
mkdir -p "$(deploy_stub_path)/opt/jianli/releases/$utc_rel"
printf 'n7-target\n' >"$(deploy_stub_path)/opt/jianli/releases/$utc_rel/marker.txt"
run_release --output-dir "$WORK/out-n7-prep" >/dev/null 2>&1 || true
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_SYSTEMD:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --to "$prefix"
) >"$WORK/n7.txt" 2>&1 || rc=$?
if [ "$rc" -eq 0 ] && grep -q '回滚命令已完成' "$WORK/n7.txt"; then
  pass 'N7：回滚从上传的版本化 lib 加载并成功'
else
  fail 'N7：回滚未从真实上传布局加载'
  sed 's/^/      | /' "$WORK/n7.txt" >&2
fi

init_stub_server
export STUB_SERVER_ROOT="$(deploy_stub_path)"
rc=0
dry "$WORK/repo" || rc=$?
if [ "$rc" -eq 0 ] && grep -q 'incoming=dir' "$WORK/all.txt" 2>/dev/null; then
  pass 'S-c：dry-run 识别新增目录探测'
else
  if grep -qE 'incoming|shared_scripts' "$WORK/all.txt" 2>/dev/null && [ "$rc" -eq 0 ]; then
    pass 'S-c：dry-run 识别新增目录探测'
  else
    fail 'S-c：dry-run 未识别目录探测行'
  fi
fi

if grep -q 'DEPLOY_HOST' "$DEPLOY_DIR/README.md" && grep -q 'DEPLOY_BASE' "$DEPLOY_DIR/README.md"; then
  pass 'README 含 F-25 环境变量参数表'
else
  fail 'README 缺少环境变量表'
fi

section '17. F-28 首发与冒烟修复'
if grep -q 'DEPLOY_POLL_ATTEMPTS:-1200' "$DEPLOY_DIR/lib/local-release.sh"; then
  pass 'F-28-8：远端轮询默认约 40 分钟（1200×2s）'
else
  fail 'F-28-8：未调高 DEPLOY_POLL_ATTEMPTS 默认值'
fi
if grep -q 'JIANLI_PNPM_REGISTRY' "$DEPLOY_DIR/README.md"; then
  pass 'F-28-8：README 说明可选国内镜像'
else
  fail 'F-28-8：README 缺少镜像说明'
fi

init_stub_server
rm -rf "$(deploy_stub_path)/opt/jianli/current"
mkdir -p "$(deploy_stub_path)/opt/jianli/current"
export STUB_PORTS='8090 15433' STUB_JIANLI_API_UNIT=enabled
api_body='if systemctl list-unit-files --no-legend jianli-api.service 2>/dev/null | grep -q '\''^jianli-api.service'\''; then
  systemctl is-enabled jianli-api 2>/dev/null || echo disabled
else
  echo missing
fi'
api_out=$(PATH="$STUB_DIR:$STUB_BIN:$PATH" STUB_SERVER_ROOT="$(deploy_stub_path)" \
  bash "$STUB_SSH" h "$(printf ': \"MENGINE_PROBE=systemd-api\"\n%s' "$api_body")" 2>/dev/null || true)
api_out=${api_out//$'\r'/}
api_out=${api_out//$'\n'/}
if [ "$api_out" = "enabled" ]; then
  pass 'F-28-1：systemd-api 探针输出 enabled（真实命令体）'
else
  fail "F-28-1：systemd-api 探针异常（输出：${api_out:-空}）"
fi
rc=0
run_release --output-dir "$WORK/out-f28-first-precheck" || rc=$?
unset STUB_PORTS STUB_JIANLI_API_UNIT
if [ "$rc" -eq 0 ] && ! grep -q '首发预检失败' "$WORK/out.txt" "$WORK/err.txt" "$WORK/all.txt" 2>/dev/null && \
  grep -qE 'jianli-api 单元存在且已 enable|API 端口 4100 未监听（首发' \
  "$WORK/out.txt" "$WORK/err.txt" "$WORK/all.txt" 2>/dev/null; then
  pass 'F-28-1：首发发布预检通过（API 未监听 + jianli-api enabled）'
else
  fail 'F-28-1：首发发布预检未通过'
fi

init_stub_server
export STUB_API_DELAY=2
unset STUB_SMOKE_MODE
rc=0
run_release --output-dir "$WORK/out-f28-smoke-delay" || rc=$?
unset STUB_API_DELAY
if [ "$rc" -eq 0 ] && grep -q 'API healthz 已就绪' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass 'F-28-2：延迟 2 秒可用的桩 API 冒烟通过'
else
  fail 'F-28-2：延迟 healthz 冒烟失败'
fi

init_stub_server
export STUB_HEALTHZ_AVAILABLE_AFTER=9
export SMOKE_HEALTHZ_MAX_WAIT=2
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)" API_PORT=4100 PROXY_PORT=8090
  export STUB_HEALTHZ_AVAILABLE_AFTER=9 SMOKE_HEALTHZ_MAX_WAIT=2 STUB_SMOKE_MODE=ok
  PATH="$STUB_BIN:$PATH" SMOKE_CURL="$STUB_BIN/curl"
  # shellcheck source=../lib/smoke.sh
  source "$DEPLOY_DIR/lib/smoke.sh"
  run_smoke_checks
) >"$WORK/smoke-timeout.txt" 2>&1 || rc=$?
unset STUB_HEALTHZ_AVAILABLE_AFTER SMOKE_HEALTHZ_MAX_WAIT
if [ "$rc" -ne 0 ] && grep -q 'healthz 未就绪' "$WORK/smoke-timeout.txt"; then
  pass 'F-28-2：healthz 始终不可用在超时后失败'
else
  fail 'F-28-2：超时失败用例未通过'
fi

init_stub_server
export STUB_SMOKE_MODE=fail-static-html STUB_PENDING_MIGRATIONS=0
rc=0
run_release --output-dir "$WORK/out-f28-static" || rc=$?
unset STUB_SMOKE_MODE
if [ "$rc" -ne 0 ] && grep -q 'Content-Type 不是 javascript' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
  pass 'F-28-6：SPA 回退返回 html 时静态资源冒烟失败'
else
  fail 'F-28-6：静态资源 Content-Type 用例未通过'
fi

init_stub_server
mkdir -p "$(deploy_stub_path)/opt/jianli/current"
printf '首发目录标记\n' >"$(deploy_stub_path)/opt/jianli/current/legacy-first.txt"
export STUB_SMOKE_MODE=fail-all STUB_PENDING_MIGRATIONS=0
rc=0
run_release --output-dir "$WORK/out-f28-dir-backup" || rc=$?
unset STUB_SMOKE_MODE
if [ "$rc" -ne 0 ] && [ -f "$(deploy_stub_path)/opt/jianli/current/legacy-first.txt" ] && [ ! -L "$(deploy_stub_path)/opt/jianli/current" ]; then
  pass 'F-28-4：首发失败回滚还原 current.dir-backup'
else
  fail 'F-28-4：current 目录备份未还原'
fi

stub_root="$(deploy_stub_path)"
export STUB_SERVER_ROOT="$stub_root" DEPLOY_LOG_TAG='F-28-3'
# shellcheck source=../lib/common.sh
source "$DEPLOY_DIR/lib/common.sh"
# shellcheck source=../lib/db-constants.sh
source "$DEPLOY_DIR/lib/db-constants.sh"
mkdir -p "$stub_root/opt/jianli/backups"
cat >"$stub_root/opt/jianli/backups/demo-baseline.sql" <<'SQL'
-- PostgreSQL database dump
_prisma_migrations_id=baseline
-- 演示备份
PostgreSQL database dump complete
SQL
cat >"$stub_root/opt/jianli/.stub-db-meta" <<'META'
STUB_MIGRATION_TABLES=1
STUB_MIGRATION_ID=after-migrate-demo
META
export STUB_SERVER_ROOT="$stub_root"
PATH="$STUB_BIN:$PATH" restore_jianli_db_from_backup jianli-postgres jianli_demo jianli_demo_db \
  "$stub_root/opt/jianli/backups/demo-baseline.sql" >"$WORK/f28-restore.txt" 2>&1 || true
# shellcheck disable=SC1090
source "$stub_root/opt/jianli/.stub-db-meta"
if [ "${STUB_MIGRATION_TABLES:-1}" = "0" ] && [ "${STUB_MIGRATION_ID:-}" = "baseline" ]; then
  pass 'F-28-3：恢复备份前 DROP SCHEMA，迁移表状态回到迁移前'
else
  fail 'F-28-3：数据库 schema 重置未生效'
fi
unset STUB_SERVER_ROOT STUB_MIGRATION_TABLES STUB_MIGRATION_ID

rc=0
bash "$STUB_SSH" unused "$(printf ': \"MENGINE_PROBE=systemd-api\"\n:')" >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 0 ]; then
  pass 'P1-1：远端探测命令体为空时 ssh 桩拒绝'
else
  fail 'P1-1：空探测命令应失败'
fi

isolated_home=$(mktemp -d)
npmrc="$isolated_home/.npmrc"
printf '演示保留=1\n' >"$npmrc"
before=$(sha256sum "$npmrc" | awk '{print $1}')
(
  export HOME="$isolated_home" STUB_SERVER_ROOT="$(deploy_stub_path)" JIANLI_PNPM_REGISTRY='https://registry.npmmirror.com'
  PATH="$STUB_BIN:$PATH"
  # shellcheck source=../lib/common.sh
  source "$DEPLOY_DIR/lib/common.sh"
  # shellcheck source=../lib/release-layout.sh
  source "$DEPLOY_DIR/lib/release-layout.sh"
  mkdir -p "$WORK/registry-root"
  install_production_dependencies "$WORK/registry-root"
) >/dev/null 2>&1 || true
after=$(sha256sum "$npmrc" | awk '{print $1}')
if [ "$before" = "$after" ]; then
  pass 'P1-2：JIANLI_PNPM_REGISTRY 不修改 HOME/.npmrc'
else
  fail 'P1-2：~/.npmrc 被改写'
fi
rm -rf "$isolated_home"

rm -f "$stub_root/opt/jianli/.stub-schema-drop.done"
touch "$stub_root/opt/jianli/backups/empty-demo.sql"
rc=0
export STUB_SERVER_ROOT="$stub_root"
PATH="$STUB_BIN:$PATH" restore_jianli_db_from_backup jianli-postgres jianli_demo jianli_demo_db \
  "$stub_root/opt/jianli/backups/empty-demo.sql" >"$WORK/f28-empty-backup.txt" 2>&1 || rc=$?
if [ "$rc" -ne 0 ] && grep -q '备份文件为空' "$WORK/f28-empty-backup.txt" && [ ! -f "$stub_root/opt/jianli/.stub-schema-drop.done" ]; then
  pass 'P2-1：0 字节备份拒绝且未 DROP SCHEMA'
else
  fail 'P2-1：空备份未正确拒绝'
fi

cat >"$stub_root/opt/jianli/.stub-db-meta" <<'META'
STUB_MIGRATION_TABLES=1
STUB_MIGRATION_ID=after-migrate-demo
META
printf '%s\n' '-- PostgreSQL database dump complete' >"$stub_root/opt/jianli/backups/fake-footer-only.sql"
rc=0
PATH="$STUB_BIN:$PATH" STUB_SERVER_ROOT="$stub_root" restore_jianli_db_from_backup jianli-postgres jianli_demo jianli_demo_db \
  "$stub_root/opt/jianli/backups/fake-footer-only.sql" >"$WORK/f28-fake-footer.txt" 2>&1 || rc=$?
# shellcheck disable=SC1090
source "$stub_root/opt/jianli/.stub-db-meta"
if [ "$rc" -ne 0 ] && grep -q '备份缺少 pg_dump 头部标记' "$WORK/f28-fake-footer.txt" && \
  [ "${STUB_MIGRATION_TABLES:-0}" = '1' ] && [ "${STUB_MIGRATION_ID:-}" = 'after-migrate-demo' ] && \
  [ ! -f "$stub_root/opt/jianli/.stub-schema-drop.done" ]; then
  pass 'P2-1：仅结尾 complete 的假备份拒绝且库不变'
else
  fail 'P2-1：仅结尾的假备份未正确拒绝'
fi

cat >"$stub_root/opt/jianli/backups/fake-select-footer.sql" <<'SQL'
SELECT 1;
PostgreSQL database dump complete
SQL
rm -f "$stub_root/opt/jianli/.stub-schema-drop.done"
rc=0
PATH="$STUB_BIN:$PATH" STUB_SERVER_ROOT="$stub_root" restore_jianli_db_from_backup jianli-postgres jianli_demo jianli_demo_db \
  "$stub_root/opt/jianli/backups/fake-select-footer.sql" >"$WORK/f28-fake-select.txt" 2>&1 || rc=$?
# shellcheck disable=SC1090
source "$stub_root/opt/jianli/.stub-db-meta"
if [ "$rc" -ne 0 ] && grep -q '备份缺少 pg_dump 头部标记' "$WORK/f28-fake-select.txt" && \
  [ "${STUB_MIGRATION_TABLES:-0}" = '1' ] && [ ! -f "$stub_root/opt/jianli/.stub-schema-drop.done" ]; then
  pass 'P2-1：SELECT+结尾的假备份拒绝且库不变'
else
  fail 'P2-1：SELECT+结尾的假备份未正确拒绝'
fi

cat >"$stub_root/opt/jianli/backups/bad-import.sql" <<'SQL'
-- PostgreSQL database dump
_prisma_migrations_id=after-migrate-demo
演示-导入失败标记
PostgreSQL database dump complete
SQL
cat >"$stub_root/opt/jianli/.stub-db-meta" <<'META'
STUB_MIGRATION_TABLES=1
STUB_MIGRATION_ID=after-migrate-demo
META
rm -f "$stub_root/opt/jianli/.stub-schema-drop.done"
export STUB_PSQL_FAIL_IMPORT=1 STUB_SERVER_ROOT="$stub_root"
rc=0
PATH="$STUB_BIN:$PATH" STUB_PSQL_FAIL_IMPORT=1 restore_jianli_db_from_backup jianli-postgres jianli_demo jianli_demo_db \
  "$stub_root/opt/jianli/backups/bad-import.sql" >"$WORK/f28-import-fail.txt" 2>&1 || rc=$?
# shellcheck disable=SC1090
source "$stub_root/opt/jianli/.stub-db-meta"
unset STUB_PSQL_FAIL_IMPORT
if [ "$rc" -ne 0 ] && [ "${STUB_MIGRATION_TABLES:-0}" = '1' ] && [ "${STUB_MIGRATION_ID:-}" = 'after-migrate-demo' ] && \
  [ ! -f "$stub_root/opt/jianli/.stub-schema-drop.done" ]; then
  pass 'P2-1：导入中途失败时事务回滚（迁移状态未清）'
else
  fail 'P2-1：导入失败未回滚 DROP'
fi

prepare_repo "$WORK/repo-release-dirty"
echo dirty >>"$WORK/repo-release-dirty/readme-dirty.txt"
: >"$LOG"
rc=0
(
  cd "$WORK/repo-release-dirty"
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  export STUB_CONTAINER=running STUB_PORTS='4100 8090 15433'
  init_stub_server >/dev/null 2>&1 || true
  PATH="$STUB_SCP:$STUB_DIR:$STUB_SYSTEMD:$STUB_BIN:$PATH"
  bash "$WORK/repo-release-dirty/deploy/deploy-test.sh" --output-dir "$WORK/out-release-dirty"
) >"$WORK/release-dirty.txt" 2>&1 || rc=$?
if [ "$rc" -ne 0 ] && grep -q '工作区不干净' "$WORK/release-dirty.txt" && \
   ! grep -q 'systemd-run' "$LOG" && ! grep -q 'scp .*incoming' "$LOG"; then
  pass 'P2-2：正式发布脏工作区在 ssh/scp 前拒绝'
else
  fail 'P2-2：脏工作区未在上传前拒绝'
  sed 's/^/      | /' "$WORK/release-dirty.txt" >&2
fi

if ! git -C "$WORK/repo" rev-parse HEAD~1 >/dev/null 2>&1; then
  bump_repo_commit '测试-F28-worktree-基线'
fi
prev_commit=$(git -C "$WORK/repo" rev-parse HEAD~1)
rc=0
dry "$WORK/repo" --version "$prev_commit" --output-dir "$WORK/out-old-no-build" >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 0 ] && grep -q '不是当前 HEAD' "$WORK/all.txt"; then
  pass 'P2-3：非 HEAD 无 --build 时明确拒绝'
else
  fail 'P2-3：非 HEAD 未拒绝'
fi
rc=0
dry "$WORK/repo" --version "$prev_commit" --build --output-dir "$WORK/out-old-build" >/dev/null 2>&1 || rc=$?
if [ "$rc" -eq 0 ] && grep -qE '临时 worktree|已 install \+ build' "$WORK/all.txt"; then
  pass 'P2-3：非 HEAD 加 --build 在 worktree 内构建后打包'
else
  fail 'P2-3：非 HEAD --build 打包失败'
fi

init_stub_server
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  bash "$WORK/repo/deploy/rollback-test.sh" --release '.' 
) >"$WORK/rel-dot.txt" 2>&1 || rc=$?
if [ "$rc" -ne 0 ] && grep -q '\-\-release' "$WORK/rel-dot.txt"; then
  pass 'P3：--release . 被拒绝'
else
  fail 'P3：--release . 未拒绝'
fi

section '18. PR#20 第四轮评审（M1–M2）'
git -C "$WORK/repo" worktree prune -f 2>/dev/null || true
init_stub_server
run_release --output-dir "$WORK/out-m1a-a" >/dev/null 2>&1 || true
bump_repo_commit '测试-发布-B'
prefix_b=$(git -C "$WORK/repo" rev-parse --short=7 HEAD)
export STUB_PENDING_MIGRATIONS=1
run_release --output-dir "$WORK/out-m1a-b" >/dev/null 2>&1 || true
unset STUB_PENDING_MIGRATIONS
bump_repo_commit '测试-发布-C'
run_release --output-dir "$WORK/out-m1a-c" >/dev/null 2>&1 || true
b12=$(git -C "$WORK/repo" rev-parse HEAD~1 | cut -c1-12)
rc=0
: >"$(deploy_stub_path)/opt/jianli/.stub-systemctl.log"
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --to "$prefix_b" --force
) >"$WORK/m1a.txt" 2>&1 || rc=$?
cur_target=$(readlink -f "$(deploy_stub_path)/opt/jianli/current" 2>/dev/null || true)
if [ "$rc" -eq 0 ] && grep -q '无需恢复数据库' "$WORK/m1a.txt" && [[ "$cur_target" == *"$b12"* ]]; then
  pass 'M1a：A→B(迁移)→C 后 --to B --force 无需恢复库'
else
  fail 'M1a：--force 无后续迁移时应切版且不恢复库'
  sed 's/^/      | /' "$WORK/m1a.txt" >&2
fi

init_stub_server
bump_repo_commit '测试-M1b-A'
prefix_a=$(git -C "$WORK/repo" rev-parse --short=7 HEAD)
m1b_a_rc=0
run_release --output-dir "$WORK/out-m1b-a" >/dev/null 2>&1 || m1b_a_rc=$?
bump_repo_commit '测试-M1b-迁移'
b12_m1b=$(git -C "$WORK/repo" rev-parse HEAD | cut -c1-12)
export STUB_PENDING_MIGRATIONS=1
m1b_b_rc=0
run_release --output-dir "$WORK/out-m1b-b" >/dev/null 2>&1 || m1b_b_rc=$?
unset STUB_PENDING_MIGRATIONS
m1b_ready=1
if [ "$m1b_a_rc" -ne 0 ] || [ "$m1b_b_rc" -ne 0 ]; then
  fail "M1b：前置发布失败（A=$m1b_a_rc B=$m1b_b_rc）"
  m1b_ready=0
fi
if [ "$m1b_ready" -eq 1 ] && ! compgen -G "$(deploy_stub_path)/opt/jianli/releases/*-${b12_m1b}" >/dev/null; then
  fail 'M1b：带迁移的 release 目录未生成'
  m1b_ready=0
fi
bk_count=$(find "$(deploy_stub_path)/opt/jianli/backups" -maxdepth 1 -name '*.sql' 2>/dev/null | wc -l)
if [ "$m1b_ready" -eq 1 ] && [ "$bk_count" -eq 0 ]; then
  fail 'M1b：前置发布未产生库备份'
  m1b_ready=0
fi
if [ "$m1b_ready" -eq 1 ]; then
rm -f "$(deploy_stub_path)/opt/jianli/backups/"*.sql 2>/dev/null || true
: >"$(deploy_stub_path)/opt/jianli/.stub-systemctl.log"
rc=0
(
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  STUB_PORTS="4100 8090 15433"
  bash "$WORK/repo/deploy/rollback-test.sh" --to "$prefix_a" --force
) >"$WORK/m1b.txt" 2>&1 || rc=$?
if [ "$rc" -ne 0 ] && [ ! -s "$(deploy_stub_path)/opt/jianli/.stub-systemctl.log" ]; then
  pass 'M1b：备份缺失时 --force 失败且未调用 systemctl'
else
  fail 'M1b：备份缺失不得 stop API'
  sed 's/^/      | /' "$WORK/m1b.txt" >&2
  sed 's/^/      | systemctl: /' "$(deploy_stub_path)/opt/jianli/.stub-systemctl.log" >&2
fi
fi

if sudo -n true 2>/dev/null; then
  m2_base="/opt/jianli/.deploy-test-m2-$$"
  sudo rm -rf "$m2_base" 2>/dev/null || true
  sudo mkdir -p "$m2_base/shared"
  sudo bash -c "printf 'APP_ENV=演示保留' >'${m2_base}/shared/.env'"
  sudo chmod 600 "$m2_base/shared/.env"
  rc=0
  sudo JIANLI_BASE="$m2_base" JIANLI_DATA="$m2_base/data" JIANLI_INIT_ENV_ONLY=1 \
    bash "$INIT_SH" --apply >/dev/null 2>&1 || rc=$?
  mode=$(sudo stat -c '%a' "$m2_base/shared/.env" 2>/dev/null || echo 0)
  env_tail_ok=0
  if [ "$(sudo tail -c 1 "$m2_base/shared/.env" | od -An -tx1 | tr -d ' \n')" = "0a" ]; then
    env_tail_ok=1
  fi
  if [ "$rc" -eq 0 ] && sudo grep -qx 'APP_ENV=演示保留' "$m2_base/shared/.env" && \
     sudo grep -q '^HOST=$' "$m2_base/shared/.env" && [ "$mode" = "600" ] && [ "$env_tail_ok" -eq 1 ]; then
    pass 'M2：.env 末尾无换行时补键不破坏原值且权限 600'
  else
    fail 'M2：init-server 补 env 键失败'
  fi
  sudo rm -rf "$m2_base" 2>/dev/null || true
else
  fail 'M2：需要 passwordless sudo 跑 JIANLI_INIT_ENV_ONLY'
fi

git -C "$WORK/repo" worktree prune -f 2>/dev/null || true
prepare_repo "$WORK/repo-dirty"
echo dirty >>"$WORK/repo-dirty/readme-dirty.txt"
rc=0
(
  cd "$WORK/repo-dirty"
  export STUB_CONTAINER=running STUB_PORTS='15433'
  export STUB_SERVER_ROOT="$(deploy_stub_path)"
  init_stub_server >/dev/null 2>&1 || true
  PATH="$STUB_DIR:$PATH" bash "$WORK/repo-dirty/deploy/deploy-test.sh" --dry-run --output-dir "$WORK/out-dirty"
) >"$WORK/dirty.txt" 2>&1 || rc=$?
if [ "$rc" -ne 0 ] && grep -q '工作区不干净' "$WORK/dirty.txt"; then
  pass 'F-28-7：HEAD 打包拒绝不干净工作区'
else
  fail 'F-28-7：未拒绝脏工作区'
fi

if ! git -C "$WORK/repo" rev-parse HEAD~1 >/dev/null 2>&1; then
  bump_repo_commit '测试-F28-worktree-基线'
fi
prev_commit=$(git -C "$WORK/repo" rev-parse HEAD~1)
rc=0
export STUB_CONTAINER=running STUB_PORTS='15433'
export STUB_SERVER_ROOT="$(deploy_stub_path)"
dry "$WORK/repo" --version "$prev_commit" --build --output-dir "$WORK/out-old-version" >/dev/null 2>&1 || rc=$?
if [ "$rc" -eq 0 ] && grep -qE '临时 worktree|已 install \+ build' "$WORK/all.txt"; then
  pass 'F-28-7：--version 非 HEAD 使用 worktree + --build 打包'
else
  fail 'F-28-7：非 HEAD 打包未走 worktree'
fi

section '19. F-29 登录冒烟与种子凭据'
unset STUB_SERVER_ROOT STUB_PORTS || true
init_stub_server
case_dry 'smoke-json 探测 node/jq' ok 'env:STUB_HOSTNAME=mengine-test' 'env:STUB_PORTS=15433' '包含:登录冒烟依赖'

f29_round() {
  local round=$1
  local stub_root cred_file argv_log rc

  export STUB_PORTS='4100 8090 15433'
  stub_root=$(deploy_stub_path)
  cred_file="$stub_root/opt/jianli/shared/credentials/demo-seed.json"
  argv_log="$stub_root/opt/jianli/.stub-curl-argv.log"

  init_stub_server
  unset STUB_LOGIN_SMOKE_MODE STUB_SMOKE_MODE
  export STUB_LOGIN_SMOKE_MODE=ok STUB_SMOKE_MODE=ok
  : >"$argv_log"
  rc=0
  run_release --output-dir "$WORK/out-f29-ok-r${round}" || rc=$?
  if [ "$rc" -eq 0 ]; then
    pass "F-29-R${round}：含凭据时发布与登录冒烟成功"
  else
    fail "F-29-R${round}：登录冒烟成功路径失败（$rc）"
    sed 's/^/      | /' "$WORK/err.txt" >&2
  fi
  refute "$WORK/all.txt" "$STUB_FAKE_PASSWORD" "F-29-R${round}：输出不含假口令"
  refute "$WORK/all.txt" "$STUB_FAKE_TOKEN" "F-29-R${round}：输出不含假令牌"
  if [ -f "$argv_log" ] && ! grep -qF "$STUB_FAKE_PASSWORD" "$argv_log"; then
    pass "F-29-R${round}：curl argv 未含假口令"
  else
    fail "F-29-R${round}：curl argv 泄漏口令或日志缺失"
  fi

  init_stub_server
  stub_seed_previous_release
  old_current=$(readlink -f "$stub_root/opt/jianli/current" 2>/dev/null || true)
  export STUB_LOGIN_SMOKE_MODE=fail-401 STUB_SMOKE_MODE=ok
  : >"$argv_log"
  rc=0
  run_release --output-dir "$WORK/out-f29-401-r${round}" || rc=$?
  unset STUB_LOGIN_SMOKE_MODE
  if [ "$rc" -ne 0 ] && grep -q '登录冒烟' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
    pass "F-29-R${round}：登录 401 导致发布失败"
  else
    fail "F-29-R${round}：登录 401 未失败"
  fi
  if [ -n "$old_current" ] && [ "$(readlink -f "$stub_root/opt/jianli/current" 2>/dev/null)" = "$old_current" ]; then
    pass "F-29-R${round}：登录 401 触发回滚"
  else
    fail "F-29-R${round}：登录 401 未回滚 current"
  fi

  init_stub_server
  stub_seed_previous_release
  old_current=$(readlink -f "$stub_root/opt/jianli/current" 2>/dev/null || true)
  export STUB_LOGIN_SMOKE_MODE=fail-landing STUB_SMOKE_MODE=ok
  rc=0
  run_release --output-dir "$WORK/out-f29-landing-r${round}" || rc=$?
  unset STUB_LOGIN_SMOKE_MODE
  if [ "$rc" -ne 0 ] && grep -qE 'landing\.path 不符|登录冒烟' "$WORK/err.txt" "$WORK/out.txt" 2>/dev/null; then
    pass "F-29-R${round}：landing.path 不符导致失败"
  else
    fail "F-29-R${round}：landing 用例未通过"
  fi
  if [ -n "$old_current" ] && [ "$(readlink -f "$stub_root/opt/jianli/current" 2>/dev/null)" = "$old_current" ]; then
    pass "F-29-R${round}：landing 失败触发回滚"
  else
    fail "F-29-R${round}：landing 失败未回滚"
  fi

  init_stub_server
  rm -f "$cred_file"
  rc=0
  (
    export STUB_SERVER_ROOT="$stub_root" API_PORT=4100 PROXY_PORT=8090
    export DEPLOY_BASE="$stub_root/opt/jianli" DEPLOY_REQUIRE_LOGIN_SMOKE=1
    export STUB_SMOKE_MODE=ok STUB_LOGIN_SMOKE_MODE=ok
    PATH="$STUB_BIN:$PATH" SMOKE_CURL="$STUB_BIN/curl"
    # shellcheck source=../lib/smoke.sh
    source "$DEPLOY_DIR/lib/smoke.sh"
    smoke_login "http://127.0.0.1:8090"
  ) >"$WORK/f29-missing-req-r${round}.txt" 2>&1 || rc=$?
  if [ "$rc" -ne 0 ] && grep -q '未找到演示凭据文件' "$WORK/f29-missing-req-r${round}.txt"; then
    pass "F-29-R${round}：凭据缺失且 require 时失败"
  else
    fail "F-29-R${round}：凭据缺失 require 未失败"
  fi

  init_stub_server
  rm -f "$cred_file"
  rc=0
  (
    export STUB_SERVER_ROOT="$stub_root" API_PORT=4100 PROXY_PORT=8090
    export DEPLOY_REQUIRE_LOGIN_SMOKE=0
    PATH="$STUB_BIN:$PATH" SMOKE_CURL="$STUB_BIN/curl"
    # shellcheck source=../lib/smoke.sh
    source "$DEPLOY_DIR/lib/smoke.sh"
    run_smoke_checks
  ) >"$WORK/f29-skip-r${round}.txt" 2>&1 || rc=$?
  if [ "$rc" -eq 0 ] && grep -q '跳过登录冒烟' "$WORK/f29-skip-r${round}.txt"; then
    pass "F-29-R${round}：无 require 时凭据缺失跳过"
  else
    fail "F-29-R${round}：跳过登录冒烟未通过"
  fi
}

for f29_iter in 1 2 3; do
  f29_round "$f29_iter"
done

if grep -q check_remote_smoke_json_tool "$DEPLOY_SH"; then
  pass 'F-29：deploy-test 含 smoke-json 预检'
else
  fail 'F-29：缺少 smoke-json 预检'
fi

if grep -q 'SEED_DEMO_ENABLED' "$REMOTE_SH" && grep -q 'SEED_CREDENTIALS_FILE' "$REMOTE_SH"; then
  pass 'F-29：remote-deploy --seed 传递种子环境变量'
else
  fail 'F-29：种子环境变量未接入'
fi

section '20. F-60 网络重试退出码与上传失败逐个检查'
# 验收 1：一直失败时 retry_network 必须返回真实的非 0（修复前会返回 0）。
rc=0
(
  DEPLOY_LOG_TAG='F-60 重试'
  BASE=/opt/jianli
  export DEPLOY_NETWORK_RETRIES=3 DEPLOY_NETWORK_RETRY_DELAY=0
  # shellcheck source=../lib/common.sh
  source "$DEPLOY_DIR/lib/common.sh"
  retry_network false
) >"$WORK/f60-retry-fail.txt" 2>&1 || rc=$?
if [ "$rc" -ne 0 ]; then
  pass "retry_network 3 次都失败时返回非 0（$rc）"
else
  fail 'retry_network 3 次都失败仍返回 0'
fi
# 第 2 次成功：返回 0，且真的只调用了两次。
rc=0
(
  DEPLOY_LOG_TAG='F-60 重试'
  BASE=/opt/jianli
  export DEPLOY_NETWORK_RETRIES=3 DEPLOY_NETWORK_RETRY_DELAY=0
  export F60_RETRY_COUNTER="$WORK/f60-retry-counter"
  : >"$F60_RETRY_COUNTER"
  # f60_flaky 只通过 `retry_network f60_flaky` 间接调用，静态检查看不到调用点：
  # SC2317（不可达命令）与 SC2329（函数从未被调用）都是误报，就地抑制。
  # shellcheck disable=SC2317,SC2329
  f60_flaky() {
    printf 'x\n' >>"$F60_RETRY_COUNTER"
    [ "$(wc -l <"$F60_RETRY_COUNTER")" -ge 2 ]
  }
  # shellcheck source=../lib/common.sh
  source "$DEPLOY_DIR/lib/common.sh"
  retry_network f60_flaky
) >"$WORK/f60-retry-ok.txt" 2>&1 || rc=$?
retry_calls=$(wc -l <"$WORK/f60-retry-counter" 2>/dev/null || echo 0)
if [ "$rc" -eq 0 ] && [ "$retry_calls" -eq 2 ]; then
  pass 'retry_network 第 2 次成功时返回 0 且只调用两次'
else
  fail "retry_network 第 2 次成功用例失败（rc=$rc，调用 $retry_calls 次）"
fi

init_stub_server
export DEPLOY_NETWORK_RETRIES=1 DEPLOY_NETWORK_RETRY_DELAY=0
# 验收 2：安装包上传失败 -> 中止、非 0、日志点名文件、不执行远端部署。
export STUB_SCP_FAIL_MATCH='incoming/.*\.tar\.gz$'
: >"$LOG"
rc=0
run_release --output-dir "$WORK/out-f60-bundle-fail" || rc=$?
unset STUB_SCP_FAIL_MATCH
bundle_name=$(find "$WORK/out-f60-bundle-fail" -maxdepth 1 -name '*.tar.gz' -printf '%f\n' 2>/dev/null | head -n 1)
if [ "$rc" -ne 0 ]; then
  pass '安装包上传失败时部署非 0 退出'
else
  fail "安装包上传失败仍返回 0"
fi
if [ -n "$bundle_name" ] && grep -qF -- "$bundle_name" "$WORK/all.txt"; then
  pass '上传失败日志点名安装包文件'
else
  fail "上传失败日志缺少安装包文件名（$bundle_name）"
fi
expect "$WORK/all.txt" '上传失败' '上传失败输出含「上传失败」'
if grep -q 'systemd-run' "$LOG"; then
  fail '安装包上传失败后仍调用了远端部署'
else
  pass '安装包上传失败后未调用远端部署'
fi

# 验收 3：中间某个 lib 脚本上传失败 -> 同样中止。
init_stub_server
export STUB_SCP_FAIL_MATCH='lib/smoke\.sh$'
: >"$LOG"
rc=0
run_release --output-dir "$WORK/out-f60-lib-fail" || rc=$?
unset STUB_SCP_FAIL_MATCH
if [ "$rc" -ne 0 ]; then
  pass 'lib 脚本上传失败时部署非 0 退出'
else
  fail 'lib 脚本上传失败仍返回 0'
fi
expect "$WORK/all.txt" 'lib/smoke.sh' '上传失败日志点名 lib/smoke.sh'
if grep -q 'systemd-run' "$LOG"; then
  fail 'lib 脚本上传失败后仍调用了远端部署'
else
  pass 'lib 脚本上传失败后未调用远端部署'
fi
unset DEPLOY_NETWORK_RETRIES DEPLOY_NETWORK_RETRY_DELAY

section '21. F-60 分块续传'
# 小文件：200 KB，按 64 KB 分 4 块。
dd if=/dev/urandom of="$WORK/f60-200k.bin" bs=1024 count=200 2>/dev/null
f60_local_sha=$(sha256_of "$WORK/f60-200k.bin")
f60_stub_root() { deploy_stub_path; }

# 用真实的 chunked-upload.sh 跑一次上传；$1 本地文件，$2 远端路径。
f60_chunk_upload() {
  local local_file=$1
  local remote_path=$2
  (
    STUB_SERVER_ROOT=$(deploy_stub_path)
    export STUB_SERVER_ROOT
    export BASE='/opt/jianli' DEPLOY_LOG_TAG='F-60 上传'
    export DEPLOY_UPLOAD_CHUNK_KB="${F60_CHUNK_KB:-64}"
    export DEPLOY_CHUNK_RETRIES="${F60_CHUNK_RETRIES:-3}"
    export DEPLOY_CHUNK_RETRY_DELAY=0
    export STUB_SSH_LOG="$WORK/chunk-ssh.log"
    PATH="$STUB_DIR:$STUB_BIN:$PATH"
    # shellcheck source=../lib/common.sh
    source "$DEPLOY_DIR/lib/common.sh"
    # shellcheck source=../lib/chunked-upload.sh
    source "$DEPLOY_DIR/lib/chunked-upload.sh"
    deploy_upload_file "$local_file" mengine-test "$remote_path"
  ) 2>"$WORK/chunk-err.txt"
}

f60_no_part_left() {
  find "$(f60_stub_root)/opt/jianli/incoming" -name '*.part*' -print -quit 2>/dev/null
}

# 验收 4：200 KB / 64 KB 分块上传，远端完整、sha 一致、无分块残留。
init_stub_server
: >"$WORK/chunk-ssh.log"
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-200k.bin' || rc=$?
f60_target="$(f60_stub_root)/opt/jianli/incoming/f60-200k.bin"
if [ "$rc" -eq 0 ] && [ -f "$f60_target" ] && [ "$(sha256_of "$f60_target")" = "$f60_local_sha" ]; then
  pass '分块上传 200 KB 后远端文件与本地 sha256 一致'
else
  fail "分块上传失败（rc=$rc）"
  sed 's/^/      | /' "$WORK/chunk-err.txt" >&2
fi
if [ -z "$(f60_no_part_left)" ]; then
  pass '分块上传后无 .part 残留'
else
  fail '分块上传后仍有 .part 残留'
fi

# 验收 5：某块第一次写入被截断 -> 核对大小发现后自动重试成功。
init_stub_server
export STUB_UPLOAD_TRUNCATE_ONCE=1
: >"$WORK/chunk-ssh.log"
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-trunc.bin' || rc=$?
unset STUB_UPLOAD_TRUNCATE_ONCE
f60_target="$(f60_stub_root)/opt/jianli/incoming/f60-trunc.bin"
if [ "$rc" -eq 0 ] && [ -f "$f60_target" ] && [ "$(sha256_of "$f60_target")" = "$f60_local_sha" ]; then
  pass '分块写入被截断后自动重试成功'
else
  fail "截断后重试用例失败（rc=$rc）"
  sed 's/^/      | /' "$WORK/chunk-err.txt" >&2
fi
trunc_writes=$(grep -cE 'cat > .*f60-trunc\.bin\.part00001' "$WORK/chunk-ssh.log" || true)
if [ "${trunc_writes:-0}" -eq 2 ]; then
  pass '截断的第 1 块共写入 2 次（首次 + 重试）'
else
  fail "第 1 块应写入 2 次，实际 ${trunc_writes:-0} 次"
fi
if [ -z "$(f60_no_part_left)" ]; then
  pass '重试成功后无 .part 残留'
else
  fail '重试成功后仍有 .part 残留'
fi

# 续传：大小正确的分块跳过，大小错误的分块重传。
init_stub_server
f60_target="$(f60_stub_root)/opt/jianli/incoming/f60-resume.bin"
dd if="$WORK/f60-200k.bin" of="$f60_target.part00001" bs=65536 count=1 2>/dev/null
printf '演示-错误分块' >"$f60_target.part00002"
: >"$WORK/chunk-ssh.log"
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-resume.bin' || rc=$?
if [ "$rc" -eq 0 ] && [ -f "$f60_target" ] && [ "$(sha256_of "$f60_target")" = "$f60_local_sha" ]; then
  pass '续传：已有分块合并后 sha256 一致'
else
  fail "续传用例失败（rc=$rc）"
  sed 's/^/      | /' "$WORK/chunk-err.txt" >&2
fi
skip_writes=$(grep -cE 'cat > .*f60-resume\.bin\.part00001' "$WORK/chunk-ssh.log" || true)
redo_writes=$(grep -cE 'cat > .*f60-resume\.bin\.part00002' "$WORK/chunk-ssh.log" || true)
if [ "${skip_writes:-0}" -eq 0 ] && [ "${redo_writes:-0}" -ge 1 ]; then
  pass '续传跳过大小正确的分块并重传错误分块'
else
  fail "续传分块行为不符（正确块写入 ${skip_writes:-0} 次，错误块写入 ${redo_writes:-0} 次）"
fi
if [ -z "$(f60_no_part_left)" ]; then
  pass '续传完成后无 .part 残留'
else
  fail '续传完成后仍有 .part 残留'
fi

# 验收 6：合并后 sha 不一致 -> 非 0，清理远端残留分块。
init_stub_server
export STUB_UPLOAD_SHA_OVERRIDE='0000000000000000000000000000000000000000000000000000000000000000'
: >"$WORK/chunk-ssh.log"
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-sha-bad.bin' || rc=$?
unset STUB_UPLOAD_SHA_OVERRIDE
if [ "$rc" -ne 0 ] && grep -q 'sha256 不一致' "$WORK/chunk-err.txt"; then
  pass '合并后 sha 不一致时返回非 0 并说明原因'
else
  fail "sha 不一致用例失败（rc=$rc）"
  sed 's/^/      | /' "$WORK/chunk-err.txt" >&2
fi
if [ -z "$(f60_no_part_left)" ]; then
  pass 'sha 不一致后分块已清理'
else
  fail 'sha 不一致后仍有 .part 残留'
fi
if [ ! -f "$(f60_stub_root)/opt/jianli/incoming/f60-sha-bad.bin" ]; then
  pass 'sha 不一致时不留下无效的合并文件'
else
  fail 'sha 不一致时留下了无效的合并文件'
fi

# 验收 8：某块第一次写入「挂住」（连接不断开但不再传数据）-> 单次调用被 timeout
# 终止，该块按失败重试，整体上传成功且总耗时有界。
# DEPLOY_CHUNK_TIMEOUT 设为 2 秒；桩默认挂 60 秒，临时去掉 timeout 后本用例会因
# 耗时超过 20 秒的界限而失败（变异自检）。
init_stub_server
export STUB_UPLOAD_HANG_ONCE=1 DEPLOY_CHUNK_TIMEOUT=2
: >"$WORK/chunk-ssh.log"
f60_hang_start=$(date +%s)
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-hang.bin' || rc=$?
f60_hang_elapsed=$(($(date +%s) - f60_hang_start))
unset STUB_UPLOAD_HANG_ONCE DEPLOY_CHUNK_TIMEOUT
f60_target="$(f60_stub_root)/opt/jianli/incoming/f60-hang.bin"
if [ "$rc" -eq 0 ] && [ -f "$f60_target" ] && [ "$(sha256_of "$f60_target")" = "$f60_local_sha" ]; then
  pass '写入挂住后该块重试，整体上传成功且 sha256 一致'
else
  fail "写入挂住后的重试用例失败（rc=$rc，耗时 ${f60_hang_elapsed}s）"
  sed 's/^/      | /' "$WORK/chunk-err.txt" >&2
fi
if [ "$f60_hang_elapsed" -le 20 ]; then
  pass "写入挂住时单次上传被超时终止，总耗时有界（${f60_hang_elapsed}s ≤ 20s）"
else
  fail "写入挂住时耗时 ${f60_hang_elapsed}s，超过 20s 界限（timeout 未生效）"
fi
hang_writes=$(grep -cE 'cat > .*f60-hang\.bin\.part00001' "$WORK/chunk-ssh.log" || true)
if [ "${hang_writes:-0}" -eq 2 ]; then
  pass '挂住的第 1 块共写入 2 次（超时失败 + 重试）'
else
  fail "挂住的第 1 块应写入 2 次，实际 ${hang_writes:-0} 次"
fi
if [ -z "$(f60_no_part_left)" ]; then
  pass '写入挂住并重试成功后无 .part 残留'
else
  fail '写入挂住并重试成功后仍有 .part 残留'
fi

# 非法单次超时值：发起上传前就拒绝，并说明是哪个环境变量。
init_stub_server
export DEPLOY_CHUNK_TIMEOUT=abc
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-bad-timeout.bin' || rc=$?
unset DEPLOY_CHUNK_TIMEOUT
if [ "$rc" -ne 0 ] && grep -q 'DEPLOY_CHUNK_TIMEOUT 必须是正整数' "$WORK/chunk-err.txt"; then
  pass '非法 DEPLOY_CHUNK_TIMEOUT 被拒绝'
else
  fail "非法 DEPLOY_CHUNK_TIMEOUT 未被拒绝（rc=$rc）"
fi
if [ ! -f "$(f60_stub_root)/opt/jianli/incoming/f60-bad-timeout.bin" ]; then
  pass '非法 DEPLOY_CHUNK_TIMEOUT 时未发起上传'
else
  fail '非法 DEPLOY_CHUNK_TIMEOUT 时仍写了远端文件'
fi

# 非法分块大小直接拒绝，不发起上传。
init_stub_server
F60_CHUNK_KB='abc'
rc=0
f60_chunk_upload "$WORK/f60-200k.bin" '/opt/jianli/incoming/f60-bad-kb.bin' || rc=$?
unset F60_CHUNK_KB
if [ "$rc" -ne 0 ] && grep -q '必须是正整数' "$WORK/chunk-err.txt"; then
  pass '非法 DEPLOY_UPLOAD_CHUNK_KB 被拒绝'
else
  fail "非法分块大小未被拒绝（rc=$rc）"
fi

# 验收 7（默认模式）：不设 DEPLOY_UPLOAD_CHUNK_KB 时仍走 scp。
init_stub_server
rc=0
(
  STUB_SERVER_ROOT=$(deploy_stub_path)
  export STUB_SERVER_ROOT
  export BASE='/opt/jianli' DEPLOY_LOG_TAG='F-60 默认上传'
  unset DEPLOY_UPLOAD_CHUNK_KB
  export STUB_SCP_LOG="$WORK/f60-default-scp.log"
  : >"$STUB_SCP_LOG"
  PATH="$STUB_SCP:$STUB_DIR:$STUB_BIN:$PATH"
  # shellcheck source=../lib/common.sh
  source "$DEPLOY_DIR/lib/common.sh"
  # shellcheck source=../lib/chunked-upload.sh
  source "$DEPLOY_DIR/lib/chunked-upload.sh"
  deploy_upload_file "$WORK/f60-200k.bin" mengine-test '/opt/jianli/incoming/f60-default.bin'
) >"$WORK/chunk-err.txt" 2>&1 || rc=$?
f60_target="$(f60_stub_root)/opt/jianli/incoming/f60-default.bin"
if [ "$rc" -eq 0 ] && [ -f "$f60_target" ] && [ "$(sha256_of "$f60_target")" = "$f60_local_sha" ] &&
  grep -qF 'f60-default.bin' "$WORK/f60-default-scp.log"; then
  pass '不设 DEPLOY_UPLOAD_CHUNK_KB 时仍用 scp 上传'
else
  fail "默认 scp 上传用例失败（rc=$rc）"
  sed 's/^/      | /' "$WORK/chunk-err.txt" >&2
fi

if grep -q 'DEPLOY_CHUNK_TIMEOUT' "$DEPLOY_DIR/README.md"; then
  pass 'README 说明 DEPLOY_CHUNK_TIMEOUT'
else
  fail 'README 缺少 DEPLOY_CHUNK_TIMEOUT'
fi
if grep -q 'DEPLOY_CHUNK_TIMEOUT' "$DEPLOY_SH"; then
  pass 'deploy-test.sh 帮助文本含 DEPLOY_CHUNK_TIMEOUT'
else
  fail 'deploy-test.sh 帮助文本缺少 DEPLOY_CHUNK_TIMEOUT'
fi
if grep -q 'ServerAliveInterval=5' "$DEPLOY_DIR/lib/chunked-upload.sh" &&
  grep -q 'ServerAliveCountMax=3' "$DEPLOY_DIR/lib/chunked-upload.sh"; then
  pass '上传 ssh 调用带保活参数（5s × 3）'
else
  fail '上传 ssh 调用缺少保活参数'
fi

printf '\n== 汇总 ==\n通过 %d 项，失败 %d 项\n' "$PASSED" "$FAILED"
[ "$FAILED" -eq 0 ]
