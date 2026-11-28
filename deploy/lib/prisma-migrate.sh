#!/usr/bin/env bash
# F-26：迁移 CLI（prisma 为 production 依赖；用 runtime Node 调 apps/api 下的 Prisma 入口）。

DEPLOY_RUNTIME_BIN="${DEPLOY_RUNTIME_BIN:-/opt/jianli/runtime/bin}"

prisma_cli_path() {
  local root=$1
  printf '%s/apps/api/node_modules/prisma/build/index.js' "$root"
}

runtime_node() {
  local node="${DEPLOY_RUNTIME_BIN}/node"
  if [ ! -x "$node" ]; then
    return 1
  fi
  printf '%s' "$node"
}

assert_runtime_node_and_pnpm() {
  local node ver
  node=$(runtime_node) || {
    deploy_err "未找到运行时 Node：${DEPLOY_RUNTIME_BIN}/node"
    return 1
  }
  ver=$("$node" -v 2>/dev/null || true)
  case "$ver" in
    v22.*) ;;
    *)
      deploy_err "Node 必须为 22.x（F-27 runtime），当前：${ver:-未知}"
      return 1
      ;;
  esac
  if ! command -v pnpm >/dev/null 2>&1; then
    if command -v corepack >/dev/null 2>&1; then
      corepack enable >/dev/null 2>&1 || true
    fi
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    deploy_err '服务器上不可用 pnpm（需 corepack 或预装）'
    return 1
  fi
  return 0
}

assert_migrate_cli_ready() {
  local root=$1
  local cli
  cli=$(prisma_cli_path "$root")
  if [ -f "$cli" ]; then
    return 0
  fi
  deploy_err "迁移 CLI 不存在：$cli（请确认 pnpm install --prod 已安装 prisma 依赖）"
  return 1
}

run_prisma_migrate_status() {
  local root=$1
  local db_url=$2
  local cli node rc=0 out
  assert_migrate_cli_ready "$root" || return 2
  node=$(runtime_node) || return 2
  cli=$(prisma_cli_path "$root")
  out=$(cd "$root/apps/api" && PATH="${DEPLOY_RUNTIME_BIN}:$PATH" DATABASE_URL="$db_url" \
    "$node" "$cli" migrate status 2>&1) || rc=$?
  printf '%s' "$out"
  return "${rc:-0}"
}

run_prisma_migrate_deploy() {
  local root=$1
  local db_url=$2
  local cli node
  assert_migrate_cli_ready "$root" || return 1
  node=$(runtime_node) || return 1
  cli=$(prisma_cli_path "$root")
  (cd "$root/apps/api" && PATH="${DEPLOY_RUNTIME_BIN}:$PATH" DATABASE_URL="$db_url" \
    "$node" "$cli" migrate deploy)
}