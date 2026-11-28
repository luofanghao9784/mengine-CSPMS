#!/usr/bin/env bash
# F-26：迁移 CLI（Prisma 为 devDependency，--prod 不含 CLI；依赖 runtime PATH 与上传的 migrate-tools）。

DEPLOY_RUNTIME_BIN="${DEPLOY_RUNTIME_BIN:-/opt/jianli/runtime/bin}"

deploy_runtime_path() {
  printf '%s:/usr/sbin:/usr/bin:/sbin:/bin' "$DEPLOY_RUNTIME_BIN"
}

find_prisma_cli() {
  local root=$1
  local candidate
  for candidate in \
    "$root/node_modules/.bin/prisma" \
    "$root/node_modules/prisma/build/index.js"; do
    if [ -x "$candidate" ] || [ -f "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  if [ -n "${BASE:-}" ] && [ -x "$BASE/shared/migrate-tools/prisma" ]; then
    printf '%s' "$BASE/shared/migrate-tools/prisma"
    return 0
  fi
  return 1
}

install_migrate_tools_from_shared() {
  local root=$1
  local shared_cli="${BASE}/shared/migrate-tools/prisma"
  if [ ! -e "$shared_cli" ]; then
    return 1
  fi
  mkdir -p "$root/node_modules/.bin"
  install -m 755 "$shared_cli" "$root/node_modules/.bin/prisma"
  deploy_note '已从 shared/migrate-tools 安装 Prisma CLI'
  return 0
}

assert_migrate_cli_ready() {
  local root=$1
  if find_prisma_cli "$root" >/dev/null; then
    return 0
  fi
  if install_migrate_tools_from_shared "$root"; then
    return 0
  fi
  deploy_err '迁移 CLI 不可用：production node_modules 不含 prisma（devDependency），且未找到 shared/migrate-tools/prisma'
  return 1
}

run_prisma_migrate_status() {
  local root=$1
  local db_url=$2
  local cli rc=0 out
  assert_migrate_cli_ready "$root" || return 2
  cli=$(find_prisma_cli "$root")
  out=$(cd "$root" && PATH="$(deploy_runtime_path):$PATH" DATABASE_URL="$db_url" "$cli" migrate status 2>&1) || rc=$?
  printf '%s' "$out"
  return "${rc:-0}"
}

run_prisma_migrate_deploy() {
  local root=$1
  local db_url=$2
  local cli
  assert_migrate_cli_ready "$root" || return 1
  cli=$(find_prisma_cli "$root")
  (cd "$root" && PATH="$(deploy_runtime_path):$PATH" DATABASE_URL="$db_url" "$cli" migrate deploy)
}