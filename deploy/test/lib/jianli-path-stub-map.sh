#!/usr/bin/env bash
# 桩：把远端脚本里的 /opt/jianli 映射到 DEPLOY_BASE，避免替换值里再含 /opt/jianli 时被二次扩写。

_stub_map_jianli_paths() {
  local script=$1
  local base=$2
  if [ -z "$base" ] || [ "$base" = "/opt/jianli" ]; then
    printf '%s' "$script"
    return 0
  fi
  if [[ "$script" != *"/opt/jianli"* ]]; then
    printf '%s' "$script"
    return 0
  fi
  local marker='__MENGINE_JIANLI_BASE__'
  script=${script//\/opt\/jianli/$marker}
  script=${script//$marker/$base}
  printf '%s' "$script"
}