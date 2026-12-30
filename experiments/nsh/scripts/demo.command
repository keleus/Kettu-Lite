#!/bin/bash
# Open the same bundle with a throwaway HOME and a Rust-enforced demo-only profile.
set -euo pipefail
umask 077
base=$(cd "$(dirname "$0")" && pwd)
app="$base/Kettu NSH Lab.app"
if [ ! -d "$app" ]; then app="$base/../out/package/Kettu NSH Lab.app"; fi
core="$app/Contents/Resources/nsh/assets/worker/kettu-nsh-core"
if [ ! -x "$core" ]; then
  echo 'Build Kettu NSH Lab first or keep the launcher next to the app.' >&2
  exit 1
fi
runtime=""
for candidate in "$HOME/.local/share/mise/installs/node/latest/bin/node" /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node || true)"; do
  if [ -x "$candidate" ] && [[ "$candidate" = /* ]]; then
    runtime=$(/usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin "$candidate" -p 'process.execPath' 2>/dev/null || true)
    if [ -x "$runtime" ]; then break; fi
  fi
done
if [ ! -x "$runtime" ]; then
  echo 'The local demonstration needs Node 22.' >&2
  exit 1
fi

home=$(mktemp -d /private/tmp/kettu-nsh-demo.XXXXXXXX)
trap 'rm -rf "$home"' EXIT
profile="$home/Library/Application Support/Kettu NSH Lab"
mkdir -p "$profile" "$home/.local/bin" "$home/tmp"
touch "$profile/demo-only"
ln -s "$runtime" "$home/.local/bin/node"
cd "$home"
launch=(/usr/bin/env -i HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$home/tmp" LANG=zh_CN.UTF-8 PATH="$home/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
echo 'Preparing an isolated local conversation...'
"${launch[@]}" "$runtime" --input-type=module - "$core" <<'NODE'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
const child = spawn(process.argv[2], [], { stdio: ['pipe', 'pipe', 'ignore'] })
const exited = once(child, 'exit')
const timeout = setTimeout(() => child.kill(), 20000)
const send = (v) => child.stdin.write(JSON.stringify(v) + '\n')
let ready = false
let files = 0
let done = false
try {
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    const e = JSON.parse(line)
    if (e.type === 'index') {
      assert.deepEqual(e.providers, ['demo'])
      assert.equal(e.workspace, process.env.HOME + '/Library/Application Support/Kettu NSH Lab/Workspace')
      ready = true
    } else if (e.type === 'ready') {
      assert(ready)
      send({ type: 'send', req: 1, provider: 'demo', text: '修复登录测试中的时间误差' })
    } else if (e.type === 'tool' && e.tool.kind === 'edit') files++
    else if (e.type === 'done') {
      assert(!e.error && e.row.agent === 'ACP Demo' && files === 2)
      done = true
      send({ type: 'quit' })
    } else if (['fatal', 'error', 'approval'].includes(e.type)) throw Error('Demo failed')
  }
  assert.equal((await exited)[0], 0)
  assert(done)
} finally {
  clearTimeout(timeout)
  if (child.exitCode === null) child.kill()
}
NODE
if [ "${1:-}" = "--check" ]; then
  echo 'Verified the isolated app worker, bridge and simulated conversation.'
  exit 0
fi
echo 'Only ACP Demo is enabled. Try /permission or /basic and quit with Cmd+Q.'
"${launch[@]}" "$app/Contents/MacOS/KettuNSHLab"
