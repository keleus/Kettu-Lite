import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { sanitizedNativeEnv } from '../native-plugins/host'
import type { HelperProcess } from './bridge'

function bundledIslandHelperFile(): string {
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out')
  return join(resources, 'helpers', 'kettu-lite-island')
}

function helperEnv(): NodeJS.ProcessEnv {
  return sanitizedNativeEnv({
    platform: 'darwin',
    // 非打包开发态下允许按需开启灵动岛调试日志。
    allowDebugEnvKeys: app.isPackaged ? [] : ['KETTU_ISLAND_DEBUG'],
  })
}

export async function spawnIslandHelper(): Promise<HelperProcess | null> {
  if (process.platform !== 'darwin') return null
  const file = bundledIslandHelperFile()
  try {
    await access(file, constants.X_OK)
  } catch {
    return null
  }
  const child = spawn(file, [], { stdio: ['pipe', 'pipe', 'pipe'], env: helperEnv() })
  const exits: ((code: number | null, signal: string | null) => void)[] = []
  let exited = false
  const exit = (code: number | null, signal: string | null): void => {
    if (exited) return
    exited = true
    for (const listener of exits) listener(code, signal)
  }
  child.on('exit', (code, signal) => exit(code, signal))
  // 无法启动的程序只会触发 `error` 而非 `exit`。
  child.on('error', () => exit(null, 'error'))
  // helper 退出后会关闭其标准输入，避免主进程后续写入抛出未捕获异常。
  child.stdin.on('error', () => undefined)
  child.stderr.setEncoding('utf8')
  return {
    write: (line) => {
      if (!child.stdin.destroyed) child.stdin.write(line)
    },
    unread: () => child.stdin.writableLength,
    onStdout: (listener) => child.stdout.on('data', (chunk: Buffer) => listener(chunk)),
    onStderr: (listener) => child.stderr.on('data', (text: string) => listener(text)),
    onExit: (listener) => {
      exits.push(listener)
    },
    kill: () => {
      if (!exited) child.kill('SIGKILL')
    },
  }
}
