#!/usr/bin/env bash
# F-26：deploy-test.sh 正式发布分支（本机编排）。

# 依赖 deploy-test.sh 已定义的变量：HOST、BASE、COMMIT、OUTPUT_DIR、FAILURES 等。

DEPLOY_POLL_ATTEMPTS="${DEPLOY_POLL_ATTEMPTS:-90}"
DEPLOY_POLL_INTERVAL="${DEPLOY_POLL_INTERVAL:-2}"

deploy_remote_marker() {
  printf ': "MENGINE_REMOTE=exec"\n'
}

remote_deploy_payload() {
  local artifact_path=$1
  local sha=$2
  local seed_flag=$3
  local force_flag=$4
  local status_file=$5
  local remote_sh extra
  remote_sh="$BASE/shared/remote-deploy.sh"
  extra=''
  if [ "$seed_flag" -eq 1 ]; then
    extra+=' --seed'
  fi
  if [ "$force_flag" -eq 1 ]; then
    extra+=' --force'
  fi
  printf '( bash %q --artifact %q --commit %q --sha256 %q%s ); ec=$?; echo "$ec" > %q; exit "$ec"' \
    "$remote_sh" "$artifact_path" "$COMMIT" "$sha" "$extra" "$status_file"
}

upload_release_files() {
  local bundle=$1
  local sha_file=$2
  local remote_incoming="$BASE/incoming"
  local remote_shared="$BASE/shared"
  local remote_lib="$remote_shared/lib"
  assert_deploy_path_allowed "$remote_incoming" || return 1
  assert_deploy_path_allowed "$remote_shared" || return 1
  retry_network scp "$bundle" "$HOST:${remote_incoming}/$(basename -- "$bundle")"
  retry_network scp "$sha_file" "$HOST:${remote_incoming}/$(basename -- "$sha_file")"
  retry_network scp "$SCRIPT_DIR/remote-deploy.sh" "$HOST:$remote_shared/remote-deploy.sh"
  retry_network scp "$SCRIPT_DIR/lib/common.sh" "$HOST:$remote_lib/common.sh"
  retry_network scp "$SCRIPT_DIR/lib/smoke.sh" "$HOST:$remote_lib/smoke.sh"
  retry_network scp "$SCRIPT_DIR/lib/flock.sh" "$HOST:$remote_lib/flock.sh"
  retry_network scp "$SCRIPT_DIR/lib/release-layout.sh" "$HOST:$remote_lib/release-layout.sh"
}

check_remote_ports_release() {
  local output ports
  if ! output=$(probe_ports); then
    record_failure "读取服务器监听端口失败"
    return 0
  fi
  if grep -q '__NO_PORT_TOOL__' <<<"$output"; then
    record_failure "服务器上既没有 ss 也没有 netstat，无法做端口检查"
    return 0
  fi
  ports=$(printf '%s\n' "$output" | extract_listening_ports)
  if port_listed "$ports" "$API_PORT"; then
    note "API 端口 $API_PORT 已在监听（发布模式预期）"
  else
    record_failure "API 端口 $API_PORT 未监听，服务可能未初始化"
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
      *) : ;;
    esac
  done <<<"$output"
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
  local unit status_file payload qf poll_rc=0
  unit="jianli-deploy-$(date +%s)"
  status_file="$BASE/deploy-logs/${unit}.exit"
  qf=$(printf '%q' "$status_file")
  payload=$(remote_deploy_payload "$artifact_path" "$sha" "$DO_SEED" "$DO_FORCE" "$status_file")
  set +e
  ssh -o BatchMode=yes -o ConnectTimeout="$SSH_TIMEOUT" -o StrictHostKeyChecking=yes "$HOST" \
    "$(deploy_remote_marker)
systemd-run --unit=$(printf '%q' "$unit") --scope --quiet --no-block bash -c $(printf '%q' "$payload") &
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
  if [ "$poll_rc" -eq 125 ] || [ "$poll_rc" -eq 255 ]; then
    deploy_err '轮询远端发布状态超时'
  else
    deploy_err "远端发布退出码 $poll_rc"
  fi
  return 1
}

run_deploy_release() {
  export DEPLOY_LOG_TAG='发布'
  # shellcheck source=lib/common.sh
  source "$SCRIPT_DIR/lib/common.sh"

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
  check_packaging_tools
  if [ "$DO_BUILD" -ne 1 ]; then
    check_artifacts
  fi

  if check_remote_host; then
    check_remote_env_keys
    check_remote_dirs_release
    check_remote_ports_release
    check_remote_container_release
  fi

  if [ "$FAILURES" -ne 0 ]; then
    err "发布预检未通过"
    return 1
  fi

  if [ "$DO_BUILD" -eq 1 ]; then
    note "本地构建：pnpm build"
    (cd "$REPO_ROOT" && pnpm build)
    check_artifacts
    if [ "$FAILURES" -ne 0 ]; then
      err "构建后仍缺少产物"
      return 1
    fi
  fi

  local pkg_info bundle sha
  pkg_info=$(package_and_report 2>"$TMP_WORK/release-notes.txt")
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