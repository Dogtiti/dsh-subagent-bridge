import { checkRunner } from './checks.js'
import { projectPath } from './activity.js'
import { BridgeError } from './diagnostics.js'
import type { Check, Job, Operation, ReviewCheck, ReviewFact, State, Workflow } from './types.js'

// Caller-supplied expectations only. Never parse commands out of reports,
// execute a shell here or copy observed arguments into the registry.
export function reviewContract(checks: ReviewCheck[] | undefined, enabled: boolean, isolated: boolean) {
  if (checks === undefined) return enabled ? [] : undefined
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

export function factContract(facts: ReviewFact[] | undefined, enabled: boolean, isolated: boolean) {
  if (facts === undefined) return
  if (!enabled || isolated || !Array.isArray(facts) || !facts.length || facts.length > 12)
    throw new Error('Supply 1–12 reviewFacts for independent review in a shared checkout')
  const seen = new Set<string>()
  return facts.map(f => {
    const path = projectPath(f?.path)
    const question = typeof f?.question === 'string' && f.question.trim()
    if (!path || path !== f.path || !question || question.length > 400 || typeof f.expected !== 'boolean' ||
        seen.has(question)) throw new Error('Each review fact needs a relative source path, distinct question and boolean expectation')
    seen.add(question)
    return { path, question, expected: f.expected }
  })
}

function missingChecks(specs: ReviewCheck[], checks: Check[], field: 'reviewCheck' | 'taskCheck') {
  return specs.flatMap(({ minPassed }, i) =>
    checks.some(check => check[field] === i + 1 && check.status === 'passed' &&
      (minPassed === undefined || (check.counts?.pass ?? 0) >= minPassed)) ? [] : [i + 1])
}

function complete(flow: Workflow, job: Job, op?: Operation) {
  return op && op.workflowId === flow.id && op.taskName === job.worker && op.status === 'completed' &&
    op.endedAt && !op.handedOff && !op.cancelRequested && !op.wasUncertain && !op.failedChecks &&
    !op.budgetExceeded && !op.checkLimit
}

// Only this task's current attempt can attest to its own requirements.
// Do not borrow another task's result or a completed turn before a revision.
export function taskEvidence(flow: Workflow, job: Job, state: State) {
  const op = job.operationId ? state.operations.get(job.operationId) : undefined
  if (!job.requiredChecks && !op?.unverifiedChecks) return
  const specs = job.requiredChecks ?? []
  const current = op && op.operationId === job.operationId && job.history?.at(-1)?.operationId === op.operationId
  const checks = current && complete(flow, job, op) ? op.checks ?? [] : []
  return {
    required: specs.length, missing: missingChecks(specs, checks, 'taskCheck'),
    unverified: op?.unverifiedChecks ?? 0,
  }
}

export function incompleteTask(flow: Workflow, job: Job, state: State) {
  const evidence = taskEvidence(flow, job, state)
  return !!(evidence?.missing.length || evidence?.unverified)
}

// A correction can retain successful checks from its immediately preceding
// turn in the same review session, never from another revision or worker.
export function reviewEvidence(flow: Workflow, state: State) {
  const job = flow.control
  const specs = flow.reviewChecks
  if (flow.stage !== 'independent' || !specs) return
  if (!job && !specs.length && !flow.reviewFacts) return
  const needsInspection = flow.tasks.some(t => t.checks?.length || t.changes?.files?.length ||
    (t.operationId && state.operations.get(t.operationId)?.toolCalls))
  if (!specs.length && !flow.reviewFacts && !needsInspection) return // text-only reviews
  const turns: Operation[] = []
  const op = job?.operationId ? state.operations.get(job.operationId) : undefined
  if (op && job && job.name === 'bridge_independent_' + flow.revisions && complete(flow, job, op)) {
    turns.push(op)
    if (job.repairFor && job.history?.at(-2)?.operationId === job.repairFor) {
      const original = state.operations.get(job.repairFor)
      if (original && original.sessionId === op.sessionId && complete(flow, job, original)) turns.push(original)
    }
  }
  const checks = turns.flatMap(turn => turn.checks ?? [])
  const missing = missingChecks(specs, checks, 'reviewCheck')
  const missingReads = flow.reviewFacts?.flatMap((_, i) =>
    turns.some(turn => turn.factReads?.includes(i + 1)) ? [] : [i + 1])
  const inspected = turns.some(turn => turn.factReads?.length) || checks.some(check => check.status === 'passed') ||
    turns.some(turn => turn.activities?.some(a => (a.kind === 'read' || a.kind === 'search') && a.status === 'returned'))
  return { required: specs.length, missing, inspected, ...(missingReads && { missingReads }) }
}

export function requireReviewEvidence(flow: Workflow, state: State) {
  if (flow.tasks.some(t => incompleteTask(flow, t, state))) throw new BridgeError('taskEvidence')
  const evidence = reviewEvidence(flow, state)
  if (evidence && (!evidence.inspected || evidence.missing.length || evidence.missingReads?.length))
    throw new BridgeError('reviewEvidence')
}
