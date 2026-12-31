// @ts-check
// Shared Vitest project membership used by both vitest.config.mts and tools/lint/test-hygiene.mjs.

/**
 * Heavy tests that start a full AgentHost, real git/child processes, QuickJS engines, or
 * multi-socket encrypted network servers. Listed explicitly (never coarse directory globs) so
 * fast unit tests never pay cold fork startup or duplicate Vite transform overhead.
 */
export const INTEGRATION_TESTS = [
  'src/agent-host/integration/**/*.test.ts',
  'src/agent-host/sessions.test.ts',
  'src/agent-host/git/safe-config.test.ts',
  'src/agent-host/sessions/auto-archive-summary.test.ts',
  'src/remote-host/server.test.ts',
  'src/remote-host/ssh-install.test.ts',
  'src/remote-host/web.test.ts',
]

/**
 * Unit tests that mutate module mocks (`vi.mock` / `vi.resetModules`), globals (`vi.stubGlobal`),
 * or `process.env`. Run them in isolated worker threads so the fast `unit` pool stays non-isolated
 * (`isolate: false`) without cross-file state leaks.
 */
export const ISOLATED_UNIT_TESTS = [
  'src/daemon/package-download.test.ts',
  'src/daemon/run-signals.test.ts',
  'src/main/ipc.test.ts',
  'src/main/onboarding-network.test.ts',
  'src/main/updater-channel.test.ts',
  'src/main/updater-release-notes.test.ts',
  'src/main/update-provider.test.ts',
  'src/shared/artifact-runtime/runtime.test.ts',
]
