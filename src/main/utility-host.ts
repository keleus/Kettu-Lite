import { BrowserWindow, MessageChannelMain, utilityProcess } from 'electron'
import type { HostCode } from './components/host-code'
import componentBootPath from './components/host-entry?modulePath'
import { compileCacheDir } from './compile-cache'
import { hostInspectEnv, hostInspector } from './debug-mode'
import hostBootPath from './host-boot?modulePath'
import {
  queryUtilityHostBusy,
  UtilityHostCore,
  type BusyQueryResult,
  type UtilityHostConfig,
  type UtilityHostEvent,
  type UtilityHostExitReason,
  type UtilityHostRuntime,
  type UtilityHostState,
} from './utility-host-core'

export { queryUtilityHostBusy }
export type {
  BusyQueryResult,
  UtilityHostConfig,
  UtilityHostEvent,
  UtilityHostExitReason,
  UtilityHostRuntime,
  UtilityHostState,
}

const ELECTRON_RUNTIME: UtilityHostRuntime = {
  fork: (modulePath, args, options) => {
    const cache = compileCacheDir()
    return cache
      ? utilityProcess.fork(hostBootPath, [...args, modulePath, cache], options)
      : utilityProcess.fork(modulePath, args, options)
  },
  windowIdOf: (webContents) => BrowserWindow.fromWebContents(webContents)?.id ?? -1,
  createMessageChannel: () => new MessageChannelMain(),
  inspectEnv: () => hostInspectEnv(),
  onInspector: (label, url) => hostInspector(label, url),
}

export class UtilityHost<ToChild, FromChild extends { type: string }> extends UtilityHostCore<
  ToChild,
  FromChild
> {
  constructor(config: UtilityHostConfig<ToChild, FromChild> & { code?: HostCode }) {
    const { code } = config
    super(
      !code
        ? config
        : {
            ...config,
            onStartFailed: () => code.startupFailed(),
            onReady: () => {
              code.settled()
              config.onReady?.()
            },
            onExit: (clean, reason) => {
              code.settled()
              config.onExit?.(clean, reason)
            },
          },
      !code
        ? ELECTRON_RUNTIME
        : {
            ...ELECTRON_RUNTIME,
            fork(modulePath, args, options) {
              const selected = code.active
              if (!selected) return ELECTRON_RUNTIME.fork(modulePath, args, options)
              code.begin()
              const { kind, file, size, sha512 } = selected
              return utilityProcess.fork(
                componentBootPath,
                [...args, modulePath, kind, file, String(size), sha512],
                options,
              )
            },
          },
    )
  }
}
