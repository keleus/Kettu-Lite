#!/bin/bash
# Use NSH's binary link kit instead of building the entire UI runtime from source.
set -euo pipefail
cd "$(dirname "$0")/.."
source_dir=$1
dest=$2
root=$(pwd)
mkdir -p out/build-tools out/home
compiler=$(rustc --print sysroot)
arch=$(rustc -vV | sed -n 's/^host: //p')
ln -sf "$compiler/bin/rustc" out/build-tools/rustc
ln -sf "$compiler/lib/rustlib/$arch/bin/rust-lld" out/build-tools/rust-lld
nsh=$(command -v nsh)
export HOME="$root/out/home" PATH="$root/out/build-tools:/usr/bin:/bin:/usr/sbin:/sbin"
export NSH_NO_UPDATE_CHECK=1
sandbox-exec -p '(version 1)(allow default)(deny network-outbound)' "$nsh" --offline package --target macos "$source_dir" \
  -o "$dest" --icon "$root/../../resources/app-icons/origami-warm.png" --sign -
codesign --verify --deep --strict "$dest/Kettu NSH Lab.app"
