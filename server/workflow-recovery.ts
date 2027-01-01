import { createHash } from 'node:crypto'
import { replayHit, validateRequestId } from './idempotency.js'
import type { WorkflowSummary } from './workflows.js'
import type { State, Workflow } from './types.js'

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22)
}

// The request key is scoped to a project. A wait policy, grant or caller disconnect
// must never change which dispatch is found. Preserve task and dependency order.
export function workflowRequest(args: object, cwd: string, orchestrated: boolean, key: unknown) {
  const fields = Object.entries(args).filter(([k]) =>
    !['request_id', 'manualGrant', 'timeoutMs', 'signal', 'waitFor', 'cwd'].includes(k))
  const normalized = JSON.stringify(Object.fromEntries(fields), (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
  return { key: validateRequestId(key), fingerprint: digest([cwd, orchestrated, normalized]) }
}

export function workflowRequests(state: State) {
  const pending = new Map<string, { fingerprint: string; ready: Promise<Workflow> }>()
  function find(cwd: string, key: string) {
    return [...state.workflows.values()].find(f => f.cwd === cwd && f.client?.key === key)
  }
  async function read(cwd: string, key: unknown) {
    const id = validateRequestId(key)
    return pending.get(JSON.stringify([cwd, id]))?.ready ?? find(cwd, id)
  }
  async function submit(cwd: string, client: NonNullable<Workflow['client']>, launch: () => Promise<Workflow>) {
    if (state.registryError) throw new Error(state.registryError)
    const id = JSON.stringify([cwd, client.key])
    const active = pending.get(id)
    const prior = find(cwd, client.key)
    const previous = active ?? prior?.client
    if (previous && previous.fingerprint !== client.fingerprint)
      throw new Error('request_id conflict. Read dsh_workflow with the original cwd and request_id.')
    if (active || prior) {
      const flow = active ? await active.ready : prior!
      replayHit(state)
      return { flow, replayed: true }
    }
    // Only join admission. Each reader owns its timeout and AbortSignal.
    const ready = Promise.resolve().then(launch)
    pending.set(id, { fingerprint: client.fingerprint, ready })
    try {
      return { flow: await ready, replayed: false }
    } finally {
      pending.delete(id)
    }
  }
  return { read, submit }
}

export function needsAttention(flow: Workflow) {
  return ['awaiting_review', 'paused', 'blocked', 'failed'].includes(flow.status) ||
    !!flow.control?.pendingQuestion || flow.tasks.some(t => !!t.pendingQuestion)
}

export function workflowDeltas(state: State) {
  // Keep only bounded fingerprints, never reports. A cold or evicted cursor
  // yields a fresh snapshot, not a guessed delta.
  const snapshots = new Map<string, { id: string; tasks: Map<string, string> }>()
  function version(row: WorkflowSummary) { return digest(row) }
  function reply(row: WorkflowSummary, since?: string) {
    const revision = version(row)
    const before = since ? snapshots.get(since) : undefined
    const previous = before?.id === row.workflowId ? before.tasks : undefined
    const hashes = new Map(row.tasks.map(task => [task.name, digest(task)]))
    snapshots.delete(revision)
    snapshots.set(revision, { id: row.workflowId, tasks: hashes })
    if (snapshots.size > 128) snapshots.delete(snapshots.keys().next().value!)
    const { workflowId, status, stage, tasks, goal, cwd, reviews, control, ...meta } = row
    const base = { workflowId, status, stage, revision }
    const changed = !previous || since !== revision
    const result = changed ? {
      ...base, ...meta, changed, reset: !previous,
      verdict: reviews.at(-1)?.verdict,
      ...(row.review && row.review.length > 400 && { review: row.review.slice(0, 400), reviewTruncated: true }),
      ...(!previous && { goal, cwd }),
      removed: [...(previous?.keys() ?? [])].filter(name => !hashes.has(name)),
      control: control && { ...control, history: undefined },
      tasks: tasks.filter(t => previous?.get(t.name) !== hashes.get(t.name) || t.pendingQuestion)
        .map(({ history, acceptance, files, dependsOn, text, ...t }) => ({
          ...t, ...(text && { text: text.slice(0, 240), ...(text.length > 240 && { truncated: true }) }),
        })),
    } : { ...base, changed, persistenceWarning: row.persistenceWarning,
      ...(row.pendingDecisions && { pendingDecisions: row.pendingDecisions, next: row.next }) }
    const metrics = state.compactReads ??= { count: 0, fullBytes: 0, sentBytes: 0 }
    metrics.count++
    metrics.fullBytes += Buffer.byteLength(JSON.stringify(row, null, 2))
    metrics.sentBytes += Buffer.byteLength(JSON.stringify(result, null, 2))
    return result
  }
  return { version, reply }
}
