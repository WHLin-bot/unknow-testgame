#!/bin/sh
set -eu

project_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
if ! command -v python3 >/dev/null 2>&1; then
    echo "請先安裝 Python 3，再執行此啟動器。" >&2
    exit 1
fi
exec python3 "$project_dir/serve_local.py" "$@"
