import test from 'node:test'
import assert from 'node:assert/strict'
import { collaboration } from '../lib/server/collaboration.js'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { labelClearance } from '../ui/graphics/orbit.ts'
import { position } from '../ui/features/collaboration/replay.ts'

test('file tags fade before overlapping the caller ring or the caption below it', () => {
  const caller = { x: 100, y: 100, r: 30, bottom: 210, textWidth: 150 }
  const gap = (mid, top) => labelClearance(caller, mid, top, 100)
  assert.ok(gap(180, 88) <= 0, 'left edge at the outer ring')
  assert.ok(gap(100, 43) <= 0, 'above the badge, within the focus outline')
  assert.ok(gap(170, 55) <= 0, 'diagonal corner clips the badge')
  assert.ok(gap(180, 45) > 0, 'clear diagonal corner outside the circle')
  assert.ok(gap(210, 160) <= 0, 'caption extends beyond the badge')
  assert.ok(gap(210, 88) >= 16, 'clear lane keeps full opacity')
})

function fixture() {
  const flow = {
    id: 'flow', createdAt: 1, goal: 'Preview', orchestrated: true, planner: 'caller',
    stage: 'independent', status: 'completed', revisions: 1,
    tasks: [{
      name: 'edit', worker: 'code', operationId: 'second', files: ['page.css'], type: 'ui',
      status: 'completed', message: 'private assignment', text: 'private reply',
      history: [{ operationId: 'first', endedAt: 3 }, { operationId: 'second', endedAt: 10 }],
    }],
    reviews: [
      { at: 6, role: 'independent', operationId: 'review', verdict: 'revise', revision: 0, task: 'edit', feedback: 'private' },
      { at: 7, role: 'caller', operationId: 'review', verdict: 'revise', revision: 0, task: 'edit' },
      { at: 11, role: 'caller', verdict: 'accept', revision: 1 },
    ],
  }
  const operations = new Map()
  for (const [id, taskName, model, start] of [
    ['first', 'code', 'alpha', 2], ['second', 'code', 'beta', 9],
    ['review', 'run_flow_bridge_independent_0', 'gamma', 4],
  ]) operations.set(id, {
    workflowId: flow.id, operationId: id, taskName, model: { model, secret: 'private' },
    startedAt: start, endedAt: start + 1, status: 'completed', sessionId: 'private',
    logs: [{ event: 'tool/call', label: 'private' }],
    checks: [{ runner: 'node --test', status: 'passed', command: 'private', counts: { pass: 5, tests: 6 } }],
  })
  return { flow, operations, workflows: new Map([[flow.id, flow]]) }
}

test('retained attempts, control turns and caller decisions stay chronological and separate', () => {
  const state = fixture()
  const { space } = collaboration(state)
  assert.deepEqual(space.events.map(e => e.at), [1, 2, 3, 4, 5, 6, 7, 9, 10, 11])
  assert.deepEqual(space.agents.map(a => a.model), ['beta', undefined])
  assert.equal(space.events[4].model, 'gamma')
  assert.equal(space.events[1].model, 'alpha')
  assert.equal(space.events[5].kind, 'suggest')
  assert.equal(space.delivery.observed.some(o => o.agent === 'independent'), false, 'previous revision is not current evidence')
  assert.equal(space.events[5].index, 1)
  assert.equal(space.events[6].kind, 'revise')
  assert.equal(space.events[6].index, undefined)
  assert.equal(space.events[6].task, 'edit')
  assert.deepEqual(space.events[8].checks, [{ runner: 'node --test', status: 'passed', passed: 5, total: 6 }])
  assert.doesNotMatch(JSON.stringify(space), /private|workerId|operationId|sessionId|logs|feedback|command/)
})

test('superseded reviews retain their receipts in replay only until the new review runs', () => {
  for (const role of ['independent', 'review']) {
    const state = fixture()
    const { flow, operations } = state
    flow.status = 'running'
    flow.stage = 'execute'
    flow.reviews.pop()
    flow.reviews[0].role = role
    const previous = operations.get('review')
    const worker = 'run_flow_bridge_' + role
    previous.taskName = worker + '_0'
    previous.usage = { totalTokens: 42 }
    previous.activities = [{ kind: 'test', seq: 1 }]
    const { space } = collaboration(state)
    const live = space.agents[1]
    assert.deepEqual(live, { key: 'role:' + role, role, status: 'pending' })
    const before = position(space, 4)[1]
    assert.equal(before.status, 'completed')
    assert.equal(before.attempt.tokens, 42)
    assert.equal(before.attempt.durationMs, 1)
    assert.equal(before.checks[0].passed, 5)
    const revised = position(space, 6)[1]
    assert.equal(revised.status, live.status)
    assert.equal(revised.attempt, undefined)
    assert.equal(revised.model, undefined)
    assert.equal(space.delivery.report, undefined)

    // Restored operations can be enumerated in a different order.
    operations.delete('review')
    operations.set('fresh', {
      ...previous, operationId: 'fresh', taskName: worker + '_1', model: { model: 'delta' },
      startedAt: 12, endedAt: 15, usage: { totalTokens: 13 },
    })
    operations.set('review', previous)
    const current = collaboration(state).space.agents[1]
    assert.equal(current.status, 'completed')
    assert.equal(current.model, 'delta')
    assert.equal(current.attempt.tokens, 13)
    assert.equal(current.attempt.durationMs, 3)
  }
})

test('current waiting agent uses coarse activity, not command or tool arguments', () => {
  const state = fixture()
  const job = state.flow.tasks[0]
  state.flow.status = job.status = 'running'
  job.pendingQuestion = { questions: [{ question: 'private' }] }
  job.history.pop()
  const op = state.operations.get('second')
  delete op.endedAt
  op.status = 'running'
  const { space } = collaboration(state)
  assert.equal(space.status, 'waiting')
  assert.equal(space.agents[0].status, 'waiting')
  assert.equal(space.agents[0].activity, 'usingTool')
  assert.doesNotMatch(JSON.stringify(space), /private/)
  op.handedOff = true
  assert.equal(collaboration(state).space.agents[0].activity, undefined)
})

test('missing, pruned and foreign receipts cannot fabricate times or leak another model', () => {
  const state = fixture()
  state.operations.delete('first')
  state.operations.get('second').workflowId = 'different'
  state.operations.get('review').workflowId = 'other'
  const { space } = collaboration(state)
  assert.deepEqual(space.events.map(e => e.at), [1, 3, 6, 7, 11])
  assert.doesNotMatch(JSON.stringify(space), /alpha|beta|gamma|private/)
  assert.equal(collaboration(state, 'different').space, undefined)
  state.workflows.clear()
  assert.deepEqual(collaboration(state).items, [])
})

test('selecting a space favors running flows, supports explicit selection, and needs no MCP actions', async () => {
  const state = fixture()
  state.flow.status = 'running'
  state.workflows.set('recent', { id: 'recent', tasks: [], stage: 'execute', status: 'cancelled' })
  const route = dashboardRoute({}, {}, undefined, state)
  const url = 'http://dsh.internal/api/subagent-bridge'
  const request = (args, headers) => route.fetch(new Request(url, {
    method: 'POST', headers, body: JSON.stringify({ action: 'collaboration', args }),
  }))
  assert.equal((await request({})).status, 403)
  const headers = { 'x-bridge-panel': '1' }
  assert.equal((await request({}, { ...headers, 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await (await request({}, headers)).json()).space.workflowId, 'flow')
  assert.equal((await (await request({ workflowId: 'recent' }, headers)).json()).space.status, 'cancelled')
  for (const asset of ['space.css', 'orbit.js', 'space.js', 'replay.js']) {
    const res = await route.fetch(new Request(url + '?asset=' + asset))
    assert.equal(res.status, 404)
  }
})


test('replay follows dependencies and review results without leaking later evidence', async () => {
  const { hub, timeline, position, indexAt } = await import('../ui/features/collaboration/replay.ts')
  const space = {
    agents: [
      { name: 'code', status: 'completed', model: 'final', checks: [{ total: 8 }] },
      { name: 'test', status: 'completed', dependsOn: ['code'] },
      { role: 'independent', status: 'completed' },
    ],
    events: [
      { at: 0, kind: 'created' },
      { at: 20, kind: 'start', index: 0, model: 'first' },
      { at: 12000, kind: 'finish', index: 0, status: 'completed', checks: [{ total: 2 }] },
      { at: 12100, kind: 'start', index: 1 },
      { at: 13100, kind: 'finish', index: 1, status: 'completed' },
      { at: 13150, kind: 'start', index: 2 },
      { at: 16300, kind: 'finish', index: 2, status: 'completed', checks: [{ total: 3 }] },
      { at: 16301, kind: 'accept', index: 2, role: 'independent' },
      { at: 18450, kind: 'revise', role: 'caller', task: 'code' },
      { at: 18451, kind: 'start', index: 0, model: 'final' },
    ],
  }
  const { cues, duration } = timeline(space)
  assert.deepEqual(cues.map(c => c.paths), [
    [], [[hub, 0]], [], [[0, 1]], [], [[0, 2], [1, 2]], [], [[2, hub]], [[hub, 0]], [],
  ])
  assert.equal(position(space, 0)[0].model, undefined)
  assert.equal(position(space, 1)[0].model, 'first')
  assert.equal(position(space, 1)[0].checks, undefined)
  assert.equal(position(space, 3)[0].checks[0].total, 2)
  assert.deepEqual(position(space, 8).map(a => a.status), ['queued', 'queued', 'pending'])
  assert.ok(position(space, 8).every(a => !a.checks))
  assert.equal(position(space)[0].checks[0].total, 8)
  for (const [index, cue] of cues.entries()) {
    assert.equal(indexAt(cues, cue.time), index)
    assert.equal(indexAt(cues, cue.time - 1), index - 1)
  }
  assert.equal(indexAt(cues, duration), cues.length - 1)
})

test('a positive independent review can precede caller rework without completing the hub', async () => {
  const { hub, timeline } = await import('../ui/features/collaboration/replay.ts')
  const state = fixture()
  state.flow.reviews[0].verdict = 'accept'
  state.flow.reviews.splice(2, 0, { at: 11, role: 'independent', revision: 1, verdict: 'accept' })
  const { space } = collaboration(state)
  const { cues } = timeline(space)
  const decisions = cues.filter(c => c.event.role)
  assert.deepEqual(decisions.map(c => [c.verdict, c.hubState, c.paths]), [
    ['recommend', 'awaiting_review', [[1, hub]]],
    [undefined, 'running', [[hub, 0]]],
    ['recommend', 'awaiting_review', [[1, hub]]],
    ['accept', 'completed', []],
  ])
  assert.equal(cues.filter(c => c.hubState === 'completed').length, 1)
  assert.equal(decisions[3].time - decisions[2].time, 1740)
  state.flow.reviews.pop()
  state.flow.status = 'awaiting_review'
  assert.equal(timeline(collaboration(state).space).cues.at(-1).verdict, 'recommend')
})

test('only the configured planner can accept a completed planner-led replay', async () => {
  const { timeline } = await import('../ui/features/collaboration/replay.ts')
  const space = {
    caller: false, status: 'completed', agents: [{ role: 'independent' }, { role: 'review' }],
    events: [
      { at: 1, kind: 'accept', role: 'independent', index: 0 },
      { at: 2, kind: 'accept', role: 'review', index: 1 },
    ],
  }
  const { cues } = timeline(space)
  assert.deepEqual(cues.map(c => [c.verdict, c.hubState]), [['recommend', 'running'], ['accept', 'completed']])
  space.caller = true
  assert.equal(timeline(space).cues.at(-1).verdict, undefined)
  space.caller = false
  space.status = 'paused'
  assert.equal(timeline(space).cues.at(-1).verdict, undefined)
})

test('parallel starts overlap and missing receipts cannot invent a dependency transfer', async () => {
  const { hub, timeline, position } = await import('../ui/features/collaboration/replay.ts')
  const space = {
    agents: [{ name: 'one' }, { name: 'two' }, { name: 'three', dependsOn: ['one'] }],
    events: [
      { at: 100, kind: 'start', index: 0 },
      { at: 100, kind: 'start', index: 1 },
      { at: 120000, kind: 'finish', index: 0, status: 'failed' },
      { at: 120050, kind: 'start', index: 2 },
      { at: 120060, kind: 'revise', task: 'missing' },
    ],
  }
  const { cues } = timeline(space)
  assert.ok(cues[1].time < 500)
  assert.ok(cues[2].time < 3000)
  assert.deepEqual(position(space, 1).map(a => a.status), ['running', 'running', 'pending'])
  assert.deepEqual(cues.map(c => c.paths), [[[hub, 0]], [[hub, 1]], [[0, hub]], [[hub, 2]], []])
  assert.deepEqual(timeline({ agents: [], events: [] }).cues, [])
})

test('the live attempt shows bounded questions, usage and a conversation only while owned', async () => {
  const state = fixture()
  const job = state.flow.tasks[0], op = state.operations.get('second')
  state.owned = new Set(['ours'])
  state.workers = new Map([['code', { sessionId: 'ours', status: 'open', operationId: 'second' }]])
  op.status = 'accepted'
  state.flow.status = job.status = 'running'
  op.sessionId = 'ours'
  delete op.endedAt
  op.usage = { inputTokens: 40, cacheReadTokens: 5, outputTokens: 22 }
  state.openQuestions = new Map([['ours', {
    operationId: 'second', instance: 'one', questions: [{ id: 'mode', question: 'Use A or B?', options: [{ label: 'private' }] }],
  }]])
  const ctx = { get: key => key === 'sessions' && new Map([['ours', { seq: 10, snapshotEvents: () => [] }]]) }
  const current = () => collaboration(state, 'flow', ctx).space.agents[0]
  assert.deepEqual(current().attempt, { sessionId: 'ours', durationMs: undefined, startedAt: 9, tokens: 67 })
  assert.deepEqual(current().attention, { questions: ['Use A or B?'] })
  assert.equal(current().status, 'waiting')
  state.openQuestions.clear()
  assert.equal(current().attention, undefined)
  op.status = 'completed'
  job.status = 'blocked'
  job.error = 'BLOCKED: missing input'
  op.endedAt = op.endCursor = 10
  op.usage.totalTokens = 81
  assert.equal(current().attention.issue, job.error)
  assert.equal(current().attempt.tokens, 81)
  assert.equal(current().attempt.durationMs, 1)
  assert.equal(current().attempt.sessionId, 'ours')
  const { position } = await import('../ui/features/collaboration/replay.ts')
  const space = collaboration(state, 'flow', ctx).space
  assert.equal(position(space, 1)[0].attempt.sessionId, undefined)
  assert.equal(position(space, 7)[0].attempt.tokens, undefined)
  assert.equal(position(space, 8)[0].attempt.tokens, 81)
  assert.equal(position(space, 8)[0].attention, undefined)
  op.endCursor = 9
  assert.equal(current().attempt.sessionId, undefined)
  op.endCursor = 10
  op.handedOff = true
  assert.doesNotMatch(JSON.stringify(collaboration(state, 'flow', ctx)), /ours|private/)
  job.status = 'queued'
  assert.equal(current().attempt, undefined)
})

test('the built-in sample starts two agents within one second and replays a real revision sequence offline', async () => {
  const { example } = await import('../ui/features/collaboration/example.ts')
  const { timeline, indexAt, position } = await import('../ui/features/collaboration/replay.ts')
  const sample = example(), { cues } = timeline(sample)
  const agents = position(sample, indexAt(cues, 999))
  assert.equal(new Set(agents.filter(a => a.status === 'running').map(a => a.model)).size, 2)
  assert.deepEqual(sample.events.filter(e => e.role).map(e => e.kind), ['suggest', 'revise', 'accept', 'accept'])
  assert.deepEqual(cues.filter(c => c.event.role).map(c => c.hubState),
    ['awaiting_review', 'running', 'awaiting_review', 'completed'])
  assert.equal(position(sample, sample.events.findIndex(e => e.kind === 'revise'))[1].status, 'queued')
  assert.ok(position(sample, sample.events.length - 1).every(a => a.status === 'completed'))
  assert.doesNotMatch(JSON.stringify(sample), /workflowId|operationId|sessionId/)
})

test('a report opens only its verified DSH review session from the same workflow and revision', () => {
  const state = fixture()
  const { flow, operations } = state
  const review = flow.reviews[0]
  const op = operations.get('review')
  flow.revisions = 0
  flow.status = 'awaiting_review'
  op.endCursor = 12
  state.owned = new Set([op.sessionId])
  state.workers = new Map([[op.taskName, { sessionId: op.sessionId, status: 'closed' }]])
  const sessions = new Map([[op.sessionId, { seq: 12 }]])
  const ctx = { get: key => key === 'sessions' && sessions }
  const report = () => collaboration(state, flow.id, ctx).space.delivery.report
  assert.equal(report().sessionId, op.sessionId)
  review.operationId = undefined
  assert.equal(report().sessionId, undefined)
  review.operationId = 'review'
  op.workflowId = 'another-flow'
  assert.equal(report().sessionId, undefined)
  op.workflowId = flow.id
  op.handedOff = true
  assert.equal(report().sessionId, undefined)
  op.handedOff = false
  sessions.get(op.sessionId).seq++
  assert.equal(report().sessionId, undefined)
  sessions.get(op.sessionId).seq--
  flow.revisions = review.revision = 1
  assert.equal(report().sessionId, undefined)
})
