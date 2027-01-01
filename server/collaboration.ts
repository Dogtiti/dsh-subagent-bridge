import { scopeWarning } from './context.js'
import { pendingDecisions } from './decisions.js'
import { workflowQuestion } from './questions.js'
import { projectPath } from './activity.js'
import type { State, Job, Check, Operation, Receipt, Workflow } from './types.js'
import type { Host } from './host.js'
import type { Agent, Scene, SceneEvent, Delivery } from '../shared/collaboration.js'
import { linkedSession } from './board.js'
import { tokenTotal } from './routing.js'

// Keep the observation for one attempt separate from the agent's identity.
// Never serialize a receipt, raw session history or future evidence into a cue.
const status = (job: Job) => (job.pendingQuestion && job.status === 'running' ? 'waiting' : job.status)
const short = (value?: string) => (typeof value === 'string' ? value.slice(0, 128) : undefined)
const isReview = (role?: string) => role === 'independent' || role === 'review'

function checks(items?: Check[]) {
  return items?.slice(-3).map(({ runner, status, counts }) => ({
    runner: short(runner)!,
    status,
    ...(counts && Number.isSafeInteger(counts.pass) && Number.isSafeInteger(counts.tests)
      ? { passed: counts.pass, total: counts.tests }
      : {}),
  }))
}

function observation(ctx: Host, state: State, op: Operation | undefined, endedAt?: number) {
  if (!op) return
  const warning = scopeWarning(op.toolScope)
  const elapsed = op.durationMs ?? (endedAt ?? NaN) - op.startedAt
  return {
    sessionId: linkedSession(ctx, state, op) ? op.sessionId : undefined,
    ...(warning && { scopeWarning: warning }),
    durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : undefined,
    startedAt: !endedAt && !op.handedOff ? op.startedAt : undefined,
    tokens: tokenTotal(op.usage),
  }
}

function attention(ctx: Host, state: State, job: Job, op?: Operation) {
  if (['blocked', 'failed', 'uncertain'].includes(job.status))
    return {
      issue: typeof job.error === 'string' ? job.error.slice(0, 420) : short(op?.errorCode),
      diagnostic: job.diagnostic,
    }
  if (!op || job.status !== 'running' || op.endedAt || op.handedOff || !state.owned?.has(op.sessionId)) return
  const record = state.workers.get(op.taskName)
  if (record?.sessionId !== op.sessionId || record.handedOff) return
  const question = workflowQuestion(ctx, state, op)
  if (question)
    return { questions: question.questions.slice(0, 12).map((q) => q.question?.slice(0, 420)).filter(Boolean) }
  const pending = pendingDecisions(op).map(d => (d.reason || d.toolName)?.slice(0, 420)).filter(s => s !== undefined)
  if (pending.length) return { questions: pending }
}

function routing(job: Job, fallback = 'execution') {
  if (
    job.skippedModels?.length ||
    /^(No available model for |Model unavailable:|cannot switch )/.test(job.error ?? '')
  )
    return job.escalated ? 'complex' : job.type || fallback
}

// Keep runner observations, untrusted reviewer prose and planner decisions
// separate. Never carry a superseded review into the next revision.
function delivery(ctx: Host, state: State, flow: Workflow, agents: Agent[]): Delivery {
  const observed: Delivery['observed'] = []
  for (const [i, a] of agents.entries()) {
    const task = flow.tasks[i]
    const files = task?.worktree && task.status === 'completed' ? task.changes?.files : undefined
    const changes = files?.map((f) => projectPath(f)).filter((f): f is string => !!f)
    if (a.checks?.length || changes?.length)
      observed.push({
        agent: a.name ?? a.role!,
        checks: a.checks,
        changes: changes?.slice(0, 12),
        count: changes?.length,
      })
  }
  const reviews = flow.reviews?.filter((r) => r.revision === flow.revisions) ?? []
  const summary = (role: string) => {
    const r = reviews.findLast((item) => item.role === role)
    if (!r) return
    // Bind the report to its own review operation, never the latest role node.
    const op = role === 'independent' && r.operationId ? state.operations.get(r.operationId) : undefined
    const sessionId = op && op.workflowId === flow.id &&
      op.taskName === 'run_' + flow.id.slice(0, 12) + '_bridge_independent_' + r.revision &&
      linkedSession(ctx, state, op) ? op.sessionId : undefined
    const text = r.feedback ?? ''
    const diagnostic = r.verdict === 'blocked' && r.operationId === flow.control?.operationId ? flow.diagnostic : undefined
    return { verdict: r.verdict, task: r.task, text: text.length > 2400 ? text.slice(0, 2400) + '…' : text,
      ...(sessionId && { sessionId }), ...(diagnostic && { diagnostic }) }
  }
  const decision = summary(flow.planner === 'caller' ? 'caller' : 'review')
  return {
    observed,
    report: summary('independent'),
    decision: flow.status === 'completed' && decision?.verdict === 'accept' ? decision : undefined,
  }
}

function project(ctx: Host, state: State, flow: Workflow): Scene {
  const agents: Agent[] = flow.tasks.map((task) => ({
    key: 'task:' + task.name,
    name: task.name,
    route: routing(task),
    type: task.type,
    status: status(task),
    dependsOn: task.dependsOn ?? [],
    files: task.files
      ?.map((path) => projectPath(path))
      .filter((path): path is string => !!path)
      .slice(0, 12),
    fileCount: task.files?.length,
    model: short(task.modelUsed?.model),
    checks: ['queued', 'dispatching'].includes(task.status) ? undefined : checks(task.checks),
    attention: attention(ctx, state, task),
  }))
  const events: SceneEvent[] = []
  const add = (at: number | undefined, data: Omit<SceneEvent, 'at'>) => {
    if (at != null && Number.isFinite(at)) events.push({ at, ...data })
  }
  add(flow.createdAt, { id: 'created', kind: 'created' })
  const recorded = new Set()
  function turn(index: number, receipt: Receipt | Job, job?: Job) {
    const id = receipt?.operationId
    if (!id || recorded.has(id)) return
    const op = state.operations.get(id)
    if (op && (op.workflowId !== flow.id || (job?.worker && op.taskName !== job.worker))) return
    recorded.add(id)
    const agent = agents[index]
    const model = short(
      op?.model?.model ??
        (typeof receipt.model === 'object' ? receipt.model?.model : undefined) ??
        ('modelUsed' in receipt ? receipt.modelUsed?.model : undefined),
    )
    const endedAt = op ? op.endedAt : 'endedAt' in receipt ? receipt.endedAt : undefined
    const final = op?.status ?? receipt.status
    const current = job?.operationId === id
    const verdict = current && ['blocked', 'failed', 'cancelled'].includes(job.status) ? job.status : final
    const attempt = observation(ctx, state, op, endedAt)
    add(op?.startedAt, { id: id + ':start', kind: 'start', index, model, sessionId: attempt?.sessionId })
    const observed = checks(op?.checks ?? (current ? job.checks : undefined))
    add(endedAt, {
      id: id + ':finish',
      kind: 'finish',
      index,
      model,
      status: verdict,
      checks: observed,
      attempt,
    })
    if (agent.role || current) {
      // Replay owns earlier reviews. Never let them populate the live
      // node, even when restored after a more recent operation.
      if (!current && op && isReview(agent.role) && !op.taskName.endsWith('_' + flow.revisions)) return
      if (current && ['queued', 'dispatching'].includes(job.status)) return
      agent.attempt = attempt
      agent.activities = op && !op.handedOff ? op.activities?.slice(-12) : undefined
      agent.attention = current ? attention(ctx, state, job, op) : undefined
      if (agent.attention?.questions) agent.status = 'waiting'
      agent.model = model ?? agent.model
      if (agent.role && !agent.attention?.questions) agent.status = current ? status(job) : final
      if (current && !endedAt && op && !op.handedOff) {
        // Only a coarse, translated activity is needed. Tool names, arguments
        // and event payloads can contain sensitive information.
        const activities: Record<string, string> = {
          'tool/call': 'usingTool',
          'tool/result': 'toolDone',
          'request/context': 'thinking',
          'assistant/message': 'replying',
        }
        agent.activity = activities[op.logs?.at(-1)?.event ?? '']
      }
      if (observed) agent.checks = observed
    }
  }
  flow.tasks.forEach((task, index) => {
    for (const receipt of task.history ?? []) turn(index, receipt, task)
    turn(index, task, task)
  })

  // A new planning or review round replaces flow.control. Earlier turns can
  // still be attributed by the exact control-worker name *and* the workflow ID.
  const roles = new Map<string, number>()
  function roleIndex(role: string) {
    if (!roles.has(role)) {
      roles.set(role, agents.length)
      const awaitingReview =
        isReview(role) && flow.revisions > 0 &&
        !flow.reviews?.some(r => r.role === role && r.revision === flow.revisions)
      agents.push({ key: 'role:' + role, role, status: awaitingReview ? 'pending' : 'unknown' })
    }
    return roles.get(role)!
  }
  const prefix = 'run_' + flow.id.slice(0, 12) + '_bridge_'
  for (const op of state.operations.values()) {
    if (op.workflowId !== flow.id || !op.taskName?.startsWith(prefix)) continue
    const role = /^(plan|replan|independent|review)_\d+$/.exec(op.taskName.slice(prefix.length))?.[1]
    if (role) turn(roleIndex(role), op, flow.control?.worker === op.taskName ? flow.control : undefined)
  }
  if (flow.control) {
    const job = flow.control
    const role = /^bridge_(plan|replan|independent|review)_/.exec(job.name)?.[1] ?? flow.stage
    const index = roleIndex(role)
    for (const attempt of job.history ?? []) turn(index, attempt, job)
    turn(index, job, job)
    const agent = agents[index]
    agent.route = routing(job, 'planning')
    agent.status = agent.attention?.questions ? 'waiting' : status(job)
    // The turn can finish successfully while its verdict is unusable.
    const latest = flow.reviews?.at(-1)
    if (flow.status === 'blocked' && job.status === 'completed' && latest?.verdict === 'blocked' &&
        latest.role === role && latest.revision === flow.revisions && latest.operationId === job.operationId) {
      agent.status = 'blocked'
      agent.attention = { issue: latest.feedback.slice(0, 420), diagnostic: flow.diagnostic }
    }
    if (!job.operationId || ['queued', 'dispatching'].includes(job.status)) {
      agent.checks = agent.attempt = agent.activity = agent.activities = undefined
      agent.attention = attention(ctx, state, job)
    }
    agents[index].model = short(job.modelUsed?.model) ?? agents[index].model
  }

  // An independent recommendation is not the caller's decision. In particular,
  // a caller revision may reference the prior review operation, not its author.
  for (const [i, review] of (flow.reviews ?? []).entries()) {
    const { at, task, role, revision, verdict } = review
    const index = role === 'caller' ? undefined : roleIndex(role)
    const kind =
      verdict === 'revise' && (role === 'independent' || !(flow.revisions > revision)) ? 'suggest' : verdict
    add(at, { id: 'review:' + i, kind, index, role, task })
  }
  events.sort((a, b) => a.at - b.at)
  return {
    workflowId: flow.id,
    project: agents.some((a) => a.route) ? flow.cwd : undefined,
    delivery: delivery(ctx, state, flow, agents),
    status: flow.status === 'running' && agents.some((a) => a.status === 'waiting') ? 'waiting' : flow.status,
    stage: flow.stage,
    batch: flow.orchestrated === false,
    caller: flow.orchestrated && flow.planner === 'caller',
    agents,
    events,
  }
}

export function currentWorkflow(state: State, workflowId?: string) {
  if (workflowId != null) return state.workflows.get(workflowId)
  const flows = [...state.workflows.values()]
  return flows.findLast((f) => f.status === 'running') ?? flows.at(-1)
}

export function collaboration(state: State, workflowId: string | undefined, ctx: Host) {
  const flows = [...state.workflows.values()].reverse()
  const flow = currentWorkflow(state, workflowId)
  return {
    items: flows.map((f) => ({
      workflowId: f.id,
      createdAt: f.createdAt,
      status: f.status,
      goal: short(f.goal === 'Batch' ? f.tasks.map((j) => j.name).join(' · ') : f.goal),
    })),
    space: flow && project(ctx, state, flow),
  }
}
