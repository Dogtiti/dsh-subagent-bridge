import test from 'node:test'
import assert from 'node:assert/strict'
import { createApi } from '../lib/server/api.js'
import { boardResult, boardSnapshot, boardWorkflow } from '../lib/server/board.js'
import { saveWorkers } from '../lib/server/registry.js'

function host() {
  const state = {}
  const settings = { workersFile: '' }
  const ctx = {
    get: (name) => {
      if (name === 'agents') return { get: () => ({ status: 'running' }) }
      if (name === 'sessions') return { get: (id) => ({ id, seq: 0, snapshotEvents: () => [] }) }
      if (name === 'sessionTitle') return { get: () => ({ title: 'Direct task title' }) }
    },
  }
  const api = createApi(ctx, state, settings)
  function direct(id, props = {}) {
    const op = {
      operationId: id,
      sessionId: 's' + id,
      taskName: 'task' + id,
      seqStart: 0,
      startedAt: 1,
      endedAt: 2,
      endCursor: 0,
      status: 'completed',
      ...props,
    }
    state.operations.set(id, op)
    state.owned.add(op.sessionId)
    state.workers.set(op.taskName, {
      taskName: op.taskName,
      sessionId: op.sessionId,
      operationId: id,
      status: op.endedAt ? 'closed' : 'open',
    })
    return op
  }
  function flow(id, props = {}) {
    const item = { id, goal: 'Ship a fix', status: 'completed', stage: 'execute', tasks: [], ...props }
    state.workflows.set(id, item)
    return item
  }
  return { ctx, api, state, settings, direct, flow, snapshot: () => boardSnapshot(ctx, state, settings) }
}

test('one card per workflow, progress without reports, closed direct work stays completed', async () => {
  const h = host()
  h.flow('f', {
    cwd: '/work/demo',
    status: 'running',
    tasks: ['alpha', 'beta', 'beta'].map((model, i) => ({
      name: 'step-' + i,
      status: ['completed', 'running', 'queued'][i],
      modelUsed: { model },
      message: 'private instruction',
    })),
  })
  h.direct('child', { workflowId: 'f', text: 'private result' })
  h.direct('retry', { workflowId: 'f' })
  h.direct('direct', { text: 'private answer' })
  h.state.workers.set('legacy', { operationId: 'expired' })
  const result = await h.snapshot()
  const [card] = result.workflows
  assert.equal(card.root, '/work/demo')
  assert.equal(card.focus, 'step-1')
  assert.deepEqual([card.done, card.total], [1, 3])
  assert.deepEqual(card.models, ['beta', 'alpha'])
  assert.deepEqual(
    result.workers.map((c) => c.operationId),
    ['direct'],
  )
  assert.equal(result.workers[0].title, 'Direct task title')
  assert.equal(result.workers[0].completedAt, 2)
  assert.equal(result.workers[0].lane, 'completed')
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('unverified, handed-off and later continued sessions do not supply a title or conversation link', async () => {
  const h = host()
  const legacy = h.direct('old', { status: 'unverified' })
  h.state.owned.delete(legacy.sessionId)
  const taken = h.direct('taken')
  h.state.workers.get(taken.taskName).handedOff = true
  const continued = h.direct('continued', { endCursor: 2 })
  const get = h.ctx.get
  h.ctx.get = (name) => {
    assert.notEqual(name, 'sessionTitle')
    return get(name)
  }
  const { workers } = await h.snapshot()
  assert.equal(workers.length, 3)
  assert.ok(workers.every((row) => row.title === undefined && row.task_name))
  assert.deepEqual(boardResult(h.state, continued, h.ctx).conversations, [])
})

test('workflow details show the decision and relevant conversation without replaying the execution', () => {
  const h = host()
  const task = h.direct('child', {
    workflowId: 'f',
    name: 'code',
    text: 'private log',
    history: [{ status: 'failed' }],
  })
  const flow = h.flow('f', { tasks: [task], review: 'Accepted after testing' })
  const detail = boardWorkflow(h.ctx, h.state, flow)
  assert.deepEqual(detail.conversations, [{ name: 'code', sessionId: task.sessionId }])
  assert.equal(detail.result, flow.review)
  assert.doesNotMatch(JSON.stringify(detail), /private log|history|failed|operationId/)
})

test('blocked turns and pending questions have actionable reasons, without changing MCP results', async () => {
  const h = host()
  h.flow('a', {
    status: 'running',
    control: {
      status: 'running',
      name: 'bridge_independent_0',
      pendingQuestion: { questions: [{ question: 'May I continue?' }] },
    },
  })
  h.flow('b', { status: 'failed', tasks: [{ status: 'failed', error: 'Test failed' }] })
  const cancelledFlow = h.flow('c', { status: 'cancelled', tasks: [{ status: 'blocked', error: 'old error' }] })
  h.direct('blocked', { text: '  BLOCKED: missing permissions' })
  h.direct('stopped', { status: 'aborted' })
  h.direct('unknown', { status: 'unknown', endedAt: undefined })
  const { workers, workflows } = await h.snapshot()
  const [pending, failed, cancelled] = workflows.reverse()
  assert.deepEqual([pending.lane, pending.status, pending.issue], ['blocked', 'waiting', 'May I continue?'])
  assert.equal(pending.focus, undefined)
  assert.equal(failed.issue, 'Test failed')
  assert.equal(cancelled.issue, undefined)
  assert.equal(boardWorkflow(h.ctx, h.state, cancelledFlow).issue, undefined)
  assert.equal(cancelled.lane, 'cancelled')
  assert.equal(workers.find((c) => c.operationId === 'blocked').issue, 'missing permissions')
  assert.equal(workers.find((c) => c.operationId === 'stopped').lane, 'cancelled')
  assert.equal(workers.find((c) => c.operationId === 'unknown').lane, 'blocked')
  const info = await h.api.result({ operationId: 'blocked' })
  assert.equal(info.status, 'completed')
  assert.equal(boardResult(h.state, info).status, 'blocked')
})

test('pending questions and old worker output never inherit a matching bridge code', async () => {
  const h = host()
  const task = { name: 'job', status: 'blocked', error: 'Forbidden' }
  const flow = h.flow('old', { status: 'blocked', tasks: [task] })
  const card = async () => (await h.snapshot()).workflows[0]
  assert.equal((await card()).diagnostic, undefined)
  flow.diagnostic = { code: 'forbidden' }
  flow.error = task.error
  assert.deepEqual((await card()).diagnostic, flow.diagnostic)
  task.pendingQuestion = { questions: [{ question: 'Forbidden' }] }
  assert.equal((await card()).diagnostic, undefined)
  flow.status = 'cancelled'
  assert.equal(boardWorkflow(h.ctx, h.state, { ...flow, workflowId: flow.id }).diagnostic, undefined)
})

test('review advice follows the current revision and does not accept the workflow', async () => {
  const h = host()
  const flow = h.flow('f', {
    stage: 'independent',
    status: 'running',
    control: { status: 'running', name: 'bridge_independent_0' },
    tasks: [{ name: 'server', status: 'completed' }],
  })
  const card = async () => (await h.snapshot()).workflows[0]
  assert.equal((await card()).focus, undefined)
  delete flow.control
  Object.assign(flow, {
    status: 'awaiting_review',
    revisions: 0,
    reviews: [{ role: 'independent', verdict: 'revise', revision: 0, task: 'server', feedback: 'missing assertion' }],
  })
  assert.equal((await card()).review.feedback, 'missing assertion')
  flow.revisions++
  assert.equal((await card()).review, undefined)
  flow.reviews.push({ role: 'independent', verdict: 'accept', revision: 1 })
  assert.equal((await card()).review.verdict, 'accept')
  assert.equal((await card()).lane, 'awaiting_review')
})

test('archived child attempts never become direct cards or dead parent links', async () => {
  const h = host()
  for (let i = 0; i < 101; i++) {
    const id = 'flow' + i
    h.flow(id)
    h.direct('op' + i, { workflowId: id })
  }
  await saveWorkers(h.settings, h.state)
  const board = await h.snapshot()
  assert.equal(board.workflows.length, 100)
  assert.equal(board.workers.length, 0)
  const info = await h.api.result({ operationId: 'op0' })
  assert.equal(boardResult(h.state, info).workflowId, undefined)
  assert.equal(info.workflowId, 'flow0')
})

test('active work remains visible even when 200 newer worktrees pin history', async () => {
  const h = host()
  h.direct('active', { status: 'accepted', endedAt: undefined })
  for (let i = 0; i < 200; i++) {
    const op = h.direct('old' + i)
    h.state.workers.get(op.taskName).worktree = { removed: false }
  }
  await saveWorkers(h.settings, h.state)
  assert.equal(h.state.workers.size, 201)
  assert.equal((await h.api.listWorkers({ limit: 200 })).length, 200)
  const cards = (await h.snapshot()).workers
  assert.equal(cards.find((c) => c.operationId === 'active').lane, 'running')
})
