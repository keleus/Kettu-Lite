#!/bin/bash
# Build only this experiment. Use the NSH macOS binary release, not its source checkout.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$(pwd)
export NSH_NO_UPDATE_CHECK=1
export CARGO_TARGET_DIR="$root/out/cargo"
mkdir -p out/home
if [ -z "${NSH_HOME:-}" ]; then export NSH_HOME="$root/out/nsh"; fi
export PATH="$NSH_HOME/bin:$PATH"
nsh --version | grep '^nsh 0\.11\.1 '
if [ ! -f ui/.nsh/tsconfig.json ]; then
  temp=$(mktemp -d "$root/out/types.XXXXXX")
  HOME="$root/out/home" nsh --offline init --template ts --name KettuNSHLab "$temp/nsh"
  mkdir -p ui/.nsh
  cp -R "$temp/nsh/.nsh/" ui/.nsh/
  rm -rf "$temp"
fi
if [ -z "${RUSTFLAGS:-}" ] && [ -z "${CARGO_ENCODED_RUSTFLAGS:-}" ]; then
  # Keep local Cargo registry paths out of release panic messages.
  export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$HOME=/build"
fi
cargo build --manifest-path core/Cargo.toml --release --locked --offline
node scripts/bundle.mjs
node scripts/theme.mjs
for project in bridge ui; do
  "$root/../../node_modules/.bin/tsgo" -p "$project" --noEmit
done
bash scripts/package.sh ui "$root/out/package"
