#!/bin/sh
set -eu
umask 077

desktop_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
node_bin=${BUTLERMESH_NODE:-node}
if [ "$(uname -s)" != Darwin ]; then
  echo '请在 macOS 上运行这个启动脚本。' >&2
  exit 1
fi
if ! "$node_bin" -e 'process.exit(+process.versions.node.split(".")[0] < 24 ? 1 : 0)' 2>/dev/null; then
  echo '需要 Node.js 24 或更高版本。可通过 BUTLERMESH_NODE 指定 Node 可执行文件。' >&2
  exit 1
fi

runtime_dir="$HOME/Library/Application Support/ButlerMesh"
for option in "$@"; do
  if [ "$option" = --isolated ]; then
    runtime_dir="$desktop_dir/data/isolated-mac"
  fi
done
exec "$node_bin" "$desktop_dir/src/server.mjs" --data "$runtime_dir" --open "$@"
