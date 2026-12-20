import test from 'node:test'
import assert from 'node:assert/strict'
import { createBridge } from '../lib/server/api.js'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { attachQuestionAnswerer, pendingQuestion } from '../lib/server/questions.js'
import { collaboration } from '../lib/server/collaboration.js'
import { refresh } from '../lib/server/tracking.js'
import { projectPath } from '../lib/server/activity.js'
import { DEFAULTS } from '../lib/server/settings.js'
import { affected } from '../lib/shared/dependencies.js'
import { position, revisionImpact } from '../ui/features/collaboration/replay.ts'

function fixture(continued) {
  let handler,
    delivered = 0
  const events = []
  const session = {
    id: 's',
    get seq() {
      return events.length
    },
    snapshotEvents: () => events,
  }
  const agent = {
    id: 's',
    ctx: {
      on: (_, fn) => {
        handler = fn
      },
    },
  }
  const ctx = {
    get: (key) =>
      ({
        sessions: new Map([['s', session]]),
        agents: new Map([['s', agent]]),
        userQuestions: {
          continued,
          answer() {
            delivered++
            return true
          },
        },
      })[key],
  }
  const { state, api } = createBridge(ctx, {}, { ...DEFAULTS, workersFile: '' })
  state.reconcile = undefined
  const op = {
    workflowId: 'work',
    operationId: 'one',
    taskName: 'worker',
    sessionId: 's',
    startedAt: 1,
    seqStart: 0,
    root: '/project',
    status: 'accepted',
  }
  const job = {
    operationId: 'one',
    name: 'code',
    type: 'coding',
    worker: 'worker',
    status: 'running',
    dependsOn: [],
  }
  const flow = {
    id: 'work',
    createdAt: 0,
    status: 'running',
    orchestrated: true,
    planner: 'caller',
    revisions: 0,
    tasks: [job],
    reviews: [],
    cwd: '/project',
  }
  state.workflows.set('work', flow)
  state.workers.set('worker', { sessionId: 's', operationId: 'one', status: 'open' })
  state.operations.set('one', op)
  state.owned.add('s')
  const route = dashboardRoute(ctx, api, undefined, state)
  const post = (args, headers) =>
    route.fetch(
      new Request('http://dsh.internal/api/subagent-bridge', {
        method: 'POST',
        headers: { 'x-bridge-panel': '1', ...headers },
        body: JSON.stringify({ action: 'answer', args }),
      }),
    )
  attachQuestionAnswerer(state, agent, ctx)
  const emit = (type, data) => events.push({ type, seq: events.length + 1, data })
  emit('user/message', {})
  const read = () => {
    refresh(ctx, state, DEFAULTS, op)
    return collaboration(state, 'work', ctx).space
  }
  return {
    emit,
    read,
    session,
    route,
    state,
    api,
    op,
    job,
    flow,
    post,
    delivered: () => delivered,
    pending: () => pendingQuestion(ctx, 's', state),
    ask: (questions, signal, next = () => assert.fail('unclaimed question')) => handler({ agent, questions, signal }, next),
  }
}

test('coalesced tool calls keep ordered identities, pair by id and never forward payloads', () => {
  const { read, emit, op } = fixture()
  const call = (name, callId, args) => emit('tool/call', { name, callId, arguments: JSON.stringify(args) })
  call('read', 'a', { file_path: '/project/src/a.ts', content: 'private' })
  call('edit', 'b', { path: 'src/b.ts', new_string: 'private' })
  call('grep', 'g', { pattern: 'private', path: '../private' })
  call('bash', 'x', { command: 'cat private' })
  call('bash', 'test', { command: 'node --test private' })
  call('private', 'secret', {})
  emit('tool/result', { message: { toolCallId: 'b', isError: true } })
  const rows = () => read().agents[0].activities
  const before = rows()
  assert.deepEqual(
    before.map((a) => a.kind),
    ['read', 'edit', 'search', 'test'],
  )
  assert.deepEqual(
    before.map((a) => a.file),
    ['src/a.ts', 'src/b.ts', undefined, undefined],
  )
  assert.equal(before[1].status, 'failed')
  emit('tool/result', { callId: 'a', message: { content: [{ text: 'private' }] } })
  emit('tool/result', { callId: 'test', exitCode: 0 })
  assert.equal(rows()[0].status, 'returned')
  assert.equal(rows()[3].status, 'passed')
  assert.deepEqual(
    rows().map((a) => a.seq),
    before.map((a) => a.seq),
  )
  assert.doesNotMatch(JSON.stringify(read()), /private|secret|command|callId|new_string|content/)
  assert.equal(position(read(), 0)[0].activities, undefined)
  for (let i = 0; i < 50; i++) call('read', 'c' + i, { path: 'f' + i })
  assert.equal(rows().length, 12)
  assert.equal(op.activities.length, 32)
  assert.equal(rows().at(-1).file, 'f49')
  emit('user/message', {})
  call('read', 'last', { path: 'secret' })
  assert.equal(rows(), undefined)
})

test('collaboration snapshot sees the whole event burst before scheduler collection', async () => {
  const { emit, route, op } = fixture()
  emit('tool/call', { name: 'read', callId: 'read1', arguments: { path: 'one.ts' } })
  emit('tool/call', { name: 'edit', callId: 'edit2', arguments: { path: 'two.ts' } })
  emit('tool/result', { callId: 'edit2' })
  const snapshot = async () => {
    const res = await route.fetch(
      new Request('http://dsh.internal/api/subagent-bridge', {
        method: 'POST',
        headers: { 'x-bridge-panel': '1' },
        body: JSON.stringify({ action: 'collaboration' }),
      }),
    )
    return (await res.json()).space.agents[0].activities
  }
  assert.equal(op.activities, undefined)
  assert.deepEqual(
    (await snapshot()).map((a) => [a.seq, a.status]),
    [
      [2, 'called'],
      [3, 'returned'],
    ],
  )
  emit('tool/result', { callId: 'read1' })
  assert.deepEqual(
    (await snapshot()).map((a) => a.end),
    [5, 4],
  )
})

test('unsafe or foreign tool paths cannot become labels', () => {
  for (const file of [
    '../.env',
    '/project-other/key',
    './.git/config',
    'a\\..\\b',
    'x\ny',
    '~/.ssh/key',
    'C:\\outside',
    '/project',
    'a.pem',
    '${SECRET}',
    'echo x; whoami',
    'x=1',
    '/project/.env.local',
  ])
    assert.equal(projectPath(file, '/project'), undefined, file)
})

const questions = [{ id: 'q', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }]
const answers = [{ id: 'q', selected: ['A'] }]
const input = async f => {
  const result = await f.api.workflow({ workflowId: 'work' })
  const prompt = result.tasks[0].pendingQuestion
  assert.equal(prompt.operationId, 'one')
  assert.equal(prompt.workflowId, 'work')
  assert.equal(prompt.worker, 'worker')
  assert.ok(prompt.instance)
  assert.match(result.next, /current conversation/)
  const { worker, workflowId, operationId, instance } = prompt
  return { worker, workflowId, operationId, instance, answers }
}

test('host approvals and unsupported forms never become hidden Bridge waiters', () => {
  const f = fixture()
  for (const batch of [
    [{ ...questions[0], intent: { kind: 'approval' } }],
    [...questions, ...questions],
    [{ ...questions[0], question: 'x'.repeat(2049) }],
    [{ ...questions[0], options: [{ label: 'A' }, { label: 'A' }] }],
  ]) {
    assert.equal(f.ask(batch, undefined, () => 'host'), 'host')
    assert.equal(f.state.openQuestions.size, 0)
  }
})

test('control questions resume the same workflow without dispatching another job', async () => {
  const f = fixture()
  f.flow.control = f.flow.tasks.pop()
  const pending = f.ask(questions)
  const snapshot = await f.api.workflow({ workflowId: f.flow.id })
  const { worker, workflowId, operationId, instance } = snapshot.control.pendingQuestion
  assert.match(snapshot.next, /current conversation/)
  await f.api.answer({ worker, workflowId, operationId, instance, answers })
  assert.deepEqual(await pending, { answers })
  assert.equal(f.flow.control.pendingQuestion, undefined)
})

test('workflow wakes the caller, keeps Studio read-only and rejects stale or duplicate answers', async () => {
  const f = fixture()
  const controller = new AbortController()
  const wait = f.api.workflow({ workflowId: 'work', timeoutMs: 5000 })
  await new Promise(resolve => setTimeout(resolve, 20))
  const first = f.ask(questions, controller.signal)
  const initial = await wait
  assert.deepEqual(initial.tasks[0].pendingQuestion.questions, questions)
  const stale = await input(f)
  assert.equal(stale.instance, initial.tasks[0].pendingQuestion.instance)
  controller.abort()
  await assert.rejects(first, /withdrawn/)
  const second = f.ask(questions)
  const good = await input(f)
  assert.notEqual(stale.instance, good.instance)
  const scene = f.read()
  assert.equal(scene.agents[0].status, 'waiting')
  assert.deepEqual(scene.agents[0].attention.questions, ['Which?'])
  assert.doesNotMatch(JSON.stringify(scene), /options|instance|prompt/)
  assert.equal(position(scene, 0)[0].attention, undefined)
  assert.equal((await f.post(good, { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await f.post(good)).status, 400)
  for (const wrong of [
    stale, { worker: 'worker', answers },
    { ...good, workflowId: 'other' },
    { ...good, operationId: 'other' },
    ...[
      [], [...answers, ...answers],
      [{ id: 'q', selected: ['A', 'B'] }],
      [{ id: 'q', selected: ['C'] }],
      [{ id: 'q', selected: [], custom: ' ' }],
    ].map((answers) => ({ ...good, answers })),
  ]) await assert.rejects(f.api.answer(wrong), /Question changed/)
  const results = await Promise.allSettled([f.api.answer(good), f.api.answer(good)])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  assert.deepEqual(await second, { answers })
  const after = await f.api.workflow({ workflowId: 'work' })
  assert.equal(after.tasks[0].pendingQuestion, undefined)
  assert.equal(after.next, undefined)
  assert.equal(f.read().agents[0].attention, undefined)
})

test('task flow links to the waiting agent, and drops the link after the caller responds', async () => {
  const f = fixture()
  const board = async () => {
    const res = await f.route.fetch(
      new Request('http://dsh.internal/api/subagent-bridge', {
        method: 'POST',
        headers: { 'x-bridge-panel': '1' },
        body: JSON.stringify({ action: 'board' }),
      }),
    )
    return (await res.json()).workflows[0]
  }
  const answer = f.ask(questions)
  assert.equal((await board()).waitingKey, 'task:code')
  await f.api.answer(await input(f))
  await answer
  assert.equal((await board()).waitingKey, undefined)
})

test('closing the host session cannot strand a withdrawn question', async () => {
  const f = fixture()
  const controller = new AbortController()
  const first = f.ask(questions, controller.signal)
  f.session.snapshotEvents = () => {
    throw Error('disposed')
  }
  controller.abort()
  await assert.rejects(first, /withdrawn/)
  assert.equal(f.state.openQuestions.size, 0)
})

test('MCP returns a whole batch with multiple selections and a custom answer', async () => {
  const f = fixture()
  const batch = f.ask([
    { ...questions[0], multiSelect: true },
    { id: 'name', question: 'Name' },
  ])
  const data = {
    ...await input(f),
    answers: [
      { id: 'q', selected: ['A', 'B'] },
      { id: 'name', selected: [], custom: 'Kit' },
    ],
  }
  assert.equal((await f.api.answer(data)).answered, true)
  assert.deepEqual((await batch).answers, data.answers)
  await assert.rejects(f.api.answer(data))
})

test('a logged question can only be answered when the host exposes that exact continued call', async () => {
  const available = [{ callId: 'different' }]
  const f = fixture(() => available)
  f.emit('tool/call', { name: 'ask_user_question', callId: 'c', arguments: JSON.stringify({ questions }) })
  assert.equal(f.pending().callId, 'c')
  assert.equal(f.read().agents[0].attention, undefined)
  available.push({ callId: 'c' })
  const data = await input(f)
  available.pop()
  await assert.rejects(f.api.answer(data))
  assert.equal(f.delivered(), 0)
  available.push({ callId: 'c' })
  assert.equal((await f.api.answer(data)).answered, true)
  await assert.rejects(f.api.answer(data))
  assert.equal(f.delivered(), 1)
})

test('a disposed host projection leaves the logged question read-only', () => {
  const f = fixture(() => { throw new Error('disposed') })
  f.emit('tool/call', { name: 'ask_user_question', callId: 'c', arguments: JSON.stringify({ questions }) })
  assert.equal(f.read().agents[0].attention, undefined)
  assert.equal(f.delivered(), 0)
})

test('legacy host accepts once before result arrives and tracks the call seq even when ids repeat', async () => {
  const f = fixture()
  const ask = () =>
    f.emit('tool/call', { name: 'ask_user_question', callId: 'c', arguments: JSON.stringify({ questions }) })
  ask()
  const data = await input(f)
  f.emit('step/start', {})
  assert.equal((await f.api.answer(data)).answered, true)
  await assert.rejects(f.api.answer(data))
  assert.equal(f.pending(), undefined)
  f.emit('tool/result', { message: { toolCallId: 'c' } })
  ask()
  assert.notEqual((await input(f)).instance, data.instance)
  await assert.rejects(f.api.answer(data))
  f.emit('tool/result', { message: { toolCallId: 'c' } })
  assert.equal(f.pending(), undefined)
  assert.equal(f.delivered(), 1)
})

test('the caller cannot answer after ownership, active workflow or agent assignment changes', async () => {
  for (const change of [
    (f) => f.state.owned.clear(),
    (f) => (f.job.worker = 'another'),
    (f) => (f.op.handedOff = true),
    (f) => (f.state.workers.get('worker').operationId = 'other'),
    (f) => (f.state.workers.get('worker').workflowId = 'elsewhere'),
    (f) => (f.flow.status = 'cancelling'),
    (f) => (f.op.cancelRequested = true),
    (f) => (f.state.workers.get('worker').handedOff = true),
  ]) {
    const f = fixture()
    const controller = new AbortController()
    const answer = f.ask(questions, controller.signal)
    const data = await input(f)
    change(f)
    await assert.rejects(f.api.answer(data))
    controller.abort()
    await assert.rejects(answer, /withdrawn/)
  }
})

test('impact agrees with replay for unordered, branching and unrelated jobs', () => {
  const agents = [['last', 'a', 'b'], ['b', 'root'], ['other'], ['root'], ['a', 'root']].map(
    ([name, ...dependsOn]) => ({ name, dependsOn }),
  )
  const dirty = affected(agents, 'root')
  assert.deepEqual([...dirty].sort(), ['a', 'b', 'last', 'root'])
  const events = [{ kind: 'revise', task: 'root' }]
  assert.deepEqual(
    position({ agents, events }, 0).map((a) => a.status),
    ['queued', 'queued', 'pending', 'queued', 'queued'],
  )
})

test('leaf revisions include observed review stages but never plan, unrelated tasks or batch reviews', () => {
  const agents = [
    { name: 'base' }, { name: 'leaf', dependsOn: ['base'] }, { name: 'other', type: 'review' },
    { role: 'plan' }, { role: 'independent' }, { role: 'review' }, { role: 'replan' },
  ]
  assert.deepEqual([...revisionImpact(agents, 'base')], [0, 1, 4, 5])
  assert.deepEqual([...revisionImpact(agents, 'leaf')], [1, 4, 5])
  assert.deepEqual([...revisionImpact(agents, 'leaf', true)], [1])
  assert.deepEqual([...revisionImpact(agents.slice(0, 3), 'leaf')], [1])
  const events = agents.map((_, index) => ({ kind: 'finish', index, status: 'completed' }))
  events.push({ kind: 'revise', task: 'leaf' })
  const replay = position({ agents, events }, events.length - 1)
  assert.deepEqual(replay.map((a) => a.status), [
    'completed', 'queued', 'completed', 'completed', 'pending', 'pending', 'completed',
  ])
})

test('delivery distinguishes current reports, observed evidence and owner acceptance', () => {
  const { flow, job, read, op } = fixture()
  job.status = op.status = 'completed'
  job.changes = { files: ['a.ts', '../private'], diff: 'private' }
  op.endedAt = 10
  flow.reviews = [{ revision: 0, role: 'independent', at: 12, verdict: 'accept', feedback: '**Good**' }]
  flow.status = 'awaiting_review'
  const first = read()
  assert.equal(first.delivery.report.text, '**Good**')
  assert.equal(first.delivery.decision, undefined)
  assert.deepEqual(first.delivery.observed, [])
  job.worktree = { path: '/project' }
  flow.reviews.push({ revision: 0, role: 'caller', at: 13, verdict: 'accept', feedback: 'checked' })
  flow.status = 'completed'
  const last = read()
  assert.deepEqual(last.delivery.observed[0].changes, ['a.ts'])
  assert.equal(last.delivery.decision.text, 'checked')
  assert.deepEqual(
    first.events.map((e) => e.id),
    last.events.slice(0, -1).map((e) => e.id),
  )
  assert.doesNotMatch(JSON.stringify(last), /private/)
  flow.revisions++
  assert.equal(read().delivery.report, undefined)
})
