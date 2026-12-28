import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Activity } from '../shared/collaboration.js'
import type { HostEvent } from './host.js'
import type { Check } from './types.js'

// A tool's declared path is an observation, never proof that a file changed.
// Only emit a lexical project-relative label. Do not open files named by tools.
export function projectPath(value: unknown, root?: string) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 2048 ||
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value) ||
    value.split(/[\\/]/).includes('..') ||
    value.startsWith('~')
  )
    return
  if (isAbsolute(value)) {
    if (!root || !isAbsolute(root) || resolve(root) === sep) return
    value = relative(root, value)
  }
  const name = (value as string).replaceAll('\\', '/').replace(/^\.\//, '')
  if (
    !name ||
    name === '.' ||
    name.length > 180 ||
    name.startsWith('/') ||
    !/^[\p{L}\p{M}\p{N}._@+()[\] /-]+$/u.test(name) ||
    /(^|\/)(?:\.\.|\.env(?:\..*)?|\.ssh|\.git|\.npmrc|[^/]*\.(?:pem|key))($|\/)/i.test(name)
  )
    return
  return name
}

function file(args: HostEvent['data']['arguments'], root?: string) {
  if (typeof args === 'string' && args.length > 65536) return
  try {
    const obj = typeof args === 'string' ? JSON.parse(args) : args
    return projectPath(obj?.file_path ?? obj?.path ?? obj?.filePath, root)
  } catch {
    return
  }
}

// Rebuild in tracking's admitted sequence window, independent of SSE cadence.
// The map (including raw call ids) lives only for the duration of a snapshot.
export function activityWindow(root?: string, sources?: string[]) {
  const calls = new Map<string, Activity>()
  const reads = new Map<string, string>()
  const verified = new Set<string>()
  return {
    observe({ type, seq, data }: HostEvent, checks: Map<string, Check>) {
      if (!data || !Number.isSafeInteger(seq)) return
      if (type === 'tool/result') {
        const id = data.message?.toolCallId ?? data.callId
        const path = id && reads.get(id)
        if (id && path) {
          reads.delete(id)
          if (!data.error && !data.message?.isError && data.message?.content?.some(c => c.text?.trim()))
            verified.add(path)
        }
        const row = id && calls.get(id)
        if (!row || row.end != null) return
        row.end = seq
        const check = checks.get(id)
        row.status = check?.status ?? (data.message?.isError || data.error ? 'failed' : 'returned')
        return
      }
      if (type !== 'tool/call' || !data.callId || calls.has(data.callId)) return
      const tool = data.name ?? ''
      const kind = checks.has(data.callId)
        ? 'test'
        : ['read', 'read_image'].includes(tool)
          ? 'read'
          : ['write', 'edit', 'apply_patch', 'str_replace_editor'].includes(tool)
            ? 'edit'
            : ['grep', 'glob'].includes(tool)
              ? 'search'
              : undefined
      if (!kind) return
      if (calls.size >= 32) calls.delete(calls.keys().next().value!)
      const path = kind === 'test' ? undefined : file(data.arguments, root)
      if (tool === 'read' && path && sources?.includes(path)) reads.set(data.callId, path)
      calls.set(data.callId, {
        seq,
        kind,
        status: 'called',
        file: path,
        runner: checks.get(data.callId)?.runner,
      })
    },
    rows: () => [...calls.values()],
    factReads: () => sources?.flatMap((path, i) => verified.has(path) ? [i + 1] : []),
  }
}
