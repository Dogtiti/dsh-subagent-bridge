import { requireReviewEvidence } from './review-checks.js'
import { factProof, receiptObject } from './fact-proof.js'
import { BridgeError } from './diagnostics.js'
import type { Host } from './host.js'
import type { Job, ReviewFact, State, Workflow } from './types.js'

type Verdict = { accept: true; evidence: string; lines?: number[] } | { accept: false; task: string; reason: string }

function invalid(): never {
  throw new BridgeError('reviewFormat')
}

// Only the leading, complete review object is authoritative. A reviewer may
// append notes after it. Never hunt through examples for an acceptable verdict.
function payload(text: string) {
  const raw = text.trim()
  const fence = /^\x60{3}(?:json)?\s*/i.exec(raw)
  const body = raw.slice(fence?.[0].length ?? 0)
  if (!body.startsWith('{')) invalid()
  const end = body.lastIndexOf('}') + 1
  const tail = body.slice(end)
  const close = /^\s*\x60{3}/.exec(tail)
  if (!end || !!fence !== !!close) invalid()
  const notes = tail.slice(close?.[0].length ?? 0)
  if (notes && (!/^[ \t]*\r?\n/.test(notes) ||
      /[{}]|\x60{3}|(?:accept|blocked|verdict)["']?\s*[:=]/i.test(notes))) invalid()
  return body.slice(0, end)
}

export function reviewReceipt(text: string, facts?: ReviewFact[]): Verdict {
  const json = payload(text)
  const value = receiptObject(json, 'reviewFormat')
  const keys = Object.keys(value)
  const nonempty = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0
  if (keys.length === 1 && nonempty(value.blocked)) throw new Error(value.blocked)
  if (value.accept === true) {
    if (facts) {
      if (text.trim() !== json) throw new BridgeError('reviewFact')
      return { accept: true, ...factProof(value, facts, true) }
    }
    if (keys.length !== 2 || !nonempty(value.evidence)) invalid()
    return { accept: true, evidence: value.evidence }
  }
  if (value.accept === false && keys.length === 3 && nonempty(value.task) && nonempty(value.reason))
    return { accept: false, task: value.task, reason: value.reason }
  return invalid()
}

export function readReview(flow: Workflow, job: Job, state: State) {
  if (job.limited || !job.text) invalid()
  const facts = flow.stage === 'independent' ? flow.reviewFacts : undefined
  // A model planner can request changes but cannot rewrite verified facts
  // or approve over an independent objection.
  const final = flow.stage === 'review' && flow.reviewFacts
  if (final && /^\s*\{\s*"accept"\s*:\s*true\s*\}\s*$/.test(job.text)) {
    const prior = flow.reviews?.findLast(r => r.role === 'independent' && r.revision === flow.revisions)
    if (prior?.verdict !== 'accept') throw new BridgeError('reviewFact')
    requireReviewEvidence(flow, state)
    return { accept: true as const, evidence: prior.feedback }
  }
  // Never let a missing read hide a substantive conflict. If the
  // format is malformed AND evidence is missing, allow tools for verification.
  let verdict: Verdict
  try {
    verdict = reviewReceipt(job.text, facts)
  } catch (e) {
    if (e instanceof BridgeError && e.diagnostic.code === 'reviewFormat') requireReviewEvidence(flow, state)
    throw e
  }
  requireReviewEvidence(flow, state, verdict.accept ? verdict.lines : undefined)
  if (final && verdict.accept) throw new BridgeError('reviewFact')
  if (facts && verdict.accept && (!job.operationId || state.operations.get(job.operationId)?.text !== job.text))
    throw new BridgeError('reviewFact')
  if (!verdict.accept && !flow.tasks.some(t => t.name === verdict.task)) invalid()
  return verdict
}

// Both recovery paths require a complete, attributable set of receipts.
function completedReview(flow: Workflow, state: State) {
  const job = flow.control
  const last = flow.reviews?.at(-1)
  if (flow.status !== 'blocked' || !flow.orchestrated || flow.budgetExceeded || flow.waitingReceipt ||
      !['independent', 'review'].includes(flow.stage) || !job?.operationId || !job.text || job.limited ||
      job.name !== 'bridge_' + flow.stage + '_' + flow.revisions ||
      last?.role !== flow.stage || last.revision !== flow.revisions || last.verdict !== 'blocked' ||
      last.operationId !== job.operationId || !flow.error || last.feedback !== flow.error ||
      !flow.tasks.length) return
  for (const receipt of [...flow.tasks, job]) {
    const op = receipt.operationId && state.operations.get(receipt.operationId)
    if (!op || !op.endedAt || op.workflowId !== flow.id || op.taskName !== receipt.worker ||
        op.status !== 'completed' || receipt.status !== 'completed' || op.handedOff ||
        op.failedChecks || op.checkLimit || op.budgetExceeded ||
        (receipt === job && (op.truncated || op.text !== job.text))) return
  }
  return job
}

// Retry missing observations or the response format in the same owned conversation.
// Do not extract a verdict from prose, or reinterpret a real veto or failure.
export function retryableReview(flow: Workflow, state: State, ctx: Host) {
  if ((flow.diagnostic?.code !== 'reviewFormat' && flow.diagnostic?.code !== 'reviewEvidence') ||
      state.disposed || state.registryError) return
  const job = completedReview(flow, state)
  if (!job?.worker || !job.operationId || job.repairFor) return
  if (flow.diagnostic.code === 'reviewEvidence' && job.text) {
    try {
      if (!reviewReceipt(job.text, flow.stage === 'independent' ? flow.reviewFacts : undefined).accept) return
    } catch (error) {
      if (!(error instanceof BridgeError) || error.diagnostic.code !== 'reviewFormat') return
    }
  }
  const op = state.operations.get(job.operationId)
  const worker = state.workers.get(job.worker)
  if (!op || !worker || worker.handedOff || worker.operationId !== op.operationId ||
      worker.sessionId !== op.sessionId || worker.workflowId !== flow.id || !state.owned.has(op.sessionId) ||
      op.wasUncertain || op.cancelRequested || op.queued || op.busyAtDispatch ||
      op.checks?.some(check => check.reviewCheck && check.status === 'unknown') ||
      state.pendingDispatch.has(op.sessionId) || state.openQuestions.has(op.sessionId)) return
  const session = ctx.get('sessions')?.get(op.sessionId)
  if (!session || !Number.isSafeInteger(op.endCursor) || session.seq !== op.endCursor) return
  return job
}

// Old versions stored a JSON SyntaxError for some valid receipts with trailing notes.
export function recoverableReview(flow: Workflow, state: State) {
  const job = completedReview(flow, state)
  if (!job?.text) return
  // Check the original failure before interpreting the receipt again.
  // Never override a decision or a failure such as a revision limit.
  try {
    JSON.parse(job.text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''))
    return
  } catch (e) {
    if (!(e instanceof SyntaxError) || e.message !== flow.error) return
  }
  try {
    return { operationId: job.operationId, verdict: readReview(flow, job, state) }
  } catch {
    // Malformed, conflicting or explicitly blocked receipts stay blocked.
  }
}
