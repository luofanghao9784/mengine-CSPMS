#!/usr/bin/env bash
# F-26：将 tarball 整理为 F-27 current 可直接引用的仓库根布局。

# shellcheck source=lib/prisma-migrate.sh
if [ -f "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/prisma-migrate.sh" ]; then
  # shellcheck disable=SC1091
  source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/prisma-migrate.sh"
fi

assemble_release_tree() {
  local dest=$1
  if [ ! -d "$dest/source" ]; then
    return 0
  fi
  shopt -s dotglob nullglob
  local item
  for item in "$dest/source"/*; do
    [ -e "$item" ] || continue
    mv -n "$item" "$dest/"
  done
  rmdir "$dest/source" 2>/dev/null || true
  if [ -d "$dest/artifacts" ]; then
    cp -a "$dest/artifacts/." "$dest/"
    rm -rf "$dest/artifacts"
  fi
  shopt -u dotglob nullglob
  deploy_note "release 布局已对齐 current（apps/*/dist 在根下）"
}

install_production_dependencies() {
  local root=$1
  local runtime_bin="${DEPLOY_RUNTIME_BIN:-${BASE:-/opt/jianli}/runtime/bin}"
  if [ ! -f "$root/package.json" ]; then
    deploy_err "release 根缺少 package.json"
    return 1
  fi
  if ! assert_runtime_node_and_pnpm; then
    return 1
  fi
  if [ -n "${STUB_SERVER_ROOT:-}" ]; then
    export STUB_PROD_INSTALL=1
    mkdir -p "$root/node_modules" "$root/apps/api/node_modules/prisma/build"
    touch "$root/node_modules/.stub-prod-ready"
    if [ "${STUB_OMIT_PRISMA_PROD:-0}" = "1" ]; then
      rm -f "$root/apps/api/node_modules/prisma/build/index.js"
    else
      touch "$root/apps/api/node_modules/prisma/build/index.js"
    fi
    if [ "${STUB_REQUIRE_PRISMA_CLI:-1}" = "1" ] && ! assert_migrate_cli_ready "$root"; then
      return 1
    fi
    deploy_note '桩：模拟 production 依赖（prisma 在 dependencies）'
    return 0
  fi
  export PATH="${runtime_bin}:$PATH"
  if command -v corepack >/dev/null 2>&1; then
    corepack enable >/dev/null 2>&1 || true
  fi
  if [ -n "${JIANLI_PNPM_REGISTRY:-}" ]; then
    deploy_note "使用可选 registry：JIANLI_PNPM_REGISTRY（仅当次安装）"
  fi
  if ! (
    cd "$root"
    if [ -n "${JIANLI_PNPM_REGISTRY:-}" ]; then
      npm_config_registry="$JIANLI_PNPM_REGISTRY" CI=true pnpm install --prod --frozen-lockfile
    else
      CI=true pnpm install --prod --frozen-lockfile
    fi
  ); then
    deploy_err 'pnpm install --prod --frozen-lockfile 失败'
    return 1
  fi
  if ! assert_migrate_cli_ready "$root"; then
    return 1
  fi
  deploy_note '生产依赖已安装（含 prisma production 依赖）'
}

assert_f27_paths() {
  local root=$1
  local -a need=(
    "$root/apps/api/dist/index.js"
    "$root/apps/web/dist/index.html"
    "$root/packages/shared/dist"
  )
  local path
  for path in "${need[@]}"; do
    if [ ! -e "$path" ]; then
      deploy_err "F-27 路径不存在：$path"
      return 1
    fi
  done
  return 0
}