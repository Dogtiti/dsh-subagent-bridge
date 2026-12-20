import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApi, loadWorkers } from '../lib/server/index.js'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { resolveSettings } from '../lib/server/settings.js'
import { reviewReceipt } from '../lib/server/review-receipt.js'
import { collaboration } from '../lib/server/collaboration.js'
import { callTool } from '../lib/server/http.js'
import { position, timeline } from '../ui/features/collaboration/replay.ts'

const yes = { accept: true, evidence: '14/14 passed, including {"total":0} and "a:b".' }
const no = { accept: false, task: 'stats', reason: 'rounding mismatch' }
const fenced = (value) => ['```json', JSON.stringify(value), '```', '',
  'Review notes (outside the JSON): the import style is cosmetic.'].join('\n')

test('only one complete review verdict is authoritative, even with trailing notes', () => {
  for (const value of [yes, no]) {
    const plain = JSON.stringify(value)
    for (const report of [plain, plain + '\n\nNotes about testing.', fenced(value),
      fenced(value).replace('json', 'JSON').replaceAll('\n', '\r\n'), fenced(value).replace('json', '')]) {
      assert.deepEqual(reviewReceipt(report), value)
    }
  }
  assert.throws(() => reviewReceipt(fenced({ blocked: 'permission needed' })), /permission needed/)
})

test('conflicting, incomplete and example verdicts never count as approval', () => {
  for (const report of [
    '', 'null', '[]', 'Example:\n' + fenced(yes), '```json\n' + JSON.stringify(yes),
    fenced(yes) + '\n' + fenced(no), fenced(yes) + '\nBLOCKED: scope change',
    JSON.stringify(yes) + '\n' + JSON.stringify(no), JSON.stringify(yes) + ' trailing garbage',
    '{"accept":false,"accept":true,"evidence":"ok"}',
    '{"accept":false,"accep\\u0074":true,"evidence":"ok"}',
    '{"accept":true,"evidence":"ok","blocked":"help"}',
    '{"accept":true,"evidence":"ok","reason":"failed"}',
    '{"accept":"true","evidence":"ok"}', '{"accept":true,"evidence":"  "}',
    '{"accept":false,"reason":"missing task"}', '{"accept":true,"evidence":{"nested":"no"}}',
  ]) assert.throws(() => reviewReceipt(report), { diagnostic: { code: 'reviewFormat' } }, report)
})

const workflowId = 'saved'
const request = { workflowId, action: 'reparse', operationId: 'review-1' }
const ctx = { get: () => undefined }

// Reconstruct the previous parser's failure, including the engine-specific
// diagnostic. No live DSH host, model, project files or prior sessions needed.
function saved(text = fenced(yes), stage = 'independent') {
  const name = 'bridge_' + stage + '_1'
  const control = { operationId: request.operationId, name, worker: 'run_saved_' + name, status: 'completed', text }
  const job = { operationId: 'job-1', name: 'stats', worker: 'stats', status: 'completed', files: [] }
  let error
  try { JSON.parse(text.replace(/^```json\s*/, '')) } catch (e) { error = e.message }
  const flow = {
    id: workflowId, goal: 'test', createdAt: 1, status: 'blocked', stage, planner: 'caller',
    orchestrated: true, independentReview: true, revisions: 1, maxRevisions: 1, error, control,
    tasks: [job], spent: 0.5, reviews: [
      { at: 2, role: 'independent', verdict: 'accept', revision: 0, feedback: 'previous round' },
      { at: 3, role: 'caller', verdict: 'revise', revision: 0, task: 'stats', feedback: 'test rounding' },
      { at: 10, role: stage, verdict: 'blocked', revision: 1, feedback: error, operationId: control.operationId },
    ],
  }
  const operations = [job, control].map(({ operationId, worker, text }, i) => ({
    workflowId, operationId, taskName: worker, sessionId: worker, seqStart: 0, text,
    status: 'completed', startedAt: 4 + i * 3, endedAt: 6 + i * 3, usage: { totalTokens: 100 },
  }))
  return { version: 1, workers: [], operations, workflows: [flow] }
}

function restore(registry) {
  const state = {
    workflows: new Map([[workflowId, registry.workflows[0]]]),
    operations: new Map(registry.operations.map(op => [op.operationId, op])),
  }
  const api = createApi(ctx, state, { ...resolveSettings({}), workersFile: '' })
  const scene = () => collaboration(state, workflowId, ctx).space
  return { state, api, scene }
}

test('MCP can recover an existing review once after restart and still requires caller acceptance', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'review-restore-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const settings = resolveSettings({ workersFile: join(dir, 'workers.json') })
  const registry = saved()
  await writeFile(settings.workersFile, JSON.stringify(registry))
  const state = {}
  const api = createApi(ctx, state, settings)
  await loadWorkers(settings, state)
  const before = await api.workflow({ workflowId })
  assert.equal(before.canReparse, true)
  assert.equal(before.canResume, false)
  await assert.rejects(api.workflow({ ...request, operationId: 'review-0' }), /No matching/)
  await assert.rejects(api.workflow({ ...request, operationId: undefined }), /No matching/)
  const calls = await Promise.all([1, 2].map(id => callTool(id, { name: 'dsh_workflow', arguments: request }, api)))
  assert.equal(calls.filter(c => c.result.isError).length, 1)
  const after = await api.workflow({ workflowId })
  assert.equal(after.status, 'awaiting_review')
  assert.equal(after.error, undefined)
  assert.equal(after.canReparse, undefined)
  assert.equal(after.review, yes.evidence)
  assert.equal(after.revisions, 1)
  assert.equal(after.spent, before.spent)
  assert.deepEqual(after.reviews.map(r => r.verdict), ['accept', 'revise', 'blocked', 'accept'])
  assert.equal(after.reviews.at(-1).operationId, request.operationId)
  const disk = JSON.parse(await readFile(settings.workersFile, 'utf8'))
  assert.deepEqual(disk.operations, JSON.parse(JSON.stringify(registry.operations)))
  assert.equal(disk.workflows[0].control.text, fenced(yes))
  assert.equal(disk.workflows[0].status, 'awaiting_review')
  await assert.rejects(api.workflow(request), /No matching/)
  assert.equal((await api.workflow({ workflowId, action: 'accept', feedback: 'verified' })).status, 'completed')
})

test('Studio and replay distinguish a blocked turn from a reviewer requesting changes', async () => {
  const { api, state, scene } = restore(saved(fenced(no)))
  const route = dashboardRoute(ctx, api, undefined, state)
  const post = (args) => route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
    method: 'POST', headers: { 'x-bridge-panel': '1' }, body: JSON.stringify({ action: 'workflow', args }),
  }))
  const before = scene()
  assert.equal(before.delivery.report.verdict, 'blocked')
  assert.equal(before.agents[1].status, 'blocked')
  assert.equal(timeline(before).cues.at(-1).hubState, 'blocked')
  const detail = await (await post({ workflowId })).json()
  assert.equal(detail.reparseOperationId, request.operationId)
  assert.equal((await post({ ...request, operationId: 'stale' })).status, 400)
  const result = await (await post(request)).json()
  assert.equal(result.review.verdict, 'revise')
  assert.equal(result.status, 'awaiting_review')
  assert.equal(result.reparseOperationId, undefined)
  assert.equal((await post({ workflowId, action: 'accept', feedback: 'ok' })).status, 400)
  const after = scene()
  assert.equal(after.agents[1].status, 'completed')
  assert.equal(after.delivery.report.verdict, 'revise')
  assert.equal(after.delivery.decision, undefined)
  assert.equal(position(after, after.events.length - 2)[1].status, 'blocked')
  assert.equal(position(after, after.events.length - 1)[1].status, 'completed')
})

test('missing, foreign, superseded, truncated and ambiguous receipts stay blocked', async () => {
  for (const change of [
    (f) => { f.revisions++ }, (f) => { f.reviews.at(-1).revision-- },
    (f) => { f.reviews.at(-1).operationId = 'stale' }, (f) => { f.control.limited = true },
    (f) => { f.error = f.reviews.at(-1).feedback = 'Revision limit reached' },
    (f) => { f.tasks[0].status = 'queued' }, (f) => { f.budgetExceeded = true },
    (f, op, job) => { delete job.endedAt }, (f, op, job) => { job.status = 'running' },
    (f, op) => { op.workflowId = 'other' }, (f, op) => { op.failedChecks = true },
    (f, op) => { delete op.endedAt }, (f, op) => { op.text = 'changed' },
    (f, op) => { op.truncated = true }, (f, op) => { op.handedOff = true },
  ]) {
    const registry = saved()
    change(registry.workflows[0], registry.operations[1], registry.operations[0])
    const { api } = restore(registry)
    assert.equal((await api.workflow({ workflowId })).canReparse, undefined, String(change))
    await assert.rejects(api.workflow(request), /No matching/)
  }
  for (const text of [fenced(yes) + '\n' + fenced(no), fenced({ blocked: 'help' }), fenced({ ...no, task: 'other' })]) {
    const { api } = restore(saved(text))
    await assert.rejects(api.workflow(request), /No matching/)
  }
})

test('paused reviews use the same parser and recovery never launches a planner or another revision', async () => {
  const registry = saved()
  Object.assign(registry.workflows[0], { status: 'paused', reviews: [], error: undefined })
  const { api } = restore(registry)
  assert.equal((await api.workflow({ workflowId })).status, 'awaiting_review')
  for (const stage of ['independent', 'review']) {
    const pending = saved(fenced(no), stage)
    pending.workflows[0].planner = 'p/planner'
    const recovered = await restore(pending).api.workflow(request)
    assert.equal(recovered.status, 'paused')
    assert.equal(recovered.revisions, 1)
    assert.equal(recovered.stage, 'review')
    assert.equal(pending.operations.length, 2)
  }
})
