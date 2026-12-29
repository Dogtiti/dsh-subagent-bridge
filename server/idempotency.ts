// Based on Merlin3dd's request_id proposal in #7. The operation is the receipt:
// a late host event and a registry reload must see the same source of truth.
import { createHash } from 'node:crypto'
import type { Host } from './host.js'
import type { Operation, Settings, State } from './types.js'
import { finishOperation, operationReport } from './operations.js'
import { resolveWorker, saveWorkers } from './registry.js'
import { refresh, refreshStored } from './tracking.js'
import { requestIdOf } from './sessions.js'

export type ClientRequest = {
  key: string
  fingerprint: string
  refused?: boolean
  workspace?: Awaited<ReturnType<typeof import('./sessions.js').attachToWorkspace>>
  forkTurns?: string
}
export type RequestOptions = { request_id?: string; retry?: boolean }

export function replayHit(state: State) {
  state.replayHits = (state.replayHits ?? 0) + 1
}

export function validateRequestId(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error('request_id must be a non-empty string of at most 200 characters without control characters')
  return value
}

type Reply = { sessionId: string; accepted: boolean; operationId?: string }
type Dispatch = (request?: ClientRequest, reuse?: Operation) => Promise<Reply>

export function keyedRequests(ctx: Host, state: State, settings: Settings) {
  const pending = new Map<string, { fingerprint: string; promise: Promise<Reply> }>()
  const find = (key: string) => [...state.operations.values()].find(op => op.client?.key === key)
  const live = (op: Operation) => ctx.get('sessions')?.get?.(op.sessionId)

  async function reconcile(op: Operation) {
    const previous = op.status
    // A receipt can arrive even after local clearance, before an explicit retry.
    if (op.status === 'cleared' && live(op)?.snapshotEvents().some(e =>
      e.type === 'user/message' && e.seq > op.seqEnd! && requestIdOf(e) === op.requestId)) {
      delete op.endedAt
      delete op.seqEnd
      delete op.durationMs
      op.status = 'unknown'
      state.heads?.delete(op.operationId)
    }
    if (refresh(ctx, state, settings, op) || await refreshStored(ctx, state, settings, op) || previous !== op.status)
      await saveWorkers(settings, state)
  }

  function unknown(op: Operation) {
    const details = { code: 'DISPATCH_UNKNOWN', persistenceWarning: state.persistenceError, dispatchState: 'unknown', requestId: op.client!.key,
      sessionId: op.sessionId, operationId: op.operationId, task_name: op.taskName }
    return Object.assign(new Error('Dispatch has unknown outcome. Inspect dsh_result before dsh_abort. ' + JSON.stringify(details)), details)
  }

  async function run(kind: 'task' | 'spawn', args: RequestOptions, dispatch: Dispatch) {
    const { request_id, retry } = args
    if (request_id === undefined && retry === undefined) return dispatch()
    const key = validateRequestId(request_id)
    if (retry !== undefined && typeof retry !== 'boolean') throw new Error('retry must be boolean')
    if (state.registryError) throw new Error(state.registryError)
    // Inputs are normalized scalar tool fields. Never persist the prompt or signal.
    const fields = Object.entries(args)
      .filter(([name, value]) => value !== undefined && !['signal', 'timeoutSeconds', 'retry', 'request_id'].includes(name))
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    const fingerprint = createHash('sha256').update(JSON.stringify([kind, fields])).digest('hex')
    const active = pending.get(key)
    const prior = find(key)
    if (!active && !prior && retry) throw new Error('Unknown request_id. Inspect the original session before starting new work.')
    const saved = active ?? prior?.client
    if (saved && saved.fingerprint !== fingerprint) throw new Error('request_id conflict: different dispatch arguments')
    if (active) {
      const result = await active.promise
      replayHit(state)
      return { ...structuredClone(result), replayed: true }
    }

    const attempt = async () => {
      let reuse: Operation | undefined
      if (prior) {
        await reconcile(prior)
        if (['unknown', 'dispatching', 'unverified'].includes(prior.status)) throw unknown(prior)
        if (prior.status === 'cleared') {
          if (!retry) throw new Error('Receipt cleared. Inspect the session before using retry:true')
          const worker = state.workers.get(prior.taskName)
          if (worker?.operationId !== prior.operationId || worker.sessionId !== prior.sessionId ||
              live(prior)?.seq !== prior.endCursor) throw new Error('Cannot verify original worker or session continued outside the Bridge')
          reuse = prior
        } else if (!retry || !prior.client?.refused) {
          replayHit(state)
          const rejected = prior.client?.refused === true
          return {
            ...operationReport(prior), requestId: key, sessionId: prior.sessionId, accepted: !rejected,
            idempotent: true, replayed: true, workspace: prior.client?.workspace,
            ...(kind === 'spawn' ? { task_name: prior.taskName, fork_turns: prior.client?.forkTurns } : {
              mode: prior.mode, created: prior.kind === 'task', text: prior.text ?? '', truncated: prior.truncated,
              status: rejected ? 'not-accepted' : prior.status, running: !prior.endedAt,
            }),
            ...(state.persistenceError && { persistenceWarning: state.persistenceError }),
          }
        }
      }
      let result
      try {
        result = await dispatch({ key, fingerprint, workspace: reuse?.client?.workspace, forkTurns: reuse?.client?.forkTurns }, reuse)
      } catch (error) {
        const op = find(key)
        if (op?.status === 'unknown') throw unknown(op)
        throw error
      }
      const op = find(key)
      if (op?.status === 'unknown') throw unknown(op)
      return { ...result, requestId: key, idempotent: true }
    }
    const promise = Promise.resolve().then(attempt)
    pending.set(key, { fingerprint, promise })
    try { return await promise } finally { pending.delete(key) }
  }

  async function abort({ request_id, worker }: { request_id?: string; worker?: string }) {
    const record = worker ? resolveWorker(state, worker)?.record : undefined
    const op = request_id === undefined ? state.operations.get(record?.operationId ?? '') : find(validateRequestId(request_id))
    if (!op?.client || (worker !== undefined && record?.operationId !== op.operationId)) throw new Error('Unknown request_id or mismatched worker')
    if (pending.has(op.client.key)) throw new Error('Request still in flight')
    await reconcile(op)
    if (pending.has(op.client.key)) throw new Error('Request still in flight')
    const target = state.workers.get(op.taskName)
    if (op.status !== 'unknown') return { cleared: false, status: op.status, operationId: op.operationId }
    const session = live(op)
    if (!session || op.endedAt || !state.owned.has(op.sessionId) || target?.operationId !== op.operationId ||
        target.sessionId !== op.sessionId || state.pendingDispatch.has(op.sessionId) ||
        session.seq !== op.seqStart || !Number.isSafeInteger(session.seq) ||
        ctx.get('agents')?.get?.(op.sessionId)?.status === 'running')
      throw new Error('Cannot verify an idle, unchanged worker. Check dsh_result before recovery.')
    // Both zero-based (next offset) and one-based (last event) hosts exist.
    const events = session.snapshotEvents()
    const last = events.at(-1)?.seq ?? (session.seq === 0 ? -1 : undefined)
    if (last === undefined || (events.length && last + (events[0].seq === 0 ? 1 : 0) !== session.seq))
      throw new Error('Cannot verify the session event boundary')
    finishOperation(op, { status: 'cleared', seqEnd: last })
    op.endCursor = session.seq
    delete target.dispatchState
    delete target.dispatchError
    await saveWorkers(settings, state)
    return { cleared: true, dispatchState: 'cleared', operationId: op.operationId, requestId: op.client.key,
      sessionId: op.sessionId, confirmed: false, persistenceWarning: state.persistenceError }
  }
  return { run, abort }
}
