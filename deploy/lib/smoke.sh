#!/usr/bin/env bash
# F-26 / F-28 / F-29：冒烟检查（含 healthz 等待、静态 JS、登录与 /auth/me）。

# 需要：API_PORT、PROXY_PORT；可选 SMOKE_CURL、SMOKE_HEALTHZ_MAX_WAIT、
# DEPLOY_SEED_CREDENTIALS_FILE、DEPLOY_REQUIRE_LOGIN_SMOKE。

if ! declare -f deploy_note >/dev/null 2>&1; then
  deploy_note() { printf '[冒烟] %s\n' "$*"; }
  deploy_err() { printf '[冒烟] %s\n' "$*" >&2; }
fi

SMOKE_JSON_TOOL=""

smoke_curl_bin() {
  printf '%s' "${SMOKE_CURL:-curl}"
}

smoke_credentials_file() {
  local base stub_cred
  if [ -n "${STUB_SERVER_ROOT:-}" ]; then
    stub_cred="${STUB_SERVER_ROOT}/opt/jianli/shared/credentials/demo-seed.json"
    if [ -f "$stub_cred" ]; then
      printf '%s' "$stub_cred"
      return 0
    fi
  fi
  base="${DEPLOY_BASE:-/opt/jianli}"
  printf '%s' "${DEPLOY_SEED_CREDENTIALS_FILE:-$base/shared/credentials/demo-seed.json}"
}

smoke_require_login() {
  [ "${DEPLOY_REQUIRE_LOGIN_SMOKE:-0}" = "1" ]
}

smoke_pick_json_tool() {
  if command -v jq >/dev/null 2>&1; then
    SMOKE_JSON_TOOL=jq
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    SMOKE_JSON_TOOL=node
    return 0
  fi
  SMOKE_JSON_TOOL=""
  return 1
}

# 从凭据文件提取 a_owner 登录 JSON 写到 stdout（不含日志）。
smoke_a_owner_login_json() {
  local cred_file=$1
  if [ "$SMOKE_JSON_TOOL" = node ]; then
    node -e '
const fs = require("node:fs");
const file = process.argv[1];
const doc = JSON.parse(fs.readFileSync(file, "utf8"));
const entry = (doc.accounts || []).find((a) => a && a.key === "a_owner");
if (!entry || typeof entry.phone !== "string" || typeof entry.password !== "string") {
  process.exit(2);
}
process.stdout.write(JSON.stringify({ phone: entry.phone, password: entry.password }));
' "$cred_file"
    return $?
  fi
  if [ "$SMOKE_JSON_TOOL" = jq ]; then
    jq -c '.accounts[] | select(.key == "a_owner") | {phone, password}' "$cred_file"
    return $?
  fi
  return 1
}

# 错误口令登录体：与 a_owner 同号、固定假口令（仅冒烟对比用，不进 curl argv）。
smoke_a_owner_bad_login_json() {
  local cred_file=$1
  if [ "$SMOKE_JSON_TOOL" = node ]; then
    node -e '
const fs = require("node:fs");
const file = process.argv[1];
const doc = JSON.parse(fs.readFileSync(file, "utf8"));
const entry = (doc.accounts || []).find((a) => a && a.key === "a_owner");
if (!entry || typeof entry.phone !== "string") {
  process.exit(2);
}
process.stdout.write(JSON.stringify({
  phone: entry.phone,
  password: "测试-口令-错误-仅冒烟",
}));
' "$cred_file"
    return $?
  fi
  if [ "$SMOKE_JSON_TOOL" = jq ]; then
    local phone
    phone=$(jq -r '.accounts[] | select(.key == "a_owner") | .phone' "$cred_file")
    if [ -z "$phone" ] || [ "$phone" = null ]; then
      return 1
    fi
    jq -nc --arg phone "$phone" '{phone:$phone, password:"测试-口令-错误-仅冒烟"}'
    return $?
  fi
  return 1
}

smoke_json_field_from_file() {
  local json_file=$1
  local expr=$2
  if [ "$SMOKE_JSON_TOOL" = node ]; then
    node -e '
const fs = require("node:fs");
const file = process.argv[1];
const expr = process.argv[2];
const doc = JSON.parse(fs.readFileSync(file, "utf8"));
let out;
if (expr === "token") {
  out = doc.token;
} else if (expr === "landing.path") {
  out = doc.landing && doc.landing.path;
} else if (expr === "code") {
  out = doc.code;
} else {
  process.exit(2);
}
if (typeof out !== "string" || out.length === 0) {
  process.exit(3);
}
process.stdout.write(out);
' "$json_file" "$expr"
    return $?
  fi
  if [ "$SMOKE_JSON_TOOL" = jq ]; then
    case "$expr" in
      token) jq -r '.token // empty' "$json_file" ;;
      landing.path) jq -r '.landing.path // empty' "$json_file" ;;
      code) jq -r '.code // empty' "$json_file" ;;
      *) return 1 ;;
    esac
    return $?
  fi
  return 1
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

smoke_curl_post_json() {
  local url=$1
  local body_file=$2
  local resp_file=$3
  local curl_bin
  local http_code
  curl_bin=$(smoke_curl_bin)
  http_code=$("$curl_bin" -sS -o "$resp_file" -w '%{http_code}' \
    -X POST -H 'Content-Type: application/json' --max-time 15 --data @"$body_file" "$url" 2>/dev/null || printf '000')
  printf '%s' "$http_code"
}

smoke_curl_get_bearer() {
  local url=$1
  local token=$2
  local resp_file=$3
  local curl_bin
  local http_code
  curl_bin=$(smoke_curl_bin)
  http_code=$("$curl_bin" -sS -o "$resp_file" -w '%{http_code}' \
    --max-time 15 -H "Authorization: Bearer ${token}" "$url" 2>/dev/null || printf '000')
  printf '%s' "$http_code"
}

smoke_login() {
  local base_proxy=$1
  local cred_file
  cred_file=$(smoke_credentials_file)
  if [ ! -f "$cred_file" ] && [ -n "${DEPLOY_BASE:-}" ] && [ -f "$DEPLOY_BASE/shared/credentials/demo-seed.json" ]; then
    cred_file="$DEPLOY_BASE/shared/credentials/demo-seed.json"
  fi

  if [ ! -f "$cred_file" ]; then
    if smoke_require_login; then
      deploy_err '冒烟失败：未找到演示凭据文件（--require-login-smoke）'
      return 1
    fi
    deploy_note '未找到演示凭据文件，跳过登录冒烟'
    return 0
  fi

  if ! smoke_pick_json_tool; then
    deploy_err '冒烟失败：目标机缺少 node 或 jq，无法读取凭据文件'
    return 1
  fi
  local login_url="${base_proxy}/api/auth/login"
  local me_url="${base_proxy}/api/auth/me"
  local body_file resp_file bad_body_file bad_resp
  local login_json bad_json http_code err_code landing smoke_token

  body_file=$(mktemp "${TMPDIR:-/tmp}/mengine-smoke-login-body.XXXXXX")
  resp_file=$(mktemp "${TMPDIR:-/tmp}/mengine-smoke-login-resp.XXXXXX")
  bad_body_file=$(mktemp "${TMPDIR:-/tmp}/mengine-smoke-bad-body.XXXXXX")
  bad_resp=$(mktemp "${TMPDIR:-/tmp}/mengine-smoke-bad-resp.XXXXXX")

  if ! smoke_a_owner_login_json "$cred_file" >"$body_file"; then
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err '冒烟失败：凭据文件缺少 a_owner 账号项'
    return 1
  fi

  http_code=$(smoke_curl_post_json "$login_url" "$body_file" "$resp_file")
  if [ "$http_code" != "200" ]; then
    err_code=$(smoke_json_field_from_file "$resp_file" code 2>/dev/null || true)
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err "冒烟失败：登录 HTTP ${http_code}（错误码：${err_code:-未知}）"
    return 1
  fi

  if ! smoke_token=$(smoke_json_field_from_file "$resp_file" token 2>/dev/null); then
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err '冒烟失败：登录响应缺少 token 字段'
    return 1
  fi

  http_code=$(smoke_curl_get_bearer "$me_url" "$smoke_token" "$resp_file")
  unset smoke_token
  if [ "$http_code" != "200" ]; then
    err_code=$(smoke_json_field_from_file "$resp_file" code 2>/dev/null || true)
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err "冒烟失败：/auth/me HTTP ${http_code}（错误码：${err_code:-未知}）"
    return 1
  fi

  if ! landing=$(smoke_json_field_from_file "$resp_file" 'landing.path' 2>/dev/null); then
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err '冒烟失败：/auth/me 响应缺少 landing.path'
    return 1
  fi
  if [ "$landing" != "/company/overview" ]; then
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err "冒烟失败：landing.path 不符（期望 /company/overview，实际 ${landing}）"
    return 1
  fi

  if ! smoke_a_owner_bad_login_json "$cred_file" >"$bad_body_file"; then
    rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
    deploy_err '冒烟失败：无法构造错误口令登录请求'
    return 1
  fi
  http_code=$(smoke_curl_post_json "$login_url" "$bad_body_file" "$bad_resp")
  err_code=$(smoke_json_field_from_file "$bad_resp" code 2>/dev/null || true)
  rm -f "$body_file" "$resp_file" "$bad_body_file" "$bad_resp"
  if [ "$http_code" != "401" ]; then
    deploy_err "冒烟失败：错误口令登录应返回 401（实际 ${http_code}，错误码：${err_code:-未知}）"
    return 1
  fi
  if [ "$err_code" != "INVALID_CREDENTIALS" ]; then
    deploy_err "冒烟失败：错误口令错误码应为 INVALID_CREDENTIALS（实际：${err_code:-未知}）"
    return 1
  fi

  deploy_note '登录冒烟通过（含错误口令 401）'
  return 0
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
    smoke_static_js_from_home "$base_proxy" &&
    smoke_login "$base_proxy"
}