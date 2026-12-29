import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Activity } from '../shared/collaboration.js'
import type { HostEvent } from './host.js'
import type { Check, FactLines } from './types.js'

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
    const path = projectPath(obj?.file_path ?? obj?.path ?? obj?.filePath, root)
    if (path) return { path, offset: obj?.offset ?? 1, limit: obj?.limit ?? Number.MAX_SAFE_INTEGER }
  } catch {
    return
  }
}

type Read = { path: string; offset: number; limit: number }

// Only trust consecutive, explicitly numbered lines in a successful DSH
// file read. Never infer a range from the requested limit or total file size.
function lineRanges(text: string, { path, offset, limit }: Read, root?: string) {
  if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1) return []
  const rows = text.split(/\r?\n/)
  const header = /^<path>(.+)<\/path>$/.exec(rows[0])
  if (!header || projectPath(header[1], root) !== path ||
      rows[1] !== '<type>file</type>' || rows[2] !== '<content>') return []
  const ranges: [number, number][] = []
  for (let i = 3; i < rows.length && i - 3 < limit; i++) {
    const row = /^([1-9]\d*):(?: (.*))?$/.exec(rows[i])
    if (!row) break
    const n = Number(row[1])
    if (!Number.isSafeInteger(n) || n !== offset + (i - 3)) break
    if (!row[2]?.trim()) continue
    const last = ranges.at(-1)
    if (last && last[1] + 1 === n) last[1] = n
    else ranges.push([n, n])
  }
  return ranges
}

// Rebuild in tracking's admitted sequence window, independent of SSE cadence.
// The map (including raw call ids) lives only for the duration of a snapshot.
export function activityWindow(root?: string, sources?: string[]) {
  const calls = new Map<string, Activity>()
  const reads = new Map<string, Read>()
  const verified = new Map<string, [number, number][]>()
  return {
    observe({ type, seq, data }: HostEvent, checks: Map<string, Check>) {
      if (!data || !Number.isSafeInteger(seq)) return
      if (type === 'tool/result') {
        const id = data.message?.toolCallId ?? data.callId
        const read = id && reads.get(id)
        if (id && read) {
          const { path } = read
          reads.delete(id)
          const text = data.message?.content?.[0]?.text
          if (!data.error && !data.message?.isError && typeof text === 'string' &&
              !(data.meta?.exitCode ?? data.exitCode)) {
            const spans = lineRanges(text, read, root)
            if (spans.length) {
              // Bound retained metadata. Eviction can only remove proof.
              verified.set(path, [...(verified.get(path) ?? []), ...spans].slice(-512))
            }
          }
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
      const target = kind === 'test' ? undefined : file(data.arguments, root)
      const path = target?.path
      if (tool === 'read' && target && sources?.includes(target.path)) reads.set(data.callId, target)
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
    factLines: (): FactLines | undefined => sources?.map(path => verified.get(path) ?? []),
  }
}
