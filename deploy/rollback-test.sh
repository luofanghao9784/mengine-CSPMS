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

将 current 切回匹配的 release；--force 时在停服前完成校验，按 deploy-meta 恢复备份；目标之后均无库变更时提示「无需恢复数据库」并仅切版本。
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
DEPLOY_IN_ROLLBACK=0

resolve_script_lib() {
  local lib_dir=""
  local cur_rel commit12 d
  if [ -L "\$CURRENT_LINK" ]; then
    cur_rel=\$(readlink -f "\$CURRENT_LINK" 2>/dev/null || readlink "\$CURRENT_LINK")
    if [ -f "\$cur_rel/deploy-meta.env" ]; then
      commit12=\$(grep -E '^commit=' "\$cur_rel/deploy-meta.env" | head -1 | cut -d= -f2- | cut -c1-12)
    fi
    if [ -z "\$commit12" ]; then
      commit12=\$(basename -- "\$cur_rel")
      commit12=\${commit12##*-}
      commit12=\${commit12:0:12}
    fi
    lib_dir="\$BASE/shared/scripts/\$commit12/lib"
  else
    for d in \$(ls -1dt "\$BASE/shared/scripts"/*/lib 2>/dev/null); do
      lib_dir="\$d"
      break
    done
  fi
  if [ ! -f "\$lib_dir/common.sh" ]; then
    echo "[回滚] 缺少依赖库：\$lib_dir/common.sh" >&2
    exit 1
  fi
  for f in common.sh flock.sh smoke.sh current-link.sh db-constants.sh; do
    if [ ! -f "\$lib_dir/\$f" ]; then
      echo "[回滚] 缺少依赖库：\$lib_dir/\$f" >&2
      exit 1
    fi
  done
  # shellcheck disable=SC1090
  source "\$lib_dir/common.sh"
  # shellcheck disable=SC1090
  source "\$lib_dir/flock.sh"
  # shellcheck disable=SC1090
  source "\$lib_dir/smoke.sh"
  # shellcheck disable=SC1090
  source "\$lib_dir/current-link.sh"
  # shellcheck disable=SC1090
  source "\$lib_dir/db-constants.sh"
}

resolve_script_lib

match=""
best_utc=""
for d in "\$BASE/releases"/*; do
  [ -d "\$d" ] || continue
  name=\$(basename -- "\$d")
  commit_part=\${name##*-}
  if [ "\${commit_part,,}" != "\${commit_part}" ]; then
    :
  fi
  commit_part=\$(printf '%s' "\$commit_part" | tr '[:upper:]' '[:lower:]')
  pref=\$(printf '%s' "\$PREFIX" | tr '[:upper:]' '[:lower:]')
  if [ "\${commit_part:0:7}" != "\$pref" ]; then
    continue
  fi
  utc_part=\${name%%-*}
  if [ -n "\$best_utc" ] && [[ "\$utc_part" < "\$best_utc" ]]; then
    continue
  fi
  if [ -z "\$best_utc" ] || [[ "\$utc_part" > "\$best_utc" ]]; then
    best_utc="\$utc_part"
    match="\$d"
  fi
done
if [ -z "\$match" ]; then
  deploy_err "找不到前缀为 \$PREFIX 的 release（按 UTC 取最新）"
  exit 1
fi

export DEPLOY_LOCK_FILE="\${DEPLOY_LOCK_FILE:-/var/lib/jianli/deploy.lock}"
acquire_deploy_lock || exit 1

target_real=\$(deploy_realpath "\$match")
backup=""
best_deploy=""
for meta in "\$BASE/releases"/*/deploy-meta.env; do
  [ -f "\$meta" ] || continue
  prev=\$(grep -E '^previous_release=' "\$meta" | head -1 | cut -d= -f2-)
  [ -n "\$prev" ] || continue
  prev_real=\$(deploy_realpath "\$prev" 2>/dev/null || printf '%s' "\$prev")
  if [ "\$prev_real" != "\$target_real" ]; then
    continue
  fi
  at=\$(grep -E '^deployed_at=' "\$meta" | head -1 | cut -d= -f2-)
  bac=\$(grep -E '^pre_deploy_backup=' "\$meta" | head -1 | cut -d= -f2-)
  if [ -z "\$bac" ] || [ ! -f "\$bac" ]; then
    continue
  fi
  if [[ -z "\$best_deploy" || "\$at" > "\$best_deploy" ]]; then
    best_deploy="\$at"
    backup="\$bac"
  fi
done

RESTORE_DB=0
if [ "\$FORCE" = "1" ]; then
  target_at=""
  if [ -f "\$match/deploy-meta.env" ]; then
    target_at=\$(grep -E '^deployed_at=' "\$match/deploy-meta.env" | head -1 | cut -d= -f2-)
  fi
  need_restore=0
  for meta in "\$BASE/releases"/*/deploy-meta.env; do
    [ -f "\$meta" ] || continue
    rel_dir=\$(dirname -- "\$meta")
    rel_real=\$(deploy_realpath "\$rel_dir" 2>/dev/null || printf '%s' "\$rel_dir")
    if [ -n "\$target_real" ] && [ "\$rel_real" = "\$target_real" ]; then
      continue
    fi
    at=\$(grep -E '^deployed_at=' "\$meta" | head -1 | cut -d= -f2-)
    if [ -n "\$target_at" ] && [[ "\$at" < "\$target_at" ]]; then
      continue
    fi
    dbm=\$(grep -E '^db_mutated=' "\$meta" | head -1 | cut -d= -f2-)
    dbm=\${dbm:-0}
    bac_after=\$(grep -E '^pre_deploy_backup=' "\$meta" | head -1 | cut -d= -f2-)
    if [ "\$dbm" = "1" ] || [ -n "\$bac_after" ]; then
      need_restore=1
    fi
  done
  if [ -n "\$backup" ] && [ ! -f "\$backup" ]; then
    deploy_err "备份文件不存在：\$backup"
    exit 1
  fi
  if [ -n "\$backup" ] && [ -f "\$backup" ]; then
    RESTORE_DB=1
  elif [ "\$need_restore" = "1" ]; then
    deploy_err '未找到目标版本之后那次发布前的可用备份（deploy-meta）'
    exit 1
  else
    deploy_note '无需恢复数据库（目标版本之后的发布均未变更数据库）'
  fi
fi

PG_USER=$(printf '%q' "$PG_USER")
PG_DB=$(printf '%q' "$PG_DB")
export API_PORT PROXY_PORT
systemctl stop "\${SERVICE_PREFIX}-api"
if [ "\$RESTORE_DB" = "1" ]; then
  if ! docker exec -i "\$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U $PG_USER -d $PG_DB <"\$backup"; then
    deploy_err "备份恢复失败"
    exit 1
  fi
fi
switch_current_atomic "\$match" "\$CURRENT_LINK"
systemctl restart "\${SERVICE_PREFIX}-api"
systemctl reload "\${SERVICE_PREFIX}-proxy"
run_smoke_checks || { deploy_err "回滚后冒烟失败"; exit 1; }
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