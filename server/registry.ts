import { errorMessage } from './utils.js'
import type { State, Settings, Worker, Operation, Outcome, Workflow } from './types.js'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { MAX_PERSISTED_WORKERS } from './constants.js'
import { MAX_OPERATIONS } from './operations.js'

// Version 1 predates workflows, operation receipts and per-day cost counters.
type Registry = Pick<State, 'daily' | 'dailyUnpriced' | 'preferences' | 'cursors'> & {
  version: 1
  workers: Worker[]
  operations?: Operation[]
  workflows?: Workflow[]
  baselines?: Record<string, number>
  readFloors?: Record<string, number>
}

function prune(state: State, settings: Settings) {
  for (const [key, item] of state.workflows ?? []) {
    if (state.workflows.size <= 100) break
    if (['completed','failed','cancelled'].includes(item.status)) state.workflows.delete(key)
  }
  const activeSessions = new Set()
  for (const op of state.operations?.values() ?? []) if (!op.endedAt) activeSessions.add(op.sessionId)
  const pinnedOps = new Set()
  for (const flow of state.workflows?.values() ?? []) {
    if (['completed','failed','cancelled'].includes(flow.status)) continue
    for (const job of [...flow.tasks, flow.control]) if (job?.operationId) pinnedOps.add(job.operationId)
  }
  const candidates = [...state.workers.values()]
    .filter(w => !activeSessions.has(w.sessionId) && !pinnedOps.has(w.operationId) && (!w.worktree || w.worktree.removed) && !state.pendingDispatch?.has(w.sessionId) && w.dispatchState !== 'dispatching' &&
      (w.status === 'closed' || (w.outcome && (w.countsTowardLimit === false || Date.now() - w.updatedAt > settings.workerTtlMs))))
    .sort((a, b) => Number(a.status !== 'closed') - Number(b.status !== 'closed') || a.updatedAt - b.updatedAt)
  for (const w of candidates) {
    if (state.workers.size <= MAX_PERSISTED_WORKERS) break
    state.workers.delete(w.taskName)
    for (const map of [state.baseline, state.readFloor, state.dispatched, state.owned]) map?.delete(w.sessionId)
    state.questionAnswerers?.get(w.sessionId)?.()
    state.questionAnswerers?.delete(w.sessionId)
  }
  if (state.operations?.size > MAX_OPERATIONS) {
    // Keep up to 200 settled client receipts in addition to every unresolved dispatch.
    // The key lives on the operation itself, so it cannot outlive or diverge from its result.
    const settled = [...state.operations.values()]
      .filter(op => op.client && op.endedAt && !['unknown', 'unverified'].includes(op.status))
      .sort((a, b) => a.endedAt! - b.endedAt!)
    for (const op of settled.slice(0, -MAX_OPERATIONS)) delete op.client
    const pinned = new Set([...state.workers.values()].map(w => w.operationId))
    for (const [id, op] of state.operations) {
      if (state.operations.size <= MAX_OPERATIONS) break
      if (!op.endedAt || op.client || pinned.has(id) || pinnedOps.has(id)) continue
      state.operations.delete(id)
      state.heads?.delete(id)
    }
  }
}

export function needsSlot(record: Worker, settings: Settings) {
  return record.countsTowardLimit !== false && (record.status === 'closed'
    || Date.now() - (record.updatedAt ?? record.createdAt) > settings.workerTtlMs)
}

export function saveWorkers(settings: Settings, state: State) {
  if (state.disposed || state.registryError) return Promise.resolve()
  state.panelEvents?.touch()
  prune(state, settings)
  if (typeof settings.workersFile !== 'string' || settings.workersFile === '') return Promise.resolve()
  const payload = JSON.stringify({
    operations: [...(state.operations?.values() ?? [])],
    daily: state.daily,
    dailyUnpriced: state.dailyUnpriced,
    workflows: [...(state.workflows?.values() ?? [])],
    preferences: state.preferences,
    cursors: state.cursors,
    version: 1,
    workers: [...state.workers.values()],
    baselines: Object.fromEntries(state.baseline ?? new Map()),
    readFloors: Object.fromEntries(state.readFloor ?? new Map()),
  } satisfies Registry, null, 2) + '\n'
  const write = async () => {
    /* Write beside the target and rename: a crash mid-write must not leave a truncated
     * registry that the next boot would read as "no workers". */
    const temporary = `${settings.workersFile}.tmp-${String(process.pid)}-${String((state.saves = (state.saves ?? 0) + 1))}`
    try {
      await mkdir(dirname(settings.workersFile), { recursive: true, mode: 0o700 })
      await writeFile(temporary, payload, { mode: 0o600 })
      await rename(temporary, settings.workersFile)
      state.persistenceError = undefined
    } catch (error) {
      /* Persistence is best effort: a failed write must not break a dispatch, but a silent
       * one loses the registry on the next boot, so say it out loud. */
      state.persistenceError = `worker registry persistence failed: ${errorMessage(error)}`
      try {
        if (state.onPersistenceError !== undefined) state.onPersistenceError(state.persistenceError)
        else console.warn(`subagent-bridge: could not save ${settings.workersFile}: ${errorMessage(error)}`)
      } catch { /* Logging must not break a dispatch. */ }
      await rm(temporary, { force: true }).catch(() => {})
    }
  }
  state.saving = (state.saving ?? Promise.resolve()).then(write, write)
  return state.saving
}

// Old workers could keep the previous workflow on a direct continuation.
// Some earlier loads also copied that stale ID onto the receipt. Only undo
// that copy when the workflow identifies a different attempt on this worker.
function restoredWorkflowId(state: State, entry: Worker, op: Operation | undefined) {
  const id = op?.workflowId ?? (typeof entry.workflowId === 'string' ? entry.workflowId : undefined)
  // Workflows use only spawn and followup.
  if (op?.kind === 'task-continue' || op?.kind === 'dispatch') return undefined
  if (!id || op?.kind !== 'followup') return id
  const flow = state.workflows.get(id)
  // Only settled workflows are pruned. A running follow-up cannot belong
  // to an archived workflow, even if a previous load stamped its receipt.
  if (!flow) return op.endedAt ? op.workflowId : undefined
  if (!['completed', 'failed', 'cancelled'].includes(flow.status)) return id
  const jobs = [...flow.tasks, flow.control, ...(flow.reviews ?? [])].filter(job => job != null)
  if (jobs.some(job => job.operationId === op.operationId ||
      ('history' in job && job.history?.some(attempt => attempt.operationId === op.operationId)))) return id
  // A completed plan can be retired without leaving a review or a current
  // control job. Absence from the job list alone does not disown its retries.
  const reused = jobs.some(job => ('worker' in job && job.worker === entry.taskName) ||
    (job.operationId && state.operations.get(job.operationId)?.sessionId === op.sessionId))
  return reused ? undefined : op.workflowId
}

/** Restore saved operations and pause unfinished workflows for inspection. */
export async function loadWorkers(settings: Settings, state: State) {
  let parsed: Registry
  try {
    parsed = JSON.parse(await readFile(settings.workersFile, 'utf8'))
    if (parsed?.version !== 1 || !Array.isArray(parsed.workers)) throw new Error('Unsupported worker registry format')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') state.registryError = 'Cannot restore worker registry: ' + errorMessage(error)
    return
  }
  state.owned ??= new Set()
  state.daily = parsed?.daily ?? {}
  state.dailyUnpriced = parsed?.dailyUnpriced ?? {}
  state.preferences = parsed?.preferences ?? {}
  state.cursors = parsed?.cursors ?? {}
  state.workflows ??= new Map()
  for (const flow of Array.isArray(parsed?.workflows) ? parsed.workflows : []) {
    if (typeof flow?.id !== 'string' || !Array.isArray(flow.tasks)) continue
    if (flow.status === 'running') flow.status = 'paused'
    // A previous process cannot vouch for a live waiter after restart.
    for (const job of [flow.control, ...flow.tasks]) if (job) delete job.pendingQuestion
    state.workflows.set(flow.id, flow)
  }
  state.operations ??= new Map()
  for (const op of Array.isArray(parsed?.operations) ? parsed.operations : []) {
    if (typeof op?.operationId !== 'string' || typeof op.sessionId !== 'string' || !Number.isFinite(op.seqStart)) continue
    if (op.status === 'dispatching') op.status = 'unknown'
    if (op.status === 'unknown') op.wasUncertain = true
    state.operations.set(op.operationId, op)
    if (!parsed.dailyUnpriced && op.endedAt != null && Number.isFinite(op.endedAt) && op.estimatedCost == null && !op.retryable &&
        !['aborted', 'cancelled', 'rejected'].includes(op.status)) {
      const date = new Date(op.endedAt).toISOString().slice(0, 10)
      state.dailyUnpriced[date] = (state.dailyUnpriced[date] ?? 0) + 1
    }
  }
  // A pre-RC6 receipt proves creation only for a fresh task or spawn.
  const created = new Set([...state.operations.values()]
    .filter(op => ['spawn', 'task'].includes(op.kind) && !['cancelled', 'rejected'].includes(op.status))
    .map(op => op.sessionId))
  for (const entry of Array.isArray(parsed?.workers) ? parsed.workers : []) {
    if (typeof entry?.taskName !== 'string' || typeof entry?.sessionId !== 'string') continue
    const op = entry.operationId ? state.operations.get(entry.operationId) : undefined
    const workflowId = restoredWorkflowId(state, entry, op)
    if (op) {
      if (workflowId) op.workflowId = workflowId
      else delete op.workflowId
    }
    const owned = entry.createdByBridge === true || created.has(entry.sessionId)
    if (owned) state.owned.add(entry.sessionId)
    state.workers.set(entry.taskName, {
      createdByBridge: owned,
      ...(entry.handedOff === true ? { handedOff: true } : {}),
      taskName: entry.taskName,
      sessionId: entry.sessionId,
      ...(workflowId ? { workflowId } : {}),
      ...(typeof entry.operationId === 'string' ? { operationId: entry.operationId } : {}),
      ...(entry.worktree ? { worktree: entry.worktree } : {}),
      status: entry.status === 'closed' ? 'closed' : 'open',
      /* Blocking tasks resume as non-counting records, exactly as they were written. */
      countsTowardLimit: entry.countsTowardLimit !== false,
      ...(typeof entry.root === 'string' ? { root: entry.root } : {}),
      createdAt: Number(entry.createdAt ?? Date.now()),
      updatedAt: Number(entry.updatedAt ?? Date.now()),
      ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }),
      ...(typeof entry.dispatchState === 'string' ? { dispatchState: entry.dispatchState === 'dispatching' ? 'unknown' : entry.dispatchState } : {}),
      ...(typeof entry.requestId === 'string' ? { requestId: entry.requestId } : {}),
      ...(typeof entry.dispatchError === 'string' ? { dispatchError: entry.dispatchError } : {}),
    })
    if (owned) state.dispatched.add(entry.sessionId)
  }
  for (const op of state.operations.values()) {
    if (!op.endedAt && !state.owned.has(op.sessionId)) {
      op.status = 'unverified'
      op.endedAt = Date.now()
    }
  }
  for (const [sessionId, seq] of Object.entries(parsed?.baselines ?? {})) {
    const value = Number(seq)
    if (typeof sessionId === 'string' && Number.isFinite(value)) state.baseline.set(sessionId, value)
  }
  state.readFloor ??= new Map()
  for (const [sessionId, seq] of state.baseline) {
    if (Number.isFinite(seq) && seq >= 0) state.readFloor.set(sessionId, seq)
  }
  for (const [sessionId, seq] of Object.entries(parsed?.readFloors ?? {})) {
    const value = Number(seq)
    if (Number.isFinite(value) && value >= 0) state.readFloor.set(sessionId, value)
  }
  // Upgrade retained rc.2 receipts before admitting more budgeted work.
  for (const flow of state.workflows.values()) {
    for (const job of [...flow.tasks, flow.control]) {
      if (job?.status === 'blocked' && job.operationId && /^(unknown|offline|dispatch outcome is unknown)/.test(job.error ?? '')) {
        job.status = 'uncertain'
        flow.waitingReceipt = true
      }
    }
    if (flow.spent != null) continue
    flow.spent = 0
    flow.currency = settings.currency ?? 'USD'
    for (const op of state.operations.values()) {
      if (op.workflowId !== flow.id || !op.endedAt || ['cancelled','rejected'].includes(op.status)) continue
      if (op.estimatedCost == null) flow.unpriced = (flow.unpriced ?? 0) + 1
      else flow.spent += op.estimatedCost
    }
    if (flow.budget != null && (flow.unpriced || flow.spent >= flow.budget)) flow.budgetExceeded = true
  }
  await state.reconcile?.()
}

/** Cache a terminal outcome for legacy workers without operation records. */
export async function rememberOutcome(settings: Settings, state: State, sessionId: string, value: Outcome) {
  if (typeof value === 'string') return
  for (const record of state.workers.values()) {
    if (record.sessionId !== sessionId || record.outcome !== undefined) continue
    record.outcome = value
    await saveWorkers(settings, state)
    return
  }
}


/**
 * Resolve a worker reference (task name or session id) to its session.
 * @param state - worker bookkeeping.
 * @param reference - task name or session id.
 * @returns `{ sessionId, taskName?, record? }`, or undefined when unknown.
 */

export function resolveWorker(state: State, reference: string) {
  const record = state.workers.get(reference)
  if (record !== undefined) return { sessionId: record.sessionId, taskName: record.taskName, record }
  /* Look the session up in the registry before falling back to "this bridge has dispatched
   * to it": the fallback carries no record, so close and followup would silently skip the
   * bookkeeping every worker call depends on. */
  for (const candidate of state.workers.values()) {
    if (candidate.sessionId === reference) return { sessionId: reference, taskName: candidate.taskName, record: candidate }
  }
  if (state.dispatched.has(reference)) return { sessionId: reference }
  return undefined
}

/**
 * Refuse a new worker when the open ones already fill the limit.
 * @param state - worker bookkeeping.
 * @param settings - resolved settings.
 */

export function assertCapacity(state: State, settings: Settings, ignore?: string) {
  const now = Date.now()
  /* In-flight spawns hold a slot before their first await, otherwise two concurrent calls
   * both read the old count and both proceed. The caller's own reservation is excluded: it
   * is the request being measured, not a competitor. Working directories share one budget. */
  let total = 0
  for (const [name] of state.reserved ?? []) {
    if (name === ignore) continue
    total += 1
  }
  for (const record of state.workers.values()) {
    if (record.status === 'closed') continue
    if (record.countsTowardLimit === false) continue
    /* A record nobody has touched for a whole TTL stops holding a slot. */
    if (now - Number(record.updatedAt ?? record.createdAt ?? 0) > settings.workerTtlMs) continue
    total += 1
  }
  if (total >= settings.maxWorkers) {
    throw new Error(
      `global worker limit reached (${settings.maxWorkers}); close one with dsh_close before spawning another`,
    )
  }
}

/**
 * Validate a task name the way the tool description promises.
 * @param value - candidate name.
 * @returns the normalized name.
 */

export function requireTaskName(value: unknown) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('task_name must be a non-empty string')
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')
  if (normalized === '') throw new Error('task_name must contain letters, digits, or underscores')
  return normalized
}
