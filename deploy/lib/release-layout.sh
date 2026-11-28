#!/usr/bin/env bash
# F-26：将 tarball 整理为 F-27 current 可直接引用的仓库根布局。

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
  if [ ! -f "$root/package.json" ]; then
    deploy_err "release 根缺少 package.json"
    return 1
  fi
  if [ -n "${STUB_SERVER_ROOT:-}" ]; then
    mkdir -p "$root/node_modules" "$root/node_modules/.prisma/client"
    touch "$root/node_modules/.stub-prod-ready"
    deploy_note '桩：模拟生产依赖与 Prisma 客户端已就位'
    return 0
  fi
  if ! (cd "$root" && CI=true pnpm install --prod --frozen-lockfile); then
    deploy_err 'pnpm install --prod --frozen-lockfile 失败'
    return 1
  fi
  if ! (cd "$root" && pnpm --filter @mengine/api exec prisma generate); then
    deploy_err 'prisma generate 失败'
    return 1
  fi
  deploy_note '生产依赖与 Prisma 客户端已安装'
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