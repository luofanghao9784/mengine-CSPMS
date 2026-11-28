#!/usr/bin/env bash
# F-26：服务器端发布执行体（由 systemd-run 启动，脱离 ssh 会话）。
# 上传包已在 $BASE/incoming/；本脚本解压、备份、迁移、切链、启停、冒烟、清理。

set -Eeuo pipefail

BASE="${DEPLOY_BASE:-/opt/jianli}"
SEED_CREDENTIALS_FILE="${DEPLOY_SEED_CREDENTIALS_FILE:-$BASE/shared/credentials/demo-seed.json}"
SERVICE_PREFIX="${DEPLOY_SERVICE_PREFIX:-jianli}"
API_PORT="${DEPLOY_API_PORT:-4100}"
PROXY_PORT="${DEPLOY_PROXY_PORT:-8090}"
DB_CONTAINER="${DEPLOY_DB_CONTAINER:-jianli-postgres}"
export API_PORT PROXY_PORT
DEPLOY_RUNTIME_BIN="${DEPLOY_RUNTIME_BIN:-$BASE/runtime/bin}"
if [ -x "${DEPLOY_RUNTIME_BIN}/node" ] || [ -d "$DEPLOY_RUNTIME_BIN" ]; then
  export PATH="${DEPLOY_RUNTIME_BIN}:$PATH"
fi
PG_USER="${DEPLOY_PG_USER:-jianli_demo}"
PG_DB="${DEPLOY_PG_DB:-jianli_demo_db}"
ENV_FILE="${DEPLOY_ENV_FILE:-$BASE/shared/.env}"
BACKUP_DIR="${DEPLOY_BACKUP_DIR:-$BASE/backups}"
RELEASES_DIR="$BASE/releases"
INCOMING_DIR="$BASE/incoming"
CURRENT_LINK="$BASE/current"
LOG_DIR="$BASE/deploy-logs"

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export DEPLOY_LOCK_FILE="${DEPLOY_LOCK_FILE:-/var/lib/jianli/deploy.lock}"
export DEPLOY_LOG_TAG='远端发布'
# shellcheck source=lib/common.sh
if [ -f "$SCRIPT_DIR/lib/common.sh" ]; then
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/lib/common.sh"
elif [ -f "$BASE/shared/lib/common.sh" ]; then
  # shellcheck disable=SC1091
  source "$BASE/shared/lib/common.sh"
else
  deploy_note() { printf '[远端发布] %s\n' "$*"; }
  deploy_err() { printf '[远端发布] %s\n' "$*" >&2; }
fi
_lib_dir="$SCRIPT_DIR/lib"
if [ ! -d "$_lib_dir" ] && [ -d "$BASE/shared/lib" ]; then
  _lib_dir="$BASE/shared/lib"
fi
# shellcheck source=lib/smoke.sh
source "$_lib_dir/smoke.sh"
# shellcheck source=lib/flock.sh
source "$_lib_dir/flock.sh"
# shellcheck source=lib/release-layout.sh
source "$_lib_dir/release-layout.sh"
# shellcheck source=lib/current-link.sh
source "$_lib_dir/current-link.sh"
# shellcheck source=lib/prisma-migrate.sh
source "$_lib_dir/prisma-migrate.sh"
# shellcheck source=lib/db-constants.sh
source "$_lib_dir/db-constants.sh"

ARTIFACT=""
COMMIT=""
EXPECTED_SHA=""
DO_SEED=0
DO_FORCE=0
DO_REQUIRE_LOGIN_SMOKE=0
LAST_BACKUP=""
MIGRATE_RAN=0
MIGRATE_ATTEMPTED=0
DB_MUTATED=0
DEPLOY_MUTATING=0
ROLLBACK_CURRENT=""
RELEASE_DIR_NAME=""
RELEASE_DIR=""
DEPLOY_IN_ROLLBACK=0

usage_remote() {
  cat <<'USAGE'
用法：remote-deploy.sh --artifact <tar.gz> --commit <sha> --sha256 <hex> [--seed] [--force] [--require-login-smoke]

在服务器上执行发布；失败时自动回滚数据库（若已备份且跑过迁移）与 current 软链。
USAGE
}

parse_remote_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --artifact)
        ARTIFACT=$2
        shift 2
        ;;
      --commit)
        COMMIT=$2
        shift 2
        ;;
      --sha256)
        EXPECTED_SHA=$2
        shift 2
        ;;
      --seed)
        DO_SEED=1
        shift
        ;;
      --force)
        DO_FORCE=1
        shift
        ;;
      --require-login-smoke)
        DO_REQUIRE_LOGIN_SMOKE=1
        shift
        ;;
      -h | --help)
        usage_remote
        exit 0
        ;;
      *)
        deploy_err "未知参数：$1"
        exit 2
        ;;
    esac
  done
  if [ -z "$ARTIFACT" ] || [ -z "$COMMIT" ] || [ -z "$EXPECTED_SHA" ]; then
    deploy_err "缺少 --artifact / --commit / --sha256"
    exit 2
  fi
}

verify_sha256() {
  local file=$1
  local expected=$2
  local actual
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$file" | awk '{print $1}')
  else
    actual=$(shasum -a 256 "$file" | awk '{print $1}')
  fi
  if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_FAIL_SHA:-0}" = "1" ]; then
    deploy_err 'sha256 校验失败（桩模拟）'
    return 1
  fi
  if [ "$actual" != "$expected" ]; then
    deploy_err "sha256 校验失败：期望 $expected，实际 $actual"
    return 1
  fi
  deploy_note "sha256 校验通过"
}

load_shared_env() {
  if [ ! -f "$ENV_FILE" ]; then
    deploy_err "缺少共享 env 文件：$ENV_FILE"
    return 1
  fi
  # shellcheck disable=SC1090
  set -a
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  set +a
}

release_workdir() {
  printf '%s' "$1"
}

has_pending_migrations() {
  local release_dir=$1
  if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_MIGRATE_QUERY_FAIL:-0}" = "1" ]; then
    deploy_err '查询迁移状态失败（桩模拟）'
    return 2
  fi
  if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_PENDING_MIGRATIONS:-0}" = "1" ]; then
    deploy_note '检测到待执行迁移（桩环境）'
    return 0
  fi
  release_dir=$(release_workdir "$release_dir")
  local migrator_url=${MIGRATION_DATABASE_URL:-${DATABASE_URL:-}}
  if [ -z "$migrator_url" ]; then
    deploy_err "无法判断待执行迁移：未配置 MIGRATION_DATABASE_URL 或 DATABASE_URL"
    return 2
  fi
  local out rc
  out=$(run_prisma_migrate_status "$release_dir" "$migrator_url") || rc=$?
  rc=${rc:-0}
  if [ "$rc" -eq 2 ]; then
    deploy_err '迁移 CLI 不可用，无法查询待执行迁移'
    return 2
  fi
  if grep -qiE 'not yet been applied|following migration' <<<"$out"; then
    deploy_note "检测到待执行迁移"
    return 0
  fi
  if grep -qi 'database schema is up to date' <<<"$out"; then
    deploy_note "没有待执行的迁移"
    return 1
  fi
  if [ "$rc" -ne 0 ]; then
    deploy_err "prisma migrate status 查询失败"
    return 2
  fi
  deploy_note "没有待执行的迁移"
  return 1
}

pg_backup() {
  assert_jianli_db_target "$DB_CONTAINER" "$PG_USER" "$PG_DB" || return 1
  local stamp
  local dest
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  dest="$BACKUP_DIR/mengine-demo-${COMMIT:0:7}-${stamp}.sql"
  assert_deploy_path_allowed "$dest" '备份文件' || return 1
  mkdir -p "$BACKUP_DIR"
  if ! docker exec "$DB_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" --clean --if-exists >"$dest"; then
    deploy_err "pg_dump 备份失败"
    return 1
  fi
  LAST_BACKUP=$dest
  deploy_note "数据库已备份：$(basename -- "$dest")"
  prune_backups
}

prune_backups() {
  local -a all=()
  local f
  shopt -s nullglob
  for f in "$BACKUP_DIR"/*.sql; do
    all+=("$f")
  done
  shopt -u nullglob
  if [ "${#all[@]}" -le 10 ]; then
    return 0
  fi
  mapfile -t sorted < <(
    for f in "${all[@]}"; do
      if stat -c '%Y %n' "$f" 2>/dev/null; then
        :
      else
        stat -f '%m %N' "$f"
      fi
    done | sort -rn | awk '{ $1=""; sub(/^ /,""); print }'
  )
  local i protect="${LAST_BACKUP:-}"
  for ((i = 10; i < ${#sorted[@]}; i++)); do
    if [ -n "$protect" ] && [ "${sorted[$i]}" = "$protect" ]; then
      continue
    fi
    rm -f "${sorted[$i]}"
    deploy_note "清理旧备份：$(basename -- "${sorted[$i]}")"
  done
}

stop_api() {
  assert_service_name_allowed "${SERVICE_PREFIX}-api" || return 1
  systemctl stop "${SERVICE_PREFIX}-api"
  deploy_note "已停止 ${SERVICE_PREFIX}-api"
}

restart_api_and_reload_proxy() {
  assert_service_name_allowed "${SERVICE_PREFIX}-api" || return 1
  assert_service_name_allowed "${SERVICE_PREFIX}-proxy" || return 1
  systemctl restart "${SERVICE_PREFIX}-api"
  systemctl reload "${SERVICE_PREFIX}-proxy"
  deploy_note 'API 已 restart，代理已 reload'
}

start_services() {
  assert_service_name_allowed "${SERVICE_PREFIX}-api" || return 1
  assert_service_name_allowed "${SERVICE_PREFIX}-proxy" || return 1
  systemctl start "${SERVICE_PREFIX}-api"
  systemctl start "${SERVICE_PREFIX}-proxy"
  deploy_note '服务已启动'
}

run_migrate() {
  local release_dir=$1
  release_dir=$(release_workdir "$release_dir")
  local migrator_url=${MIGRATION_DATABASE_URL:-${DATABASE_URL:-}}
  DB_MUTATED=1
  MIGRATE_ATTEMPTED=1
  if [ -z "$migrator_url" ]; then
    deploy_err '执行迁移缺少 MIGRATION_DATABASE_URL / DATABASE_URL'
    return 1
  fi
  if ! run_prisma_migrate_deploy "$release_dir" "$migrator_url"; then
    deploy_err "db:migrate 失败"
    return 1
  fi
  MIGRATE_RAN=1
  deploy_note "迁移完成"
}

restore_pg_backup() {
  local backup_file=$1
  restore_jianli_db_from_backup "$DB_CONTAINER" "$PG_USER" "$PG_DB" "$backup_file"
}

run_seed() {
  local release_dir=$1
  release_dir=$(release_workdir "$release_dir")
  DB_MUTATED=1
  export SEED_DEMO_ENABLED=1
  export SEED_CREDENTIALS_FILE
  if ! (cd "$release_dir" && pnpm --filter @mengine/api db:seed); then
    deploy_err "db:seed 失败"
    return 1
  fi
  if [ -f "$SEED_CREDENTIALS_FILE" ]; then
    if id jianli >/dev/null 2>&1; then
      chown jianli:jianli "$SEED_CREDENTIALS_FILE" || {
        deploy_err '无法设置凭据文件属主'
        return 1
      }
    fi
    chmod 0600 "$SEED_CREDENTIALS_FILE" || {
      deploy_err '无法设置凭据文件权限 0600'
      return 1
    }
  fi
  deploy_note '种子执行完成（演示）'
}

switch_current() {
  local release_dir=$1
  switch_current_atomic "$release_dir" "$CURRENT_LINK"
}

write_deploy_meta() {
  local release_dir=$1
  local meta="$release_dir/deploy-meta.env"
  assert_deploy_path_allowed "$meta" 'deploy-meta' || return 1
  {
    printf 'commit=%s\n' "$COMMIT"
    printf 'deployed_at=%s\n' "$(date -u +%Y%m%dT%H%M%SZ)"
    printf 'previous_release=%s\n' "${ROLLBACK_CURRENT:-}"
    printf 'pre_deploy_backup=%s\n' "${LAST_BACKUP:-}"
    printf 'db_mutated=%s\n' "${DB_MUTATED:-0}"
  } >"$meta"
  deploy_note "已写入 deploy-meta"
}

extract_release() {
  local utc dest suffix=""
  utc=$(date -u +%Y%m%dT%H%M%SZ)
  RELEASE_DIR_NAME="${utc}-${COMMIT:0:12}"
  if [ -z "$RELEASE_DIR_NAME" ]; then
    deploy_err 'release 名为空'
    return 1
  fi
  dest="$RELEASES_DIR/$RELEASE_DIR_NAME"
  while [ -e "$dest" ]; do
    suffix=$(printf '%04x' "${RANDOM:-0}")
    RELEASE_DIR_NAME="${utc}-${suffix}-${COMMIT:0:12}"
    dest="$RELEASES_DIR/$RELEASE_DIR_NAME"
  done
  assert_deploy_path_allowed "$dest" '发布目录' || return 1
  mkdir -p "$dest"
  if ! tar -xzf "$ARTIFACT" -C "$dest"; then
    deploy_err '解压发布包失败'
    rm -rf "$dest"
    RELEASE_DIR_NAME=""
    return 1
  fi
  deploy_note "已解压到 $dest"
  RELEASE_DIR="$dest"
  return 0
}

prune_releases() {
  local -a dirs=()
  local d
  if [ ! -d "$RELEASES_DIR" ]; then
    return 0
  fi
  shopt -s nullglob
  for d in "$RELEASES_DIR"/*; do
    [ -d "$d" ] || continue
    dirs+=("$d")
  done
  shopt -u nullglob
  if [ "${#dirs[@]}" -le 3 ]; then
    return 0
  fi
  local current_target previous_target
  current_target=$(deploy_realpath "$CURRENT_LINK" 2>/dev/null || true)
  previous_target=$(deploy_realpath "$ROLLBACK_CURRENT" 2>/dev/null || true)
  local -A retain protect
  if [ -n "$current_target" ]; then
    protect["$current_target"]=1
  fi
  if [ -n "$previous_target" ]; then
    protect["$previous_target"]=1
  fi
  mapfile -t sorted < <(
    for d in "${dirs[@]}"; do
      if stat -c '%Y %n' "$d" 2>/dev/null; then
        :
      else
        stat -f '%m %N' "$d"
      fi
    done | sort -rn | awk '{ $1=""; sub(/^ /,""); print }'
  )
  local i
  for ((i = 0; i < 3 && i < ${#sorted[@]}; i++)); do
    retain["${sorted[$i]}"]=1
  done
  for d in "${dirs[@]}"; do
    if [ -n "${protect[$d]+x}" ] || [ -n "${retain[$d]+x}" ]; then
      continue
    fi
    rm -rf "$d"
    deploy_note "清理旧 release：$(basename -- "$d")"
  done
}

write_deploy_log() {
  local status=$1
  local logfile
  logfile="$LOG_DIR/deploy-$(date -u +%Y%m%dT%H%M%SZ)-${COMMIT:0:7}.log"
  mkdir -p "$LOG_DIR"
  {
    printf 'status=%s\n' "$status"
    printf 'commit=%s\n' "$COMMIT"
    printf 'artifact=%s\n' "$(basename -- "$ARTIFACT")"
    printf 'release=%s\n' "$RELEASE_DIR_NAME"
    printf 'migrate_ran=%s\n' "$MIGRATE_RAN"
    printf 'backup=%s\n' "${LAST_BACKUP:-none}"
  } >>"$logfile"
  deploy_note "日志已写入 $logfile"
}

rollback_deploy() {
  if [ "${DEPLOY_IN_ROLLBACK:-0}" -eq 1 ]; then
    return 0
  fi
  DEPLOY_IN_ROLLBACK=1
  deploy_warn '开始自动回滚…'
  if [ -n "$LAST_BACKUP" ] && [ "${DB_MUTATED:-0}" -eq 1 ] && [ -f "$LAST_BACKUP" ]; then
    stop_api || true
    if ! restore_pg_backup "$LAST_BACKUP"; then
      deploy_err '数据库恢复失败，尝试还原 current'
      if [ -n "$ROLLBACK_CURRENT" ] && [ -e "$ROLLBACK_CURRENT" ]; then
        switch_current "$ROLLBACK_CURRENT" || true
      elif [ -n "${CURRENT_DIR_BACKUP:-}" ] && [ -d "$CURRENT_DIR_BACKUP" ]; then
        if [ -L "$CURRENT_LINK" ] || [ -e "$CURRENT_LINK" ]; then
          rm -rf "$CURRENT_LINK"
        fi
        restore_current_dir_backup "$CURRENT_LINK" "$CURRENT_DIR_BACKUP" "$SERVICE_PREFIX" || true
      fi
      stop_api || true
      return 1
    fi
  elif [ "${DB_MUTATED:-0}" -eq 1 ]; then
    stop_api || true
    deploy_note '库已变更但无可恢复备份'
  else
    deploy_note '无库变更，跳过库恢复'
  fi
  if [ -n "$ROLLBACK_CURRENT" ] && [ -e "$ROLLBACK_CURRENT" ]; then
    switch_current "$ROLLBACK_CURRENT" || true
    restart_api_and_reload_proxy || true
    if declare -f run_smoke_checks >/dev/null 2>&1; then
      run_smoke_checks || deploy_warn '回滚后冒烟未全部通过'
    fi
  elif [ -n "${CURRENT_DIR_BACKUP:-}" ] && [ -d "$CURRENT_DIR_BACKUP" ]; then
    if [ -L "$CURRENT_LINK" ] || [ -e "$CURRENT_LINK" ]; then
      rm -rf "$CURRENT_LINK"
    fi
    restore_current_dir_backup "$CURRENT_LINK" "$CURRENT_DIR_BACKUP" "$SERVICE_PREFIX" || true
    deploy_note '首发失败：current 目录备份已还原'
    stop_api || true
  else
    deploy_note '无上一版 release：保持 API 停止，不 restart'
    if [ -L "$CURRENT_LINK" ]; then
      rm -f "$CURRENT_LINK"
      deploy_note '已移除失败发布的 current 软链'
    fi
    stop_api || true
  fi
  return 0
}

on_err() {
  local line=$1
  deploy_err "发布在约第 $line 行失败"
  if [ "${DEPLOY_MUTATING:-0}" -eq 0 ]; then
    if [ -n "${RELEASE_DIR:-}" ] && [ -d "$RELEASE_DIR" ]; then
      rm -rf "$RELEASE_DIR"
      deploy_note '已清理解压目录（变更前失败）'
    fi
    write_deploy_log failed
    release_deploy_lock
    exit 1
  fi
  rollback_deploy || deploy_err '自动回滚未完全成功'
  write_deploy_log failed
  release_deploy_lock
  exit 1
}

main_remote() {
  parse_remote_args "$@"
  if [ "${DEPLOY_REQUIRE_LOGIN_SMOKE:-0}" = "1" ]; then
    DO_REQUIRE_LOGIN_SMOKE=1
  fi
  trap 'on_err $LINENO' ERR
  for p in "$BASE" "$RELEASES_DIR" "$INCOMING_DIR" "$BACKUP_DIR" "$LOG_DIR"; do
    assert_deploy_path_allowed "$p" || exit 1
  done
  assert_deploy_path_allowed "$CURRENT_LINK" 'current' || exit 1

  if ! acquire_deploy_lock; then
    exit 1
  fi
  trap 'release_deploy_lock' EXIT

  assert_jianli_db_target "$DB_CONTAINER" "$PG_USER" "$PG_DB" || exit 1

  ROLLBACK_CURRENT=""
  if [ -L "$CURRENT_LINK" ]; then
    ROLLBACK_CURRENT=$(deploy_realpath "$CURRENT_LINK" 2>/dev/null || true)
    deploy_note "上一版 release：$ROLLBACK_CURRENT"
  elif [ -d "$CURRENT_LINK" ]; then
    deploy_note 'current 为 init 目录，无上一版 release'
  fi

  if ! verify_sha256 "$ARTIFACT" "$EXPECTED_SHA"; then
    exit 1
  fi
  load_shared_env
  if ! extract_release; then
    exit 1
  fi
  if [ -z "$RELEASE_DIR_NAME" ] || [ -z "$RELEASE_DIR" ]; then
    deploy_err 'release 名为空，中止'
    exit 1
  fi
  release_dir="$RELEASE_DIR"
  assemble_release_tree "$release_dir"
  install_production_dependencies "$release_dir"
  assert_f27_paths "$release_dir"

  local migrate_state=0
  has_pending_migrations "$release_dir" || migrate_state=$?
  case "$migrate_state" in
    0)
      pg_backup
      DEPLOY_MUTATING=1
      stop_api
      run_migrate "$release_dir"
      ;;
    1)
      deploy_note '跳过迁移与库备份'
      DEPLOY_MUTATING=1
      stop_api
      ;;
    *)
      deploy_err '无法确定迁移状态，中止发布'
      exit 1
      ;;
  esac

  if [ "$DO_SEED" -eq 1 ]; then
    if [ -z "$LAST_BACKUP" ]; then
      pg_backup
    fi
    run_seed "$release_dir"
  fi

  write_deploy_meta "$release_dir" || exit 1

  switch_current "$release_dir"
  assert_f27_paths "$(deploy_realpath "$CURRENT_LINK")"
  start_services

  SEED_CREDENTIALS_FILE="${DEPLOY_SEED_CREDENTIALS_FILE:-$BASE/shared/credentials/demo-seed.json}"
  export DEPLOY_SEED_CREDENTIALS_FILE="$SEED_CREDENTIALS_FILE"
  export DEPLOY_REQUIRE_LOGIN_SMOKE="$DO_REQUIRE_LOGIN_SMOKE"
  export DEPLOY_BASE="$BASE"

  if ! run_smoke_checks; then
    deploy_err '冒烟失败，触发回滚'
    rollback_deploy || deploy_err '自动回滚未完全成功'
    write_deploy_log failed
    exit 1
  fi

  prune_releases
  write_deploy_log success
  deploy_note '发布成功'
}

main_remote "$@"