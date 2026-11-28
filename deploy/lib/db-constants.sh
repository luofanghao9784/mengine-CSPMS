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