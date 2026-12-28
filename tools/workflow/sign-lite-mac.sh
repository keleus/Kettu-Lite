#!/usr/bin/env bash
# Use the same self-signed identity for all Lite packages without installing a
# trusted root or modifying the login keychain. Never fall back to ad-hoc in CI.
set -euo pipefail
: "${KETTU_MAC_CERT_P12:?Missing Lite signing certificate}"
: "${KETTU_MAC_CERT_PASSWORD:?Missing Lite certificate password}"
fingerprint=b50202716fc9bd6fabc0d93d09739858214dba06247a612c7c3fba7686c89b4c
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/lite-sign.XXXXXX")
work=$(cd "$work" && pwd -P)
keychain="$work/lite.keychain-db"
# codesign also consults the user search list for certificate chains, even
# with --keychain. Hosted macOS runners may start with an empty search list.
previous=()
while IFS= read -r path; do
  [ -z "$path" ] || previous+=("$path")
done < <(security list-keychains -d user | sed -n 's/^ *"\(.*\)" *$/\1/p')
cleanup() {
  if [ "${#previous[@]}" -gt 0 ]; then
    security list-keychains -d user -s "${previous[@]}" >/dev/null || echo "Could not restore the keychain search list" >&2
  fi
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  for file in "$work"/*; do
    if [ -f "$file" ]; then unlink "$file"; fi
  done
  rmdir "$work"
}
trap cleanup EXIT
password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 1800 "$keychain"
security unlock-keychain -p "$password" "$keychain"
(umask 077 && printf '%s' "$KETTU_MAC_CERT_P12" | base64 -D > "$work/lite.p12")
security import "$work/lite.p12" -k "$keychain" -P "$KETTU_MAC_CERT_PASSWORD" \
  -T /usr/bin/codesign -T /usr/bin/security
unset KETTU_MAC_CERT_PASSWORD KETTU_MAC_CERT_P12
unlink "$work/lite.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
security unlock-keychain -p "$password" "$keychain"
unset password
if [ "${#previous[@]}" -gt 0 ]; then
  security list-keychains -d user -s "$keychain" "${previous[@]}"
else
  security list-keychains -d user -s "$keychain"
fi
security find-certificate -c 'Kettu Lite Local Signing' -p "$keychain" > "$work/cert.pem"
openssl x509 -in "$work/cert.pem" -checkend 0 -noout
openssl x509 -in "$work/cert.pem" -outform der > "$work/cert.der"
check_certificate() {
  if [ "$(shasum -a 256 "$1" | awk '{print $1}')" != "$fingerprint" ]; then
    echo 'Unexpected Lite signing certificate' >&2
    exit 1
  fi
}
check_certificate "$work/cert.der"
# codesign selects a certificate by the SHA-1 identifier used by Keychain.
identity=$(openssl x509 -in "$work/cert.pem" -fingerprint -sha1 -noout | cut -d= -f2 | tr -d :)
security find-identity -p codesigning "$keychain" | grep -F "$identity" || {
  echo 'The imported Lite identity is unavailable for code signing' >&2
  exit 1
}
export KETTU_MAC_KEYCHAIN="$keychain" KETTU_MAC_IDENTITY="$identity"
check_signature() {
  codesign --verify --deep --strict "$1"
  codesign -d --extract-certificates="$work/leaf" "$1"
  check_certificate "$work/leaf0"
  unlink "$work/leaf0"
}
case "$1" in
  app)
    shift
    CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac "$@" --publish never
    for app in dist/mac*/"Kettu Lite.app"; do check_signature "$app"; done
    ;;
  bridge)
    for binary in protocol-bridge/kettu-protocol-bridge-*-darwin-*; do
      case "$binary" in *.meta.json) continue ;; esac
      codesign --force --timestamp=none --keychain "$keychain" --sign "$identity" "$binary"
      check_signature "$binary"
      printf '%s\n' '{"notarized":false,"signingIdentity":"Kettu Lite Local Signing"}' > "$binary.meta.json"
    done
    ;;
  *) echo 'Expected app or bridge' >&2; exit 1 ;;
esac
