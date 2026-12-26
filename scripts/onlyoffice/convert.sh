#!/bin/sh
set -eu

case "$1" in
  doc|docx|xls|xlsx|ppt|pptx) ;;
  *) exit 2 ;;
esac

# 每次预览使用独立的内存目录，不挂载资料库，也不向转换进程提供网络。
exec docker run --pull=never --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 1536m --cpus 2 --pids-limit 128 \
  --tmpfs /tmp:rw,nosuid,nodev,size=512m,mode=1777 cspms-office-preview:local '
    cat > "source.$1"
    python3 -c "$2" "source.$1"
    timeout 35 "$LD_LIBRARY_PATH/x2t" "/tmp/source.$1" /tmp/preview.pdf >&2
    test -s preview.pdf
    cat preview.pdf
  ' convert "$1" "$(cat "$(dirname "$0")/layout.py")"
