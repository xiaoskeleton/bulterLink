#!/bin/sh
set -eu
umask 077

desktop_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
runtime_dir="$HOME/Library/Application Support/ButlerMesh/window-feed"
capture="$runtime_dir/mac-window-capture"
source="$desktop_dir/src/mac-window-capture.swift"
mkdir -p "$runtime_dir"
if [ ! -x "$capture" ] || [ "$source" -nt "$capture" ]; then
  /usr/bin/swiftc -parse-as-library -O -o "$capture" "$source"
fi

exec "${BUTLERMESH_NODE:-node}" "$desktop_dir/src/mac-window-feed.mjs" "$capture" "$@"
