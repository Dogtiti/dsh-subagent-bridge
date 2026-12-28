import type { Workflow } from './types.js'

// An observation from the caller, never an authorization to accept or merge.
// Store identifiers only. No user-supplied URLs, credentials or log text.
export type Evidence = {
  repo: string
  pr: number
  head: string
  revisions: number
  observedAt: number
  runId?: number
  runHead?: string
  ci: 'success' | 'failure' | 'pending' | 'cancelled' | 'unknown'
}
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const commit = (s: string) => typeof s === 'string' && /^[a-f\d]{40}$/i.test(s)
function valid(e: Evidence) {
  return typeof e.repo === 'string' && /^[\w-]{1,39}\/[\w.-]{1,100}$/.test(e.repo) &&
    !/\/\.{1,2}$/.test(e.repo) && positive(e.pr) && commit(e.head) &&
    Number.isSafeInteger(e.revisions) && e.revisions >= 0 && positive(e.observedAt) &&
    (e.ci === 'unknown' ? e.runId === undefined && e.runHead === undefined :
      ['success', 'failure', 'pending', 'cancelled'].includes(e.ci) && positive(e.runId!) && commit(e.runHead!))
}

export function observe(flow: Workflow, input?: Evidence) {
  if (!input || !valid(input) || input.observedAt > Date.now() || input.observedAt < flow.createdAt)
    throw new Error('Invalid GitHub observation. Check repository, PR, full commit IDs, run and timestamp.')
  const revisedAt = flow.reviews?.findLast(r => r.verdict === 'revise' && r.revision < flow.revisions)?.at
  if (input.observedAt < (revisedAt ?? 0) || input.revisions !== flow.revisions || !['awaiting_review', 'completed', 'blocked', 'failed'].includes(flow.status))
    throw new Error('Read the current settled workflow and revision before attaching evidence.')
  const { repo, pr, head, observedAt, revisions, runId, runHead, ci } = input
  const value = { repo, pr, head, observedAt, revisions, runId, runHead, ci }
  const old = flow.evidence
  if (old && (old.repo !== repo || old.pr !== pr || observedAt < old.observedAt ||
      (observedAt === old.observedAt && JSON.stringify(value) !== JSON.stringify(old))))
    throw new Error('Use the same pull request and a newer observation.')
  flow.evidence = value
}

export function observation(flow: Workflow) {
  const value = flow.evidence
  if (!value || !valid(value)) return
  const { repo, pr, head, revisions, observedAt, runId, runHead, ci } = value
  const base = 'https://github.com/' + repo
  const stale = revisions !== flow.revisions || (!!runHead && runHead.toLowerCase() !== head.toLowerCase())
  return {
    repo, pr, head, revisions, observedAt, runId, runHead, ci, stale, source: 'caller',
    pullUrl: base + '/pull/' + pr,
    commitUrl: base + '/commit/' + head,
    runUrl: runId && base + '/actions/runs/' + runId,
  }
}
