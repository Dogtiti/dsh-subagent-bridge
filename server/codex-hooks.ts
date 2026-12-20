import { BridgeError, diagnosticOf } from './diagnostics.js'
import { errorMessage } from './utils.js'
import type { Settings, State } from './types.js'
type Handler = { type?: string; command?: string; statusMessage?: string }
type HookGroup = { hooks: Handler[]; matcher?: string }
type HookFile = { hooks: Record<string, HookGroup[]> }

import { createHash, randomUUID } from 'node:crypto'
import { access, constants, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const minimumNode = 22
const events = ['UserPromptSubmit', 'PreToolUse']
const marker = ' --dsh-bridge-hook-v1'
// Pin the standalone adapter independently of the plugin version. Add a digest
// only after reviewing its online and offline policy behavior. Retire unsafe
// revisions even if the protocol stays at v1. Never trust a self-reported ID.
const v1Sources = new Set([
  '0d61cc3ae8e87a76499995615a73a480cda8a82f51f39bd18b85b04d5cb1c55b', // 1.1.0
  'b47da9693e8726751650b45212fff1978398e2a239dd52b5a27eafe7baad74fa', // 1.2.0-rc.1
])
const matcher =
  '^(Bash|apply_patch|Edit|Write|spawn_agent|Agent|mcp__.+__dsh_(spawn|task|dispatch|batch|followup))$'
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const writable = new Set()

function quote(value: string) {
  if (/[\r\n\0]/.test(value)) throw new BridgeError('hookPath')
  if (process.platform === 'win32') {
    if (/["%\x60$!]/.test(value)) throw new BridgeError('hookPath')
    return '"' + value + '"'
  }
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

async function nodeBinary() {
  // Electron's executable can launch the GUI instead of running a Node script.
  if (/^node(?:\.exe)?$/i.test(basename(process.execPath))) return process.execPath
  const paths = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    join(homedir(), '.volta', 'bin'),
    ...(process.env.PATH ?? '').split(delimiter),
  ]
  // A desktop launch on macOS often has no shell profile or nvm PATH.
  const nvm = join(homedir(), '.nvm', 'versions', 'node')
  const versions = await readdir(nvm).catch(() => [])
  for (const version of versions
    .filter((v) => /^v\d+\.\d+\.\d+$/.test(v) && Number(v.slice(1).split('.')[0]) >= minimumNode)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })))
    paths.push(join(nvm, version, 'bin'))
  for (const dir of paths.filter(isAbsolute)) {
    const file = join(dir, process.platform === 'win32' ? 'node.exe' : 'node')
    try {
      await access(file, constants.X_OK)
      return file
    } catch {}
  }
  throw new BridgeError('hookNode', minimumNode)
}

async function inspect(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function regular(path: string) {
  const stat = await inspect(path)
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1) throw new BridgeError('hookFile')
  return readFile(path, 'utf8')
}

async function ensureDir(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!(await lstat(path)).isDirectory()) throw new BridgeError('hookDirectory')
}

async function replace(path: string, before: string|null, after: string) {
  const suffix = randomUUID()
  const tmp = path + '.' + suffix + '.tmp'
  await writeFile(tmp, after, { flag: 'wx', mode: 0o600 })
  try {
    if (before != null) await writeFile(path + '.dsh-' + suffix + '.bak', before, { flag: 'wx', mode: 0o600 })
    if ((await regular(path)) !== before) throw new BridgeError('hookConflict')
    await rename(tmp, path)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

function parse(raw: string|null): HookFile {
  try {
    const data = raw == null ? {} : JSON.parse(raw)
    const obj = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    if (!obj(data) || ('hooks' in data && !obj(data.hooks))) throw new Error()
    data.hooks ??= {}
    for (const event of events) {
      if (!(event in data.hooks)) continue
      if (
        !Array.isArray(data.hooks[event]) ||
        !data.hooks[event].every((g: HookGroup) => obj(g) && Array.isArray(g.hooks) && g.hooks.every(obj))
      )
        throw new Error()
    }
    return data
  } catch {
    throw new BridgeError('hookJson')
  }
}

function group(event: string, command: string, statusMessage?: string) {
  return {
    ...(event === 'PreToolUse' ? { matcher } : {}),
    hooks: [
      {
        type: 'command',
        command,
        timeout: 5,
        statusMessage: statusMessage ?? (event === 'UserPromptSubmit'
          ? 'DSH · Reading orchestration policy'
          : 'DSH · Checking execution mode'),
      },
    ],
  }
}

function owned(handler: Handler, folder: string) {
  if (handler.type !== 'command' || typeof handler.command !== 'string' || !handler.command.endsWith(marker)) return
  const hash = handler.command.match(/bridge-([a-f0-9]{64})\.mjs['"] --dsh-bridge-hook-v1$/)?.[1]
  if (!hash) return
  const path = join(folder, 'bridge-' + hash + '.mjs')
  if (handler.command.endsWith(' ' + quote(path) + marker)) return { hash, path }
}

type Entry = { event: string; g: HookGroup; path: string; hash: string }

async function compatible(entries: Entry[], node: string, invocation: string) {
  if (entries.length !== events.length) return false
  const { path, hash } = entries[0]
  const command = node + ' ' + quote(path) + marker
  for (const event of events) {
    const entry = entries.find(item => item.event === event)
    if (!entry || entry.path !== path) return false
    // Only the translated status label may differ. Both commands must still
    // reference the same helper, with the exact executable, matcher and timeout.
    const label = entry.g.hooks[0]?.statusMessage
    if (typeof label !== 'string' || !isDeepStrictEqual(entry.g, group(event, command, label))) return false
  }
  const script = await regular(path)
  if (!script || digest(script) !== hash || !script.endsWith(invocation)) return false
  return v1Sources.has(digest(script.slice(0, -invocation.length)))
}

// Only called by the owner panel. Paths, executable and command templates never come from HTTP.
export function codexHooks(settings: Settings, state: State, home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const folder = join(home, 'dsh-subagent-bridge')
  const file = join(home, 'hooks.json')
  async function manage(action: string) {
    if (!isAbsolute(home)) throw new BridgeError('hookHome')
    const raw = await regular(file)
    const data = parse(raw)
    const old = new Map<string, string>()
    const current: Entry[] = []
    for (const event of events) {
      for (const g of data.hooks[event] ?? []) {
        for (const h of g.hooks) {
          const item = owned(h, folder)
          if (item) {
            old.set(item.path, item.hash)
            current.push({ event, g, ...item })
          }
        }
      }
    }
    const config = {
      endpointFile: resolve(settings.endpointFile),
      workersFile: resolve(settings.workersFile),
      defaultMode: settings.orchestrator?.mode ?? 'auto',
    }
    const invocation = '\nawait main(' + JSON.stringify(config) + ')\n'
    const installed = current.length > 0
    let node: string | undefined, issue: unknown
    if (action !== 'remove') {
      try {
        node = quote(await nodeBinary())
      } catch (error) {
        issue = error
      }
    }
    if (installed && (await inspect(folder))?.isDirectory() === false) throw new BridgeError('hookDirectory')
    const active = !!node && (await compatible(current, node, invocation))
    if (action === 'status' || (action === 'install' && active) || (action === 'remove' && !installed)) {
      return {
        installed,
        needsUpdate: installed && !active && action !== 'remove',
        issue: issue == null ? undefined : errorMessage(issue),
        diagnostic: diagnosticOf(issue),
        lastSeenAt: installed ? state.lastCodexHookAt : undefined,
      }
    }
    if (issue) throw issue
    await ensureDir(home)
    await ensureDir(folder)
    let runtime: string | undefined, command: string | undefined
    if (action === 'install') {
      const source = await readFile(new URL('./codex-hook.js', import.meta.url), 'utf8')
      if (!v1Sources.has(digest(source))) throw new BridgeError('hookScript')
      const script = source + invocation
      runtime = join(folder, 'bridge-' + digest(script) + '.mjs')
      command = node + ' ' + quote(runtime) + marker
      const previous = await regular(runtime)
      if (previous == null) await writeFile(runtime, script, { flag: 'wx', mode: 0o600 })
      else if (previous !== script) throw new BridgeError('hookScript')
    }
    for (const event of events) {
      if (!data.hooks[event] && action === 'remove') continue
      const groups = (data.hooks[event] ?? []).flatMap((g) => {
        const hooks = g.hooks.filter((h) => !owned(h, folder))
        if (hooks.length === g.hooks.length) return [g]
        return hooks.length ? [{ ...g, hooks }] : []
      })
      if (command) groups.push(group(event, command))
      if (groups.length) data.hooks[event] = groups
      else delete data.hooks[event]
    }
    await replace(file, raw, JSON.stringify(data, null, 2) + '\n')
    state.lastCodexHookAt = undefined
    // Keep unknown or edited files. Only remove exact copies previously installed by the bridge.
    for (const [path, hash] of old) {
      if (path === runtime && action === 'install') continue
      try {
        const content = await regular(path)
        if (content != null && digest(content) === hash) await unlink(path)
      } catch {}
    }
    return { installed: action === 'install', needsUpdate: false, changed: true, backedUp: raw != null }
  }
  return async (action: string) => {
    if (!['status', 'install', 'remove'].includes(action)) throw new BridgeError('hookAction')
    if (writable.has(file)) throw new BridgeError('hookBusy')
    writable.add(file)
    try {
      return await manage(action)
    } finally {
      writable.delete(file)
    }
  }
}
