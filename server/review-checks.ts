import { checkRunner } from './checks.js'
import { BridgeError } from './diagnostics.js'
import type { Job, Operation, ReviewCheck, State, Workflow } from './types.js'

// Caller-supplied expectations only. Never parse commands out of reports,
// execute a shell here or copy observed arguments into the registry.
export function reviewContract(checks: ReviewCheck[] | undefined, enabled: boolean, isolated: boolean) {
  if (checks === undefined) return enabled ? [] : undefined
  if (!enabled || isolated) throw new Error('reviewChecks requires independent review in a shared checkout')
  if (!Array.isArray(checks) || !checks.length || checks.length > 12)
    throw new Error('Supply 1–12 reviewChecks')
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

function complete(flow: Workflow, job: Job, op?: Operation) {
  return op && op.workflowId === flow.id && op.taskName === job.worker && op.status === 'completed' &&
    op.endedAt && !op.handedOff && !op.cancelRequested && !op.wasUncertain && !op.failedChecks &&
    !op.budgetExceeded && !op.checkLimit
}

// A correction can retain successful checks from its immediately preceding
// turn in the same review session, never from another revision or worker.
export function reviewEvidence(flow: Workflow, state: State) {
  const job = flow.control
  const specs = flow.reviewChecks
  if (flow.stage !== 'independent' || !specs) return
  if (!job && !specs.length) return
  const needsInspection = flow.tasks.some(t => t.checks?.length || t.changes?.files?.length ||
    (t.operationId && state.operations.get(t.operationId)?.toolCalls))
  if (!specs.length && !needsInspection) return // text-only reviews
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
  const missing = specs.flatMap(({ minPassed }, i) =>
    checks.some(check => check.reviewCheck === i + 1 && check.status === 'passed' &&
      (minPassed === undefined || (check.counts?.pass ?? 0) >= minPassed)) ? [] : [i + 1])
  const inspected = checks.some(check => check.status === 'passed') ||
    turns.some(turn => turn.activities?.some(a => (a.kind === 'read' || a.kind === 'search') && a.status === 'returned'))
  return { required: specs.length, missing, inspected }
}

export function requireReviewEvidence(flow: Workflow, state: State) {
  const evidence = reviewEvidence(flow, state)
  if (evidence && (!evidence.inspected || evidence.missing.length))
    throw new BridgeError('reviewEvidence')
}
