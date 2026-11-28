#!/usr/bin/env bash
# F-26 / F-28：冒烟检查（不含账号密码；含 healthz 等待与静态 JS 校验）。

# 需要：API_PORT、PROXY_PORT；可选 SMOKE_CURL、SMOKE_HEALTHZ_MAX_WAIT。

if ! declare -f deploy_note >/dev/null 2>&1; then
  deploy_note() { printf '[冒烟] %s\n' "$*"; }
  deploy_err() { printf '[冒烟] %s\n' "$*" >&2; }
fi

smoke_curl_bin() {
  printf '%s' "${SMOKE_CURL:-curl}"
}

smoke_http_get() {
  local url=$1
  local curl_bin
  curl_bin=$(smoke_curl_bin)
  if ! "$curl_bin" -fsS -o /dev/null "$url"; then
    deploy_err "冒烟失败：GET $url 未返回 200"
    return 1
  fi
  deploy_note "冒烟通过：$url"
  return 0
}

# 轮询 /healthz，默认最多 60 秒（可通过 SMOKE_HEALTHZ_MAX_WAIT 覆盖）。
wait_for_api_healthz() {
  local base_api=$1
  local max_wait=${SMOKE_HEALTHZ_MAX_WAIT:-60}
  local url="${base_api}/healthz"
  local curl_bin
  local elapsed=0
  curl_bin=$(smoke_curl_bin)
  export STUB_HEALTHZ_START_TS=$(date +%s)
  deploy_note "等待 API healthz（最多 ${max_wait}s）…"
  while [ "$elapsed" -lt "$max_wait" ]; do
    if "$curl_bin" -fsS -o /dev/null --retry 1 --retry-connrefused --retry-delay 1 --max-time 5 "$url" 2>/dev/null; then
      deploy_note "API healthz 已就绪（${elapsed}s）"
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  deploy_err "冒烟失败：${max_wait}s 内 API healthz 未就绪"
  return 1
}

smoke_static_js_from_home() {
  local base_proxy=$1
  local home_file curl_bin asset_url header_file ctype
  home_file=$(mktemp "${TMPDIR:-/tmp}/mengine-smoke-home.XXXXXX")
  header_file=$(mktemp "${TMPDIR:-/tmp}/mengine-smoke-head.XXXXXX")
  curl_bin=$(smoke_curl_bin)
  if ! "$curl_bin" -fsS -o "$home_file" "${base_proxy}/"; then
    rm -f "$home_file" "$header_file"
    deploy_err '冒烟失败：无法拉取代理首页'
    return 1
  fi
  asset_url=$(
    grep -oE '/assets/[^"[:space:]<>]+\.js' "$home_file" 2>/dev/null | head -1 || true
  )
  if [ -z "$asset_url" ]; then
    rm -f "$home_file" "$header_file"
    deploy_err '冒烟失败：首页未解析到 /assets/*.js'
    return 1
  fi
  if ! "$curl_bin" -fsS -D "$header_file" -o /dev/null "${base_proxy}${asset_url}"; then
    rm -f "$home_file" "$header_file"
    deploy_err "冒烟失败：静态资源 GET ${asset_url} 未返回 200"
    return 1
  fi
  ctype=$(grep -iE '^content-type:' "$header_file" | head -1 | tr -d '\r')
  rm -f "$home_file" "$header_file"
  case "$ctype" in
    *javascript*) deploy_note "静态资源 Content-Type 正确：$asset_url"; return 0 ;;
    *)
      deploy_err "冒烟失败：$asset_url 的 Content-Type 不是 javascript（实际：${ctype:-未知}）"
      return 1
      ;;
  esac
}

run_smoke_checks() {
  if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_SMOKE_MODE:-ok}" = "fail-all" ]; then
    deploy_err '冒烟失败（桩 fail-all）'
    return 1
  fi
  local base_api="http://127.0.0.1:${API_PORT}"
  local base_proxy="http://127.0.0.1:${PROXY_PORT}"
  wait_for_api_healthz "$base_api" &&
    smoke_http_get "$base_api/healthz" &&
    {
      if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_SMOKE_MODE:-ok}" = "fail-readyz" ]; then
        deploy_err '冒烟失败（桩 fail-readyz）'
        return 1
      fi
      smoke_http_get "$base_api/readyz"
    } &&
    smoke_http_get "$base_proxy/" &&
    smoke_static_js_from_home "$base_proxy"
}