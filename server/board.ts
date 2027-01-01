import { scopeWarning } from './context.js'
import { pendingDecisions, questionOperation } from './decisions.js'
import type { State, Settings, Workflow, Job, Operation } from './types.js'
import type { Host } from './host.js'
import type { WorkflowSummary } from './workflows.js'
import type { WorkerApi } from './api.js'

type Result = Awaited<ReturnType<WorkerApi['result']>>
type Link = { operationId?: string; name?: string }
type WorkerCard = {
  operationId: string
  task_name: string
  title?: string
  root: string
  models: string[]
  type: string
  createdAt: number
  completedAt?: number
  status: string
  lane: string
  issue?: string
  budgetExceeded?: boolean
}
import { MAX_PERSISTED_WORKERS } from './constants.js'
import { workflowQuestion } from './questions.js'
import { saveWorkers } from './registry.js'
import { safeTitle } from './sessions.js'
import { describe, refresh } from './tracking.js'

function column(status: string) {
  if (status === 'completed' || status === 'awaiting_review') return status
  if (['cancelled', 'aborted', 'closed'].includes(status)) return 'cancelled'
  if (['running', 'queued', 'pending', 'accepted', 'dispatching', 'cancelling'].includes(status)) return 'running'
  return 'blocked'
}

const excerpt = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 180) : undefined)

// An advisory review never replaces the caller's acceptance. Only the latest
// round is relevant after a revision.
export function currentReview(flow: Pick<Workflow,'reviews'|'status'|'revisions'>) {
  const review = flow.reviews?.at(-1)
  if (flow.status !== 'awaiting_review' || review?.role !== 'independent') return
  if (review.revision != null && review.revision !== flow.revisions) return
  if (!['accept', 'revise'].includes(review.verdict)) return
  return { verdict: review.verdict, task: review.task, feedback: excerpt(review.feedback) }
}

const chain = (tasks: Pick<Job, "name" | "status" | "pendingQuestion">[]) => tasks.map(({ name, status, pendingQuestion }) => ({ name, status: pendingQuestion ? 'waiting' : status }))

function workflowCard(flow: Workflow, state: State, ctx: Host) {
  const tasks = flow.tasks
  const jobs = [flow.control, ...tasks].filter(job => job != null)
  // The session can open a waiter before the scheduler updates the job.
  // Link to the current waiting worker without sending choices to Studio.
  const waiting = flow.status === 'running' && jobs.find(job => {
    if (!job.operationId || job.status !== 'running') return false
    const op = state.operations.get(job.operationId)
    return op?.workflowId === flow.id && op.taskName === job.worker &&
      (workflowQuestion(ctx, state, op) || pendingDecisions(op).length)
  })
  const pending = waiting || jobs.find((job) => job.pendingQuestion || job.status === 'waiting')
  const problem = jobs.find((job) => ['failed', 'blocked', 'uncertain'].includes(job.status))
  const current = pending ?? jobs.find((job) => ['running', 'dispatching', 'accepted'].includes(job.status))
  const status = flow.status === 'running' && pending ? 'waiting' : flow.status
  const lane = column(status)
  const focus = lane === 'blocked' ? (pending ?? problem) : status === 'running' ? current : undefined
  const decision = pending?.operationId ? pendingDecisions(state.operations.get(pending.operationId))[0] : undefined
  const question = pending?.pendingQuestion?.questions?.[0]?.question || decision?.reason || decision?.toolName
  const failure = flow.error ? flow : problem
  const lastReview = flow.reviews?.at(-1)
  const completedAt =
    lastReview?.verdict === 'accept'
      ? lastReview.at
      : Math.max(0, ...tasks.map((job) => job.history?.at(-1)?.endedAt ?? 0))
  return {
    workflowId: flow.id,
    agents: chain(tasks),
    goal: (flow.goal === 'Batch' && tasks.length ? tasks.map((job) => job.name).join(' · ') : (flow.goal ?? '')).slice(
      0,
      120,
    ),
    root: flow.cwd || '(default)',
    models: [...new Set([current, ...tasks].map((job) => job?.modelUsed?.model).filter(Boolean))],
    createdAt: flow.createdAt,
    completedAt: status === 'completed' && completedAt ? completedAt : undefined,
    stage: flow.stage,
    status,
    lane,
    total: tasks.length,
    done: tasks.filter((job) => job.status === 'completed').length,
    focus: focus === flow.control ? undefined : focus?.name,
    issue: lane === 'blocked' ? excerpt(question || failure?.error) : undefined,
    diagnostic: lane === 'blocked' && !question ? failure?.diagnostic : undefined,
    waitingKey: waiting ? (waiting === flow.control
      ? 'role:' + (/^bridge_(plan|replan|independent|review)_/.exec(waiting.name)?.[1] ?? flow.stage)
      : 'task:' + waiting.name) : undefined,
    budgetExceeded: flow.budgetExceeded,
    review: currentReview(flow),
  }
}

function taskStatus(info: { status: string }, text?: string) {
  if (info.status === 'completed' && /^BLOCKED:/i.test(text?.trimStart() ?? '')) return 'blocked'
  return info.status
}

// A later manual turn can change the session title after the bridge's receipt
// is frozen. Never borrow that title or link to the new conversation.
export function linkedSession(ctx: Host, state: State, op?: Operation) {
  if (!op || op.handedOff || !state.owned?.has(op.sessionId)) return
  const record = state.workers.get(op.taskName)
  if (record?.sessionId !== op.sessionId || record.handedOff) return
  const live = ctx?.get?.('sessions')?.get?.(op.sessionId)
  if (!live || (op.endedAt && (!Number.isFinite(op.endCursor) || live.seq !== op.endCursor))) return
  return live
}

function conversations(ctx: Host, state: State, jobs: Link[]) {
  return jobs.flatMap((job) => {
    const op = job.operationId ? state.operations.get(job.operationId) : undefined
    return op && linkedSession(ctx, state, op) ? [{ name: job.name, sessionId: op.sessionId }] : []
  })
}

const questions = (jobs: Pick<Result, "pendingQuestion">[]) => jobs.flatMap((job) => job.pendingQuestion?.questions?.map((q) => q.question) ?? [])
const brief = (text?: string) => (text && text.length > 420 ? text.slice(0, 420) + '…' : text)

// The drawer needs the decision and outstanding questions, not the event log.
// Keep the full reports on the original MCP tools.
export function boardWorkflow(ctx: Host, state: State, flow: WorkflowSummary) {
  const jobs = [flow.control, ...flow.tasks].filter(job => job != null)
  const review = currentReview(flow)
  const settled = ['completed', 'cancelled'].includes(flow.status)
  // Studio metadata stays off the MCP summary. Use the stored jobs for both
  // the issue and its code, and fall back to the summary for evicted runs.
  const source = state.workflows.get(flow.workflowId) ?? flow
  const failure = source.error ? source : [source.control, ...source.tasks].find(
    job => job && ['failed', 'blocked', 'uncertain'].includes(job.status),
  )
  return {
    workflowId: flow.workflowId,
    evidence: flow.evidence,
    canRerun: flow.canRerun,
    rerunOf: flow.rerunOf && state.workflows.has(flow.rerunOf) ? flow.rerunOf : undefined,
    rerunId: flow.rerunId && state.workflows.has(flow.rerunId) ? flow.rerunId : undefined,
    agents: chain(flow.tasks),
    goal: flow.goal,
    root: flow.cwd,
    status: flow.status,
    total: flow.tasks.length,
    done: flow.tasks.filter((job) => job.status === 'completed').length,
    canResume: flow.canResume,
    scopeWarnings: [...new Set(jobs.map(j => scopeWarning(j.toolScope)).filter(w => w != null))],
    canRetryReview: flow.canRetryReview,
    reparseOperationId: flow.canReparse ? flow.control?.operationId : undefined,
    budgetExceeded: !settled && flow.budgetExceeded,
    unpriced: flow.unpriced,
    questions: settled ? [] : [...questions(jobs), ...(flow.pendingDecisions ?? [])
      .map(d => (d.reason || d.toolName)?.slice(0, 420)).filter(s => s !== undefined)],
    issue: settled ? undefined : failure?.error,
    diagnostic: !settled && failure && 'diagnostic' in failure ? failure.diagnostic : undefined,
    review: review && { ...review, feedback: flow.reviews.at(-1)!.feedback },
    result:
      flow.status === 'completed'
        ? brief(flow.review || (flow.tasks.length === 1 ? flow.tasks[0].text : undefined))
        : undefined,
    conversations: conversations(ctx, state, !settled && flow.control?.pendingQuestion ? jobs : flow.tasks),
  }
}

export function boardResult(state: State, info: Result, ctx: Host) {
  const op = info.operationId ? state.operations.get(info.operationId) : undefined
  const latest = state.workers.get(info.task_name)?.operationId === info.operationId
  const status = taskStatus(info, info.text)
  return {
    goal: info.task_name,
    scopeWarnings: [scopeWarning(info.toolScope)].filter(w => w != null),
    root: info.root,
    status,
    questions: questions([info]),
    issue:
      status === 'blocked'
        ? info.text?.trim().replace(/^BLOCKED:\s*/i, '') || info.errorCode
        : info.fallbackError || info.errorCode,
    result: status === 'completed' ? brief(info.text) : undefined,
    conversations: conversations(ctx, state, [info]),
    workflowId: info.workflowId && state.workflows.has(info.workflowId) ? info.workflowId : undefined,
    canCancel: latest && !op?.queued && !op?.endedAt && ['running', 'waiting'].includes(info.status),
  }
}

// Workflows own all their attempts, even after the parent leaves history.
// Scan retained workers once. The paginated MCP list can cut off live work.
export async function boardSnapshot(ctx: Host, state: State, settings: Settings) {
  await state.reconcile?.()
  const active: WorkerCard[] = [],
    history: WorkerCard[] = []
  let changed = false
  for (const record of state.workers.values()) {
    let op = record.operationId ? state.operations.get(record.operationId) : undefined
    if (!op || op.workflowId) continue
    if (refresh(ctx, state, settings, op)) changed = true
    // The newest receipt can be queued behind a turn awaiting an answer.
    if (op.queued || state.openQuestions?.has(record.sessionId)) {
      const owner = questionOperation(state, record.sessionId)
      if (owner && owner !== op && !owner.workflowId) {
        if (refresh(ctx, state, settings, owner)) changed = true
        if (!owner.endedAt && (pendingDecisions(owner).length || describe(ctx, state, owner).pendingQuestion)) op = owner
      }
    }
    const info = describe(ctx, state, op)
    const status = taskStatus(info, op.text)
    const lane = column(status)
    const live = linkedSession(ctx, state, op)
    const title = live && safeTitle(ctx.get('sessionTitle'), live)
    const rows = op.endedAt && (lane === 'completed' || lane === 'cancelled') ? history : active
    rows.push({
      operationId: op.operationId,
      task_name: record.taskName,
      title: title?.slice(0, 120),
      root: record.root || '(default)',
      models: op.model?.model ? [op.model.model] : [],
      type: op.type,
      createdAt: op.startedAt,
      completedAt: status === 'completed' ? op.endedAt : undefined,
      status,
      lane,
      issue:
        status === 'blocked' && info.status === 'completed'
          ? excerpt(op.text?.trimStart().replace(/^BLOCKED:\s*/i, ''))
          : excerpt(info.pendingQuestion?.questions?.[0]?.question || info.pendingDecisions?.[0]?.reason || info.pendingDecisions?.[0]?.toolName) || op.errorCode,
      budgetExceeded: op.budgetExceeded,
    })
  }
  if (changed) await saveWorkers(settings, state)
  history.sort((a, b) => b.createdAt - a.createdAt)
  return {
    workers: active.concat(history.slice(0, MAX_PERSISTED_WORKERS)),
    workflows: [...state.workflows.values()].reverse().map(flow => workflowCard(flow, state, ctx)),
  }
}
