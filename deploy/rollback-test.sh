#!/usr/bin/env bash
# F-26：测试环境回滚入口（本地 ssh 触发服务器侧回滚，无账号密码）。

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"
# shellcheck source=lib/db-constants.sh
source "$SCRIPT_DIR/lib/db-constants.sh"

HOST="${DEPLOY_HOST:-mengine-test}"
BASE="${DEPLOY_BASE:-/opt/jianli}"
SERVICE_PREFIX="jianli"
SSH_TIMEOUT="${DEPLOY_SSH_TIMEOUT:-10}"
DB_CONTAINER="${DEPLOY_DB_CONTAINER:-jianli-postgres}"
PG_USER="${DEPLOY_PG_USER:-jianli_demo}"
PG_DB="${DEPLOY_PG_DB:-jianli_demo_db}"
API_PORT="${DEPLOY_API_PORT:-4100}"
PROXY_PORT="${DEPLOY_PROXY_PORT:-8090}"
ENV_FILE="${DEPLOY_ENV_FILE:-$BASE/shared/.env}"

TARGET_PREFIX=""
DO_FORCE=0
DRY_ROLLBACK=0

usage_rollback() {
  cat <<'USAGE'
用法：deploy/rollback-test.sh --to <提交前7位> [--force]

将 current 切回匹配的 release，按需恢复与目标版本匹配的备份（传 --force 执行恢复）。
与 deploy-test.sh 使用相同的 HOST / BASE 变量。
USAGE
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --to)
        TARGET_PREFIX=$2
        shift 2
        ;;
      --to=*)
        TARGET_PREFIX=${1#--to=}
        shift
        ;;
      --force)
        DO_FORCE=1
        shift
        ;;
      --dry-run)
        DRY_ROLLBACK=1
        shift
        ;;
      -h | --help)
        usage_rollback
        exit 0
        ;;
      *)
        deploy_err "未知参数：$1"
        usage_rollback >&2
        exit 2
        ;;
    esac
  done
  if [ -z "$TARGET_PREFIX" ]; then
    deploy_err "必须指定 --to <提交前7位>"
    exit 2
  fi
  if ! [[ "$TARGET_PREFIX" =~ ^[0-9a-fA-F]{7}$ ]]; then
    deploy_err "--to 必须是 7 位十六进制提交前缀：$TARGET_PREFIX"
    exit 2
  fi
}

remote_script() {
  printf ': "MENGINE_REMOTE=rollback"\n%s' "$1"
}

run_remote() {
  ssh -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" -o StrictHostKeyChecking=yes "$HOST" "$(remote_script "$1")"
}

remote_rollback_body() {
  local force_q=$1
  local prefix_q=$2
  local base_q
  base_q=$(printf '%q' "$BASE")
  prefix_q=$(printf '%q' "$prefix_q")
  force_q=$(printf '%q' "$force_q")
  cat <<EOF
set -Eeuo pipefail
BASE=$base_q
PREFIX=$prefix_q
FORCE=$force_q
SERVICE_PREFIX=$SERVICE_PREFIX
DB_CONTAINER=$DB_CONTAINER
API_PORT=$API_PORT
PROXY_PORT=$PROXY_PORT
ENV_FILE=$(printf '%q' "$ENV_FILE")
CURRENT_LINK="\$BASE/current"
# shellcheck source=lib/common.sh
source "\$BASE/shared/lib/common.sh"
for lib in current-link db-constants; do
  if [ -f "\$BASE/shared/scripts/lib/\$lib.sh" ]; then
    # shellcheck disable=SC1090
    source "\$BASE/shared/scripts/lib/\$lib.sh"
  fi
done
shopt -s nullglob
if [ -f "\$BASE/shared/lib/current-link.sh" ]; then
  # shellcheck source=lib/current-link.sh
  source "\$BASE/shared/lib/current-link.sh"
fi
if [ -f "\$BASE/shared/migrate-tools/prisma" ]; then
  :
fi
ver_lib=""
for d in "\$BASE/shared/scripts"/*; do
  [ -f "\$d/lib/current-link.sh" ] && ver_lib="\$d/lib" && break
done
if [ -n "\$ver_lib" ]; then
  # shellcheck source=/dev/null
  source "\$ver_lib/current-link.sh"
fi
match=""
for d in "\$BASE/releases"/*; do
  [ -d "\$d" ] || continue
  name=\$(basename -- "\$d")
  if [ "\${name:0:7}" = "\$PREFIX" ] || [[ "\$name" == *"-\$PREFIX"* ]]; then
    match="\$d"
    break
  fi
done
if [ -z "\$match" ]; then
  deploy_err "找不到前缀为 \$PREFIX 的 release"
  exit 1
fi
export DEPLOY_LOCK_FILE="\${DEPLOY_LOCK_FILE:-/var/lib/jianli/deploy.lock}"
if [ -f "\$BASE/shared/lib/flock.sh" ]; then
  # shellcheck source=lib/flock.sh
  source "\$BASE/shared/lib/flock.sh"
  acquire_deploy_lock || exit 1
fi
backup=""
for f in "\$BASE/backups"/*"\$PREFIX"*.sql; do
  [ -f "\$f" ] || continue
  backup="\$f"
  break
done
PG_USER=$(printf '%q' "$PG_USER")
PG_DB=$(printf '%q' "$PG_DB")
export API_PORT PROXY_PORT
systemctl stop "\${SERVICE_PREFIX}-api"
if [ -n "\$backup" ] && [ "\$FORCE" = "1" ]; then
  if ! docker exec -i "\$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U $PG_USER -d $PG_DB <"\$backup"; then
    deploy_err "备份恢复失败"
    exit 1
  fi
fi
if declare -f switch_current_atomic >/dev/null 2>&1; then
  switch_current_atomic "\$match" "\$CURRENT_LINK"
else
  ln -sfn "\$match" "\$CURRENT_LINK"
fi
systemctl restart "\${SERVICE_PREFIX}-api"
systemctl reload "\${SERVICE_PREFIX}-proxy"
if [ -f "\$BASE/shared/lib/smoke.sh" ]; then
  # shellcheck source=lib/smoke.sh
  source "\$BASE/shared/lib/smoke.sh"
  run_smoke_checks || { deploy_err "回滚后冒烟失败"; exit 1; }
fi
deploy_note "回滚完成 -> \$match"
EOF
}

main() {
  parse_args "$@"
  export DEPLOY_LOG_TAG='回滚'
  assert_jianli_db_target "$DB_CONTAINER" "$PG_USER" "$PG_DB" || exit 1
  if [ "$DRY_ROLLBACK" -eq 1 ]; then
    deploy_note "dry-run：将回滚到前缀 $TARGET_PREFIX（不会 ssh）"
    exit 0
  fi
  local hn_body
  hn_body=': "MENGINE_PROBE=hostname"
hostname'
  if ! run_remote "$hn_body"; then
    deploy_err "ssh 失败"
    exit 1
  fi
  if ! run_remote "$(remote_rollback_body "$DO_FORCE" "$TARGET_PREFIX")"; then
    deploy_err "回滚失败"
    exit 1
  fi
  deploy_note '回滚命令已完成'
}

main "$@"