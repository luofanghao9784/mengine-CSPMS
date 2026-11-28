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

# 恢复备份前清空 public schema，避免迁移残留表与 _prisma_migrations 不一致。
reset_jianli_public_schema() {
  local container=$1
  local user=$2
  local db=$3
  assert_jianli_db_target "$container" "$user" "$db" || return 1
  if ! docker exec "$container" psql -v ON_ERROR_STOP=1 -U "$user" -d "$db" \
    -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'; then
    deploy_err '恢复前重置 public schema 失败（DROP/CREATE SCHEMA）'
    return 1
  fi
  deploy_note '恢复前已重置 public schema'
  return 0
}

restore_jianli_db_from_backup() {
  local container=$1
  local user=$2
  local db=$3
  local backup_file=$4
  assert_jianli_db_target "$container" "$user" "$db" || return 1
  if [ ! -f "$backup_file" ]; then
    deploy_err "备份文件不存在：$backup_file"
    return 1
  fi
  if ! reset_jianli_public_schema "$container" "$user" "$db"; then
    return 1
  fi
  if ! docker exec -i "$container" psql -v ON_ERROR_STOP=1 -U "$user" -d "$db" <"$backup_file"; then
    deploy_err '数据库恢复失败（ON_ERROR_STOP）'
    return 1
  fi
  deploy_note '数据库已从备份恢复'
  return 0
}