import { BridgeError } from './diagnostics.js'
import type { Job, State, Workflow } from './types.js'

type Verdict = { accept: true; evidence: string } | { accept: false; task: string; reason: string }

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

export function reviewReceipt(text: string): Verdict {
  const json = payload(text)
  let value
  try {
    value = JSON.parse(json)
  } catch {
    invalid()
  }
  // The contract is flat. Count keys before JSON.parse's last-key-wins
  // behavior can silently turn conflicting (even escaped) keys into approval.
  const keys = Object.keys(value)
  const fields = json.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(token => token === ':')
  if (fields?.length !== keys.length) invalid()
  const nonempty = (s: unknown) => typeof s === 'string' && s.trim().length > 0
  if (keys.length === 1 && nonempty(value.blocked)) throw new Error(value.blocked)
  if (value.accept === true && keys.length === 2 && nonempty(value.evidence))
    return { accept: true, evidence: value.evidence }
  if (value.accept === false && keys.length === 3 && nonempty(value.task) && nonempty(value.reason))
    return { accept: false, task: value.task, reason: value.reason }
  return invalid()
}

export function readReview(flow: Workflow, job: Job) {
  if (job.limited || !job.text) invalid()
  const verdict = reviewReceipt(job.text)
  if (!verdict.accept && !flow.tasks.some(t => t.name === verdict.task)) invalid()
  return verdict
}

// Old versions stored a JSON SyntaxError as a blocked review even though
// the control turn itself completed. Never reinterpret an unrelated blocker.
export function recoverableReview(flow: Workflow, state: State) {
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
  // Check the original failure before interpreting the receipt again.
  // Never override a decision or a failure such as a revision limit.
  try {
    JSON.parse(job.text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''))
    return
  } catch (e) {
    if (!(e instanceof SyntaxError) || e.message !== flow.error) return
  }
  try {
    return { operationId: job.operationId, verdict: readReview(flow, job) }
  } catch {
    // Malformed, conflicting or explicitly blocked receipts stay blocked.
  }
}
