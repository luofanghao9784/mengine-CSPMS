#!/usr/bin/env bash
# F-26：发布/回滚互斥锁（/var/lib/jianli/deploy.lock）

DEPLOY_LOCK_FILE="${DEPLOY_LOCK_FILE:-/var/lib/jianli/deploy.lock}"

# shellcheck source=lib/common.sh
if [ -z "${DEPLOY_LIB_SOURCED:-}" ]; then
  # shellcheck disable=SC1091
  source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
fi

acquire_deploy_lock() {
  if [ "${STUB_DEPLOY_LOCK_HELD:-0}" = "1" ]; then
    deploy_err '部署锁已被占用（桩模拟）'
    return 1
  fi
  case "$DEPLOY_LOCK_FILE" in
    /var/lib/jianli/deploy.lock) ;;
    *)
      if [ -n "${STUB_SERVER_ROOT:-}" ] && [[ "$DEPLOY_LOCK_FILE" == "${STUB_SERVER_ROOT}"/* ]]; then
        :
      else
        assert_deploy_path_allowed "$DEPLOY_LOCK_FILE" '部署锁' || return 1
      fi
      ;;
  esac
  mkdir -p "$(dirname -- "$DEPLOY_LOCK_FILE")"
  DEPLOY_LOCK_FD=200
  exec 200>"$DEPLOY_LOCK_FILE"
  if ! flock -n 200; then
    deploy_err "无法获取部署锁：$DEPLOY_LOCK_FILE"
    return 1
  fi
  deploy_note "已持有部署锁"
  return 0
}

release_deploy_lock() {
  flock -u 200 2>/dev/null || true
  exec 200>&- 2>/dev/null || true
}