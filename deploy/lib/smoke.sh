#!/usr/bin/env bash
# F-26：冒烟检查（不含账号密码；只测健康、就绪、代理首页与静态资源）。

# 需要：API_PORT、PROXY_PORT；可选 SMOKE_CURL（测试桩可覆盖）。

if ! declare -f deploy_note >/dev/null 2>&1; then
  deploy_note() { printf '[冒烟] %s\n' "$*"; }
  deploy_err() { printf '[冒烟] %s\n' "$*" >&2; }
fi

smoke_http_get() {
  local url=$1
  local curl_bin=${SMOKE_CURL:-curl}
  if ! "$curl_bin" -fsS -o /dev/null "$url"; then
    deploy_err "冒烟失败：GET $url 未返回 200"
    return 1
  fi
  deploy_note "冒烟通过：$url"
  return 0
}

run_smoke_checks() {
  if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_SMOKE_MODE:-ok}" = "fail-all" ]; then
    deploy_err '冒烟失败（桩 fail-all）'
    return 1
  fi
  local base_api="http://127.0.0.1:${API_PORT}"
  local base_proxy="http://127.0.0.1:${PROXY_PORT}"
  smoke_http_get "$base_api/healthz" &&
    {
      if [ -n "${STUB_SERVER_ROOT:-}" ] && [ "${STUB_SMOKE_MODE:-ok}" = "fail-readyz" ]; then
        deploy_err '冒烟失败（桩 fail-readyz）'
        return 1
      fi
      smoke_http_get "$base_api/readyz"
    } &&
    smoke_http_get "$base_proxy/" &&
    {
      smoke_http_get "$base_proxy/assets/index.html" ||
      smoke_http_get "$base_proxy/index.html"
    }
}