# Kettu NSH Lab

This Apple Silicon macOS experiment compares a native TSX conversation window with the Kettu desktop renderer. It uses an independent profile. Run it alongside an existing installation and keep that installation for remote access. Nothing here changes the normal Kettu build, updater, plugins or existing device pairings.

## Trying the application

To see the interface without accessing existing sessions or a model, launch `scripts/demo.command`. The copy distributed beside the app is named `本地模拟.command`. It uses a temporary home, enables only ACP Demo in the Rust core and creates one simulated conversation with tool calls and a file comparison. Open the recent conversation, then send `/permission` to try a one-time decision. Quit with Cmd+Q to close the launcher and discard its temporary profile. The launcher needs an installed Node 22 runtime.

Open `out/package/Kettu NSH Lab.app`. The app reads local session titles at launch. Sending a message starts the selected agent. An installed and authenticated Codex or Pi may use the account, model provider, hooks and settings on this computer. Choose **ACP Demo** in the composer to try the local simulator without calling a model. Try `/basic`, `/permission` and `/cancel`. Its file changes and commands are simulated. Real actions depend on the selected agent.

- Cmd+N starts a new conversation. Cmd+K and Cmd+F open search. Filter active, Lab and archived sessions there. Cmd+B toggles the sidebar. Cmd+[ and Cmd+] navigate within this window.
- Choose a workspace in the composer. The default is a new Lab folder. A selected project can display its Git branch without invoking Git. Reusing a question from history creates an editable draft. Review the target agent and workspace before sending.
- Enter submits, Shift+Enter inserts a newline and Escape dismisses an open panel or search, rejects the current permission or stops a turn. Only one turn runs at a time. Drafts are in memory. Closing or minimizing the window leaves the active turn running. Reopen from the Dock. Quit with Cmd+Q.
- Cmd+, opens the experiment's settings. Choose the appearance and welcome glow. The lightweight animation uses two precomputed frames and native opacity animation. The live shader follows the pointer and uses substantially more memory. The app respects reduced motion. The status panel shows whether the bridge is running.

## What is reused

- The build reads desktop design tokens, Hugeicons, project and system marks, agent logos, greeting rules, localized strings and glow parameters. It reuses the desktop file icon resolver with a subset of its Material Icon Theme assets. React runs at build time to turn selected TSX marks into vector assets. A narrow adapter converts the desktop question text component into an NSH text element and stops the build if the expected structure changes.
- The native UI reuses the thread text helpers, sent-message segmentation, time formatting and incremental Markdown chunker. A native block splitter and NSH TextView replace the browser-specific parsing and rendering layers for this target. Remote images, HTML, MDX and link navigation in untrusted output are disabled.
- NSH compiles the native TSX. React hooks, DOM components, CSS layout, browser portals, CodeMirror, Streamdown and arbitrary plugin web views need their own adaptation. This window has a simplified settings panel. Bots, boards, scheduled tasks, workflows, terminals, attachments, full Git tooling, secondary questions, plugin pages and production remote access are outside the prototype. Some toolbar actions explain these limits.
- The Rust core owns request validation, the history index, per-turn storage, process lifetime and permission correlation. The UI can spawn only the bundled core. The core accepts typed line-delimited JSON. No new root package dependencies or changes to the existing Electron application are required.

The reference is the Chinese desktop conversation view with the activity bar and built-in theme. Compare the same window size and profile state. At 1160 by 780 logical pixels the content sheet starts at (324, 44) and measures 828 by 728 in both builds. The welcome composer starts at x=397 and measures 672 pixels across. Its measured top edge is 272.6 in Electron and 272.5 in NSH. The compact and wide comparisons use 840 by 570 and 1440 by 930. Text rendering, table sizing, list interactions, approval options and status details still differ. These checks measure selected controls rather than every pixel or feature.

## Runtime and data

The application uses the installed CLIs. It ships the Node bridge and a fixture agent as bundled JavaScript. It does not distribute Node, Codex or Pi. Use a compatible Node 22 installation for Pi, ACP and the demo. The Rust launcher searches absolute PATH entries, standard macOS locations and common user-level tool directories. The desktop runtime passes a limited environment.

| Data                                          | Behavior                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/Library/Application Support/Kettu NSH Lab` | Private workspace, Lab turns, Pi session files, optional trusted ACP configuration and single-instance lock. Lab records include unencrypted text and bounded tool summaries or small reported patches. |
| `~/Library/Application Support/Kettu`         | Read-only metadata and paginated conversation text, including supported compressed records.                                                                                                             |
| `~/.codex`                                    | Read-only lookup of CLI history. Sending in a new Lab session lets the installed CLI create and manage its own thread in the user's Codex profile.                                                      |

The history adapter filters duplicate linked Codex IDs, limits the standalone Codex index to 5,000 sessions and fetches older text on request. It reads specific local database schemas through the system SQLite CLI in safe, read-only mode. Missing databases and incompatible schemas can limit what appears. Existing Kettu and standalone Codex conversations remain read-only. The Lab does not import or rewrite them. Large entries and unsupported attachments can be omitted, shortened or represented by a placeholder. An interrupted Lab turn with uncertain delivery or a changed provider identity disables continuation. No ambiguous prompt is retried automatically.

- **Codex** runs the installed `codex app-server --stdio` directly, using paginated history and resume. The core checks the returned thread, directory, workspace roots, sandbox and human approval policy. The default is read-only with network access disabled for sandboxed commands. A one-time elevated command can run outside that sandbox when explicitly authorized. Unknown or unsupported requests are declined. There is no permanent grant.
- **Pi** runs through Kettu's existing Pi RPC adapter. The prototype disables tools and extensions, persists a separate session directory and waits for the agent to settle before terminating the bridge.
- **ACP** uses the repository's SDK and restores a session only through advertised resume or load support. Load replay is ignored. An agent without durable resume or load support runs for one turn. A provider may advertise support and still fail to reload after a restart. That failure ends the attempt before the next prompt is sent. A non-resumable conversation needs a live worker for genuine continuity.
- **Trust boundary**. A custom ACP executable is a local application with the user's privileges. It can perform actions without consulting the Lab. Use only a trusted program. No agent path comes from the chat or renderer. To enable it, put a small `acp.json` in the Lab profile with an absolute executable path and an optional array of arguments, then restart. Keep secrets out of arguments.

```json
{ "executable": "/absolute/path/to/trusted-agent", "args": ["--acp"] }
```

Core-only environment overrides for development include `KETTU_NSH_HOME`, `KETTU_USER_DATA`, `CODEX_HOME`, `KETTU_CODEX_BIN`, `KETTU_NSH_PI_BIN` and `KETTU_NSH_NODE`. The benchmark uses fresh temporary homes, private profiles, the installed CLI programs and local HTTP fixtures. The protocol and window probes restrict the CLI process trees to loopback IP connections with the system sandbox. They never need a production login.

## Build

Use a checkout of Kettu Lite at `16bf2bd4bc2a38e242b93e84b7dbb564f26a973e` with this folder under `experiments/nsh`. The source archive is an overlay for that checkout. This experiment was built on macOS 27.3 arm64 with the system developer tools, Rust 1.100.1, Node 22.21.1, pnpm 10 and Python 3.9.6. The build uses NSH 0.11.1 (9b9260c) and the release link kit. Keep the complete extracted tree, including its runtime and license.

```sh
# From the repository root
pnpm install --ignore-scripts --frozen-lockfile
cd experiments/nsh
mkdir -p out
curl --fail --location --output out/nsh.tgz \
  https://github.com/longbridge/nsh/releases/download/v0.11.1/nsh-macos-arm64.tar.gz
echo 'd9256eac09a4ace10a65efadf1b0251a7bd8da655676c7fa828d42bcad7ecbbd  out/nsh.tgz' | shasum -a 256 -c -
tar -xzf out/nsh.tgz -C out
cargo fetch --manifest-path core/Cargo.toml --locked --target aarch64-apple-darwin
export NSH_HOME="$PWD/out/nsh"
export PATH="$NSH_HOME/bin:$PATH"
bash scripts/build.sh
codesign --verify --deep --strict 'out/package/Kettu NSH Lab.app'
```

After dependencies are cached, the Rust build is locked and offline. The NSH packaging job blocks outbound networking. Its optional downloader may report a skipped type check. The build explicitly runs the repository's local TypeScript checker on both projects before packaging. Output is locally ad hoc signed, with no notarization, installer or auto-update configuration. Third-party notices and the project licenses are in the app's worker assets.

## Focused checks

Run after the build in the same shell. Run GUI measurements sequentially on an unlocked display. They use a separate instrumented build with an inactive background window. The glow check enables the foreground animation paths without stealing focus. No benchmark code is linked into the normal application.

```sh
cargo fmt --manifest-path core/Cargo.toml --check
cargo clippy --manifest-path core/Cargo.toml --locked --offline --all-targets -- -D warnings
bash scripts/demo.command --check
python3 -B tests/protocol.py
../../node_modules/.bin/tsgo -p tests --noEmit
node scripts/remote.mjs
node out/check-remote/remote.mjs
node out/check-remote/remote.mjs --loopback
node out/check-remote/remote.mjs --loopback --desktops
python3 -B scripts/measure.py --window --rounds 3
python3 -B scripts/measure.py --rounds 3
python3 -B scripts/measure.py --glow --rounds 3
python3 -B scripts/transport.py --rounds 3
python3 -B scripts/results.py out/measurements
```

The memory probes sample macOS physical footprint for the launched process tree. The window run uses 47 synthetic sessions, an initial short response, 120 KiB of Markdown while visible and another 120 KiB while hidden. It checks content order, recovery of the last visible item and child cleanup after approvals and agent turns. The final hidden sample comes 25 seconds after hiding the reloaded thread. Short idle hides have a three-second grace period to avoid rebuilding the list on every switch. Use `--window --cycles 12 --rounds 1 --out out/cycles` to exercise that path separately.

`scripts/results.py` combines the median of each idle interval with the median across independent trials. A turn's total peak is taken from simultaneous measurements. The peak of each component can occur at a different time. The process probe measures through protocol binding with a local fixture, so its latency excludes online model generation. The transport probe omits the window and counts both simulated clients in the Node process. Keep those figures separate from the local application's memory footprint.

The transport checks use the repository's actual remote server, device channel, pairing, acknowledgement and resume paths. A scoped fixture maps list, snapshot, a single simulated prompt and rejection to the Rust core. It pairs two ephemeral client keys, compares both six-digit codes, disconnects the sender during a request, rejects from its peer, resumes and then reverses roles. One mode uses two desktop clients. The other uses the TypeScript channel with a mobile hello. TCP is bound only to IPv4 loopback. These checks cover neither the native iOS app nor physical devices, LAN discovery, relay, sleep/wake networking, live patch parity or the complete host API.

An on-demand agent bridge can exit between turns. A host accepting incoming connections needs a resident transport while remote access is enabled. The first migration step would retain the existing remote service independently of the agent bridges. A Rust transport would require separate compatibility verification before replacing it.
