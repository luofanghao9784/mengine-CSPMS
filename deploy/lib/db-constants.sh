#!/usr/bin/env bash
# F-26：演示环境唯一允许的 PostgreSQL 容器/角色/库名（S4）。

readonly JIANLI_DB_CONTAINER='jianli-postgres'
readonly JIANLI_PG_USER='jianli_demo'
readonly JIANLI_PG_DB='jianli_demo_db'

assert_jianli_db_target() {
  local container=$1
  local user=$2
  local db=$3
  if [ "$container" != "$JIANLI_DB_CONTAINER" ]; then
    deploy_err "不允许的数据库容器：$container（仅 $JIANLI_DB_CONTAINER）"
    return 1
  fi
  if [ "$user" != "$JIANLI_PG_USER" ]; then
    deploy_err "不允许的数据库用户：$user（仅 $JIANLI_PG_USER）"
    return 1
  fi
  if [ "$db" != "$JIANLI_PG_DB" ]; then
    deploy_err "不允许的数据库名：$db（仅 $JIANLI_PG_DB）"
    return 1
  fi
  return 0
}

# 校验 pg_dump 产物形态，避免空文件或截断备份在 DROP 之后误报成功。
validate_jianli_db_backup() {
  local backup_file=$1
  if [ ! -f "$backup_file" ]; then
    deploy_err "备份文件不存在：$backup_file"
    return 1
  fi
  if [ ! -s "$backup_file" ]; then
    deploy_err "备份文件为空：$backup_file"
    return 1
  fi
  if ! grep -qE '^(-- )?PostgreSQL database dump' "$backup_file"; then
    deploy_err '备份缺少 pg_dump 头部标记'
    return 1
  fi
  if ! grep -q 'PostgreSQL database dump complete' "$backup_file"; then
    deploy_err '备份缺少 pg_dump 结尾标记'
    return 1
  fi
  return 0
}

# 在同一事务内重置 public schema 并导入备份；失败时整体回滚。
# 注：重建的 public 属主为连接用户（jianli_demo），与 PG15+ 默认 pg_database_owner 不同，当前 API 即使用该用户。
restore_jianli_db_from_backup() {
  local container=$1
  local user=$2
  local db=$3
  local backup_file=$4
  assert_jianli_db_target "$container" "$user" "$db" || return 1
  if ! validate_jianli_db_backup "$backup_file"; then
    return 1
  fi
  if ! {
    printf '%s\n' 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
    cat "$backup_file"
  } | docker exec -i "$container" psql -v ON_ERROR_STOP=1 --single-transaction -U "$user" -d "$db"; then
    deploy_err '数据库恢复失败（事务内 DROP + 导入，ON_ERROR_STOP）'
    return 1
  fi
  deploy_note '数据库已从备份恢复'
  return 0
}