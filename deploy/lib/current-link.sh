#!/usr/bin/env bash
# F-26：current 原子切换（支持 init-server 遗留的普通目录 → 软链）。

# 依赖 common.sh 中的 assert_deploy_path_allowed、deploy_* 

deploy_realpath() {
  local target=$1
  if command -v realpath >/dev/null 2>&1; then
    realpath "$target"
  elif command -v readlink >/dev/null 2>&1; then
    readlink -f "$target" 2>/dev/null || printf '%s' "$target"
  else
    printf '%s' "$target"
  fi
}

prepare_current_link_target() {
  local link_path=$1
  assert_deploy_path_allowed "$link_path" 'current' || return 1
  if [ -L "$link_path" ]; then
    return 0
  fi
  if [ -d "$link_path" ]; then
    deploy_note "current 为目录，迁移到软链（init-server 首次发布）"
    local backup="${link_path}.dir-backup-$(date -u +%Y%m%dT%H%M%SZ)"
    assert_deploy_path_allowed "$backup" 'current 目录备份' || return 1
    mv "$link_path" "$backup"
    deploy_note "已移走原 current 目录 -> $backup"
    return 0
  fi
  if [ -e "$link_path" ]; then
    deploy_err "current 已存在且不是目录或软链：$link_path"
    return 1
  fi
  return 0
}

switch_current_atomic() {
  local release_dir=$1
  local link_path=${2:-${CURRENT_LINK:-}}
  local release_real link_target
  assert_deploy_path_allowed "$release_dir" '发布目录' || return 1
  release_real=$(deploy_realpath "$release_dir")
  link_target=$(deploy_realpath "$link_path" 2>/dev/null || printf '%s' "$link_path")
  if [ -n "$release_real" ] && [ -n "$link_target" ] && [ "$release_real" = "$link_target" ]; then
    deploy_note 'current 已指向该 release，跳过切换'
    return 0
  fi
  prepare_current_link_target "$link_path" || return 1
  local tmp_parent tmp_link
  tmp_parent=$(dirname -- "$link_path")
  tmp_link="$tmp_parent/.current-link-$(date -u +%Y%m%dT%H%M%SZ).tmp"
  assert_deploy_path_allowed "$tmp_link" 'current 临时软链' || return 1
  ln -s "$release_dir" "$tmp_link"
  mv -Tf "$tmp_link" "$link_path"
  deploy_note "current -> $(deploy_realpath "$release_dir")"
  return 0
}