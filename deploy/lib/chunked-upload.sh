#!/usr/bin/env bash
# F-60：发布文件上传。
#   默认：scp（经 retry_network 重试），行为与 F-26 一致。
#   弱网：设 DEPLOY_UPLOAD_CHUNK_KB（正整数 KB）后按块上传、核对远端大小、
#         已存在的正确分块跳过（续传），合并后比对 sha256。
# 首次部署事故：测试机只走中继（约 4–7 KB/s），超过约 0.5 MB 的单次 scp 会被远端断开，
# 而上传失败没有被发现；分块模式把大文件拆成小块，逐块核对，最终仍由远端发布脚本的
# sha256 校验兜底。

DEPLOY_CHUNK_RETRIES="${DEPLOY_CHUNK_RETRIES:-20}"
DEPLOY_CHUNK_RETRY_DELAY="${DEPLOY_CHUNK_RETRY_DELAY:-1}"
# 单次上传 ssh 调用的挂钟上限（秒）。测试机走中继，会出现连接不断开但不再传数据，
# 只靠 ConnectTimeout 会永久卡住，重试逻辑永远轮不到（第九批真实遇到）。
DEPLOY_CHUNK_TIMEOUT="${DEPLOY_CHUNK_TIMEOUT:-90}"

deploy_upload_ssh_timeout() {
  printf '%s' "${SSH_TIMEOUT:-10}"
}

# 校验 DEPLOY_CHUNK_TIMEOUT 为正整数（秒），合法时输出该值。
deploy_upload_chunk_timeout() {
  case "${DEPLOY_CHUNK_TIMEOUT:-}" in
    '' | *[!0-9]*)
      deploy_err "DEPLOY_CHUNK_TIMEOUT 必须是正整数（单位秒），当前：${DEPLOY_CHUNK_TIMEOUT:-未设置}"
      return 1
      ;;
  esac
  if [ "$DEPLOY_CHUNK_TIMEOUT" -le 0 ]; then
    deploy_err "DEPLOY_CHUNK_TIMEOUT 必须大于 0，当前：$DEPLOY_CHUNK_TIMEOUT"
    return 1
  fi
  printf '%s' "$DEPLOY_CHUNK_TIMEOUT"
}

# 所有分块相关远端命令都带 MENGINE_UPLOAD 标识（对真实 shell 是空操作，
# 测试桩据此识别上传类命令）；不使用 eval。
# 单次调用同时加保活（ServerAliveInterval/ServerAliveCountMax）与 wall clock 上限：
# 中继链路可能连接不断开但不再传数据，保活让 ssh 自己发现死连接，
# timeout 保证单次调用有界；超时按失败处理，进入该块的重试。
# 主机上没有 timeout 命令时退化为不包，只告警一次。
deploy_upload_ssh() {
  local host=$1
  local script=$2
  local limit
  local -a runner=()
  if ! limit=$(deploy_upload_chunk_timeout); then
    return 1
  fi
  if command -v timeout >/dev/null 2>&1; then
    runner=(timeout "$limit")
  elif [ -z "${DEPLOY_CHUNK_TIMEOUT_WARNED:-}" ]; then
    DEPLOY_CHUNK_TIMEOUT_WARNED=1
    deploy_warn "缺少 timeout 命令：单次上传 ssh 调用不加超时（DEPLOY_CHUNK_TIMEOUT=${limit}s 不生效），仅依赖 ServerAlive 保活"
  fi
  "${runner[@]+"${runner[@]}"}" ssh -o BatchMode=yes -o ConnectTimeout="$(deploy_upload_ssh_timeout)" \
    -o ServerAliveInterval=5 -o ServerAliveCountMax=3 \
    -o StrictHostKeyChecking=yes "$host" "$script"
}

deploy_upload_local_sha256() {
  local file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    deploy_err '缺少 sha256sum / shasum，无法校验上传结果'
    return 1
  fi
}

deploy_upload_remote_size() {
  local host=$1
  local part=$2
  local q
  q=$(printf '%q' "$part")
  deploy_upload_ssh "$host" ": \"MENGINE_UPLOAD=chunk\"
if [ -f $q ]; then stat -c %s $q; else echo missing; fi"
}

deploy_upload_remote_sha256() {
  local host=$1
  local remote_path=$2
  local q script
  q=$(printf '%q' "$remote_path")
  script=$(printf ': "MENGINE_UPLOAD=chunk"\nif command -v sha256sum >/dev/null 2>&1; then\n  sha256sum %s | awk %s\nelif command -v shasum >/dev/null 2>&1; then\n  shasum -a 256 %s | awk %s\nelse\n  echo __NO_SHA_TOOL__\nfi' \
    "$q" "'{print \$1}'" "$q" "'{print \$1}'")
  deploy_upload_ssh "$host" "$script"
}

# 尽力删除远端残留分块与临时合并文件；失败只告警（由调用方返回非 0）。
deploy_upload_cleanup_parts() {
  local host=$1
  shift
  local script=': "MENGINE_UPLOAD=chunk"
rm -f'
  local path
  for path in "$@"; do
    script+=" $(printf '%q' "$path")"
  done
  if ! deploy_upload_ssh "$host" "$script" >/dev/null 2>&1; then
    deploy_warn "清理远端上传残留失败，请在服务器上手动删除：$*"
    return 1
  fi
  return 0
}

# 上传一个分块：写入 <远端>.partNNNNN，并核对远端大小。
# 参数：本地文件 主机 分块远端路径 序号 分块字节数 期望字节数
deploy_upload_chunk_once() {
  local local_file=$1
  local host=$2
  local part=$3
  local index=$4
  local chunk_bytes=$5
  local expected=$6
  local skip q script reported rc=0
  skip=$((index - 1))
  q=$(printf '%q' "$part")
  script=$(printf ': "MENGINE_UPLOAD=chunk"\ncat > %s && stat -c %%s %s' "$q" "$q")
  # dd 只读本地文件的第 index 块；通过标准输入交给远端 cat，路径不进命令行以外的地方。
  reported=$(dd if="$local_file" bs="$chunk_bytes" skip="$skip" count=1 2>/dev/null |
    deploy_upload_ssh "$host" "$script") || rc=$?
  if [ "$rc" -ne 0 ]; then
    return "$rc"
  fi
  reported=${reported//$'\r'/}
  reported=${reported//$'\n'/}
  if [ "$reported" != "$expected" ]; then
    deploy_warn "第 $index 块写入后远端大小 ${reported:-空} 字节，期望 $expected 字节"
    return 1
  fi
  return 0
}

# 远端合并分块：cat part* > tmp && mv tmp 目标 && rm -f part*
deploy_upload_merge_parts() {
  local host=$1
  local remote_path=$2
  local tmp_path=$3
  shift 3
  local qremote qtmp script path
  qremote=$(printf '%q' "$remote_path")
  qtmp=$(printf '%q' "$tmp_path")
  script=': "MENGINE_UPLOAD=chunk"
cat'
  for path in "$@"; do
    script+=" $(printf '%q' "$path")"
  done
  script+=$(printf ' > %s && mv %s %s && rm -f' "$qtmp" "$qtmp" "$qremote")
  for path in "$@"; do
    script+=" $(printf '%q' "$path")"
  done
  deploy_upload_ssh "$host" "$script" >/dev/null
}

deploy_upload_file_chunked() {
  local local_file=$1
  local host=$2
  local remote_path=$3
  local chunk_bytes total count index offset expected tmp_path
  local rc attempt reported_sha local_sha
  local -a parts=()

  chunk_bytes=$((DEPLOY_UPLOAD_CHUNK_KB * 1024))
  total=$(wc -c <"$local_file")
  total=${total//[!0-9]/}
  count=$(((total + chunk_bytes - 1) / chunk_bytes))
  if [ "$count" -lt 1 ]; then
    count=1
  fi
  tmp_path="$remote_path.parttmp"

  for index in $(seq 1 "$count"); do
    offset=$(((index - 1) * chunk_bytes))
    parts+=("$(printf '%s.part%05d' "$remote_path" "$index")")
    expected=$chunk_bytes
    if [ $((offset + expected)) -gt "$total" ]; then
      expected=$((total - offset))
    fi
    # 续传：远端已有且大小正确的分块直接跳过。
    if [ "$(deploy_upload_remote_size "$host" "${parts[index - 1]}" 2>/dev/null || echo missing)" = "$expected" ]; then
      continue
    fi

    attempt=0
    rc=1
    while [ "$attempt" -lt "$DEPLOY_CHUNK_RETRIES" ]; do
      attempt=$((attempt + 1))
      rc=0
      deploy_upload_chunk_once "$local_file" "$host" "${parts[index - 1]}" \
        "$index" "$chunk_bytes" "$expected" || rc=$?
      if [ "$rc" -eq 0 ]; then
        break
      fi
      if [ "$attempt" -lt "$DEPLOY_CHUNK_RETRIES" ]; then
        deploy_warn "分块 $index/$count 上传失败（尝试 $attempt/$DEPLOY_CHUNK_RETRIES），${DEPLOY_CHUNK_RETRY_DELAY}s 后重试…"
        sleep "$DEPLOY_CHUNK_RETRY_DELAY"
      fi
    done
    if [ "$rc" -ne 0 ]; then
      deploy_err "上传失败：$(basename -- "$local_file") 第 $index/$count 块（期望 $expected 字节）"
      deploy_upload_cleanup_parts "$host" "${parts[@]}" "$tmp_path" || true
      return 1
    fi
  done

  if ! deploy_upload_merge_parts "$host" "$remote_path" "$tmp_path" "${parts[@]}"; then
    deploy_err "上传失败：$(basename -- "$local_file") 远端合并分块失败"
    deploy_upload_cleanup_parts "$host" "${parts[@]}" "$tmp_path" || true
    return 1
  fi

  reported_sha=$(deploy_upload_remote_sha256 "$host" "$remote_path") || reported_sha=''
  reported_sha=${reported_sha//$'\r'/}
  reported_sha=${reported_sha//$'\n'/}
  if [ "$reported_sha" = '__NO_SHA_TOOL__' ] || [ -z "$reported_sha" ]; then
    deploy_err '上传失败：远端缺少 sha256sum / shasum，无法校验合并结果'
    deploy_upload_cleanup_parts "$host" "$tmp_path" "$remote_path" || true
    return 1
  fi
  if ! local_sha=$(deploy_upload_local_sha256 "$local_file"); then
    deploy_upload_cleanup_parts "$host" "$tmp_path" "$remote_path" || true
    return 1
  fi
  if [ "$reported_sha" != "$local_sha" ]; then
    deploy_err "上传失败：$(basename -- "$local_file") 合并后 sha256 不一致（远端 $reported_sha，本地 $local_sha）"
    deploy_upload_cleanup_parts "$host" "$tmp_path" "$remote_path" || true
    return 1
  fi
  return 0
}

# deploy_upload_file <本地文件> <主机别名> <远端绝对路径>
# 远端路径只允许写在 assert_deploy_path_allowed 放行的目录（沿用 BASE 路径校验）。
deploy_upload_file() {
  local local_file=$1
  local host=$2
  local remote_path=$3
  local retries

  if [ ! -f "$local_file" ]; then
    deploy_err "上传失败：本地文件不存在：$local_file"
    return 1
  fi
  if [ -z "$host" ] || [ -z "$remote_path" ]; then
    deploy_err '上传失败：主机别名或远端路径为空'
    return 1
  fi
  assert_deploy_path_allowed "$remote_path" '上传目标' || return 1

  if [ -z "${DEPLOY_UPLOAD_CHUNK_KB:-}" ]; then
    if ! retry_network scp "$local_file" "$host:$remote_path"; then
      deploy_err "上传失败：$(basename -- "$local_file") -> $remote_path（scp）"
      return 1
    fi
    return 0
  fi

  case "$DEPLOY_UPLOAD_CHUNK_KB" in
    '' | *[!0-9]*)
      deploy_err "DEPLOY_UPLOAD_CHUNK_KB 必须是正整数（单位 KB），当前：$DEPLOY_UPLOAD_CHUNK_KB"
      return 1
      ;;
  esac
  if [ "$DEPLOY_UPLOAD_CHUNK_KB" -le 0 ]; then
    deploy_err "DEPLOY_UPLOAD_CHUNK_KB 必须大于 0，当前：$DEPLOY_UPLOAD_CHUNK_KB"
    return 1
  fi
  retries=$DEPLOY_CHUNK_RETRIES
  case "$retries" in
    '' | *[!0-9]* | 0)
      deploy_err "DEPLOY_CHUNK_RETRIES 必须是正整数，当前：$retries"
      return 1
      ;;
  esac
  # 非法超时值在发起上传前就拒绝，避免每块都失败一次才报错。
  if ! deploy_upload_chunk_timeout >/dev/null; then
    return 1
  fi

  deploy_upload_file_chunked "$local_file" "$host" "$remote_path"
}