#!/usr/bin/env bash
# F-26：服务器端发布执行体（由 systemd-run 启动，脱离 ssh 会话）。
# 上传包已在 $BASE/incoming/；本脚本解压、备份、迁移、切链、启停、冒烟、清理。

set -euo pipefail

BASE="${DEPLOY_BASE:-/opt/jianli}"
SERVICE_PREFIX="${DEPLOY_SERVICE_PREFIX:-jianli}"
API_PORT="${DEPLOY_API_PORT:-4100}"
PROXY_PORT="${DEPLOY_PROXY_PORT:-8090}"
DB_CONTAINER="${DEPLOY_DB_CONTAINER:-jianli-postgres}"
export API_PORT PROXY_PORT
PG_USER="${DEPLOY_PG_USER:-jianli_demo}"
PG_DB="${DEPLOY_PG_DB:-jianli_demo_db}"
ENV_FILE="${DEPLOY_ENV_FILE:-$BASE/shared/.env}"
BACKUP_DIR="${DEPLOY_BACKUP_DIR:-$BASE/backups}"
RELEASES_DIR="$BASE/releases"
INCOMING_DIR="$BASE/incoming"
CURRENT_LINK="$BASE/current"
LOG_DIR="$BASE/deploy-logs"

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export DEPLOY_LOG_TAG='远端发布'
# shellcheck source=lib/common.sh
if [ -f "$SCRIPT_DIR/lib/common.sh" ]; then
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/lib/common.sh"
elif [ -f "$BASE/shared/lib/common.sh" ]; then
  # shellcheck disable=SC1091
  source "$BASE/shared/lib/common.sh"
else
  # 极简回退（不应在生产依赖）
  deploy_note() { printf '[远端发布] %s\n' "$*"; }
  deploy_err() { printf '[远端发布] %s\n' "$*" >&2; }
fi
# shellcheck source=lib/smoke.sh
if [ -f "$SCRIPT_DIR/lib/smoke.sh" ]; then
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/lib/smoke.sh"
elif [ -f "$BASE/shared/lib/smoke.sh" ]; then
  # shellcheck disable=SC1091
  source "$BASE/shared/lib/smoke.sh"
fi

ARTIFACT=""
COMMIT=""
EXPECTED_SHA=""
DO_SEED=0
DO_FORCE=0
LAST_BACKUP=""
MIGRATE_RAN=0
ROLLBACK_CURRENT=""

usage_remote() {
  cat <<'USAGE'
用法：remote-deploy.sh --artifact <tar.gz> --commit <sha> --sha256 <hex> [--seed] [--force]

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
  # 只加载键，不在此打印值
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  set +a
}

release_workdir() {
  local release_dir=$1
  if [ -d "$release_dir/source" ]; then
    printf '%s/source' "$release_dir"
  else
    printf '%s' "$release_dir"
  fi
}

has_pending_migrations() {
  local release_dir=$1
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
  out=$(cd "$release_dir" && DATABASE_URL="$migrator_url" pnpm --filter @mengine/api exec prisma migrate status 2>&1) || rc=$?
  rc=${rc:-0}
  if grep -qiE 'not yet been applied|following migration' <<<"$out"; then
    deploy_note "检测到待执行迁移"
    return 0
  fi
  if grep -qi 'database schema is up to date' <<<"$out"; then
    deploy_note "没有待执行的迁移"
    return 1
  fi
  if [ "$rc" -ne 0 ] && [ "$DO_FORCE" -ne 1 ]; then
    deploy_err "prisma migrate status 失败（可用 --force 跳过）"
    return "$rc"
  fi
  return 1
}

pg_backup() {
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
  mapfile -t sorted < <(printf '%s\n' "${all[@]}" | sort -r)
  local i
  for ((i = 10; i < ${#sorted[@]}; i++)); do
    rm -f "${sorted[$i]}"
    deploy_note "清理旧备份：$(basename -- "${sorted[$i]}")"
  done
}

stop_api() {
  assert_service_name_allowed "${SERVICE_PREFIX}-api" || return 1
  systemctl stop "${SERVICE_PREFIX}-api"
  deploy_note "已停止 ${SERVICE_PREFIX}-api"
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
  if ! (cd "$release_dir" && DATABASE_URL="$migrator_url" pnpm --filter @mengine/api db:migrate); then
    deploy_err "db:migrate 失败"
    return 1
  fi
  MIGRATE_RAN=1
  deploy_note "迁移完成"
}

run_seed() {
  local release_dir=$1
  release_dir=$(release_workdir "$release_dir")
  if ! (cd "$release_dir" && pnpm --filter @mengine/api db:seed); then
    deploy_err "db:seed 失败"
    return 1
  fi
  deploy_note '种子执行完成（演示）'
}

switch_current() {
  local release_dir=$1
  assert_deploy_path_allowed "$release_dir" '发布目录' || return 1
  assert_deploy_path_allowed "$CURRENT_LINK" 'current 软链' || return 1
  ln -sfn "$release_dir" "$CURRENT_LINK"
  deploy_note "current -> $release_dir"
}

extract_release() {
  local dest="$RELEASES_DIR/$COMMIT"
  assert_deploy_path_allowed "$dest" '发布目录' || return 1
  mkdir -p "$dest"
  tar -xzf "$ARTIFACT" -C "$dest" --strip-components=0
  deploy_note "已解压到 $dest" >&2
  printf '%s' "$dest"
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
  mapfile -t sorted < <(printf '%s\n' "${dirs[@]}" | sort -r)
  local i current_target
  current_target=$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)
  for ((i = 3; i < ${#sorted[@]}; i++)); do
  if [ "$current_target" = "${sorted[$i]}" ]; then
    continue
  fi
  rm -rf "${sorted[$i]}"
  deploy_note "清理旧 release：$(basename -- "${sorted[$i]}")"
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
    printf 'migrate_ran=%s\n' "$MIGRATE_RAN"
    printf 'backup=%s\n' "${LAST_BACKUP:-none}"
  } >>"$logfile"
  deploy_note "日志已写入 $logfile"
}

rollback_deploy() {
  deploy_warn '开始自动回滚…'
  if [ -n "$LAST_BACKUP" ] && [ "$MIGRATE_RAN" -eq 1 ] && [ -f "$LAST_BACKUP" ]; then
    if docker exec -i "$DB_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" <"$LAST_BACKUP"; then
      deploy_note '数据库已从备份恢复'
    else
      deploy_err '数据库恢复失败'
    fi
  else
    deploy_note '无迁移或无可恢复快照，跳过库回滚'
  fi
  if [ -n "$ROLLBACK_CURRENT" ] && [ -e "$ROLLBACK_CURRENT" ]; then
    switch_current "$ROLLBACK_CURRENT" || true
  fi
  start_services || true
  if declare -f run_smoke_checks >/dev/null 2>&1; then
    run_smoke_checks || deploy_warn '回滚后冒烟未全部通过'
  fi
}

on_err() {
  local line=$1
  deploy_err "发布在约第 $line 行失败"
  rollback_deploy
  write_deploy_log failed
  exit 1
}

main_remote() {
  parse_remote_args "$@"
  trap 'on_err $LINENO' ERR
  for p in "$BASE" "$RELEASES_DIR" "$INCOMING_DIR" "$BACKUP_DIR" "$LOG_DIR"; do
    assert_deploy_path_allowed "$p" || exit 1
  done
  assert_deploy_path_allowed "$CURRENT_LINK" 'current' || exit 1

  if [ -L "$CURRENT_LINK" ] || [ -d "$CURRENT_LINK" ]; then
    ROLLBACK_CURRENT=$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)
  fi

  verify_sha256 "$ARTIFACT" "$EXPECTED_SHA"
  load_shared_env
  release_dir=$(extract_release)

  if has_pending_migrations "$release_dir"; then
    pg_backup
    stop_api
    run_migrate "$release_dir"
  else
    deploy_note '跳过迁移与库备份'
    stop_api
  fi

  if [ "$DO_SEED" -eq 1 ]; then
    run_seed "$release_dir"
  fi

  switch_current "$release_dir"
  start_services

  if ! run_smoke_checks; then
    deploy_err '冒烟失败，触发回滚'
    rollback_deploy
    write_deploy_log failed
    exit 1
  fi

  prune_releases
  write_deploy_log success
  deploy_note '发布成功'
}

main_remote "$@"