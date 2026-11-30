#!/usr/bin/env bash
# F-26：部署脚本共用函数（路径校验、网络重试、日志）。
# 被 deploy-test.sh、remote-deploy.sh、rollback-test.sh source。

# shellcheck disable=SC2034
DEPLOY_LIB_SOURCED=1

if [ -z "${DEPLOY_LOG_TAG:-}" ]; then
  DEPLOY_LOG_TAG='部署'
fi

deploy_note() {
  printf '[%s] %s\n' "$DEPLOY_LOG_TAG" "$*" >&2
}

deploy_warn() {
  printf '[%s] %s\n' "$DEPLOY_LOG_TAG" "$*" >&2
}

deploy_err() {
  printf '[%s] %s\n' "$DEPLOY_LOG_TAG" "$*" >&2
}

# 只接受相对 BASE 的发布路径，或 BASE 下的绝对路径；拒绝「不碰」清单与前缀。
is_forbidden_deploy_path() {
  local target=$1
  case "$target" in
    /opt/mengine | /opt/mengine/* | /opt/mengine-rental* | '' | / | /etc | /usr | /var/lib/postgresql*)
      return 0
      ;;
  esac
  case "$target" in
    "$BASE" | "$BASE"/*) return 1 ;;
    *) return 0 ;;
  esac
}

assert_deploy_path_allowed() {
  local target=$1
  local label=${2:-路径}
  if is_forbidden_deploy_path "$target"; then
    deploy_err "$label 不允许写入或修改：$target（必须在 $BASE 下，且不得触碰不碰清单）"
    return 1
  fi
  return 0
}

assert_service_name_allowed() {
  local name=$1
  case "$name" in
    jianli-api | jianli-proxy | jianli-web | jianli-postgres) return 0 ;;
    mengine-api | mengine-web | mengine-engine | mengine-rental-* | postgresql@18-mengine)
      deploy_err "不允许操作的服务：$name"; return 1
      ;;
    *) deploy_err "不允许操作未知服务：$name（只允许 jianli-*）"; return 1 ;;
  esac
}

# 网络层重试：仅用于 ssh/scp；业务失败不重试。
retry_network() {
  local attempts=${DEPLOY_NETWORK_RETRIES:-3}
  local delay=${DEPLOY_NETWORK_RETRY_DELAY:-2}
  local try rc=1
  for try in $(seq 1 "$attempts"); do
    rc=0
    # 用「|| rc=$?」接住失败码：if 语句没有命中分支时 $? 是 0，
    # 会把最后一次失败误报成成功（F-60 修复）。
    "$@" || rc=$?
    if [ "$rc" -eq 0 ]; then
      return 0
    fi
    if [ "$try" -ge "$attempts" ]; then
      return "$rc"
    fi
    deploy_warn "网络调用失败（尝试 $try/$attempts），${delay}s 后重试…"
    sleep "$delay"
  done
  return "$rc"
}

deploy_short_commit() {
  local c=$1
  printf '%s' "${c:0:7}"
}