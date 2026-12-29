import type { State, Settings, Operation, Check, Usage } from './types.js'
import type { Host, HostEvent, Session } from './host.js'
import { activityWindow } from './activity.js'
import { workerFacts } from './review-checks.js'
import { releaseTools } from './context.js'
import { observeCheck } from './checks.js'
import { finishOperation, operationReport } from './operations.js'
import { account, dayKey, estimate } from './routing.js'
import { saveWorkers } from './registry.js'
import { attachQuestionAnswerer, pendingQuestion, releaseQuestions, workflowQuestion } from './questions.js'
import { isHostContext, requestIdOf as rpcId } from './sessions.js'

const activity = (event: HostEvent) =>
  ({
    'turn/start': 'started',
    'step/start': 'step',
    'user/message': 'delivered',
    'request/context': 'model',
    'assistant/message': 'reply',
    'turn/end': event.data?.reason?.kind,
    'tool/call': event.data?.name ?? 'tool',
    'tool/result': 'tool finished',
  })[event.type]

export function outcome(op?: Operation) {
  if (!op?.endedAt) return undefined
  return op.status === 'completed' ? { completed: op.text ?? '' } : { errored: op.status }
}

// Take the first matching turn boundary, even when a UI user has since continued
// the session. Older hosts without source.rpcId fall back to the next turn.
export function refresh(ctx: Host, state: State, settings: Settings, op: Operation | undefined, observedEnd?: HostEvent, snapshot?: Omit<Session, 'id'>) {
  if (!op || op.endedAt || op.status === 'dispatching') return false
  const session = snapshot ?? ctx.get('sessions')?.get?.(op.sessionId)
  if (!session) return false
  state.heads ??= new Map()
  if (!observedEnd && state.heads.get(op.operationId) === session.seq && session.seq != null) return false
  const events = session.snapshotEvents()
  state.heads.set(op.operationId, session.seq)
  // DSH's seq is the next log offset. Some older adapters expose the
  // last event number instead. Retain the public cursor in host units.
  const offset = events[0]?.seq === 0 ? 1 : 0
  const start = op.seqStart - offset
  const tail = events.filter((e) => e.seq > start && !isHostContext(e))
  const delivery = tail.find((e) => e.type === 'user/message' && rpcId(e) === op.requestId)
  const hasRpc = events.some((e) => e.type === 'user/message' && rpcId(e))
  // Check for a manual takeover even if our next message is still queued.
  // Old adapters without request ids can only identify the first delivery.
  const firstMessage = delivery ?? (!hasRpc && !op.busyAtDispatch ? tail.find(e => e.type === 'user/message') : undefined)
  const outside = tail.find(e => e.type === 'user/message' && e !== firstMessage &&
    ![...state.operations.values()].some(item => item.sessionId === op.sessionId && item.requestId && item.requestId === rpcId(e)))
  const interruptedBeforeDelivery = outside && (!firstMessage || outside.seq < firstMessage.seq)
  if (
    !delivery && !interruptedBeforeDelivery &&
    (hasRpc ||
      op.status === 'unknown' ||
      (op.mode === 'steer' &&
        op.busyAtDispatch &&
        !tail.some((e) => e.type === 'user/message' || e.type === 'turn/start')))
  ) {
    op.queued = true
    return false
  }
  if (delivery && op.status === 'unknown') {
    op.status = 'accepted'
    const record = state.workers.get(op.taskName)
    if (record?.operationId === op.operationId) record.dispatchState = 'accepted'
  }
  const lower =
    delivery?.seq ?? (op.mode === 'steer' ? tail.find((e) => e.type === 'user/message')?.seq : undefined) ?? start
  op.queued = !interruptedBeforeDelivery && !delivery && op.busyAtDispatch && op.mode === 'queue' && !tail.some((e) => e.type === 'turn/start')
  if (op.queued) return false
  const firstStart =
    op.busyAtDispatch && op.mode === 'queue' ? tail.find((e) => e.type === 'turn/start')?.seq : undefined
  const floor = interruptedBeforeDelivery ? outside.seq : Math.max(lower, firstStart ?? 0)
  op.readFrom = floor
  let end: Pick<HostEvent, 'seq' | 'data'> | undefined =
    tail.find((e) => e.seq > floor && e.type === 'turn/end') ?? (observedEnd && observedEnd.seq > floor ? observedEnd : undefined)
  // A human can steer a running turn without a new turn/start. End our
  // receipt before that message, including for passive reads after reload.
  if (outside && outside.seq <= (end?.seq ?? Infinity)) {
    op.handedOff = true
    const record = state.workers.get(op.taskName)
    if (record?.sessionId === op.sessionId) record.handedOff = true
    end = { seq: outside.seq - 1, data: { reason: { kind: 'interrupted' } } }
  }
  const ceiling = end?.seq ?? session.seq
  // A steer is delivered at a later step. Usage before delivery belongs to
  // the previous request, even if the controller acknowledged it earlier.
  const boundary = op.steers?.length
    ? tail.find(
        (e) =>
          e.seq > floor &&
          e.type === 'user/message' &&
          op.steers?.some((s) => (rpcId(e) ? s.id === rpcId(e) : e.seq > s.after - offset)),
      )?.seq
    : op.chargeUntil
  const checks = new Map<string, Check>()
  let producedWork = false, toolCalls = 0, turns = 0
  const usage: Usage = {}
  let text = '',
    cost = 0,
    priced = true,
    model = op.selectedModel
  const logs = []
  const flow = op.workflowId ? state.workflows?.get(op.workflowId) : undefined
  const reviewer = flow?.stage === 'independent' && flow.control?.worker === op.taskName
  const task = flow?.orchestrated && flow.tasks.find(t => t.worker === op.taskName)
  const unverified = task ? new Set<string>() : undefined
  const facts = reviewer ? flow.reviewFacts : task ? workerFacts(flow, task.name) : undefined
  const sources = facts?.map(f => f.path)
  const stream = op.workflowId ? activityWindow(op.worktree?.path ?? op.root, sources) : undefined
  // The host emits request/context only on a model change.
  for (const e of events) {
    if (e.seq > ceiling) break
    const selection =
      e.type === 'request/header' ? e.data?.header?.config : e.type === 'request/context' ? e.data : null
    if (selection?.provider && selection?.model && (boundary == null || e.seq < boundary)) {
      if (e.seq > start || !op.selectedModel) model = { provider: selection.provider, model: selection.model }
    }
    if (e.seq < floor || e.seq <= start || isHostContext(e)) continue
    const label = activity(e)
    if (label) logs.push({ seq: e.seq, event: e.type, label: String(label).slice(0, 120), step: e.data?.step })
    if (boundary != null && e.seq > boundary) continue
    if (e.type === 'tool/call') toolCalls++
    if (e.type === 'turn/end') turns++
    if (['tool/call', 'tool/result', 'assistant/message'].includes(e.type)) producedWork = true
    if (observeCheck(checks, e, unverified) && flow?.orchestrated) op.checkLimit = true
    stream?.observe(e, checks)
    if (e.type !== 'assistant/message') continue
    const blocks = e.data?.message?.content
    if (Array.isArray(blocks)) {
      const message = blocks
        .filter((b) => b?.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
        .trim()
      if (message) text = message
    }
    const u = e.data?.usage
    const price = estimate(settings, model, u)
    if (price === null) priced = false
    else cost += price
    for (const [key, value] of Object.entries(u ?? {})) {
      if (Number.isFinite(value) && value >= 0 && key.endsWith('Tokens')) usage[key] = (usage[key] ?? 0) + value
    }
  }
  if (logs.at(-1)?.seq !== op.logs?.at(-1)?.seq) op.lastActivityAt = Date.now()
  op.logs = logs.slice(-50)
  if (stream) op.activities = stream.rows()
  const observed = [...checks.values()]
  op.failedChecks = observed.some(c => c.status === 'failed' && !c.retried)
  // Match while the exact command is still ephemeral. A runner name or a
  // worker's claim cannot stand in for the independent reviewer's call.
  if (sources) {
    op.factReads = stream?.factReads()
    op.factLines = stream?.factLines()
  }
  if (unverified) op.unverifiedChecks = unverified.size || undefined
  const required = reviewer ? flow.reviewChecks : task ? task.requiredChecks : undefined
  op.checks = observed.slice(-40).map(c => {
    const index = required?.findIndex(spec => spec.command === c.command) ?? -1
    return index < 0 ? { ...c } : { ...c, [reviewer ? 'reviewCheck' : 'taskCheck']: index + 1 }
  })
  op.model = model
  op.toolCalls = toolCalls
  op.turns = turns
  op.usage = Object.keys(usage).length ? usage : undefined
  op.estimatedCost = priced && op.usage ? cost : null
  op.currency = settings.currency ?? 'USD'
  if (!end) return false
  releaseTools(state, op)
  releaseQuestions(state, op)
  op.endCursor = ceiling + offset
  const reason = end.data?.reason
  if (reason?.kind === 'error' && typeof reason.error?.code === 'string') {
    op.errorCode = ['RATE_LIMIT', 'QUOTA', 'SERVER', 'SERVICE_UNAVAILABLE', 'OVERLOADED', 'TIMEOUT',
      'AUTH', 'BAD_REQUEST', 'CONTEXT_LENGTH', 'NOT_FOUND'].includes(reason.error.code) ? reason.error.code : 'HOST_ERROR'
    op.retryable =
      !producedWork &&
      !op.wasUncertain &&
      !op.steers?.length &&
      ['RATE_LIMIT', 'QUOTA', 'SERVER', 'SERVICE_UNAVAILABLE', 'OVERLOADED'].includes(op.errorCode)
  }
  if (!op.retryable) delete op.remaining
  const limit = settings.maxResultChars ?? 20000
  op.truncated = text.length > limit
  finishOperation(op, {
    seqEnd: ceiling,
    status: end.data?.reason?.kind ?? 'unknown',
    text: op.truncated ? text.slice(0, limit) + '\n\n…' : text,
  })
  state.heads.delete(op.operationId)
  account(state, settings, op)
  const worker = state.workers.get(op.taskName)
  if (worker?.operationId === op.operationId) {
    worker.outcome = outcome(op)
    worker.dispatchState = 'accepted'
  }
  state.settled?.(op)
  return true
}

// Recover a cold worker without waking an agent or replaying a prompt.
export async function refreshStored(ctx: Host, state: State, settings: Settings, op: Operation) {
  if (op.endedAt || ctx.get('sessions')?.get?.(op.sessionId)) return false
  const query = ctx.get('sessionQuery')
  if (!query?.observeSession) return false
  state.coldReads ??= new WeakMap()
  if ((state.coldReads.get(op) ?? 0) > Date.now()) return false
  state.coldReads.set(op, Date.now() + 3000)
  let observation
  try {
    observation = await query.observeSession(op.sessionId, {
      projectionMode: 'none',
      signal: AbortSignal.timeout(3000),
    })
    const events = observation.data?.readEvents
      ? await observation.data.readEvents(0, observation.cursor + 1)
      : observation.events
    if (!Array.isArray(events) || !events.length) return false
    return refresh(ctx, state, settings, op, undefined, { seq: events.length, snapshotEvents: () => events })
  } catch {
    // Unavailable or incomplete history never proves completion.
    return false
  } finally {
    observation?.[Symbol.dispose]?.()
  }
}

export function describe(ctx: Host, state: State, op: Operation) {
  const session = ctx.get('sessions')?.get?.(op.sessionId)
  const pending = !op.endedAt && !op.queued && session
    ? op.workflowId ? workflowQuestion(ctx, state, op) : pendingQuestion(ctx, op.sessionId, state)
    : undefined
  let status = op.status
  if (!op.endedAt && status === 'accepted') {
    status = !session
      ? 'offline'
      : pending
        ? 'waiting'
        : op.cancelRequested
          ? 'cancelling'
          : op.queued
            ? 'queued'
            : ctx.get('agents')?.get?.(op.sessionId)?.status === 'running'
              ? 'running'
              : 'pending'
  }
  return {
    ...operationReport(op),
    sessionId: op.sessionId,
    task_name: op.taskName,
    type: op.type,
    kind: op.kind,
    root: op.root,
    status,
    startedAt: op.startedAt,
    endedAt: op.endedAt,
    elapsedMs: op.durationMs ?? Date.now() - op.startedAt,
    lastActivity: op.logs?.at(-1)?.label,
    lastActivityAt: op.lastActivityAt ?? op.startedAt,
    step: op.logs?.findLast((e) => e.step != null)?.step,
    pendingQuestion: pending,
    budget: op.budget,
    estimatedCost: op.estimatedCost,
    currency: op.currency,
  }
}

export function onSessionEvent(ctx: Host, state: State, settings: Settings, session: Session, event: HostEvent) {
  if (state.disposed || !state.dispatched.has(session.id)) return
  state.panelEvents?.touch()
  // Some hosts materialize the agent only after accepting the prompt.
  // Register before the tool enters the request waterfall, not on a UI poll.
  if (event.type === 'tool/call' && event.data?.name === 'ask_user_question' && !state.questionAnswerers?.has(session.id))
    attachQuestionAnswerer(state, ctx.get('agents')?.get?.(session.id), ctx)
  if (!['turn/end', 'assistant/message', 'user/message'].includes(event.type) || isHostContext(event)) return
  let changed = false
  for (const op of state.operations.values()) {
    if (op.sessionId !== session.id || op.endedAt) continue
    if (op.status === 'dispatching') {
      // Prompt admission can complete after a very short turn.
      if (event.type === 'turn/end') {
        state.earlyEnds ??= new WeakMap()
        state.earlyEnds.set(op, event)
      }
      continue
    }
    if (op.status !== 'accepted' && op.status !== 'unknown') continue
    if (event.type === 'assistant/message' && op.budget == null && settings.dailyBudget == null) continue
    changed = refresh(ctx, state, settings, op, event.type === 'turn/end' ? event : undefined) || changed
    if (
      !op.endedAt &&
      !op.queued &&
      !op.cancelRequested &&
      op.estimatedCost != null &&
      state.workers.get(op.taskName)?.operationId === op.operationId
    ) {
      const today = state.daily?.[dayKey()] ?? 0
      const inFlight = [...state.operations.values()].reduce(
        (sum, o) => sum + (!o.endedAt ? (o.estimatedCost ?? 0) : 0),
        0,
      )
      if (op.estimatedCost >= (op.budget ?? Infinity) || today + inFlight >= (settings.dailyBudget ?? Infinity)) {
        op.budgetExceeded = true
        void state
          .cancel?.({ worker: op.taskName, operationId: op.operationId })
          .catch((error) => ctx.logger?.warn?.(String(error)))
      }
    }
  }
  if (changed) {
    void saveWorkers(settings, state)
    void state.reconcile?.().catch((error) => ctx.logger?.warn?.(String(error)))
  }
}

// One short-lived subscription per waiting call. Poll only as a fallback for
// legacy hosts and question waiters without a corresponding session event.
export function nextActivity(ctx: Host, ids: string[], ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    let off: (() => void) | undefined
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      off?.()
      resolve()
    }
    const timer = setTimeout(done, Math.max(0, Math.min(ms, 1200)))
    off = ctx.on?.('session/event', (session, event) => {
      if (
        ids.includes(session?.id) &&
        ['turn/end', 'tool/call', 'assistant/message', 'user/message'].includes(event.type)
      )
        done()
    })
    if (signal?.aborted) done()
    else signal?.addEventListener('abort', done, { once: true })
  })
}
