import { checkRunner } from './checks.js'
import { BridgeError } from './diagnostics.js'
import type { Check, Job, Operation, ReviewCheck, State, Workflow } from './types.js'

// Caller-supplied expectations only. Never parse commands out of reports,
// execute a shell here or copy observed arguments into the registry.
export function reviewContract(checks: ReviewCheck[] | undefined, enabled: boolean, isolated: boolean) {
  if (checks === undefined) return
  if (!enabled || isolated) throw new Error('reviewChecks requires independent review in a shared checkout')
  return checkContract(checks)
}

export function checkContract(checks: ReviewCheck[]) {
  if (!Array.isArray(checks) || !checks.length || checks.length > 12)
    throw new Error('Supply 1–12 foreground check commands')
  const seen = new Set<string>()
  return checks.map(spec => {
    const command = typeof spec?.command === 'string' ? spec.command.trim() : ''
    const runner = checkRunner(command)
    if (!runner || command.length > 2048 || seen.has(command))
      throw new Error('Supply distinct foreground test commands supported by the bridge')
    seen.add(command)
    const { minPassed } = spec
    if (minPassed !== undefined && (runner !== 'node --test' || !Number.isSafeInteger(minPassed) || minPassed < 1))
      throw new Error('minPassed requires node --test and a positive integer')
    return { command, minPassed }
  })
}

// A requested supplement belongs to this revision only. The task's
// original mandatory checks continue to apply whenever the task is rerun.
export function taskChecks(job: Job) {
  return job.additionalChecks ? [...(job.requiredChecks ?? []), ...job.additionalChecks] : job.requiredChecks
}

// Rebuild from this attempt only. The public history is bounded independently
// of the strongest pass and unresolved calls needed by the acceptance gates.
export function recordChecks(op: Operation, observed: Check[], specs: ReviewCheck[] | undefined, reviewer: boolean) {
  const field = reviewer ? 'reviewCheck' : 'taskCheck'
  const earlier = new Map<string, Check>()
  const start = Math.max(0, observed.length - 40)
  op.checks = []
  for (const [i, check] of observed.entries()) {
    // The exact command is non-enumerable and never leaves the snapshot.
    const index = specs?.findIndex(spec => spec.command === check.command) ?? -1
    const receipt = index < 0 ? { ...check } : { ...check, [field]: index + 1 }
    if (i >= start) op.checks.push(receipt)
    else if (index >= 0 && (check.status === 'passed' || check.status === 'unknown')) {
      const key = index + ':' + check.status
      const prev = earlier.get(key)
      if (!prev || (check.counts?.pass ?? 0) > (prev.counts?.pass ?? 0)) earlier.set(key, receipt)
    }
  }
  op.earlierChecks = earlier.size ? [...earlier.values()] : undefined
}

export function evidenceChecks(op: Operation) {
  return op.earlierChecks ? op.earlierChecks.concat(op.checks ?? []) : op.checks ?? []
}

function missingChecks(specs: ReviewCheck[], checks: Check[], field: 'reviewCheck' | 'taskCheck') {
  return specs.flatMap(({ minPassed }, i) => {
    const matches = checks.filter(check => check[field] === i + 1)
    // A separate invocation can still be running even if one already passed.
    if (matches.some(check => check.status === 'unknown')) return [i + 1]
    return matches.some(check => check.status === 'passed' &&
      (minPassed === undefined || (check.counts?.pass ?? 0) >= minPassed)) ? [] : [i + 1]
  })
}

function complete(flow: Workflow, job: Job, op?: Operation) {
  return op && op.workflowId === flow.id && op.taskName === job.worker && op.status === 'completed' &&
    op.endedAt && !op.handedOff && !op.cancelRequested && !op.wasUncertain && !op.failedChecks &&
    !op.budgetExceeded && !op.checkLimit
}

// Only this task's current attempt can attest to its own requirements.
// Do not borrow another task's result or a completed turn before a revision.
export function taskEvidence(flow: Workflow, job: Job, state: State) {
  // A revision keeps the old operationId for followup. clearReport removes
  // the report until collect installs the new one (even an empty reply).
  const collected = job.status === 'completed' || job.text !== undefined
  const op = collected && job.operationId ? state.operations.get(job.operationId) : undefined
  const specs = taskChecks(job) ?? []
  if (!specs.length && !op?.unverifiedChecks) return
  const current = op && op.operationId === job.operationId && job.history?.at(-1)?.operationId === op.operationId
  const checks = current && complete(flow, job, op) ? evidenceChecks(op) : []
  return {
    required: specs.length, missing: missingChecks(specs, checks, 'taskCheck'),
    unverified: op?.unverifiedChecks ?? 0,
  }
}

export function incompleteTask(flow: Workflow, job: Job, state: State) {
  return !!taskEvidence(flow, job, state)?.missing.length
}

// A correction can retain successful checks from its immediately preceding
// turn in the same review session, never from another revision or worker.
export function reviewEvidence(flow: Workflow, state: State) {
  const specs = flow.reviewChecks
  if (flow.stage !== 'independent' || !specs?.length) return
  const job = flow.control
  const turns: Operation[] = []
  const op = job?.operationId ? state.operations.get(job.operationId) : undefined
  if (op && job && job.name === 'bridge_independent_' + flow.revisions && complete(flow, job, op)) {
    turns.push(op)
    if (job.repairFor && job.history?.at(-2)?.operationId === job.repairFor) {
      const original = state.operations.get(job.repairFor)
      if (original && original.sessionId === op.sessionId && complete(flow, job, original)) turns.push(original)
    }
  }
  const checks = turns.flatMap(evidenceChecks)
  return { required: specs.length, missing: missingChecks(specs, checks, 'reviewCheck') }
}

export function requireReviewEvidence(flow: Workflow, state: State) {
  if (flow.tasks.some(t => incompleteTask(flow, t, state))) throw new BridgeError('taskEvidence')
  if (reviewEvidence(flow, state)?.missing.length) throw new BridgeError('reviewEvidence')
}
