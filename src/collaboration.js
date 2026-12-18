// Read only the bridge's retained receipts. No session history, prompts, commands
// or model replies enter the animation, and a replay cannot dispatch work.
const status = (job) => job.pendingQuestion && job.status === 'running' ? 'waiting' : job.status
const short = (value) => typeof value === 'string' ? value.slice(0, 128) : undefined

function checks(items) {
  return items?.slice(-3).map(({ runner, status, counts }) => ({
    runner: short(runner),
    status,
    ...(Number.isSafeInteger(counts?.pass) && Number.isSafeInteger(counts.tests)
      ? { passed: counts.pass, total: counts.tests } : {}),
  }))
}

function project(state, flow) {
  const agents = flow.tasks.map((task) => ({
    name: task.name,
    type: task.type,
    status: status(task),
    dependsOn: task.dependsOn ?? [],
    files: task.files?.slice(0, 3).map(short),
    fileCount: task.files?.length,
    model: short(task.modelUsed?.model),
    checks: checks(task.checks),
  }))
  const events = []
  const add = (at, data) => {
    if (Number.isFinite(at)) events.push({ at, ...data })
  }
  add(flow.createdAt, { kind: 'created' })
  const recorded = new Set()
  function turn(index, receipt, job) {
    const id = receipt?.operationId
    if (!id || recorded.has(id)) return
    const op = state.operations.get(id)
    if (op && (op.workflowId !== flow.id || (job?.worker && op.taskName !== job.worker))) return
    recorded.add(id)
    const agent = agents[index]
    const model = short(op?.model?.model ?? receipt.model?.model ?? receipt.modelUsed?.model)
    const endedAt = op?.endedAt ?? receipt.endedAt
    const final = op?.status ?? receipt.status
    const current = job?.operationId === id
    const verdict = current && ['blocked', 'failed', 'cancelled'].includes(job.status) ? job.status : final
    add(op?.startedAt, { kind: 'start', index, model })
    const observed = checks(op?.checks ?? (current ? job.checks : undefined))
    add(endedAt, { kind: 'finish', index, model, status: verdict, checks: observed })
    if (agent.role || current) {
      agent.model = model ?? agent.model
      if (agent.role) agent.status = current ? status(job) : final
      if (current && !endedAt && op && !op.handedOff) {
        // Only a coarse, translated activity is needed. Tool names, arguments
        // and event payloads can contain sensitive information.
        agent.activity = {
          'tool/call': 'usingTool',
          'tool/result': 'toolDone',
          'request/context': 'thinking',
          'assistant/message': 'replying',
        }[op.logs?.at(-1)?.event]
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
  const roles = new Map()
  function roleIndex(role) {
    if (!roles.has(role)) {
      roles.set(role, agents.length)
      agents.push({ role, status: 'unknown' })
    }
    return roles.get(role)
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
    agents[index].status = status(job)
    if (['queued', 'dispatching'].includes(job.status)) delete agents[index].checks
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

export function collaboration(state, workflowId) {
  const flows = [...state.workflows.values()].reverse()
  const flow = workflowId == null
    ? flows.find((f) => f.status === 'running') ?? flows[0]
    : state.workflows.get(workflowId)
  return {
    items: flows.map((f) => ({
      workflowId: f.id, createdAt: f.createdAt, status: f.status,
      goal: short(f.goal === 'Batch' ? f.tasks.map(j => j.name).join(' · ') : f.goal),
    })),
    space: flow && project(state, flow),
  }
}
