#!/usr/bin/env bash
# F-26：deploy-test.sh 正式发布分支（本机编排）。

# 依赖 deploy-test.sh 已定义的变量：HOST、BASE、COMMIT、OUTPUT_DIR、FAILURES 等。

# F-60：上传统一走 deploy_upload_file（默认 scp；可设 DEPLOY_UPLOAD_CHUNK_KB 分块续传）。
# shellcheck source=lib/chunked-upload.sh
source "$SCRIPT_DIR/lib/chunked-upload.sh"

# 默认约 40 分钟（1200 × 2s）；可通过 DEPLOY_POLL_ATTEMPTS / DEPLOY_POLL_INTERVAL 覆盖。
DEPLOY_POLL_ATTEMPTS="${DEPLOY_POLL_ATTEMPTS:-1200}"
DEPLOY_POLL_INTERVAL="${DEPLOY_POLL_INTERVAL:-2}"
DEPLOY_REMOTE_PATH="${DEPLOY_REMOTE_PATH:-/opt/jianli/runtime/bin:/usr/sbin:/usr/bin:/sbin:/bin}"

deploy_remote_marker() {
  printf ': "MENGINE_REMOTE=exec"\n'
}

remote_script_version_dir() {
  printf '%s/shared/scripts/%s' "$BASE" "${COMMIT:0:12}"
}

remote_deploy_sh_path() {
  printf '%s/remote-deploy.sh' "$(remote_script_version_dir)"
}

remote_deploy_payload() {
  local artifact_path=$1
  local sha=$2
  local seed_flag=$3
  local force_flag=$4
  local require_login_flag=$5
  local status_file=$6
  local remote_sh extra env_prefix
  remote_sh=$(remote_deploy_sh_path)
  extra=''
  if [ "$seed_flag" -eq 1 ]; then
    extra+=' --seed'
  fi
  if [ "$force_flag" -eq 1 ]; then
    extra+=' --force'
  fi
  if [ "$require_login_flag" -eq 1 ]; then
    extra+=' --require-login-smoke'
  fi
  env_prefix=${DEPLOY_REMOTE_EXEC_PREFIX:-}
  if [ -z "$env_prefix" ]; then
    env_prefix=$(printf 'export PATH=%q; export DEPLOY_RUNTIME_BIN=%q; ' \
      "$DEPLOY_REMOTE_PATH" "$BASE/runtime/bin")
  fi
  printf '(%s bash %q --artifact %q --commit %q --sha256 %q%s ); ec=$?; echo "$ec" > %q; exit "$ec"' \
    "$env_prefix" "$remote_sh" "$artifact_path" "$COMMIT" "$sha" "$extra" "$status_file"
}

prepare_remote_script_dirs() {
  local ver_dir
  ver_dir=$(remote_script_version_dir)
  local qdir qlib qtools
  qdir=$(printf '%q' "$ver_dir")
  qlib=$(printf '%q' "$ver_dir/lib")
  ssh -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" -o StrictHostKeyChecking=yes "$HOST" \
    "$(deploy_remote_marker)
mkdir -p $qlib" || return 1
}

upload_release_files() {
  local bundle=$1
  local sha_file=$2
  local remote_incoming="$BASE/incoming"
  local ver_dir
  ver_dir=$(remote_script_version_dir)
  local remote_lib="$ver_dir/lib"
  assert_deploy_path_allowed "$remote_incoming" || return 1
  assert_deploy_path_allowed "$ver_dir" || return 1
  if ! prepare_remote_script_dirs; then
    deploy_err '无法在服务器上创建版本化脚本目录'
    return 1
  fi
  # 每一个上传都单独检查返回值：失败立即中止，绝不再触发远端部署（F-60）。
  local bundle_name sha_name
  bundle_name=$(basename -- "$bundle")
  sha_name=$(basename -- "$sha_file")
  if ! deploy_upload_file "$bundle" "$HOST" "$remote_incoming/$bundle_name"; then
    deploy_err "上传失败：安装包 $bundle_name；已中止，未执行远端部署"
    return 1
  fi
  if ! deploy_upload_file "$sha_file" "$HOST" "$remote_incoming/$sha_name"; then
    deploy_err "上传失败：sha256 校验文件 $sha_name；已中止，未执行远端部署"
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/remote-deploy.sh" "$HOST" "$(remote_deploy_sh_path)"; then
    deploy_err '上传失败：remote-deploy.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/common.sh" "$HOST" "$remote_lib/common.sh"; then
    deploy_err '上传失败：lib/common.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/smoke.sh" "$HOST" "$remote_lib/smoke.sh"; then
    deploy_err '上传失败：lib/smoke.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/flock.sh" "$HOST" "$remote_lib/flock.sh"; then
    deploy_err '上传失败：lib/flock.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/release-layout.sh" "$HOST" "$remote_lib/release-layout.sh"; then
    deploy_err '上传失败：lib/release-layout.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/current-link.sh" "$HOST" "$remote_lib/current-link.sh"; then
    deploy_err '上传失败：lib/current-link.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/prisma-migrate.sh" "$HOST" "$remote_lib/prisma-migrate.sh"; then
    deploy_err '上传失败：lib/prisma-migrate.sh；已中止，未执行远端部署'
    return 1
  fi
  if ! deploy_upload_file "$SCRIPT_DIR/lib/db-constants.sh" "$HOST" "$remote_lib/db-constants.sh"; then
    deploy_err '上传失败：lib/db-constants.sh；已中止，未执行远端部署'
    return 1
  fi
}

check_remote_dirs_release() {
  local output line
  if ! output=$(probe_dirs); then
    record_failure "读取服务器目录状态失败"
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      base=dir) note "部署根目录 $BASE 已存在" ;;
      base=missing | base=other) record_failure "发布需要已初始化的部署根目录 $BASE" ;;
      data=dir) note "数据目录 $DATA 已存在" ;;
      data=missing | data=other) record_failure "发布需要数据目录 $DATA" ;;
      incoming=dir) note "incoming 目录已存在" ;;
      incoming=missing | incoming=other) record_failure "发布需要 $BASE/incoming（init-server）" ;;
      releases=dir) note "releases 目录已存在" ;;
      releases=missing | releases=other) record_failure "发布需要 $BASE/releases" ;;
      backups=dir) note "backups 目录已存在" ;;
      backups=missing | backups=other) record_failure "发布需要 $BASE/backups" ;;
      deploy_logs=dir) note "deploy-logs 目录已存在" ;;
      deploy_logs=missing | deploy_logs=other) record_failure "发布需要 $BASE/deploy-logs" ;;
      shared_lib=dir) note "shared/lib 目录已存在" ;;
      shared_lib=missing | shared_lib=other) record_failure "发布需要 $BASE/shared/lib" ;;
      shared_scripts=dir) note "shared/scripts 目录已存在" ;;
      shared_scripts=missing | shared_scripts=other) record_failure "发布需要 $BASE/shared/scripts" ;;
      *) : ;;
    esac
  done <<<"$output"
}

check_remote_ports_release() {
  local output ports current_kind api_unit
  if ! output=$(probe_ports); then
    record_failure "读取服务器监听端口失败"
    return 0
  fi
  if grep -q '__NO_PORT_TOOL__' <<<"$output"; then
    record_failure "服务器上既没有 ss 也没有 netstat，无法做端口检查"
    return 0
  fi
  ports=$(printf '%s\n' "$output" | extract_listening_ports)
  current_kind=$(probe_current_kind 2>/dev/null || echo unknown)
  if port_listed "$ports" "$API_PORT"; then
    note "API 端口 $API_PORT 已在监听（发布模式预期）"
  elif [ "$current_kind" != "symlink" ]; then
    warn "API 端口 $API_PORT 未监听（首发 current 非软链，仅警告）"
    if ! api_unit=$(probe_jianli_api_unit); then
      record_failure "无法读取 jianli-api systemd 单元状态"
    else
      api_unit=${api_unit//$'\r'/}
      api_unit=${api_unit//$'\n'/}
      if [ -z "$api_unit" ]; then
        record_failure '首发预检失败：jianli-api 探针无输出（远端命令可能未执行）'
      fi
      case "$api_unit" in
        enabled)
          note 'jianli-api 单元存在且已 enable'
          ;;
        missing)
          record_failure '首发预检失败：jianli-api.service 不存在'
          ;;
        disabled | static | *)
          record_failure "首发预检失败：jianli-api 未 enable（当前：${api_unit:-未知}）"
          ;;
      esac
    fi
  else
    record_failure "API 端口 $API_PORT 未监听，服务可能未运行"
  fi
  if port_listed "$ports" "$PROXY_PORT"; then
    note "代理端口 $PROXY_PORT 已在监听"
  else
    record_failure "代理端口 $PROXY_PORT 未监听"
  fi
  if ! port_listed "$ports" "$DB_PORT"; then
    record_failure "数据库端口 $DB_PORT 未监听"
  else
    note "数据库端口 $DB_PORT 已在监听"
  fi
}

check_remote_container_release() {
  local output
  if ! output=$(probe_container); then
    record_failure "读取数据库容器状态失败"
    return 0
  fi
  case "$output" in
    container=running) note "数据库容器 $DB_CONTAINER 正在运行" ;;
    *) record_failure "发布需要数据库容器 $DB_CONTAINER 处于运行状态（当前：$output）" ;;
  esac
}

invoke_remote_via_systemd() {
  local artifact_path=$1
  local sha=$2
  local unit status_file payload qf log_file poll_rc=0
  unit="jianli-deploy-$(date +%s)"
  status_file="$BASE/deploy-logs/${unit}.exit"
  log_file="$BASE/deploy-logs/${unit}.log"
  qf=$(printf '%q' "$status_file")
  payload=$(remote_deploy_payload "$artifact_path" "$sha" "$DO_SEED" "$DO_FORCE" "${DO_REQUIRE_LOGIN_SMOKE:-0}" "$status_file")
  set +e
  local qlf qpid
  qlf=$(printf '%q' "$log_file")
  ssh -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" -o StrictHostKeyChecking=yes "$HOST" \
    "$(deploy_remote_marker)
set +e
systemd-run --unit=$(printf '%q' "$unit") --quiet --no-block \
  --property=StandardOutput=append:${qlf} \
  --property=StandardError=append:${qlf} \
  bash -c $(printf '%q' "$payload")
sr=\$?
if [ \"\$sr\" -ne 0 ]; then
  echo \"systemd-run 启动失败，退出码 \$sr\" >&2
  exit \"\$sr\"
fi
for i in \$(seq 1 ${DEPLOY_POLL_ATTEMPTS}); do
  if [ -f ${qf} ] && [ -s ${qf} ]; then
    IFS= read -r ec <${qf} || ec=
    case \"\$ec\" in
      ''|*[!0-9]*) ;;
      *) exit \"\$ec\" ;;
    esac
  fi
  sleep ${DEPLOY_POLL_INTERVAL}
done
exit 125"
  poll_rc=$?
  set -e
  if [ "$poll_rc" -eq 0 ]; then
    return 0
  fi
  tail_remote_log_snippet "$log_file" || true
  if [ "$poll_rc" -eq 125 ] || [ "$poll_rc" -eq 255 ]; then
    deploy_err "远端发布状态未知：单元 ${unit}，日志 ${log_file}，退出文件 ${status_file}"
  else
    deploy_err "远端发布退出码 $poll_rc（单元 ${unit}，日志 ${log_file}）"
  fi
  return 1
}

tail_remote_log_snippet() {
  local log_file=$1
  local tail_out
  if ! tail_out=$(ssh -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" -o StrictHostKeyChecking=yes "$HOST" \
    "$(deploy_remote_marker)
if [ -f $(printf '%q' "$log_file") ]; then tail -n 40 $(printf '%q' "$log_file"); else echo '(日志文件不存在)'; fi" 2>/dev/null); then
    return 1
  fi
  deploy_err '远端日志尾部：'
  while IFS= read -r line || [ -n "$line" ]; do
  deploy_err "  | $line"
  done <<<"$tail_out"
  return 0
}

run_deploy_release() {
  export DEPLOY_LOG_TAG='发布'
  # shellcheck source=lib/common.sh
  source "$SCRIPT_DIR/lib/common.sh"

  if [ "$DB_CONTAINER" != "jianli-postgres" ]; then
    err "不允许的数据库容器：$DB_CONTAINER"
    return 1
  fi

  if ! require_commands; then
    err "缺少必需命令"
    return 1
  fi
  if ! command -v scp >/dev/null 2>&1; then
    err "缺少 scp"
    return 1
  fi
  check_host_alias
  check_base_layout
  check_version
  if ! resolve_package_source_root; then
    err "无法解析打包源"
    return 1
  fi
  check_packaging_tools
  if [ "$DO_BUILD" -ne 1 ]; then
    check_artifacts
  fi

  if check_remote_host; then
    check_remote_env_keys
    check_remote_dirs_release
    check_remote_ports_release
    check_remote_container_release
    check_remote_smoke_json_tool
  fi

  if [ "$FAILURES" -ne 0 ]; then
    err "发布预检未通过"
    return 1
  fi

  if [ "$DO_BUILD" -eq 1 ] && [ "${PKG_SOURCE_ROOT:-}" = "$REPO_ROOT" ]; then
    note "本地构建：pnpm build"
    (cd "$PKG_SOURCE_ROOT" && pnpm build)
    check_artifacts "$PKG_SOURCE_ROOT"
    if [ "$FAILURES" -ne 0 ]; then
      err "构建后仍缺少产物"
      return 1
    fi
  fi

  local pkg_info bundle sha
  if ! package_and_report >"$TMP_WORK/pkg-info.txt" 2>"$TMP_WORK/release-notes.txt"; then
    err "打包失败"
    return 1
  fi
  pkg_info=$(cat "$TMP_WORK/pkg-info.txt")
  bundle=$(printf '%s\n' "$pkg_info" | awk -F= '/^package=/{print $2}')
  sha=$(printf '%s\n' "$pkg_info" | awk -F= '/^sha256=/{print $2}')
  local remote_artifact
  remote_artifact="$BASE/incoming/$(basename -- "$bundle")"

  if ! upload_release_files "$bundle" "$bundle.sha256"; then
    err "上传失败"
    return 1
  fi

  if ! invoke_remote_via_systemd "$remote_artifact" "$sha"; then
    err "远端发布失败"
    return 1
  fi

  note "发布完成：$COMMIT"
  return 0
}