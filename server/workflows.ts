import { checkContract, incompleteTask, reviewContract, requireReviewEvidence, reviewEvidence, taskEvidence } from './review-checks.js'
import { observe, observation, type Evidence } from './evidence.js'
import { needsAttention, workflowDeltas, workflowRequest, workflowRequests } from './workflow-recovery.js'
import { manualGrantValid } from './codex-hook.js'
import type { Host } from './host.js'
import { workflowQuestion } from './questions.js'
import { bindOrigin, dispatchReceipt } from './elicitation.js'
import { decisionGuide, pendingDecisions } from './decisions.js'
import { workflowInstructions } from './policy.js'
import { BridgeError, diagnosticOf } from './diagnostics.js'
import { recoverableReview, retryableReview, readReview } from './review-receipt.js'
import { affected } from '../shared/dependencies.js'
import type { Workflow, Job, TaskSpec, RouteOptions, State, Settings, Choice, Profile } from './types.js'
import type { WorkerApi } from './api.js'

type WaitOptions = { timeoutMs?: number; signal?: AbortSignal; waitFor?: string }
type Submission = WaitOptions & {
  request_id?: string
  manualGrant?: string
  goal?: string
  tasks?: TaskSpec[]
  cwd?: string
  planner?: Choice
  isolation?: string
  workspace?: boolean | string
  budget?: number
  concurrency?: number
  maxRevisions?: number
  retries?: number
  independentReview?: boolean
  reviewChecks?: Workflow['reviewChecks']
  compactTools?: boolean
  autoClose?: boolean
}
type WorkflowRequest = WaitOptions & {
  additionalChecks?: TaskSpec['requiredChecks']
  evidence?: Evidence
  cwd?: string
  request_id?: string
  attention?: boolean
  createdAfter?: number
  compact?: boolean
  since?: string
  manualGrant?: string
  action?: string
  workflowId?: string
  operationId?: string
  task?: string
  feedback?: string
  confirm?: boolean
}

import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, posix, resolve, sep } from 'node:path'
import { buildInfo, PACKAGE_VERSION } from './constants.js'
import { saveWorkers } from './registry.js'
import { checkBudget, fallbackFor, preferences, validatePreferences } from './routing.js'
import { assignment, DECISION_GUIDE, ORCHESTRATOR, PLANNER, planPrompt, replanPrompt, reviewPrompt } from './prompts.js'
import { errorMessage, requireString, sleep } from './utils.js'

const active = new Set(['running', 'dispatching', 'uncertain'])
const jobs = (flow: Workflow) => [...flow.tasks, flow.control].filter(job => job != null)
const running = (flow: Workflow) => jobs(flow).filter((job) => active.has(job.status))
const decisionsFor = (flow: Workflow, state: State) =>
  running(flow).flatMap(j => pendingDecisions(j.operationId ? state.operations.get(j.operationId) : undefined))
const final = new Set(['completed', 'failed', 'cancelled'])
const integer = (n: number, min: number, max: number) => {
  if (!Number.isInteger(n) || n < min || n > max) throw new Error('Expected an integer between ' + min + ' and ' + max)
  return n
}
function tasksFor(tasks: TaskSpec[], orchestrated: boolean, generated = false) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 24) throw new Error('Supply 1–24 tasks')
  const seen = new Set()
  const jobs = tasks.map((t) => {
    const name = requireString(t.name, 'name')
    if (!/^[a-z][a-z0-9_]{0,47}$/.test(name) || name.startsWith('bridge_') || seen.has(name))
      throw new Error('Duplicate or invalid task name: ' + name)
    seen.add(name)
    const dependsOn = t.dependsOn ?? []
    if (!Array.isArray(dependsOn)) throw new Error('Expected dependsOn array')
    if (t.files !== undefined && !Array.isArray(t.files)) throw new Error('Expected files array')
    if (!generated && t.isolation !== undefined && t.isolation !== 'worktree') throw new Error('Unsupported isolation')
    const files = t.files?.map((f) => {
      const path = posix.normalize(requireString(f, 'file').replaceAll('\\', '/')).replace(/\/$/, '')
      if (
        !path ||
        path === '..' ||
        path.startsWith('../') ||
        /^[a-z]:/i.test(path) ||
        path.includes('\0') ||
        posix.isAbsolute(path)
      )
        throw new Error('Expected relative file ownership')
      return path
    })
    if (orchestrated && !files) throw new Error('Declare files for each task, or [] for read-only work')
    if (t.requiredChecks !== undefined && (!orchestrated || generated))
      throw new Error('Only caller-supplied orchestration tasks can declare requiredChecks')
    if (generated && ['review', 'research'].includes(t.type ?? '') && files?.length)
      throw new Error('Review and research must be read-only')
    if (generated && !['coding', 'documentation', 'ui', 'review', 'research', 'complex'].includes(t.type ?? 'coding'))
      throw new Error('Unknown generated task type')
    return {
      name,
      requiredChecks: t.requiredChecks === undefined ? undefined : checkContract(t.requiredChecks),
      dependsOn,
      files,
      message: requireString(t.message, 'message'),
      acceptance: orchestrated ? requireString(t.acceptance, 'acceptance') : (t.acceptance ?? 'Report verification'),
      type: t.type ?? (orchestrated ? 'coding' : undefined),
      status: 'queued',
      attempts: 0,
      ...(generated ? {} : { model: t.model, reasoningEffort: t.reasoningEffort, isolation: t.isolation }),
    }
  })
  const ready = new Set()
  for (let i = 0; i < jobs.length; ++i) {
    for (const job of jobs) if (job.dependsOn.every((dep) => ready.has(dep))) ready.add(job.name)
  }
  if (ready.size !== jobs.length) throw new Error('Missing dependency or cycle')
  return jobs
}

// Keep aliases such as /var and /private/var equivalent even for a
// prospective subdirectory which an earlier task has yet to create.
async function canonicalRoot(cwd: string) {
  const suffix = []
  let dir = resolve(cwd)
  for (;;) {
    try {
      return resolve(await realpath(dir), ...suffix)
    } catch {
      if (dirname(dir) === dir) return resolve(cwd)
      suffix.unshift(basename(dir))
      dir = dirname(dir)
    }
  }
}

function overlaps(owner: Workflow, a: Job, flow: Workflow, b: Job) {
  if (!a.files?.length || !b.files?.length) return false
  const path = (run: Workflow, file: string) => {
    const absolute = resolve(run.leaseRoot ?? run.cwd ?? '.', file)
    return ['darwin', 'win32'].includes(process.platform) ? absolute.toLowerCase() : absolute
  }
  const paths = b.files.map((f) => path(flow, f))
  return a.files.some((f) => {
    const x = path(owner, f)
    return paths.some((y) => x === y || x.startsWith(y + sep) || y.startsWith(x + sep))
  })
}
function parseReport(text: string) {
  const value = JSON.parse(
    text
      .trim()
      .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
      .replace(/\s*\x60\x60\x60$/, ''),
  )
  if (value.blocked) throw new Error(String(value.blocked))
  return value
}
function costs(flow: Workflow) {
  const unpriced = flow.unpriced ?? 0
  return {
    spent: unpriced ? null : (flow.spent ?? 0),
    ...(unpriced && flow.spent ? { pricedSubtotal: flow.spent } : {}),
    unpriced,
  }
}

function preview(text: string | undefined, operationId?: string, limited?: boolean) {
  if (text == null) return {}
  if (text.length <= 1500 && !limited) return { text }
  return {
    text: text.slice(0, 1500),
    truncated: true,
    retainedChars: text.length,
    ...(limited && { retentionLimitReached: true }),
    result: { tool: 'dsh_result', arguments: { operationId } },
  }
}

// A cancelled worker used to leave the enclosing run failed or blocked.
const stopped = (flow: Workflow) => flow.status === 'cancelled' ||
  (['failed', 'blocked'].includes(flow.status) && jobs(flow).some(job => job.status === 'cancelled'))

function canRerun(flow: Workflow, state: State) {
  return stopped(flow) && !flow.rerunId &&
    jobs(flow).every(job => !active.has(job.status) &&
      (!job.operationId || state.operations.get(job.operationId)?.endedAt))
}

function recordFailure(target: Workflow | Job, error: unknown) {
  target.error = errorMessage(error)
  target.diagnostic = diagnosticOf(error)
}

export type WorkflowSummary = ReturnType<typeof summary>
function summary(flow: Workflow, state: State, ctx: Host) {
  const decisions = decisionsFor(flow, state)
  const { id: workflowId, status, goal, error, tasks, stage, review, revisions, control, cwd } = flow
  return {
    workflowId,
    evidence: observation(flow),
    ...(state.persistenceError && { persistenceWarning: state.persistenceError }),
    ...(flow.diagnostic && { errorCode: flow.diagnostic.code }),
    rerunOf: flow.rerunOf,
    rerunId: flow.rerunId,
    ...(canRerun(flow, state) && { canRerun: true }),
    ...(recoverableReview(flow, state) && { canReparse: true }),
    ...(retryableReview(flow, state, ctx) && { canRetryReview: true }),
    status,
    stage,
    goal,
    cwd,
    error,
    review,
    revisions,
    reviews: flow.reviews ?? [],
    canResume:
      !stopped(flow) &&
      !flow.budgetExceeded &&
      !running(flow).some((j) => j.status === 'uncertain') &&
      (status === 'paused' ||
        (status === 'blocked' &&
          (flow.waitingReceipt || jobs(flow).some((j) => j.status === 'blocked' && !j.operationId)))),
    ...costs(flow),
    budget: flow.budget,
    currency: flow.currency,
    budgetExceeded: flow.budgetExceeded,
    control: control && {
      worker: control.worker,
      model: control.modelUsed,
      skippedModels: control.skippedModels,
      toolScope: (control.operationId && state.operations.get(control.operationId)?.toolScope) || control.toolScope,
      checks: control.checks,
      history: control.history,
      operationId: control.operationId,
      repairFor: control.repairFor,
      evidence: reviewEvidence(flow, state),
      toolCalls: control.operationId ? state.operations.get(control.operationId)?.toolCalls : undefined,
      pendingQuestion: control.pendingQuestion,
      status: control.status,
      error: control.error,
      errorCode: control.diagnostic?.code,
    },
    tasks: tasks.map(task => {
      const {
        name,
        type,
        worker,
        status,
        operationId,
        text,
        error, diagnostic,
        worktree,
        pendingQuestion,
        attempts,
        modelUsed,
        skippedModels,
        toolScope,
        limited,
        checks,
        changes,
        changesWarning,
        history,
        files,
        dependsOn,
        acceptance,
      } = task
      return {
        name,
        evidence: taskEvidence(flow, task, state),
        type,
        files,
        dependsOn,
        acceptance,
        worker,
        status,
        operationId,
        ...preview(text, operationId, limited),
        skippedModels,
        toolScope: (operationId && state.operations.get(operationId)?.toolScope) || toolScope,
        error,
        errorCode: diagnostic?.code,
        worktree,
        pendingQuestion,
        attempts,
        model: modelUsed,
        checks,
        changes,
        changesWarning,
        history,
      }
    }),
    ...(status === 'running' && jobs(flow).some(job => job.pendingQuestion) ? { next: DECISION_GUIDE } : {}),
    ...(decisions.length && { pendingDecisions: decisions, next: decisionGuide }),
    ...(status === 'awaiting_review'
      ? {
          next: 'Check the actual files and observed checks. Model summaries are unverified. For truncated reports use dsh_result with operationId. Accept with evidence or revise.',
        }
      : {}),
  }
}

export function workflows(api: WorkerApi, state: State, settings: Settings, ctx: Host) {
  const runners = new Map<string, Promise<void>>()
  const requests = workflowRequests(state)
  const deltas = workflowDeltas(state)
  const persist = () => saveWorkers(settings, state)
  const leased = (flow: Workflow, job: Job) =>
    [...state.workflows.values()].some((other) =>
      running(other).some((activeJob) => overlaps(other, activeJob, flow, job)),
    )
  // A budgeted workflow admits one operation at a time. The next dispatch
  // uses the remaining amount after all earlier usage has been accounted.
  const full = (flow: Workflow) => running(flow).length >= (flow.budget == null ? flow.concurrency : 1)
  const recordReview = (flow: Workflow, role: string, verdict: string, feedback: string, task?: string, op?: string) => {
    const original = flow.control?.repairFor && state.operations.get(flow.control.repairFor)
    const result = op && state.operations.get(op)
    ;(flow.reviews ??= []).push({
      at: Date.now(),
      role,
      verdict,
      feedback,
      task,
      operationId: op,
      revision: flow.revisions,
      ...(original && result && original.workflowId === flow.id && result.workflowId === flow.id &&
        role === flow.stage && result.taskName === original.taskName && {
        correction: {
          kind: flow.control?.recheck ? 'evidence' : 'format',
          sameSession: result.sessionId === original.sessionId,
          newOperation: result.operationId !== original.operationId,
          toolCalls: result.toolCalls,
        },
      }),
    })
  }
  function checkCapacity(flow: Workflow) {
    if (flow.autoClose) return
    const reserve = flow.orchestrated && (flow.planner !== 'caller' || flow.independentReview) ? 1 : 0
    if (flow.tasks.length + reserve > settings.maxWorkers) {
      throw new Error(
        'Plan exceeds available worker slots including review. Enable autoClose or reduce the number of tasks.',
      )
    }
  }
  const close = async (flow: Workflow, job: Job) => {
    if ((flow.autoClose || job === flow.control) && job.worker && state.workers.get(job.worker)?.status === 'open')
      await api.close({ worker: job.worker })
  }

  // History and the old receipt retain prior attempts. A new attempt must
  // never expose their report or check results under its own operation ID.
  function clearReport(job: Job) {
    for (const key of ['text', 'limited', 'skippedModels', 'toolScope', 'changes', 'checks', 'changesWarning', 'pendingQuestion'])
      Reflect.deleteProperty(job, key)
  }

  async function launch(flow: Workflow, job: Job, prompt: string, options: RouteOptions = {}) {
    const retry = !!job.worker && !!job.operationId
    const previousId = job.operationId
    if (retry) clearReport(job)
    job.error = undefined
    job.diagnostic = undefined
    job.worker ??= 'run_' + flow.id.slice(0, 12) + '_' + job.name
    job.status = 'dispatching'
    job.attempts++
    await persist()
    if (flow.status !== 'running' || state.disposed) {
      job.status = 'queued'
      return
    }
    try {
      const route = { model: job.model, reasoningEffort: job.reasoningEffort, type: job.type, ...options }
      const input = { ...route, message: prompt, workflowId: flow.id }
      // Keep the original session and selected model on revision unless explicitly escalated.
      const result = retry
        ? await api.followup({
            ...input,
            worker: job.worker,
            type: job.retry ? job.type : job.escalated ? 'complex' : undefined,
            retry: job.retry,
            repairFor: job.repairFor,
            model: undefined,
          })
        : await api.spawn({
            ...input,
            taskName: job.worker,
            cwd: flow.cwd,
            workspace: flow.workspace,
            isolation: job.isolation ?? (job !== flow.control ? flow.isolation : undefined),
            forkTurns: 'none',
          })
      if (!result.accepted) throw new Error('Dispatch refused')
      delete job.retry
      Object.assign(job, {
        operationId: result.operationId,
        worktree: result.worktree,
        modelUsed: result.model ?? job.modelUsed,
        status: 'running',
      })
    } catch (error) {
      recordFailure(job, error)
      const worker = state.workers.get(job.worker)
      if (worker?.operationId && worker.operationId !== previousId) {
        Object.assign(job, { operationId: worker.operationId, worktree: worker.worktree, status: 'uncertain' })
        delete job.retry
      } else if (/^rate limit:|^global worker limit/.test(errorMessage(error))) {
        job.attempts--
        job.status = 'queued'
        job.retryAt = Date.now() + Number(errorMessage(error).match(/retry in (\d+)s/)?.[1] ?? 2) * 1000
      } else {
        job.status = 'blocked'
        job.operationId = state.workers.get(job.worker)?.operationId ?? job.operationId
      }
    }
    await persist()
  }

  async function collect(flow: Workflow, job: Job) {
    if (!['running', 'uncertain'].includes(job.status) || !job.operationId) return
    const result = await api.result({ operationId: job.operationId })
    if (job.operationId !== result.operationId || !['running', 'uncertain'].includes(job.status)) return
    // The waiter can change while result() is in flight.
    if (job.pendingQuestion || result.pendingQuestion) syncQuestion(flow, job)
    const op = state.operations.get(job.operationId)
    if (!result.endedAt) {
      if (['unknown', 'offline'].includes(result.status)) job.status = 'uncertain'
      // Only stop this bridge-owned turn. Keep the file lease until the
      // host confirms the end, including when cancellation is unsupported.
      if (op?.checkLimit && flow.status === 'running' && job.status === 'running' &&
          result.status === 'running' && !op.cancelRequested && !op.checkStopRequested) {
        op.checkStopRequested = true
        try {
          await api.cancel({ operationId: op.operationId, timeoutMs: 0 })
        } catch (error) {
          recordFailure(job, error)
        }
      }
      return
    }
    const retry = fallbackFor(op)
    ;(job.history ??= []).push({
      operationId: job.operationId,
      model: result.model,
      status: result.status,
      errorCode: result.errorCode,
      skippedModels: result.skippedModels,
      cost: result.estimatedCost,
      endedAt: result.endedAt,
    })
    Object.assign(job, {
      text: result.text,
      limited: result.truncated,
      skippedModels: result.skippedModels,
      toolScope: result.toolScope,
      modelUsed: result.model,
      worktree: result.worktree,
      checks: result.checks,
      changes: result.changes,
      changesWarning: result.changesWarning,
      error: undefined,
      diagnostic: undefined,
    })
    if (result.budgetExceeded) {
      job.status = 'blocked'
      recordFailure(job, new BridgeError(flow.unpriced ? 'workflowUsage' : 'spendingLimit'))
    } else if (op?.checkLimit && flow.status !== 'cancelling' && !op.handedOff) {
      job.status = 'blocked'
      recordFailure(job, new BridgeError('repeatedCheck'))
    } else if (flow.orchestrated && result.status === 'completed' && result.failedChecks) {
      job.status = 'blocked'
      recordFailure(job, new BridgeError('checkFailed'))
    } else if (result.status === 'completed' && !/^BLOCKED:/i.test(result.text.trim())) {
      if (flow.orchestrated && job !== flow.control && incompleteTask(flow, job, state)) {
        job.status = 'blocked'
        recordFailure(job, new BridgeError('taskEvidence'))
      } else job.status = 'completed'
    } else if (
      ['blocked', 'unknown', 'interrupted', 'forked'].includes(result.status) ||
      /^BLOCKED:/i.test(result.text.trim())
    ) {
      job.status = 'blocked'
      job.error = result.status === 'completed' ? result.text.slice(0, 600) : result.status
    } else if (result.status === 'aborted') job.status = 'cancelled'
    else if (!job.repairFor && retry && flow.status !== 'cancelling') {
      job.retry = retry
      job.status = 'queued'
    } else if (
      flow.status !== 'cancelling' &&
      !job.repairFor && (job.failures ?? 0) < flow.retries &&
      op && !op.wasUncertain &&
      !op.cancelRequested
    ) {
      job.failures = (job.failures ?? 0) + 1
      job.status = 'queued'
      job.correction = 'Previous attempt ended with ' + result.status + '. Inspect existing changes before retrying.'
    } else {
      job.status = 'failed'
      job.error = result.errorCode ?? result.status
    }
    await close(flow, job)
    await persist()
  }

  function mayEscalate(flow: Workflow) {
    return (
      flow.escalate && flow.revisions === flow.maxRevisions && !!preferences(state, settings, flow.cwd).routes.complex
    )
  }

  function revise(flow: Workflow, name: string | undefined, feedback: string | undefined, role = 'caller',
    additional?: TaskSpec['requiredChecks']) {
    const task = flow.tasks.find((t) => t.name === name)
    if (flow.budgetExceeded) throw new BridgeError('budgetReached')
    if (
      !task ||
      !['completed', 'blocked', 'failed'].includes(task.status) ||
      !task.operationId || !state.operations.get(task.operationId)?.endedAt ||
      running(flow).length
    )
      throw new Error('Revision needs a settled task and no unconfirmed workers')
    const correction = requireString(feedback, 'feedback')
    if (additional !== undefined && !flow.orchestrated) throw new Error('additionalChecks requires orchestration')
    const extra = additional === undefined ? undefined : checkContract(additional)
    if (extra && task.requiredChecks) checkContract([...task.requiredChecks, ...extra])
    if (flow.revisions >= flow.maxRevisions) {
      if (!mayEscalate(flow)) {
        if (role !== 'caller') recordReview(flow, role, 'revise', correction, name, flow.control?.operationId)
        throw new Error('Revision limit reached')
      }
      task.escalated = true
    }
    recordReview(flow, role, 'revise', correction, name, flow.control?.operationId)
    flow.revisions++
    const dirty = affected(flow.tasks, task.name)
    for (const job of flow.tasks) {
      if (!dirty.has(job.name)) continue
      clearReport(job)
      Object.assign(job, {
        status: 'queued',
        error: undefined,
        diagnostic: undefined,
        retry: undefined,
        retryAt: undefined,
        failures: 0,
        additionalChecks: job === task ? extra : undefined,
        correction:
          job === task
            ? correction
            : 'Dependency ' + task.name + ' was revised. Recheck all acceptance criteria against the new results.',
      })
    }
    Object.assign(flow, {
      stage: 'execute',
      status: 'running',
      control: undefined,
      error: undefined,
      diagnostic: undefined,
      review: undefined,
      blocker: undefined,
    })
  }

  async function control(flow: Workflow) {
    const replan = flow.stage === 'replan'
    const plan = flow.stage === 'plan'
    const independent = flow.stage === 'independent'
    if (!flow.control) {
      const role: string | RouteOptions = independent ? { type: 'review' } : flow.planner
      const choice =
        typeof role === 'string'
          ? { model: role }
          : { model: role.model, reasoningEffort: role.reasoningEffort, type: role.type }
      flow.control = { name: 'bridge_' + flow.stage + '_' + flow.revisions, status: 'queued', attempts: 0, ...choice }
    }
    const job = flow.control
    if (job.status === 'queued' && !((job.retryAt ?? 0) > Date.now())) {
      if (full(flow)) return
      await launch(
        flow,
        job,
        plan ? planPrompt(flow) : replan ? replanPrompt(flow) : reviewPrompt(flow, state),
      )
    }
    await collect(flow, job)
    if (job.status === 'uncertain') return blockUncertain(flow)
    if (active.has(job.status) || job.status === 'queued' || flow.status !== 'running') return
    if (job.status !== 'completed') {
      if (job.diagnostic) throw new BridgeError(job.diagnostic.code, ...(job.diagnostic.params ?? []))
      throw new Error(job.error ?? 'Planner interrupted')
    }
    return finishControl(flow)
  }

  async function finishControl(flow: Workflow) {
    const job = flow.control
    if (job?.text == null) throw new Error('Missing planner report')
    const { stage } = flow
    const plan = stage === 'plan'
    const replan = stage === 'replan'
    if (plan) {
      const value = parseReport(job.text)
      flow.tasks = tasksFor(value.tasks, true, true)
      checkCapacity(flow)
      flow.stage = 'execute'
      flow.control = undefined
    } else if (replan) {
      const value = parseReport(job.text)
      if (value.task !== flow.blocker) throw new Error('Replan must preserve the blocked task and its ownership')
      revise(flow, value.task, value.reason, 'replan')
    } else {
      const verdict = readReview(flow, job, state)
      // A format repair pays for one response only. Leave any downstream
      // planner review or revision paused until the caller resumes.
      if (job.repairFor && flow.planner !== 'caller') flow.status = 'paused'
      finishReview(flow, verdict)
    }
    await persist()
  }

  // Recovery can consume a receipt but cannot dispatch a follow-up turn.
  // Only an explicit resume may start a planner review or a new revision.
  function finishReview(flow: Workflow, value: ReturnType<typeof readReview>) {
    const independent = flow.stage === 'independent'
    if (!independent && !value.accept) {
      if (flow.status === 'running') revise(flow, value.task, value.reason, 'review')
      else flow.status = 'paused'
      return
    }
    flow.review = value.accept ? value.evidence : value.reason
    recordReview(flow, flow.stage, value.accept ? 'accept' : 'revise', flow.review,
      value.accept ? undefined : value.task, flow.control?.operationId)
    if (flow.planner === 'caller') flow.status = 'awaiting_review'
    else if (independent) {
      flow.stage = 'review'
      flow.control = undefined
      if (flow.status !== 'running') flow.status = 'paused'
    } else flow.status = 'completed'
  }

  function blockControl(flow: Workflow, error: unknown) {
    flow.status = 'blocked'
    recordFailure(flow, error)
    if (flow.control)
      recordReview(flow, flow.stage, 'blocked', errorMessage(error), flow.blocker, flow.control.operationId)
  }

  async function blockUncertain(flow: Workflow) {
    if (flow.status !== 'running') return
    flow.status = 'blocked'
    flow.waitingReceipt = true
    recordFailure(flow, new BridgeError('dispatchWaiting'))
    await persist()
  }

  // Paused workflows never dispatch. Continue collecting their receipts so a
  // late completion releases its file ownership and (when configured) slot.
  const reconciling = new Map<string, Promise<void>>()
  async function reconcile(flow: Workflow) {
    if (!['paused', 'blocked', 'cancelling'].includes(flow.status) || runners.has(flow.id)) return
    if (reconciling.has(flow.id)) return reconciling.get(flow.id)
    const settle = async () => {
      for (const job of jobs(flow)) {
        const latest = job.worker && state.workers.get(job.worker)?.operationId
        if (job.status === 'dispatching' && latest && latest !== job.operationId) {
          job.operationId = latest
          job.status = 'uncertain'
        }
        if (job.status === 'blocked' && job.operationId && !state.operations.get(job.operationId)?.endedAt) {
          job.status = 'uncertain'
          flow.waitingReceipt = true
        }
        if (job.status === 'dispatching' && !latest && !(job.worker && state.reserved?.has(job.worker))) {
          // No intent was journaled before shutdown. prompt() was never reached.
          job.status = 'queued'
        }
        if (job.operationId && state.operations.has(job.operationId)) await collect(flow, job)
        if (flow.status === 'cancelling' && job.status === 'queued') job.status = 'cancelled'
      }
      if (flow.waitingReceipt && !running(flow).some((j) => j.status === 'uncertain') && flow.error) {
        flow.error = undefined
        flow.diagnostic = undefined
        await persist()
      }
      // Only finalize verified receipts. Never dispatch, replan, revise or
      // manufacture a caller verdict while recovering a paused workflow.
      if (flow.status === 'paused' && !flow.budgetExceeded && !flow.waitingReceipt &&
          flow.tasks.length && flow.tasks.every(j => {
            const op = j.operationId ? state.operations.get(j.operationId) : undefined
            return j.status === 'completed' && op?.status === 'completed' && op.endedAt && !incompleteTask(flow, j, state)
          })) {
        if (flow.stage === 'execute' && !flow.control &&
            (!flow.orchestrated || (flow.planner === 'caller' && !flow.independentReview))) {
          flow.status = flow.orchestrated ? 'awaiting_review' : 'completed'
          await persist()
        } else if (((flow.stage === 'independent' && flow.planner === 'caller') || flow.stage === 'review') &&
            flow.control?.status === 'completed' && flow.control.operationId && state.operations.get(flow.control.operationId)?.endedAt) {
          try {
            const value = readReview(flow, flow.control, state)
            if (flow.stage !== 'review' || value.accept) {
              finishReview(flow, value)
              await persist()
            }
          } catch (error) {
            blockControl(flow, error)
            await persist()
          }
        }
      }
      if (flow.status === 'cancelling' && !running(flow).length) {
        flow.status = 'cancelled'
        await persist()
      }
    }
    const promise = settle().finally(() => reconciling.delete(flow.id))
    reconciling.set(flow.id, promise)
    return promise
  }
  const reconcileAll = state.reconcile = async () => {
    if (state.disposed) return
    for (const flow of state.workflows.values()) {
      if (
        flow.status === 'cancelling' ||
        flow.status === 'paused' ||
        running(flow).length ||
        (flow.status === 'blocked' &&
          jobs(flow).some(
            (j) => j.status === 'blocked' && j.operationId && !state.operations.get(j.operationId)?.endedAt,
          ))
      )
        await reconcile(flow)
    }
  }

  async function tick(flow: Workflow) {
    await reconcileAll()
    if (flow.status !== 'running' || state.disposed) return
    if (flow.stage !== 'execute') return control(flow)
    for (const job of flow.tasks) await collect(flow, job)
    if (flow.status !== 'running' || state.disposed) return
    if (flow.budgetExceeded)
      throw new BridgeError(flow.unpriced ? 'missingUsage' : 'budgetReached')
    if (flow.tasks.some((t) => t.status === 'uncertain')) return blockUncertain(flow)
    const queued = flow.tasks.filter((t) => t.status === 'queued')
    const starts = []
    for (const job of queued) {
      if (full(flow)) break
      if ((job.retryAt ?? 0) > Date.now() || leased(flow, job)) continue
      const deps = job.dependsOn.map((name) => flow.tasks.find((t) => t.name === name))
      if (deps.some((d) => d?.status !== 'completed')) continue
      job.error = undefined
      job.diagnostic = undefined
      const prompt = flow.orchestrated || deps.length || job.files ? assignment(flow, job, state) : job.message
      starts.push(launch(flow, job, workflowInstructions(settings, prompt)))
    }
    await Promise.all(starts)
    if (flow.tasks.some((t) => t.status === 'uncertain')) return blockUncertain(flow)
    if (running(flow).length || flow.status !== 'running') return
    if (
      flow.tasks.some(
        (t) =>
          t.status === 'queued' &&
          t.dependsOn.every((name) => flow.tasks.find((d) => d.name === name)?.status === 'completed'),
      )
    )
      return
    if (flow.tasks.some((t) => t.status !== 'completed')) {
      const blocker = flow.tasks.find((t) => t.status === 'blocked' && /^BLOCKED:/i.test(t.text?.trim() ?? ''))
      if (
        blocker &&
        !flow.tasks.some(t => t.status === 'cancelled' || (t.operationId && state.operations.get(t.operationId)?.checkLimit)) &&
        flow.orchestrated &&
        flow.planner !== 'caller' &&
        (flow.revisions < flow.maxRevisions || mayEscalate(flow))
      ) {
        flow.blocker = blocker.name
        flow.stage = 'replan'
        flow.control = undefined
      } else
        flow.status = flow.tasks.some((t) => t.status === 'blocked' || t.status === 'queued') ? 'blocked' : 'failed'
    } else if (!flow.orchestrated) flow.status = 'completed'
    else if (flow.planner === 'caller' && !flow.independentReview) flow.status = 'awaiting_review'
    else flow.stage = flow.independentReview ? 'independent' : 'review'
    await persist()
  }

  function start(flow: Workflow) {
    if (runners.has(flow.id)) return
    const run = async () => {
      try {
        while (flow.status === 'running' && !state.disposed) {
          await tick(flow)
          if (flow.status === 'running') await sleep(350)
        }
      } catch (error) {
        if (flow.status !== 'running') return
        blockControl(flow, error)
        await persist()
      } finally {
        runners.delete(flow.id)
      }
    }
    runners.set(flow.id, run())
  }

  // Ask the active waiter, not just the last scheduler tick. This also
  // handles timeoutMs=0, rapid withdrawal and back-to-back questions.
  function syncQuestion(flow: Workflow, job: Job) {
    const op = job.operationId ? state.operations.get(job.operationId) : undefined
    const current = op?.workflowId === flow.id && op.taskName === job.worker
      ? workflowQuestion(ctx, state, op) : undefined
    if (job.pendingQuestion?.instance !== current?.instance) state.panelEvents?.touch()
    job.pendingQuestion = current
    return !!current
  }

  function refreshQuestions(flow: Workflow) {
    if (flow.status !== 'running') return false
    let waiting = false
    for (const job of jobs(flow)) {
      if (job.status === 'running' && syncQuestion(flow, job)) waiting = true
    }
    return waiting || decisionsFor(flow, state).length > 0
  }

  async function wait(flow: Workflow | undefined, { timeoutMs = 0, waitFor = 'all', signal, since, compact }: WorkflowRequest) {
    if (!flow) throw new BridgeError('unknownWorkflow')
    const until = Date.now() + Math.min(240000, timeoutMs)
    while (!refreshQuestions(flow) && !signal?.aborted && flow.status === 'running' && Date.now() < until) {
      if (since && deltas.version(summary(flow, state, ctx)) !== since) break
      if (!since && waitFor === 'any' && flow.tasks.some((t) => final.has(t.status) || t.status === 'blocked')) break
      if (!since && waitFor === 'first_success' && flow.tasks.some((t) => t.status === 'completed')) break
      await sleep(100)
    }
    const row = summary(flow, state, ctx)
    return compact || since ? deltas.reply(row, since) : row
  }

  async function submit(args: Submission, orchestrated: boolean, source?: Workflow, studio = false) {
    const { tasks, goal } = args
    const cwd = args.cwd && isAbsolute(args.cwd) ? resolve(args.cwd) : args.cwd
    const profile = preferences(state, settings, cwd)
    const planner = args.planner ?? profile.planner
    requireString(typeof planner === 'string' ? planner : planner?.model, 'planner model')
    if (args.isolation && args.isolation !== 'worktree') throw new Error('Unsupported isolation')
    if (args.waitFor && !['all', 'any', 'first_success'].includes(args.waitFor))
      throw new Error('Unsupported wait mode')
    if (profile.mode === 'off') throw new BridgeError('disabled')
    if (orchestrated) {
      requireString(goal, 'goal')
      if (!isAbsolute(cwd ?? '')) throw new Error('Supply an absolute project directory')
      if (!tasks && planner === 'caller')
        return { status: 'plan_required', instructions: ORCHESTRATOR, format: PLANNER, profile }
    }
    const independentReview = args.independentReview ?? profile.independentReview
    const isolated = !!args.isolation || !!tasks?.some?.(task => task?.isolation)
    const reviewChecks = reviewContract(args.reviewChecks, orchestrated && !!independentReview, isolated)
    // A confirmed rerun from the owner panel is an explicit user action.
    // MCP arguments cannot select this path, even with confirm:true.
    if (args.request_id !== undefined && !isAbsolute(cwd ?? '')) throw new BridgeError('projectPath')
    const client = args.request_id === undefined ? undefined : workflowRequest(args, cwd!, orchestrated, args.request_id)
    const confirmed = source && studio
    if (!confirmed && profile.mode === 'manual' && !(await manualGrantValid(settings, cwd ?? '', args.manualGrant)))
      throw new BridgeError('manualGrant')
    let admitted: { flow: Workflow; replayed: boolean }
    try {
      admitted = client ? await requests.submit(cwd!, client, admit) : { flow: await admit(), replayed: false }
    } catch (error) {
      if (profile.mode !== 'manual' || confirmed) throw error
      throw new Error(errorMessage(error) + ' No workflow started. This one-time grant was consumed. Request DSH again.')
    }

    const reply = await wait(admitted.flow, { timeoutMs: args.timeoutMs ?? (orchestrated ? 0 : 240000), signal: args.signal, waitFor: args.waitFor })
    return { ...reply, ...(client && { requestId: client.key, replayed: admitted.replayed }),
      ...(admitted.flow.status === 'running' && dispatchReceipt(admitted.flow)) }

    async function admit() {
      checkBudget(state, settings, args.budget)
      const flow: Workflow = {
        client,
        id: randomUUID(),
        createdAt: Date.now(),
        cwd,
        leaseRoot: cwd ? await canonicalRoot(cwd) : undefined,
        goal: goal ?? 'Batch',
        planner,
        orchestrated,
        tasks: tasks ? tasksFor(tasks, orchestrated) : orchestrated ? [] : tasksFor([], false),
        concurrency: integer(args.concurrency ?? profile.concurrency, 1, 32),
        retries: integer(args.retries ?? 0, 0, 2),
        revisions: 0,
        maxRevisions: integer(args.maxRevisions ?? profile.maxRevisions, 0, 5),
        independentReview, reviewChecks,
        compactTools: orchestrated && (args.compactTools ?? profile.compactTools) !== false,
        escalate: profile.escalate === true,
        stage: tasks ? 'execute' : 'plan',
        status: 'running',
        budget: args.budget,
        spent: 0,
        currency: settings.currency ?? 'USD',
        reviews: [],
        autoClose: args.autoClose !== false,
        isolation: args.isolation,
        workspace: args.workspace ?? false,
      }
      if (!orchestrated && profile.executor) {
        for (const job of flow.tasks) job.type ??= 'coding'
      }
      checkCapacity(flow)
      const mode = preferences(state, settings, cwd).mode
      if (mode === 'off') throw new BridgeError('disabled')
      if (mode === 'manual' && profile.mode !== mode && !confirmed) throw new BridgeError('manualGrant')
      if (source) {
        // Recheck after canonicalRoot yields. Two confirmations may race.
        if (source.rerunId) {
          const existing = state.workflows.get(source.rerunId)
          if (!existing) throw new BridgeError('unknownWorkflow')
          return existing
        }
        if (state.workflows.get(source.id) !== source || !canRerun(source, state))
          throw new BridgeError('workersStopping')
        flow.rerunOf = source.id
        source.rerunId = flow.id
      }
      bindOrigin(flow)
      state.workflows.set(flow.id, flow)
      await persist()
      if (client && (state.persistenceError || state.disposed || !settings.workersFile)) {
        state.workflows.delete(flow.id)
        throw new BridgeError('registryWrite')
      }
      start(flow)
      return flow
    }
  }

  return {
    policy({ cwd, hook }: { cwd?: string; hook?: string } = {}) {
      if (cwd && !isAbsolute(cwd)) throw new BridgeError('projectPath')
      const profile = preferences(state, settings, cwd)
      if (hook !== undefined) {
        if (!['UserPromptSubmit', 'PreToolUse'].includes(hook)) throw new Error('Unknown Codex event')
        if (hook === 'UserPromptSubmit') state.lastCodexHookAt = Date.now()
        return { mode: profile.mode, configured: !!profile.executor || Object.keys(profile.routes).length > 0 }
      }
      return {
        bridgeVersion: PACKAGE_VERSION,
        ...buildInfo(),
        instructions: profile.mode === 'off' ? 'Orchestration is disabled for this project.' : ORCHESTRATOR,
        profile,
      }
    },
    async configure({ cwd, profile }: { cwd?: string; profile: Profile }) {
      if (cwd && !isAbsolute(cwd)) throw new BridgeError('projectPath')
      state.preferences ??= {}
      state.preferences[cwd ? resolve(cwd) : '*'] = validatePreferences(profile)
      await persist()
      if (state.persistenceError) throw new Error(state.persistenceError)
      return preferences(state, settings, cwd)
    },
    batch: (args: Submission) => submit(args, false),
    orchestrate: (args: Submission) => submit(args, true),
    async workflow(args: WorkflowRequest, studio = false) {
      if (args.additionalChecks !== undefined && (studio || args.action !== 'revise'))
        throw new Error('additionalChecks requires a caller revision')
      if (args.cwd !== undefined && !isAbsolute(args.cwd)) throw new BridgeError('projectPath')
      const cwd = args.cwd === undefined ? undefined : resolve(args.cwd)
      if (args.since !== undefined && (typeof args.since !== 'string' || !args.since)) throw new Error('Invalid revision')
      if ((args.compact || args.since) && (studio || (args.action && args.action !== 'status')))
        throw new Error('Compact reads require MCP status')
      if (args.request_id !== undefined && (args.workflowId || !cwd)) throw new Error('Supply cwd and request_id only')
      if (!args.workflowId && args.action && args.action !== 'status') throw new Error('workflowId required')
      await reconcileAll()
      if (args.request_id !== undefined) return wait(await requests.read(cwd!, args.request_id), args)
      if (!args.workflowId) {
        if (args.since || args.compact) throw new Error('Supply a workflowId or cwd and request_id')
        if (args.createdAfter !== undefined && !Number.isSafeInteger(args.createdAfter)) throw new Error('Invalid createdAfter')
        return [...state.workflows.values()].reverse()
          .filter(f => (!cwd || f.cwd === cwd) && (args.createdAfter === undefined || f.createdAt >= args.createdAfter))
          .map(f => { refreshQuestions(f); return f })
          .filter(f => !args.attention || needsAttention(f) || decisionsFor(f, state).length).map((f) => ({
          cwd: f.cwd,
          needsAttention: needsAttention(f) || decisionsFor(f, state).length > 0,
          workflowId: f.id,
          rerunOf: f.rerunOf,
          rerunId: f.rerunId,
          goal: f.goal.slice(0, 120),
          status: f.status,
          stage: f.stage,
          ...costs(f),
          budget: f.budget,
          currency: f.currency,
          budgetExceeded: f.budgetExceeded,
          createdAt: f.createdAt,
        }))
      }
      const flow = state.workflows.get(args.workflowId)
      if (!flow || (cwd && cwd !== flow.cwd)) throw new BridgeError('unknownWorkflow')
      const action = args.action ?? 'status'
      if (action !== 'status' && flow.status !== 'running') await runners.get(flow.id)
      if (action === 'cancel' && flow.status === 'cancelled') return summary(flow, state, ctx)
      if (action === 'rerun') {
        if (args.confirm !== true) throw new BridgeError('rerunConfirmation')
        if (flow.rerunId) return wait(state.workflows.get(flow.rerunId), args)
        if (!canRerun(flow, state)) throw new BridgeError('workersStopping')
        // Only replay the original specification. tasksFor strips receipts,
        // sessions, corrections, worktrees and other attempt-specific state.
        return submit({
          manualGrant: args.manualGrant,
          goal: flow.goal, cwd: flow.cwd, planner: flow.planner, tasks: flow.tasks.length ? flow.tasks : undefined,
          concurrency: flow.concurrency, retries: flow.retries, maxRevisions: flow.maxRevisions,
          reviewChecks: flow.reviewChecks?.length ? flow.reviewChecks : undefined,
          independentReview: flow.independentReview, compactTools: flow.compactTools, budget: flow.budget,
          autoClose: flow.autoClose, isolation: flow.isolation, workspace: flow.workspace,
          timeoutMs: args.timeoutMs ?? 0, signal: args.signal, waitFor: args.waitFor,
        }, flow.orchestrated, flow, studio)
      }
      if (stopped(flow) && ['revise', 'resume'].includes(action))
        throw new BridgeError('cancelledWorkflow')
      if (action === 'retry_review') {
        if (studio || args.confirm !== true) throw new BridgeError('reviewConfirmation')
        if (preferences(state, settings, flow.cwd).mode === 'off') throw new BridgeError('disabled')
        const job = retryableReview(flow, state, ctx)
        if (!job || !args.operationId || args.operationId !== job.operationId)
          throw new BridgeError('cannotRetryReview')
        checkBudget(state, settings, flow.budget)
        if (flow.budget != null && (flow.unpriced || flow.spent >= flow.budget)) throw new BridgeError('budgetReached')
        // Reserve synchronously so two callers cannot launch the same repair.
        // Keep the original operation and review record for audit and replay.
        job.recheck = flow.diagnostic?.code === 'reviewEvidence'
        job.repairFor = job.operationId
        job.status = 'queued'
        clearReport(job)
        flow.status = 'running'
        flow.diagnostic = undefined
        flow.error = undefined
        start(flow)
      } else if (action === 'evidence') {
        if (studio) throw new BridgeError('unsupportedAction')
        observe(flow, args.evidence)
      } else if (action === 'reparse') {
        const receipt = recoverableReview(flow, state)
        if (!receipt || receipt.operationId !== args.operationId) throw new BridgeError('cannotReparse')
        finishReview(flow, receipt.verdict)
        flow.error = undefined
        flow.diagnostic = undefined
      } else if (action === 'accept') {
        if (flow.status !== 'awaiting_review') throw new Error('Workflow is not ready for acceptance')
        requireReviewEvidence(flow, state)
        flow.review = requireString(args.feedback, 'verification evidence')
        recordReview(flow, 'caller', 'accept', flow.review)
        flow.status = 'completed'
      } else if (action === 'revise') {
        if (!['awaiting_review', 'blocked', 'failed'].includes(flow.status))
          throw new Error('Workflow is not awaiting revision')
        revise(flow, args.task, args.feedback, 'caller', args.additionalChecks)
        start(flow)
      } else if (action === 'resume') {
        if (!['paused', 'blocked'].includes(flow.status)) throw new BridgeError('cannotResume')
        if (flow.budgetExceeded) throw new BridgeError('budgetReached')
        if (running(flow).some((j) => j.status === 'uncertain'))
          throw new BridgeError('dispatchPending')
        if (flow.status === 'blocked' && !flow.waitingReceipt) {
          const blocked = jobs(flow).filter((j) => j.status === 'blocked')
          if (!blocked.length || blocked.some((job) => job.operationId || (job.worker && state.workers.has(job.worker)))) {
            throw new BridgeError('resumeDispatched')
          }
          for (const job of blocked) Object.assign(job, { status: 'queued', error: undefined, diagnostic: undefined })
        }
        for (const job of jobs(flow)) {
          if (job.status === 'dispatching') {
            const op = job.worker && state.workers.get(job.worker)?.operationId
            if (!op || op === job.operationId) throw new BridgeError('dispatchRetry')
            job.operationId = op
            job.status = 'running'
          }
        }
        flow.status = 'running'
        flow.error = undefined
        flow.diagnostic = undefined
        flow.waitingReceipt = false
        start(flow)
      } else if (action === 'cancel' && !final.has(flow.status)) {
        flow.status = 'cancelling'
        await persist()
        await runners.get(flow.id)
        for (const job of jobs(flow)) {
          if (job.status === 'queued') job.status = 'cancelled'
          if (job.status === 'dispatching') {
            const latest = job.worker && state.workers.get(job.worker)?.operationId
            if (!latest || latest === job.operationId) {
              recordFailure(job, new BridgeError('dispatchUncertain'))
              continue
            }
            job.operationId = latest
            job.status = 'running'
          }
          if (!active.has(job.status)) continue
          try {
            await api.cancel({ operationId: job.operationId, timeoutMs: args.timeoutMs })
            await collect(flow, job)
          } catch (error) {
            recordFailure(job, error)
          }
        }
        flow.status = running(flow).length ? 'cancelling' : 'cancelled'
      } else if (action !== 'status') throw new Error('Unsupported workflow action')
      if (action !== 'status') await persist()
      return wait(flow, args)
    },
  }
}
