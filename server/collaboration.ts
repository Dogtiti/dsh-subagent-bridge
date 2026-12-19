import type { State, Job, Check, Operation, Receipt, Workflow } from './types.js'
import type { Host } from './host.js'
import type { Agent, Scene, SceneEvent } from '../shared/collaboration.js'
import { linkedSession } from './board.js'
import { tokenTotal } from './routing.js'

// Keep the observation for one attempt separate from the agent's identity.
// Never serialize a receipt, raw session history or future evidence into a cue.
const status = (job: Job) => job.pendingQuestion && job.status === 'running' ? 'waiting' : job.status
const short = (value?: string) => typeof value === 'string' ? value.slice(0, 128) : undefined

function checks(items?: Check[]) {
  return items?.slice(-3).map(({ runner, status, counts }) => ({
    runner: short(runner)!,
    status,
    ...(counts && Number.isSafeInteger(counts.pass) && Number.isSafeInteger(counts.tests)
      ? { passed: counts.pass, total: counts.tests } : {}),
  }))
}

function observation(ctx: Host, state: State, op: Operation | undefined, endedAt?: number) {
  if (!op) return
  const elapsed = op.durationMs ?? ((endedAt ?? NaN) - op.startedAt)
  return {
    sessionId: linkedSession(ctx, state, op) ? op.sessionId : undefined,
    durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : undefined,
    startedAt: !endedAt && !op.handedOff ? op.startedAt : undefined,
    tokens: tokenTotal(op.usage),
  }
}

function attention(state: State, job: Job, op?: Operation) {
  if (['blocked', 'failed', 'uncertain'].includes(job.status))
    return {
      issue: typeof job.error === 'string' ? job.error.slice(0, 420) : short(op?.errorCode),
      diagnostic: job.diagnostic,
    }
  if (!op || job.status !== 'running' || op.endedAt || op.handedOff || !state.owned?.has(op.sessionId)) return
  const record = state.workers.get(op.taskName)
  if (record?.sessionId !== op.sessionId || record.handedOff) return
  const pending = state.openQuestions?.get(op.sessionId)
  const question = pending?.operationId === op.operationId ? pending : job.pendingQuestion
  if (question) return { questions: question.questions?.map(q => q.question?.slice(0, 420)).filter(Boolean) }
}

function project(ctx: Host, state: State, flow: Workflow): Scene {
  const agents: Agent[] = flow.tasks.map((task) => ({
    name: task.name,
    type: task.type,
    status: status(task),
    dependsOn: task.dependsOn ?? [],
    files: task.files?.slice(0, 3).map(path => short(path)!),
    fileCount: task.files?.length,
    model: short(task.modelUsed?.model),
    checks: ['queued', 'dispatching'].includes(task.status) ? undefined : checks(task.checks),
    attention: attention(state, task),
  }))
  const events: SceneEvent[] = []
  const add = (at: number | undefined, data: Omit<SceneEvent, "at">) => {
    if (at != null && Number.isFinite(at)) events.push({ at, ...data })
  }
  add(flow.createdAt, { kind: 'created' })
  const recorded = new Set()
  function turn(index: number, receipt: Receipt | Job, job?: Job) {
    const id = receipt?.operationId
    if (!id || recorded.has(id)) return
    const op = state.operations.get(id)
    if (op && (op.workflowId !== flow.id || (job?.worker && op.taskName !== job.worker))) return
    recorded.add(id)
    const agent = agents[index]
    const model = short(op?.model?.model ?? (typeof receipt.model === 'object' ? receipt.model?.model : undefined) ?? ('modelUsed' in receipt ? receipt.modelUsed?.model : undefined))
    const endedAt = op ? op.endedAt : ('endedAt' in receipt ? receipt.endedAt : undefined)
    const final = op?.status ?? receipt.status
    const current = job?.operationId === id
    const verdict = current && ['blocked', 'failed', 'cancelled'].includes(job.status) ? job.status : final
    const attempt = observation(ctx, state, op, endedAt)
    add(op?.startedAt, { kind: 'start', index, model, sessionId: attempt?.sessionId })
    const observed = checks(op?.checks ?? (current ? job.checks : undefined))
    add(endedAt, { kind: 'finish', index, model, status: verdict, checks: observed, attempt })
    if (agent.role || current) {
      if (current && ['queued', 'dispatching'].includes(job.status)) return
      agent.attempt = attempt
      agent.attention = current ? attention(state, job, op) : undefined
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
      if (observed && (agent.role || (current && !['queued', 'dispatching'].includes(job.status))))
        agent.checks = observed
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
      agents.push({ role, status: 'unknown' })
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
    agent.status = agent.attention?.questions ? 'waiting' : status(job)
    if (!job.operationId || ['queued', 'dispatching'].includes(job.status)) {
      agent.checks = agent.attempt = agent.activity = undefined
      agent.attention = attention(state, job)
    }
    agents[index].model = short(job.modelUsed?.model) ?? agents[index].model
  }

  // An independent recommendation is not the caller's decision. In particular,
  // a caller revision may reference the prior review operation, not its author.
  for (const review of flow.reviews ?? []) {
    const { at, task, role, revision, verdict } = review
    const index = role === 'caller' ? undefined : roleIndex(role)
    const kind = verdict === 'revise' && (role === 'independent' || !(flow.revisions > revision))
      ? 'suggest' : verdict
    add(at, { kind, index, role, task })
  }
  events.sort((a, b) => a.at - b.at)
  return {
    workflowId: flow.id,
    status: flow.status === 'running' && agents.some(a => a.status === 'waiting') ? 'waiting' : flow.status,
    stage: flow.stage,
    batch: flow.orchestrated === false,
    caller: flow.orchestrated && flow.planner === 'caller',
    agents,
    events,
  }
}

export function collaboration(state: State, workflowId: string | undefined, ctx: Host) {
  const flows = [...state.workflows.values()].reverse()
  const flow = workflowId == null
    ? flows.find((f) => f.status === 'running') ?? flows[0]
    : state.workflows.get(workflowId)
  return {
    items: flows.map((f) => ({
      workflowId: f.id, createdAt: f.createdAt, status: f.status,
      goal: short(f.goal === 'Batch' ? f.tasks.map(j => j.name).join(' · ') : f.goal),
    })),
    space: flow && project(ctx, state, flow),
  }
}
