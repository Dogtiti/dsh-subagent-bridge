import { BridgeError, hostCall } from './diagnostics.js'
import { errorMessage } from './utils.js'
import type { State, Settings, Target, Operation, Changes, TreeAction } from './types.js'
import type { Host } from './host.js'
import { resolveWorker, saveWorkers } from './registry.js'
import { usageReport } from './routing.js'
import { workerStatus } from './sessions.js'
import { describe, nextActivity, outcome, refresh, refreshStored } from './tracking.js'
import { inspectTree } from './worktrees.js'
import { endDecisions, pendingDecisions, questionOperation } from './decisions.js'

const size = (value: number | undefined, fallback: number, maximum: number) => (value != null && Number.isInteger(value) && value > 0 ? Math.min(value, maximum) : fallback)

export function management(ctx: Host, state: State, settings: Settings) {
  const get = ({ worker, operationId }: Target) => {
    const record = worker ? resolveWorker(state, worker)?.record : undefined
    const id = operationId ?? record?.operationId
    const op = id == null ? undefined : state.operations.get(id)
    if (!op || (worker && record?.sessionId !== op.sessionId)) throw new BridgeError('unknownWorker')
    return op
  }
  const read = async (args: Target) => {
    const op = get(args)
    if (refresh(ctx, state, settings, op) || (await refreshStored(ctx, state, settings, op)))
      await saveWorkers(settings, state)
    return op
  }
  const report = async (op: Operation, inspect: boolean) => {
    const result: ReturnType<typeof describe> & { changes?: Changes; changesWarning?: string } = describe(ctx, state, op)
    if (inspect && op.worktree && !op.worktree.removed) {
      try {
        result.changes = await inspectTree(op.worktree)
      } catch (error) {
        result.changesWarning = errorMessage(error)
      }
    }
    return result
  }
  const cancel = async (args: Target) => {
    const op = await read(args)
    if (op.endedAt) return { accepted: false, confirmed: op.status === 'aborted', status: op.status }
    if (state.workers.get(op.taskName)?.operationId !== op.operationId || op.queued || op.status !== 'accepted') {
      throw new BridgeError('cannotCancel')
    }
    const controller = ctx.get('sessionController')
    if (typeof controller?.cancel !== 'function') throw new BridgeError('cancelUnsupported')
    if (ctx.get('agents')?.get?.(op.sessionId)?.status !== 'running') throw new BridgeError('noActiveTurn')
    if (!op.cancelRequested) {
      op.cancelRequested = true
      try {
        const receipt = await hostCall(() => controller.cancel!({ sessionId: op.sessionId }))
        if (!receipt?.accepted) throw new BridgeError('cancelRefused')
        endDecisions(op)
      } catch (error) {
        delete op.cancelRequested
        throw error
      }
    }
    const deadline = Date.now() + size(args.timeoutMs, 2000, 10000)
    while (!op.endedAt && !args.signal?.aborted) {
      refresh(ctx, state, settings, op)
      if (op.endedAt || Date.now() >= deadline) break
      await nextActivity(ctx, [op.sessionId], deadline - Date.now(), args.signal)
    }
    await saveWorkers(settings, state)
    return {
      accepted: true,
      confirmed: String(op.status) === 'aborted',
      status: op.endedAt ? op.status : 'cancelling',
      operationId: op.operationId,
    }
  }
  state.cancel = cancel
  return {
    cancel,
    async status(args: Target) {
      const latest = await read(args)
      if (!args.operationId && latest.queued) {
        const asking = questionOperation(state, latest.sessionId)
        if (asking && pendingDecisions(asking).length)
          return report(await read({ operationId: asking.operationId }), true)
      }
      return report(latest, true)
    },
    async logs(args: Target & { limit?: number }) {
      const op = await read(args)
      return { operationId: op.operationId, events: (op.logs ?? []).slice(-size(args.limit, 10, 50)) }
    },
    async result(args: Target) {
      const op = await read(args)
      return { ...(await report(op, !!op.endedAt)), text: op.text ?? '', truncated: op.truncated ?? false }
    },
    async worktree(args: Target & TreeAction) {
      const op = await read(args)
      const record = state.workers.get(op.taskName)
      const tree = record?.worktree
      if (!tree || tree.path !== op.worktree?.path) throw new Error('Unknown worktree')
      if (['apply', 'cleanup'].includes(args.action ?? '')) {
        const busy = [...state.operations.values()].some(
          (other) => other.worktree?.path === tree.path && !other.endedAt,
        )
        if (
          busy ||
          state.pendingDispatch.has(op.sessionId) ||
          ctx.get('agents')?.get?.(op.sessionId)?.status === 'running'
        ) {
          throw new Error('Worktree still in use')
        }
      }
      const result = await inspectTree(tree, args)
      if (op.checks?.length) result.checks = op.checks
      if (result.removed) {
        for (const item of state.operations.values())
          if (item.worktree?.path === tree.path) item.worktree.removed = true
        record.status = 'closed'
        await saveWorkers(settings, state)
      }
      return result
    },
    async usage(args = {}) {
      return usageReport(state, settings, args)
    },
    async listWorkers({ status, root, offset = 0, include_text = true, limit = include_text ? 50 : 200, includeResults = false }: { status?: string; root?: string; offset?: number; limit?: number; include_text?: boolean; includeResults?: boolean } = {}) {
      const rows = []
      let changed = false
      for (const record of [...state.workers.values()].reverse()) {
        if (root && root !== record.root) continue
        const op = record.operationId ? state.operations.get(record.operationId) : undefined
        if (op && refresh(ctx, state, settings, op)) changed = true
        const info = op ? describe(ctx, state, op) : undefined
        const closed = record.status === 'closed'
        const answer =
          outcome(op) ?? record.outcome ?? (info ? info.status : workerStatus(ctx, record.sessionId, state, settings))
        const value = closed ? 'closed' : answer
        const phase =
          typeof answer === 'string'
            ? answer
            : answer.errored === 'aborted'
              ? 'cancelled'
              : answer.errored !== undefined
                ? 'errored'
                : 'completed'
        if (status && (status === 'closed' ? !closed : phase !== status)) continue
        if (include_text === false) {
          rows.push({
            task_name: record.taskName, sessionId: record.sessionId, requestId: op?.client?.key ?? record.requestId,
            operationId: record.operationId, status: closed ? 'closed' : phase, hasResult: typeof answer !== 'string',
          })
          continue
        }
        const { pendingQuestion, checks, ...meta } = info ?? {}
        rows.push({
          ...meta,
          task_name: record.taskName,
          sessionId: record.sessionId,
          root: record.root ?? '(default)',
          phase,
          closed,
          status:
            !includeResults && typeof value !== 'string' && value.completed && value.completed.length > 160
              ? { completed: value.completed.slice(0, 160) + '…' }
              : value,
          ...(record.dispatchState === 'unknown' || record.dispatchState === 'dispatching'
            ? {
                dispatchState: record.dispatchState,
                requestId: op?.client?.key ?? record.requestId,
                operationId: record.operationId,
                ...(record.dispatchError ? { dispatchError: record.dispatchError } : {}),
              }
            : {}),
          ...(state.persistenceError ? { persistenceWarning: state.persistenceError } : {}),
        })
      }
      if (changed) await saveWorkers(settings, state)
      const start = Number.isInteger(offset) && offset > 0 ? offset : 0
      return rows.slice(start, start + size(limit, include_text ? 50 : 200, 200))
    },
  }
}
