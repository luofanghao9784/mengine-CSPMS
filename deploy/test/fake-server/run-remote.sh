#!/usr/bin/env bash
# 在桩服务器根目录上执行远端 bash 脚本（供 fake-ssh 调用）。

set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEPLOY_TEST_DIR=$(cd "$HERE/.." && pwd)
FAKE_BIN="$DEPLOY_TEST_DIR/fake-bin"
FAKE_SYSTEMD="$DEPLOY_TEST_DIR/fake-systemd-run"
# shellcheck source=../lib/jianli-path-stub-map.sh
source "$HERE/../lib/jianli-path-stub-map.sh"

ROOT="${STUB_SERVER_ROOT:?}"
export STUB_SERVER_ROOT="$ROOT"
export DEPLOY_BASE="${DEPLOY_BASE:-$ROOT/opt/jianli}"
export BASE="$DEPLOY_BASE"
export DEPLOY_DATA="$DEPLOY_BASE/data"
export DEPLOY_ENV_FILE="$DEPLOY_BASE/shared/.env"
export PATH="$FAKE_BIN:$FAKE_SYSTEMD:$PATH"
export SMOKE_CURL="$FAKE_BIN/curl"
export STUB_PENDING_MIGRATIONS="${STUB_PENDING_MIGRATIONS:-0}"
export STUB_OMIT_PRISMA_PROD="${STUB_OMIT_PRISMA_PROD:-0}"
export STUB_SMOKE_MODE="${STUB_SMOKE_MODE:-ok}"
export STUB_MIGRATE_FAIL="${STUB_MIGRATE_FAIL:-0}"
export STUB_MIGRATE_QUERY_FAIL="${STUB_MIGRATE_QUERY_FAIL:-0}"
export STUB_DEPLOY_LOCK_HELD="${STUB_DEPLOY_LOCK_HELD:-0}"
export STUB_CONTAINER="${STUB_CONTAINER:-running}"
export DEPLOY_LOCK_FILE="${DEPLOY_LOCK_FILE:-$STUB_SERVER_ROOT/var/lib/jianli/deploy.lock}"

SCRIPT=$1
shift || true
SCRIPT=$(_stub_map_jianli_paths "$SCRIPT" "$DEPLOY_BASE")
path_prefix="export PATH=$(printf '%q' "$PATH");"
stub_exports="export STUB_PENDING_MIGRATIONS=$(printf '%q' "${STUB_PENDING_MIGRATIONS:-0}");"
stub_exports+="export STUB_SMOKE_MODE=$(printf '%q' "${STUB_SMOKE_MODE:-ok}");"
stub_exports+="export STUB_MIGRATE_FAIL=$(printf '%q' "${STUB_MIGRATE_FAIL:-0}");"
stub_exports+="export STUB_MIGRATE_QUERY_FAIL=$(printf '%q' "${STUB_MIGRATE_QUERY_FAIL:-0}");"
stub_exports+="export STUB_DEPLOY_LOCK_HELD=$(printf '%q' "${STUB_DEPLOY_LOCK_HELD:-0}");"
stub_exports+="export STUB_SYSTEMCTL_FAIL_START=$(printf '%q' "${STUB_SYSTEMCTL_FAIL_START:-0}");"
stub_exports+="export STUB_CONTAINER=$(printf '%q' "${STUB_CONTAINER:-running}");"
stub_exports+="export DEPLOY_LOCK_FILE=$(printf '%q' "${DEPLOY_LOCK_FILE}");"
stub_exports+="export STUB_SERVER_ROOT=$(printf '%q' "$STUB_SERVER_ROOT");"
stub_exports+="export DEPLOY_BASE=$(printf '%q' "$DEPLOY_BASE");"
stub_exports+="export DEPLOY_ENV_FILE=$(printf '%q' "$DEPLOY_ENV_FILE");"
stub_exports+="export SMOKE_CURL=$(printf '%q' "$SMOKE_CURL");"
stub_exports+="export STUB_FAIL_SHA=$(printf '%q' "${STUB_FAIL_SHA:-0}");"
stub_exports+="export STUB_OMIT_PRISMA_PROD=$(printf '%q' "${STUB_OMIT_PRISMA_PROD:-0}");"
stub_exports+="export STUB_PSQL_FAIL=$(printf '%q' "${STUB_PSQL_FAIL:-0}");"
stub_exports+="export STUB_API_DELAY=$(printf '%q' "${STUB_API_DELAY:-0}");"
stub_exports+="export STUB_HEALTHZ_AVAILABLE_AFTER=$(printf '%q' "${STUB_HEALTHZ_AVAILABLE_AFTER:-}");"
stub_exports+="export SMOKE_HEALTHZ_MAX_WAIT=$(printf '%q' "${SMOKE_HEALTHZ_MAX_WAIT:-5}");"
stub_exports+="export DEPLOY_RUNTIME_BIN=$(printf '%q' "$DEPLOY_BASE/runtime/bin");"
stub_exports+="export STUB_LOGIN_SMOKE_MODE=$(printf '%q' "${STUB_LOGIN_SMOKE_MODE:-ok}");"
_require_login_smoke="${DEPLOY_REQUIRE_LOGIN_SMOKE:-${DO_REQUIRE_LOGIN_SMOKE:-1}}"
stub_exports+="export DEPLOY_REQUIRE_LOGIN_SMOKE=$(printf '%q' "$_require_login_smoke");"
_seed_cred_default="${DEPLOY_BASE}/shared/credentials/demo-seed.json"
stub_exports+="export DEPLOY_SEED_CREDENTIALS_FILE=$(printf '%q' "${DEPLOY_SEED_CREDENTIALS_FILE:-$_seed_cred_default}");"
stub_exports+="export STUB_CURL_ARGV_LOG=$(printf '%q' "${STUB_CURL_ARGV_LOG:-$DEPLOY_BASE/.stub-curl-argv.log}");"
SCRIPT="${path_prefix}${stub_exports}${SCRIPT}"

unset CURL_STUB_START_TS

# 目录必须由 init_stub_server / init-server 预先创建（桩不自动补全发布目录树）
if [ ! -f "$DEPLOY_ENV_FILE" ]; then
  cat >"$DEPLOY_ENV_FILE" <<'ENV'
APP_ENV=test
PORT=4100
HOST=127.0.0.1
TOKEN_SECRET=test-only-演示密钥-xxxxxxxxxxxxxxxxxxxxxxxx
DATABASE_URL=postgresql://jianli_demo:test-only-jianli-demo@127.0.0.1:15433/jianli_demo_db
MIGRATION_DATABASE_URL=postgresql://jianli_demo:test-only-jianli-demo@127.0.0.1:15433/jianli_demo_db
FILE_STORAGE_DIR=/opt/jianli/data/files
ENV
fi

# shellcheck disable=SC1090
bash -c "$SCRIPT"
exit_code=$?
exit "$exit_code"