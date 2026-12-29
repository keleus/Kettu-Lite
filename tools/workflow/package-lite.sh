#!/bin/bash
# Build exactly the checked-in source. Keep signing inputs outside the build tree.
set -euo pipefail
version=${1:?Usage: package-lite.sh VERSION NOTES.md}
notes=${2:?Expected a release notes file}
version=$(node "$(dirname "$0")/lite-version.mjs" "$version")
root=$(git rev-parse --show-toplevel)
commit=$(git rev-parse HEAD)
signing=${KETTU_SIGNING_DIR:-"$HOME/.config/kettu-lite/signing"}
dest="$root/dist/releases/v$version"
[[ "$(uname -sm)" == 'Darwin arm64' && "$(git branch --show-current)" == main ]]
[[ -z "$(git status --porcelain)" ]] || { echo 'Start from a clean main branch' >&2; exit 1; }
[[ ! -e "$dest" && -s "$notes" ]] || { echo 'Existing release or empty notes' >&2; exit 1; }
for file in macos.p12 macos.p12.password update-current.pem; do
  [[ -s "$signing/$file" ]] || { echo "Missing $file" >&2; exit 1; }
done
signing=$(cd "$signing" && pwd -P)
mkdir -p "$root/dist/releases"
work=$(mktemp -d "${TMPDIR:-/tmp}/package-lite.XXXXXX")
trap 'rm -rf "$work"' EXIT
git archive "$commit" | tar -xf - -C "$work"
cp "$notes" "$work/notes.md"
cd "$work"
pnpm install --frozen-lockfile --prefer-offline
npm pkg set "version=$version"
MAIN_VITE_UPDATE_MODE=install NODE_OPTIONS=--max-old-space-size=8192 pnpm build:only
# The helper installer validates the cached server against its pinned SHA-256.
if [[ -f "$root/out/helpers/scrcpy-server" ]]; then
  cp "$root/out/helpers/scrcpy-server" out/helpers/
fi
node tools/install/device-helpers.mjs
test -x out/helpers/kettu-lite-island
test -x out/helpers/kettu-mcp-bridge
mkdir release
node --no-warnings --experimental-strip-types tools/workflow/lite-components.mjs release
KETTU_MAC_CERT_P12=$(base64 < "$signing/macos.p12") \
  KETTU_MAC_CERT_PASSWORD=$(cat "$signing/macos.p12.password") \
  bash tools/workflow/sign-lite-mac.sh app dmg zip --arm64
mv "dist/Kettu-Lite-$version-arm64.dmg" "dist/Kettu-Lite-$version-arm64-mac.zip" release/
node --input-type=module - "$version" "$commit" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { parse, stringify } from 'yaml'
const [version, sha] = process.argv.slice(2)
const feed = parse(readFileSync('dist/latest-mac.yml', 'utf8'))
feed.components = JSON.parse(readFileSync('out/main/lite-components.json', 'utf8'))
feed.releaseNotes = readFileSync('notes.md', 'utf8')
writeFileSync('release/latest-mac.yml', stringify(feed, { lineWidth: 0 }))
writeFileSync('release/build-info.json', JSON.stringify({ version, sha, run: 'local' }, null, 2) + '\n')
JS
node tools/workflow/verify-lite-feed.mjs "$version"
UPDATE_SIGNING_KEY=$(cat "$signing/update-current.pem") \
  node tools/workflow/sign-update-files.mjs release/latest-mac.yml
(cd release && shasum -a 256 * > ../SHA256SUMS)
mv SHA256SUMS release/
UPDATE_SIGNING_KEY=$(cat "$signing/update-current.pem") \
  node tools/workflow/sign-update-files.mjs release/SHA256SUMS
node tools/workflow/verify-lite-release.mjs "$commit" "$version"
mv release "$dest"
echo "Verified package: $dest"
