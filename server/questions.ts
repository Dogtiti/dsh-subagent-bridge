import { randomUUID } from 'node:crypto'
import type { Answer } from './api.js'
import type { State, Operation, Waiter } from './types.js'
import type { Host, Agent, Session, Question, QuestionRequest } from './host.js'
import { resolveWorker } from './registry.js'
import { approvalRequest, endDecisions, intentRequest, offerQuestions } from './decisions.js'
const questionCache = new WeakMap<
  Session,
  { seq: number; id?: string; value: ReturnType<typeof readQuestion> }
>()

export function questionOperation(state: State, sessionId: string) {
  if (state.disposed || !state.owned?.has(sessionId)) return
  const record = [...state.workers.values()].find((w) => w.sessionId === sessionId)
  if (record?.status !== 'open' || record.handedOff) return
  const owner = state.openQuestions?.get(sessionId)?.operationId
  // An accepted queue entry can be newer than the turn asking the question.
  return [...state.operations.values()].findLast(
    (op) =>
      op.sessionId === sessionId &&
      (!owner || owner === op.operationId) &&
      !op.endedAt &&
      !op.queued &&
      ['accepted', 'dispatching'].includes(op.status),
  )
}

export function releaseQuestions(state: State, op: Operation) {
  endDecisions(op)
  const record = state.workers.get(op.taskName)
  const pending = state.openQuestions?.get(op.sessionId)
  if (pending?.operationId === op.operationId || record?.handedOff)
    pending?.fail?.(new Error('Bridge operation ended'))
  if (!record?.handedOff && record?.operationId !== op.operationId) return
  state.questionAnswerers?.get(op.sessionId)?.()
  state.questionAnswerers?.delete(op.sessionId)
}

// A waiter can settle before DSH appends tool/result. Don't expose the same
// call a second time through the continued-session compatibility path.
const consumed = new WeakMap<Operation, number>()
const sequence = new WeakMap<object, number>()

export function attachQuestionAnswerer(state: State, agent: Agent | undefined, ctx: Host) {
  if (state.disposed || agent?.ctx === undefined || typeof agent.ctx.on !== 'function') return
  state.openQuestions ??= new Map()
  state.questionAnswerers ??= new Map()
  const sessionId = String(agent.id)
  if (!questionOperation(state, sessionId) || state.questionAnswerers.has(sessionId)) return
  const handler = (request: QuestionRequest, next: () => unknown) => {
    // Cordis also sends unscoped requests to scoped listeners.
    if (request?.agent !== agent || ctx.get('agents')?.get(sessionId) !== agent) return next()
    const questions = Array.isArray(request?.questions) ? request.questions : []
    if (!questions.length || questions.some(q => !q)) return next()
    const op = questionOperation(state, sessionId)
    if (!op || op.cancelRequested || op.handedOff || state.openQuestions.has(sessionId)) return next()
    // Never capture a batch the caller cannot safely see and answer.
    if (questions.some(q => q.intent !== undefined))
      return supported(questions) ? intentRequest(state, op, request, next) : next()
    if (op.workflowId && !supported(questions)) return next()
    return new Promise((resolve, reject) => {
      let remove: (() => void) | undefined
      const retire = () => {
        if (state.openQuestions.get(sessionId) !== waiter) return false
        state.openQuestions.delete(sessionId)
        waiter.cleanup()
        // Session disposal may race cancellation. A missing log must not
        // strand the waterfall or expose the retired question again.
        let seq = Infinity
        try {
          seq = ctx.get('sessions')?.get?.(sessionId)?.snapshotEvents().at(-1)?.seq ?? Infinity
        } catch {}
        retireQuestion(state, op, seq)
        state.panelEvents?.touch()
        return true
      }
      const waiter: Waiter = {
        instance: randomUUID(),
        cleanup() {
          remove?.()
          signal?.removeEventListener?.('abort', onAbort)
        },
        operationId: op.operationId,
        questions,
        settle(answer) {
          if (retire()) resolve(answer)
        },
        fail(error) {
          if (retire()) reject(error)
        },
      }
      const signal = request?.signal
      const onAbort = () => waiter.fail(new Error('the question was withdrawn'))
      state.openQuestions.set(sessionId, waiter)
      if (signal?.aborted === true) {
        waiter.fail(new Error('the question was withdrawn'))
        return
      }
      signal?.addEventListener?.('abort', onAbort)
      if (supported(questions))
        remove = offerQuestions(state, op, agent, questions, waiter.instance, answers => waiter.settle({ answers }))
      state.panelEvents?.touch()
    })
  }
  let offApproval: (() => void) | undefined
  try {
    offApproval = agent.ctx.on('approval/request', (request, next) => {
      if (request?.agent !== agent || ctx.get('agents')?.get(sessionId) !== agent ||
          !request.toolName || request.signal?.aborted) return next()
      const op = questionOperation(state, sessionId)
      if (!op || op.cancelRequested || op.handedOff) return next()
      return approvalRequest(state, ctx, op, request, next)
    }, { prepend: true })
  } catch { /* Older hosts may only support user questions. */ }
  try {
    // Desktop can consume this waterfall before a later listener runs.
    // Only the listener that claims a foreground call can wake its tool.
    const off = agent.ctx.on('user-questions/request', handler, { prepend: true })
    state.questionAnswerers.set(sessionId, () => { offApproval?.(); off?.() })
  } catch {
    offApproval?.()
    /* An older Host without the waterfall: the continued-state path still works. */
  }
}

export function askable(state: State, ctx: Host, targets: string[]) {
  for (const target of targets) {
    const resolved = resolveWorker(state, target)
    const sessionId = resolved === undefined ? target : resolved.sessionId
    if (!resolved || resolved.record?.outcome || resolved.record?.status === 'closed') continue
    const op = questionOperation(state, sessionId)
    const asked = op?.workflowId ? workflowQuestion(ctx, state, op) : pendingQuestion(ctx, sessionId, state)
    if (asked !== undefined) return { worker: target, ...asked }
  }
  return undefined
}

export function pendingQuestion(ctx: Host, sessionId: string, state?: State) {
  const op = state && questionOperation(state, sessionId)
  if (state && !op) return
  const open = state?.openQuestions?.get(sessionId)
  if (open !== undefined) {
    return {
      callId: `open:${sessionId}`,
      questions: open.questions.map((question) => ({
        id: String(question?.id ?? ''),
        question: String(question?.question ?? ''),
        ...(typeof question?.header === 'string' ? { header: question.header } : {}),
        ...(question?.multiSelect === true ? { multiSelect: true } : {}),
        ...(Array.isArray(question?.options)
          ? {
              options: question.options.map((option) => ({
                label: String(option?.label ?? ''),
                ...(typeof option?.description === 'string' ? { description: option.description } : {}),
              })),
            }
          : {}),
      })),
    }
  }
  const session = ctx.get('sessions')?.get?.(sessionId)
  if (session === undefined || session === null) return undefined
  const cached = questionCache.get(session)
  let value
  if (cached && cached.id === op?.operationId && session.seq != null && cached.seq === session.seq)
    value = cached.value
  else {
    value = readQuestion(session, op?.readFrom ?? op?.seqStart)
    questionCache.set(session, { seq: session.seq, id: op?.operationId, value })
  }
  if (value && op && (sequence.get(value) ?? -1) <= (consumed.get(op) ?? -1)) return
  return value
}

function readQuestion(session: Session, floor?: number) {
  const settled = new Set()
  let waiting,
    seq = -1
  for (const event of session.snapshotEvents()) {
    if (floor != null && event.seq <= floor) continue
    const id = event.data?.message?.toolCallId ?? event.data?.callId
    if (event.type === 'tool/result' && id) settled.add(id)
    if (event.type === 'tool/call' && event.data?.name === 'ask_user_question' && id) {
      waiting = event.data
      seq = event.seq
      settled.delete(id)
    }
  }
  if (!waiting?.callId || settled.has(waiting.callId)) return undefined
  let parsed
  try {
    parsed = typeof waiting.arguments === 'string' ? JSON.parse(waiting.arguments) : waiting.arguments
  } catch {
    return undefined
  }
  const questions: (Question & { multi_select?: boolean })[] = Array.isArray(parsed?.questions)
    ? parsed.questions
    : []
  if (!questions.length || questions.some(q => !q || 'intent' in Object(q))) return undefined
  const pending = {
    callId: String(waiting.callId),
    questions: questions.map((question) => ({
      id: String(question?.id ?? ''),
      question: String(question?.question ?? ''),
      ...(typeof question?.header === 'string' ? { header: question.header } : {}),
      ...(question?.multi_select === true || question?.multiSelect === true ? { multiSelect: true } : {}),
      ...(Array.isArray(question?.options)
        ? {
            options: question.options.map((option) => ({
              label: String(option?.label ?? ''),
              ...(typeof option?.description === 'string' ? { description: option.description } : {}),
            })),
          }
        : {}),
    })),
  }
  sequence.set(pending, seq)
  return pending
}

function retireQuestion(state: State, op: Operation, seq: number) {
  consumed.set(op, seq)
  const flow = op.workflowId && state.workflows.get(op.workflowId)
  if (!flow) return
  const job = [flow.control, ...flow.tasks].find(job => job?.operationId === op.operationId)
  if (job) delete job.pendingQuestion
}

export function consumeQuestion(state: State, op: Operation, question: object) {
  const seq = sequence.get(question)
  if (seq != null) retireQuestion(state, op, seq)
}

function supported(questions: Question[]) {
  // Never claim a batch that requires truncation or has ambiguous choices.
  return !(
    !questions.length ||
    questions.length > 12 ||
    new Set(questions.map((q) => q.id)).size !== questions.length ||
    questions.some(
      (q) =>
        typeof q.id !== 'string' || !q.id ||
        typeof q.question !== 'string' || !q.question ||
        q.id.length > 128 ||
        q.question.length > 2048 ||
        (q.options &&
          (!Array.isArray(q.options) || q.options.length > 32 ||
            q.options.some((o) => typeof o?.label !== 'string' || !o.label || o.label.length > 256 || (o.description?.length ?? 0) > 512) ||
            new Set(q.options.map((o) => o.label)).size !== q.options.length)),
    ) ||
    JSON.stringify(questions).length > 16384
  )
}

export function workflowQuestion(ctx: Host, state: State, op: Operation) {
  const flow = op.workflowId && state.workflows.get(op.workflowId)
  const { sessionId, operationId } = op
  const worker = state.workers?.get(op.taskName)
  if (
    !flow ||
    flow.status !== 'running' ||
    op.status !== 'accepted' ||
    op.cancelRequested ||
    op.handedOff ||
    ![flow.control, ...flow.tasks].some(
      (job) => job?.operationId === operationId && job.status === 'running' && job.worker === op.taskName,
    ) ||
    worker?.sessionId !== sessionId ||
    worker.operationId !== operationId ||
    (worker.workflowId != null && worker.workflowId !== flow.id) ||
    questionOperation(state, sessionId) !== op
  )
    return
  const pending = pendingQuestion(ctx, sessionId, state)
  if (!pending) return
  const open = state.openQuestions.get(sessionId)
  const seq = sequence.get(pending)
  if (open) {
    if (!open.instance) return
  } else {
    const service = ctx.get('userQuestions')
    const agent = ctx.get('agents')?.get(sessionId)
    if (seq == null || !service || !agent) return
    // A logged tool/call alone is not proof the host will accept an answer.
    try {
      if (service.continued && !service.continued(agent).some(q => q.callId === pending.callId)) return
    } catch {
      // A session projection may have been disposed while the caller checks for a question.
      return
    }
  }
  const { questions } = pending
  if (!supported(questions)) return
  return { workflowId: flow.id, operationId, worker: op.taskName, callId: pending.callId, instance: open?.instance ?? 'call:' + seq, questions }
}

export function validAnswers(prompt: { questions: Question[] }, answers: Answer[]) {
  return (
    Array.isArray(answers) &&
    answers.length === prompt.questions.length &&
    prompt.questions.every((q) => {
      const a = answers.find((item) => item?.id === q.id)
      if (
        !a ||
        !Array.isArray(a.selected) ||
        (a.custom !== undefined &&
          (typeof a.custom !== 'string' || !a.custom.trim() || a.custom.length > 2048))
      )
        return false
      const count = a.selected.length + (a.custom ? 1 : 0)
      return (
        count > 0 &&
        (q.multiSelect || count === 1) &&
        new Set(a.selected).size === a.selected.length &&
        a.selected.every((v) => q.options?.some((o) => o.label === v))
      )
    })
  )
}
