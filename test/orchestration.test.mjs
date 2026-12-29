import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createApi, handleJsonRpc, loadWorkers } from '../lib/server/index.js'
import { randomBytes } from 'node:crypto'
import { createBridgeServer } from '../lib/server/index.js'
import { runHook } from '../lib/server/codex-hook.js'
import { resolveSettings } from '../lib/server/settings.js'
import { onSessionEvent } from '../lib/server/tracking.js'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { createState } from '../lib/server/api.js'
import { boardSnapshot, boardWorkflow } from '../lib/server/board.js'
import { collaboration } from '../lib/server/collaboration.js'
import { assignment, planPrompt, reviewPrompt } from '../lib/server/prompts.js'

async function fixture(t, config = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-orchestration-'))
  const settings = resolveSettings({
    workersFile: join(dir, 'workers.json'),
    worktreeRoot: join(dir, 'trees'),
    dispatchPerMinute: 1000,
    orchestrator: { executor: ['p/a', 'p/b'] },
    ...config,
  })
  const sessions = new Map(),
    agents = new Map(),
    listeners = new Set(),
    requests = [],
    selections = [],
    state = {}
  const emit = (s, type, data) => {
    const e = { seq: ++s.seq, type, data }
    s.events.push(e)
    for (const fn of listeners) fn(s, e)
    onSessionEvent(ctx, state, settings, s, e)
  }
  const finish = (
    id,
    message = 'ok',
    reason = 'completed',
    usage = { inputTokens: 2, outputTokens: 3, cacheReadTokens: 5, totalTokens: 10 },
  ) => {
    const s = sessions.get(id)
    if (message) emit(s, 'assistant/message', { message: { content: [{ type: 'text', text: message }] }, usage })
    agents.get(id).status = 'idle'
    emit(s, 'turn/end', { turn: s.turn, reason: { kind: reason } })
  }
  const service = {
    async create({ cwd }) {
      const id = 'session-' + (sessions.size + 1)
      sessions.set(id, {
        id,
        cwd,
        seq: 0,
        turn: 0,
        events: [],
        snapshotEvents() {
          return this.events
        },
      })
      agents.set(id, { id, status: 'idle' })
      return { sessionId: id }
    },
    async selectModel({ sessionId, provider, model, reasoningEffort }) {
      selections.push(model)
      if (model === 'down') throw new Error('model unavailable')
      const selected = { provider, model, reasoningEffort }
      sessions.get(sessionId).model = selected
      return { selected }
    },
    async prompt(req) {
      const s = sessions.get(req.sessionId)
      agents.get(s.id).status = 'running'
      requests.push(req)
      emit(s, 'turn/start', { turn: ++s.turn })
      emit(s, 'user/message', { source: { kind: 'user', rpcId: req.requestId } })
      emit(s, 'request/context', s.model ?? { provider: 'p', model: 'default' })
      if (!service.hold) finish(s.id, service.reply?.(req) ?? 'ok')
      return { accepted: true }
    },
    cancel({ sessionId }) {
      finish(sessionId, '', 'aborted')
      return { accepted: true }
    },
  }
  const ctx = {
    get: (n) => ({ sessions, agents, sessionController: service })[n],
    on: (_, fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  const api = createApi(ctx, state, settings)
  const cold = async () => {
    const restored = {}
    const fresh = createApi({ get: () => undefined }, restored, settings)
    await loadWorkers(settings, restored)
    return fresh
  }
  t.after(async () => {
    state.disposed = true
    await state.saving
    await rm(dir, { recursive: true, force: true })
  })
  return { api, service, settings, state, ctx, cold, emit, finish, requests, selections, sessions, dir }
}
const job = (name, deps = []) => ({
  name,
  message: 'implement ' + name,
  files: [name + '.js'],
  dependsOn: deps,
  acceptance: 'tests pass',
})

test('dsh_task includes the final answer and usage after a memory plugin injects context', async (t) => {
  const h = await fixture(t)
  h.service.reply = ({ sessionId }) => {
    h.emit(h.sessions.get(sessionId), 'user/message', {
      role: 'user', source: { kind: 'engramory', speaker: { role: 'none' } },
    })
    return 'memory-aware reply'
  }
  const result = await h.api.task({ prompt: 'check' })
  assert.equal(result.status, 'completed')
  assert.equal(result.text, 'memory-aware reply')
  assert.equal(result.usage.totalTokens, 10)
  assert.equal(result.seqEnd, h.sessions.get(result.sessionId).seq)
})

test('immutable results, bounded token windows and cold replay without an extra wait', async (t) => {
  const h = await fixture(t)
  const first = await h.api.task({ prompt: 'one' })
  const args = { operationId: first.operationId }
  const fresh = await h.cold()
  assert.equal((await fresh.result(args)).text, 'ok')
  assert.equal(
    (await fresh.wait({ targets: [first.sessionId] })).report[first.sessionId].operationId,
    first.operationId,
  )
  const s = h.sessions.get(first.sessionId)
  h.emit(s, 'turn/start', { turn: ++s.turn })
  h.emit(s, 'user/message', { source: { rpcId: 'unrelated' } })
  h.finish(s.id, 'later chat', 'completed', { totalTokens: 75 })
  const waited = await h.api.wait({ targets: [s.id] })
  assert.equal(waited.report[s.id].usage.totalTokens, 10)
  assert.equal(waited.status[s.id].completed, 'ok')
  await assert.rejects(h.api.task({ prompt: 'two', sessionId: s.id }), /outside the Bridge/)
  const next = await h.api.task({ prompt: 'two' })
  assert.notEqual(next.operationId, first.operationId)
  assert.equal((await h.api.result(args)).seqEnd, first.seqEnd)
  assert.equal((await h.api.logs(args)).events.at(-1).label, 'completed')
})

test('terminal history and associated read indexes stay bounded', async (t) => {
  const h = await fixture(t)
  h.settings.workersFile = ''
  for (let i = 0; i < 205; i++) await h.api.task({ prompt: 'x' })
  for (const name of ['workers', 'operations', 'owned', 'dispatched', 'baseline', 'readFloor'])
    assert.equal(h.state[name].size, 200, name)
})

test('stale workers must re-acquire a slot and listing only returns a preview', async (t) => {
  const h = await fixture(t, { maxWorkers: 1 })
  h.service.reply = () => 'a'.repeat(20000)
  const first = await h.api.spawn({ taskName: 'a', message: 'one' })
  h.state.workers.get('a').updatedAt = 0
  await h.api.spawn({ taskName: 'b', message: 'two' })
  await assert.rejects(h.api.followup({ worker: 'a', message: 'again' }), /worker limit/)
  await assert.rejects(h.api.dispatch({ sessionId: first.sessionId, text: 'again' }), /worker limit/)
  const rows = await h.api.listWorkers({ status: 'completed', offset: 1, limit: 1 })
  assert.equal(rows.length, 1)
  assert.ok(rows[0].status.completed.length < 200)
  assert.equal((await h.api.result({ worker: 'a' })).text.length, 20000)
})

test('worker defaults stay bounded and the caller owns escalation in the current conversation', async (t) => {
  for (const config of [{}, { assumeDefaults: false }, { assumptionPolicy: 'Follow local style.' }]) {
    const h = await fixture(t, config)
    const instructions = h.api.policy({ cwd: h.dir }).instructions
    assert.match(instructions, /Resolve technical choices/)
    assert.match(instructions, /current conversation.*explicit reply/)
    assert.match(instructions, /Never invent consent/)
    await h.api.batch({ tasks: [job('a')], timeoutMs: 5000 })
    const prompt = h.requests[0].content[0].text
    assert.match(prompt, /use ask_user_question.*Never use it to bypass host approvals/)
    assert.equal(prompt.includes('Follow local style.'), !!config.assumptionPolicy)
    assert.equal(prompt.includes('reversible implementation details'), config.assumeDefaults !== false && !config.assumptionPolicy)
  }
})

test('restart discards saved decision handles until the host confirms a live question', async (t) => {
  const h = await fixture(t)
  const job = { status: 'running', pendingQuestion: { instance: 'dead', questions: [{ id: 'q', question: 'Old?' }] } }
  await writeFile(h.settings.workersFile, JSON.stringify({
    version: 1, workers: [],
    workflows: [{ id: 'saved', status: 'running', control: job, tasks: [job] }],
  }))
  const restored = createState()
  await loadWorkers(h.settings, restored)
  const flow = restored.workflows.get('saved')
  assert.equal(flow.status, 'paused')
  assert.equal(flow.tasks[0].pendingQuestion, undefined)
  assert.equal(flow.control.pendingQuestion, undefined)
})

test('pending questions wake a wait and cancellation distinguishes receipt from abort', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  const task = await h.api.spawn({ taskName: 'q', message: 'ask' })
  const wait = h.api.wait({ targets: ['q'], timeoutMs: 5000 })
  await delay(10)
  h.emit(h.sessions.get(task.sessionId), 'tool/call', {
    name: 'ask_user_question',
    callId: 'q1',
    arguments: JSON.stringify({ questions: [{ id: 'q', question: 'Choose' }] }),
  })
  const reply = await wait
  assert.equal(reply.pendingQuestion.callId, 'q1')
  assert.match(reply.next, /current conversation/)
  assert.match(reply.next, /dsh_wait/)
  assert.equal(reply.timedOut, false)
  assert.ok(reply.waitedMs < 1000)
  assert.equal((await h.api.cancel({ worker: 'q' })).confirmed, true)
  const slow = await h.api.spawn({ taskName: 'slow', message: 'x' })
  h.service.cancel = () => ({ accepted: true })
  assert.equal((await h.api.cancel({ operationId: slow.operationId, timeoutMs: 10 })).confirmed, false)
  assert.equal((await h.api.status({ worker: 'slow' })).status, 'cancelling')
})

test('routing honors explicit, project and category overrides and never resends a prompt', async (t) => {
  const h = await fixture(t, {
    routes: { documentation: { model: 'p/down', fallback: ['p/docs'] } },
    projectRoutes: { '/repo': { documentation: 'p/project' } },
  })
  const run = (opts) => h.api.task({ prompt: 'x', type: 'coding', ...opts })
  await run()
  await run()
  await run({ type: 'documentation' })
  await run({ type: 'documentation', cwd: '/repo' })
  await run({ model: 'p/pinned', type: 'documentation' })
  assert.deepEqual(h.selections, ['a', 'b', 'down', 'docs', 'project', 'pinned'])
  assert.equal(h.requests.length, 5)
  assert.equal((await h.api.usage()).groups.length, 5)
})

test('pricing accounts for cache separately and daily limit survives restart', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': { input: 1, output: 2, cacheRead: 0.5 } }, dailyBudget: 0.00001 })
  const task = await h.api.task({ prompt: 'x', model: 'p/a' })
  assert.ok(Math.abs(task.estimatedCost - 10.5e-6) < 1e-12)
  const fresh = await h.cold()
  assert.equal((await fresh.usage()).today, task.estimatedCost)
  assert.equal((await fresh.usage()).groups[0].cacheReadTokens, 5)
  await assert.rejects(h.api.task({ prompt: 'again' }), /Daily/)
})

test('off rejects orchestration and batches, including nested projects, but keeps standalone MCP available', async t => {
  const h = await fixture(t)
  await h.api.configure({ cwd: h.dir, profile: { mode: 'off', planner: 'caller' } })
  const args = { cwd: join(h.dir, 'src'), goal: 'check', tasks: [job('one')] }
  for (const name of ['dsh_batch', 'dsh_orchestrate']) {
    const { result } = await handleJsonRpc({ id: 1, method: 'tools/call', params: { name, arguments: args } }, h.api)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /disabled/)
  }
  assert.equal(h.state.workflows.size, 0)
  assert.equal(h.sessions.size, 0)
  await h.api.task({ cwd: h.dir, prompt: 'explicit standalone request' })
  assert.equal(h.requests.length, 1)
})

for (const mode of ['manual', 'strict']) {
  test(mode + ' blocks direct MCP dispatch without a hook, including existing worker sessions', async t => {
    const h = await fixture(t)
    const { sessionId } = await h.api.spawn({ cwd: h.dir, taskName: 'old', message: 'before mode change' })
    await h.api.configure({ cwd: h.dir, profile: { mode, planner: 'caller', executor: 'p/a' } })
    const cwd = join(h.dir, 'src')
    for (const [name, args] of [
      ['dsh_task', { cwd, prompt: 'test' }],
      ['dsh_spawn', { cwd, task_name: 'new', message: 'test', workflowId: 'not-trusted' }],
      ['dsh_spawn', { fork_turns: 'all', from: sessionId, task_name: 'fork', message: 'test' }],
      ['dsh_followup', { worker: 'old', message: 'test' }],
      ['dsh_task', { sessionId, cwd: '/', prompt: 'test' }],
      ['dsh_dispatch', { sessionId, text: 'test' }],
    ]) {
      const { result } = await handleJsonRpc({ id: 1, method: 'tools/call', params: { name, arguments: args } }, h.api)
      assert.equal(result.isError, true, name)
      assert.match(result.content[0].text, /Direct dispatch/, name)
    }
    assert.equal(h.sessions.size, 1)
    assert.equal(h.requests.length, 1)
    assert.equal(h.state.workflows.size, 0)
    await h.api.close({ worker: 'old' })
  })
}

test('one explicit manual request starts one simulated workflow and never saves its grant', async t => {
  const h = await fixture(t)
  await h.api.configure({ profile: { mode: 'manual', executor: 'p/a', planner: 'caller' } })
  const token = randomBytes(24).toString('base64url')
  const bridge = createBridgeServer({ port: 0, token, api: h.api })
  await bridge.listen()
  t.after(() => bridge.close())
  const endpointFile = join(h.dir, 'endpoint.json')
  await writeFile(endpointFile, JSON.stringify({ port: bridge.port, token }))
  const hook = await runHook({ ...h.settings, endpointFile }, {
    hook_event_name: 'UserPromptSubmit', session_id: 'a', prompt: '用 DSH 检查代码', cwd: h.dir,
  })
  const manualGrant = hook.hookSpecificOutput.additionalContext.match(/manualGrant=([a-f0-9.]+)/)[1]
  const args = { cwd: h.dir, goal: 'check', tasks: [job('one')], manualGrant, timeoutMs: 5000 }
  const attempts = await Promise.allSettled([h.api.orchestrate(args), h.api.orchestrate(args)])
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1)
  assert.match(attempts.find(x => x.status === 'rejected').reason.message, /explicit DSH/)
  assert.equal(h.state.workflows.size, 1)
  assert.ok(h.requests.length > 0)
  assert.ok(!JSON.stringify(h.requests).includes(manualGrant))
  assert.ok(!(await readFile(h.settings.workersFile, 'utf8')).includes(manualGrant))
  const next = await runHook({ ...h.settings, endpointFile }, {
    hook_event_name: 'UserPromptSubmit', session_id: 'a', prompt: 'Use DSH to run tests', cwd: h.dir,
  })
  const batchGrant = next.hookSpecificOutput.additionalContext.match(/manualGrant=([a-f0-9.]+)/)[1]
  const batch = await h.api.batch({ ...args, tasks: [job('two')], manualGrant: batchGrant })
  assert.equal(batch.status, 'completed')
  await assert.rejects(h.api.orchestrate({ ...args, manualGrant: batchGrant }), /explicit DSH/)
  const third = await runHook({ ...h.settings, endpointFile }, {
    hook_event_name: 'UserPromptSubmit', session_id: 'a', prompt: 'Use DSH to review the app', cwd: h.dir,
  })
  const consumed = third.hookSpecificOutput.additionalContext.match(/manualGrant=([a-f0-9.]+)/)[1]
  const invalid = { ...args, manualGrant: consumed, request_id: 'invalid', tasks: [{ ...job('bad'), files: ['../outside'] }] }
  await assert.rejects(h.api.orchestrate(invalid), /relative file ownership.*grant was consumed/)
  await assert.rejects(h.api.orchestrate({ ...invalid, tasks: [job('corrected')] }), /explicit DSH/)
  assert.equal(h.state.workflows.size, 2)
  assert.ok(!(await readFile(h.settings.workersFile, 'utf8')).includes(consumed))
})

test('caller orchestrates without native agents, reviews, revises with same worker, and explicitly accepts', async (t) => {
  const h = await fixture(t)
  const args = { cwd: h.dir, goal: 'ship', timeoutMs: 5000 }
  const plan = await h.api.orchestrate(args)
  assert.equal(plan.status, 'plan_required')
  assert.match(plan.instructions, /Never launch native/)
  assert.equal(h.requests.length, 0)
  const run = await h.api.orchestrate({ ...args, tasks: [job('one')] })
  assert.equal(run.status, 'awaiting_review')
  const opts = { workflowId: run.workflowId, timeoutMs: 5000 }
  await assert.rejects(h.api.workflow({ ...opts, action: 'accept' }), /verification evidence/)
  const revision = await h.api.workflow({ ...opts, action: 'revise', task: 'one', feedback: 'add test' })
  assert.equal(revision.status, 'awaiting_review')
  assert.equal(h.requests[1].sessionId, h.requests[0].sessionId)
  assert.match(h.requests[1].content[0].text, /add test/)
  assert.deepEqual(h.selections, ['a'])
  await assert.rejects(h.api.workflow({ ...opts, action: 'revise', task: 'one', feedback: 'again' }), /limit/)
  assert.equal((await h.api.workflow({ ...opts, action: 'accept', feedback: 'diff verified' })).status, 'completed')
  assert.equal((await (await h.cold()).workflow(opts)).status, 'completed')
})

test('DSH planning and independent review run in separate sessions', async (t) => {
  const h = await fixture(t, { routes: { review: 'p/review' } })
  h.service.reply = (req) => {
    const prompt = req.content[0].text
    if (prompt.startsWith('Plan only')) return JSON.stringify({ tasks: [job('api')] })
    if (prompt.startsWith('Review only')) return JSON.stringify({ accept: true, evidence: 'verified' })
    return 'tests passed'
  }
  const run = await h.api.orchestrate({
    cwd: h.dir,
    goal: 'release',
    planner: 'p/planner',
    independentReview: true,
    timeoutMs: 6000,
  })
  assert.equal(run.status, 'completed', run.error)
  assert.deepEqual(h.selections, ['planner', 'a', 'review', 'planner'])
  assert.match(h.requests[0].content[0].text, /assign routine joint checks to the reviewer/)
  assert.match(h.requests[1].content[0].text, /independent reviewer owns shared builds/)
  assert.match(h.requests[3].content[0].text, /only missing or invalidated checks/)
  assert.match(h.requests[2].content[0].text, /Run the requested joint checks once/)
  assert.doesNotMatch(h.requests[3].content[0].text, /Run the requested joint checks once/)
  for (const req of h.requests.slice(1))
    assert.match(req.content[0].text, /separate foreground bash call/)
  assert.equal(run.review, 'verified')
})

test('parallel workers can finish before the joint test file exists', async t => {
  const h = await fixture(t)
  const goal = 'Implement summarize(rows). No network. Reviewer runs node --test check.test.mjs after both tasks.'
  const tasks = [
    { ...job('stats'), files: ['stats.mjs'], message: 'Implement summarize', acceptance: 'node --check stats.mjs' },
    { ...job('cases'), files: ['check.test.mjs'], message: 'Write tests', acceptance: 'node --check check.test.mjs' },
  ]
  h.service.reply = req => req.content[0].text.startsWith('Review only')
    ? '{"accept":true,"evidence":"suite passed"}' : 'Local syntax passed'
  const run = await h.api.orchestrate({ cwd: h.dir, goal, tasks, concurrency: 2, independentReview: true, timeoutMs: 5000 })
  assert.equal(run.status, 'awaiting_review', run.error)
  assert.equal(run.revisions, 0)
  const prompts = h.requests.map(req => req.content[0].text)
  assert.equal(prompts.length, 3)
  for (const task of tasks) {
    const worker = prompts.find(p => p.includes('Only edit: ' + task.files[0]))
    assert.ok(worker.includes('Project context (preserve specifications and constraints): ' + goal))
    assert.ok(worker.includes('Your task (' + task.name + '): ' + task.message))
    assert.ok(worker.includes('Your acceptance: ' + task.acceptance))
    assert.match(worker, /independent reviewer owns shared builds/)
    assert.match(worker, /Do not wait for, check or report missing parallel outputs/)
    assert.match(worker, /BLOCKED:.*your own task/)
  }
  assert.match(prompts[2], /Run the requested joint checks once/)
  assert.ok(prompts[2].includes(goal))
})

test('joint checks require independent review and a shared checkout', () => {
  const base = { goal: 'verify', tasks: [job('one')], orchestrated: true, stage: 'independent', independentReview: true }
  for (const override of [
    { isolation: 'worktree' },
    { tasks: [{ ...job('one'), isolation: 'worktree' }] },
    { tasks: [{ ...job('one'), worktree: { path: '/other' } }] },
    { independentReview: false, stage: 'review' },
  ]) {
    const flow = { ...base, ...override }
    assert.doesNotMatch(planPrompt(flow), /joint checks/)
    assert.doesNotMatch(assignment(flow, flow.tasks[0]), /reviewer owns|missing parallel outputs/)
    assert.doesNotMatch(reviewPrompt(flow), /joint checks/)
  }
})

test('two failed attempts at one check stop only the owning turn and block automatic retries', async t => {
  const h = await fixture(t)
  h.service.hold = true
  const first = await h.api.orchestrate({
    cwd: h.dir, goal: 'verify', tasks: [job('one'), job('two')], timeoutMs: 200, retries: 2, concurrency: 2,
  })
  const { workflowId } = first
  const session = h.sessions.get(h.requests[0].sessionId)
  const check = (callId, command, exitCode) => {
    h.emit(session, 'tool/call', { name: 'bash', callId, arguments: { command } })
    h.emit(session, 'tool/result', { callId, meta: { exitCode } })
  }
  const cmd = 'npm run test:studio -- private-arg'
  check('a', cmd, 1)
  check('b', 'npm run test:compat', 1)
  check('c', cmd, 0)
  check('d', cmd, 1)
  await delay(480)
  assert.equal(h.state.operations.get(first.tasks[0].operationId).checkLimit, undefined)
  let calls = 0
  h.service.cancel = ({ sessionId }) => {
    assert.equal(sessionId, session.id)
    calls++
    return { accepted: true }
  }
  check('e', cmd, 1)
  const pending = await h.api.workflow({ workflowId, timeoutMs: 850 })
  assert.equal(calls, 1)
  assert.equal(pending.status, 'running')
  assert.equal(pending.tasks[0].status, 'running', 'keep lease until receipt')
  h.finish(session.id, '', 'aborted')
  h.finish(h.requests[1].sessionId)
  const stopped = await h.api.workflow({ workflowId, timeoutMs: 3000 })
  assert.equal(stopped.status, 'blocked')
  assert.match(stopped.tasks[0].error, /failed twice/)
  assert.ok(!('diagnostic' in stopped.tasks[0]), 'keep panel metadata off MCP')
  const expected = { code: 'repeatedCheck' }
  const card = (await boardSnapshot(h.ctx, h.state, h.settings)).workflows[0]
  assert.deepEqual(card.diagnostic, expected)
  assert.deepEqual(boardWorkflow(h.ctx, h.state, stopped).diagnostic, expected)
  assert.deepEqual(collaboration(h.state, workflowId, h.ctx).space.agents[0].attention.diagnostic, expected)
  const restored = createState()
  await loadWorkers(h.settings, restored)
  assert.deepEqual(restored.workflows.get(workflowId).tasks[0].diagnostic, expected)
  assert.equal(stopped.tasks[1].status, 'completed')
  assert.equal(h.requests.length, 2)
  assert.doesNotMatch(JSON.stringify(stopped), /private-arg/)
  assert.doesNotMatch(await readFile(h.settings.workersFile, 'utf8'), /private-arg/)
  h.service.hold = false
  const fixed = await h.api.workflow({ workflowId, action: 'revise', task: 'one', feedback: 'fix', timeoutMs: 4000 })
  assert.equal(fixed.status, 'awaiting_review')
  assert.match(h.requests.at(-1).content[0].text, /only affected behavior/)
  assert.equal(h.state.workflows.get(workflowId).tasks[0].diagnostic, undefined)
  assert.equal(boardWorkflow(h.ctx, h.state, fixed).diagnostic, undefined)
})

test('an explicit integration task survives planning and a failed reviewer check blocks approval', async t => {
  const h = await fixture(t, { routes: { review: 'p/reviewer' } })
  assert.match(h.api.policy({ cwd: h.dir }).instructions, /independentReview enabled in a shared checkout/)
  h.service.reply = req => {
    if (!req.content[0].text.startsWith('Review only')) return 'done'
    const session = h.sessions.get(req.sessionId)
    h.emit(session, 'tool/call', { name: 'bash', callId: 'test', arguments: { command: 'npm test' } })
    h.emit(session, 'tool/result', { callId: 'test', meta: { exitCode: 1 } })
    return '{"accept":true,"evidence":"claimed success"}'
  }
  const run = await h.api.orchestrate({
    cwd: h.dir, goal: 'verify', independentReview: true, timeoutMs: 5000,
    tasks: [job('a'), { ...job('integration', ['a']), type: 'review', files: [] }],
  })
  assert.equal(run.status, 'blocked')
  assert.equal(run.tasks[1].status, 'completed')
  assert.equal(h.requests.length, 3)
  assert.match(h.requests[1].content[0].text, /explicitly assigned integration checks/)
  assert.match(h.requests[1].content[0].text, /"name":"a","result":"done"/)
  assert.equal(run.control.checks[0].status, 'failed')
  assert.match(run.error, /Observed check failed/)
  assert.equal(boardWorkflow(h.ctx, h.state, run).diagnostic.code, 'checkFailed')
})

test('batch validates cycles and sends dependencies only after completion', async (t) => {
  const h = await fixture(t)
  await assert.rejects(h.api.batch({ tasks: [job('a', ['b']), job('b', ['a'])] }), /cycle/)
  const batch = await h.api.batch({ tasks: [job('a'), job('b', ['a'])], autoClose: true, timeoutMs: 5000 })
  assert.equal(batch.status, 'completed')
  assert.equal(h.requests.length, 2)
  assert.match(h.requests[1].content[0].text, /"result":"ok"/)
  assert.ok([...h.state.workers.values()].every((w) => w.status === 'closed'))
})

test('early batch return does not duplicate work and a busy path has a single owner', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  const batch = await h.api.batch({
    tasks: [job('one'), { ...job('two'), files: ['one.js'] }, job('three')],
    timeoutMs: 400,
  })
  assert.equal(h.requests.length, 2)
  h.finish(h.requests[0].sessionId)
  const first = await h.api.workflow({ workflowId: batch.workflowId, waitFor: 'first_success', timeoutMs: 2000 })
  assert.equal(first.tasks[0].status, 'completed')
  for (let i = 0; i < 100 && h.requests.length < 3; i++) await delay(10)
  assert.equal(h.requests.length, 3)
  const cancelled = await h.api.workflow({ workflowId: batch.workflowId, action: 'cancel' })
  assert.equal(cancelled.status, 'cancelled')
})

test('worktree keeps the original project untouched until explicit file selection', async (t) => {
  const h = await fixture(t)
  const git = (...args) => execFileSync('git', ['-C', h.dir, ...args], { stdio: 'pipe' })
  git('init', '-q')
  await writeFile(join(h.dir, 'doc.txt'), 'original\n')
  git('add', 'doc.txt')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'seed',
  )
  h.settings.worktreeRoot = await mkdtemp(join(tmpdir(), 'bridge-test-trees-'))
  t.after(() => rm(h.settings.worktreeRoot, { recursive: true, force: true }))
  const task = await h.api.task({ prompt: 'x', cwd: h.dir, isolation: 'worktree' })
  const dir = task.worktree.path
  assert.equal(h.sessions.get(task.sessionId).cwd, dir)
  await writeFile(join(dir, 'doc.txt'), 'changed\n')
  await writeFile(join(dir, 'new.txt'), 'extra\n')
  const tree = (args) => h.api.worktree({ operationId: task.operationId, ...args })
  assert.deepEqual((await tree({ action: 'diff' })).files, ['doc.txt', 'new.txt'])
  await assert.rejects(tree({ action: 'apply', files: ['doc.txt'] }), /confirm/)
  assert.equal((await tree({ action: 'apply', files: ['doc.txt'], confirm: true })).applied, true)
  assert.equal(await readFile(join(h.dir, 'doc.txt'), 'utf8'), 'changed\n')
  await assert.rejects(readFile(join(h.dir, 'new.txt')), /ENOENT/)
  assert.equal((await tree({})).conflicts, true)
  await assert.rejects(tree({ action: 'cleanup', confirm: true }))
})

test('owner panel handles scoped configuration and never exposes an arbitrary tool proxy', async (t) => {
  const h = await fixture(t)
  const route = dashboardRoute(h.ctx, h.api)
  const url = 'http://localhost/api/subagent-bridge'
  const call = (action, args, headers = { 'x-bridge-panel': '1' }) =>
    route.fetch(new Request(url, { method: 'POST', headers, body: JSON.stringify({ action, args }) }))
  assert.equal((await route.fetch(new Request(url))).status, 404)
  assert.equal((await call('configure', {}, {})).status, 403)
  assert.equal((await call('dispatchCodex')).status, 400)
  const profile = { planner: 'caller', executor: { pool: ['p/one', 'p/two'], strategy: 'random' } }
  for (const action of ['policy', 'configure']) {
    const invalid = await call(action, { cwd: 'beta', profile })
    assert.equal(invalid.status, 400)
    const failure = await invalid.json()
    assert.equal(failure.code, 'projectPath')
    assert.match(failure.error, /absolute project directory/)
  }
  for (const [override, code] of [
    [{ planner: {} }, 'candidateModel'], [{ executor: [] }, 'modelPool'],
    [{ mode: 'invalid' }, 'invalidMode'], [{ maxRevisions: 10 }, 'invalidLimits'],
    [{ routes: { 'not valid': 'p/a' } }, 'taskType'],
  ]) {
    const invalid = await call('configure', { profile: { ...profile, ...override } })
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json()).code, code)
  }
  assert.equal((await call('configure', { profile, cwd: h.dir })).status, 200)
  const settings = (await h.cold()).policy({ cwd: h.dir })
  assert.equal(settings.profile.executor.strategy, 'random')
  const rpc = await handleJsonRpc(
    { id: 1, method: 'tools/call', params: { name: 'dsh_policy', arguments: { cwd: h.dir } } },
    h.api,
  )
  assert.equal(JSON.parse(rpc.result.content[0].text).profile.executor.pool[0].model, 'p/one')
})

test('the MCP prompt and policy respect the Codex hook and explicit activation', async (t) => {
  const h = await fixture(t)
  const rpc = (method, params) => handleJsonRpc({ id: 1, method, params }, h.api)
  const init = (await rpc('initialize')).result
  assert.match(init.instructions, /Follow the Codex DSH hook/)
  assert.match(init.instructions, /Without it.*explicit/)
  assert.equal(init.capabilities.prompts.listChanged, false)
  assert.match(init.instructions, /编排模式/)
  const { name, description } = (await rpc('prompts/list')).result.prompts[0]
  assert.doesNotMatch(description, /\p{Script=Han}/u)
  assert.equal(name, 'orchestrate')
  assert.equal((await rpc('prompts/get', { name, arguments: { goal: '  ' } })).error.code, -32602)
  const prompt = (await rpc('prompts/get', { name, arguments: { goal: '补测试' } })).result.messages[0]
  assert.equal(prompt.role, 'user')
  assert.ok(prompt.content.text.startsWith(h.api.policy().instructions))
  assert.match(prompt.content.text, /补测试/)
  assert.match(prompt.content.text, /without tasks/)
  assert.equal(h.requests.length, 0)
})

test('a project profile survives restart and uses one canonical project path', async (t) => {
  const h = await fixture(t)
  await h.api.configure({ profile: { planner: 'caller', executor: 'p/global', routes: { documentation: 'p/docs' } } })
  await h.api.configure({
    cwd: h.dir + '/',
    profile: { planner: 'caller', executor: 'p/local', routes: { coding: 'p/code' } },
  })
  const fresh = await h.cold()
  const { profile } = fresh.policy({ cwd: h.dir })
  assert.equal(profile.executor.pool[0].model, 'p/local')
  assert.equal(profile.routes.coding.pool[0].model, 'p/code')
  assert.equal(profile.routes.documentation.pool[0].model, 'p/docs')
  assert.equal(fresh.policy({ cwd: '/other' }).profile.executor.pool[0].model, 'p/global')
  const run = await h.api.orchestrate({ cwd: h.dir + '/', goal: 'ship', tasks: [job('api')], timeoutMs: 3000 })
  assert.equal(run.cwd, h.dir)
  assert.equal(run.tasks[0].model.model, 'code')
})

test('a blocked task holds dependencies and only explicit escalation can use complex', async (t) => {
  const h = await fixture(t, {
    orchestrator: { executor: 'p/base', escalate: true, maxRevisions: 0 },
    routes: { complex: 'p/complex' },
  })
  h.service.reply = () => (h.requests.length === 1 ? 'BLOCKED: Contract has changed' : 'verified')
  const run = await h.api.orchestrate({
    cwd: h.dir,
    goal: 'ship',
    tasks: [job('api'), job('web', ['api'])],
    timeoutMs: 5000,
  })
  assert.equal(run.status, 'blocked')
  assert.equal(run.tasks[1].status, 'queued')
  assert.equal(h.requests.length, 1)
  assert.match(h.requests[0].content[0].text, /reversible implementation details within scope/)
  assert.match(h.requests[0].content[0].text, /unresolved cross-task decisions/)
  const args = {
    workflowId: run.workflowId,
    action: 'revise',
    task: 'api',
    feedback: 'use updated contract',
    timeoutMs: 5000,
  }
  const revised = await h.api.workflow(args)
  assert.equal(revised.status, 'awaiting_review')
  assert.equal(h.requests[0].sessionId, h.requests[1].sessionId)
  assert.deepEqual(h.selections, ['base', 'complex', 'base'])
  await assert.rejects(h.api.workflow(args), /Revision limit/)
  assert.equal(h.requests.length, 3)
})

test('active cost enforcement cancels an over-budget turn with confirmed usage', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': { input: 1, output: 2 } }, taskBudget: 0.000001 })
  h.service.hold = true
  const task = await h.api.spawn({ taskName: 'cost', message: 'x', model: 'p/a', budget: 1 })
  h.emit(h.sessions.get(task.sessionId), 'assistant/message', {
    message: { content: [] },
    usage: { inputTokens: 2, outputTokens: 1 },
  })
  await delay(25)
  const result = await h.api.result({ operationId: task.operationId })
  assert.equal(result.status, 'aborted')
  assert.equal(result.budgetExceeded, true)
  assert.equal(result.estimatedCost, 0.000004)
  assert.equal((await h.api.usage()).today, 0.000004)
})

test('workflow cancellation halts queued dependencies until the host confirms an abort', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  h.service.cancel = () => ({ accepted: true })
  const run = await h.api.orchestrate({ goal: 'ship', cwd: h.dir, tasks: [job('a'), job('b', ['a'])], timeoutMs: 150 })
  assert.equal(h.requests.length, 1)
  const args = { workflowId: run.workflowId }
  const cancel = h.api.workflow({ ...args, action: 'cancel' })
  while (h.state.workflows.get(run.workflowId).status !== 'cancelling') await delay(5)
  await assert.rejects(h.api.workflow({ ...args, action: 'rerun', confirm: true }), /Wait for all/)
  await delay(400)
  h.finish(h.requests[0].sessionId, '', 'aborted')
  await cancel
  const settled = await h.api.workflow(args)
  assert.equal(settled.status, 'cancelled')
  assert.deepEqual(
    settled.tasks.map((task) => task.status),
    ['cancelled', 'cancelled'],
  )
  assert.equal(h.requests.length, 1)
})

test('confirmed rerun copies only the cancelled plan once and stores both history links', async t => {
  const h = await fixture(t)
  h.service.hold = true
  const run = await h.api.orchestrate({
    goal: 'ship', cwd: h.dir, tasks: [job('a'), job('b', ['a'])], timeoutMs: 150, maxRevisions: 2,
  })
  const args = { workflowId: run.workflowId }
  const original = await h.api.workflow({ ...args, action: 'cancel' })
  assert.equal(original.canRerun, true)
  for (const action of ['resume', 'revise']) {
    await assert.rejects(h.api.workflow({ ...args, action, task: 'a', feedback: 'again' }), /Cancelled work/)
  }
  const route = dashboardRoute(h.ctx, h.api, Promise.resolve(), h.state, h.settings)
  const send = confirm => route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
    method: 'POST', headers: { 'x-bridge-panel': '1' },
    body: JSON.stringify({ action: 'workflow', args: { ...args, action: 'rerun', confirm, goal: 'override' } }),
  }))
  assert.equal((await send(false)).status, 400)
  h.state.preferences = { '*': { mode: 'off' } }
  assert.equal((await send(true)).status, 400)
  assert.equal(h.requests.length, 1)
  h.state.preferences = { '*': { mode: 'manual' } }
  await assert.rejects(h.api.workflow({ ...args, action: 'rerun', confirm: true, studio: true }), /explicit DSH/)
  assert.equal(h.requests.length, 1)
  h.service.hold = false
  const [a, b] = await Promise.all([send(true), send(true)])
  const child = await a.json()
  assert.equal(a.status, 200, JSON.stringify(child))
  assert.equal((await b.json()).workflowId, child.workflowId)
  assert.notEqual(child.workflowId, run.workflowId)
  assert.equal(child.rerunOf, run.workflowId)
  const next = await h.api.workflow({ workflowId: child.workflowId, timeoutMs: 3500 })
  assert.equal(next.status, 'awaiting_review')
  assert.equal(next.goal, run.goal)
  assert.deepEqual(next.tasks[1].dependsOn, ['a'])
  assert.notEqual(next.tasks[0].operationId, run.tasks[0].operationId)
  assert.notEqual(h.requests[0].sessionId, h.requests[1].sessionId)
  assert.equal(h.requests.length, 3)
  assert.equal(next.revisions, 0)
  const restored = await h.cold()
  const source = await restored.workflow(args)
  assert.equal(source.status, 'cancelled')
  assert.equal(source.rerunId, next.workflowId)
  // Optional undefined fields are omitted by the JSON registry.
  assert.deepEqual(JSON.parse(JSON.stringify(source.tasks)), JSON.parse(JSON.stringify(original.tasks)))
  assert.equal((await restored.workflow({ ...args, action: 'rerun', confirm: true })).workflowId, next.workflowId)
})

test('an individually aborted worker also offers a new run, never a revision of that worker', async t => {
  const h = await fixture(t)
  h.service.hold = true
  const first = await h.api.orchestrate({ goal: 'ship', cwd: h.dir, tasks: [job('a')], timeoutMs: 150 })
  const args = { workflowId: first.workflowId }
  await h.api.cancel({ operationId: first.tasks[0].operationId })
  const original = await h.api.workflow({ ...args, timeoutMs: 2500 })
  assert.equal(original.canRerun, true)
  await assert.rejects(h.api.workflow({ ...args, action: 'revise', task: 'a', feedback: 'fix' }), /Use rerun/)
  assert.equal(h.requests.length, 1)
})

test('reject invalid ownership and isolation before any task can start', async (t) => {
  const h = await fixture(t)
  for (const invalid of [
    { files: ['../secret'] },
    { files: ['C:\\outside'] },
    { files: 'file.js' },
    { isolation: 'unknown' },
  ]) {
    await assert.rejects(
      h.api.orchestrate({ goal: 'ship', cwd: h.dir, tasks: [job('a'), { ...job('bad'), ...invalid }] }),
    )
  }
  assert.equal(h.requests.length, 0)
})

test('a minimal isolated batch gets two separate Git checkouts and scoped bash checks', async (t) => {
  const h = await fixture(t)
  const git = (...args) => execFileSync('git', ['-C', h.dir, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-qm',
    'seed',
  )
  h.settings.worktreeRoot = await mkdtemp(join(tmpdir(), 'bridge-isolated-'))
  t.after(() => rm(h.settings.worktreeRoot, { recursive: true, force: true }))
  h.service.hold = true
  const prompt = h.service.prompt
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    const s = h.sessions.get(req.sessionId)
    await writeFile(join(s.cwd, 'result.txt'), s.id)
    h.emit(s, 'tool/call', {
      name: 'bash',
      callId: 'test',
      arguments: JSON.stringify({ command: 'npm test -- --key private-value' }),
    })
    h.emit(s, 'tool/result', {
      message: { toolCallId: 'test', content: [{ type: 'text', text: 'private output\n[exit code: 1]' }] },
    })
    h.emit(s, 'tool/call', { name: 'bash', callId: 'second', arguments: '{"command":"node --test"}' })
    h.emit(s, 'tool/result', {
      message: { toolCallId: 'second', content: [{ type: 'text', text: 'pass' }] },
      meta: { exitCode: 0 },
    })
    h.finish(s.id)
    return receipt
  }
  const batch = await h.api.batch({
    cwd: h.dir,
    isolation: 'worktree',
    tasks: ['backend', 'frontend'].map((name) => ({ name, message: name })),
    timeoutMs: 8000,
  })
  assert.equal(batch.status, 'completed', JSON.stringify(batch))
  assert.equal(new Set(batch.tasks.map((t) => t.worktree.path)).size, 2)
  await assert.rejects(readFile(join(h.dir, 'result.txt')), /ENOENT/)
  for (const task of batch.tasks) {
    assert.notEqual(task.worktree.path, h.dir)
    assert.deepEqual(task.changes.files, ['result.txt'])
    assert.deepEqual(
      task.checks.map((c) => c.status),
      ['failed', 'passed'],
    )
    assert.doesNotMatch(JSON.stringify(task), /private-value|private output/)
    for (const method of ['result', 'worktree', 'status'])
      assert.deepEqual((await h.api[method]({ operationId: task.operationId })).checks, task.checks)
  }
})

test('a lost admission receipt holds the file across runs until a matching result settles', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  const prompt = h.service.prompt
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    if (h.requests.length === 1) throw new Error('receipt lost')
    return receipt
  }
  const args = { cwd: h.dir, goal: 'ship', timeoutMs: 1500 }
  const run = await h.api.orchestrate({ ...args, tasks: [job('first'), { ...job('second'), files: ['first.js'] }] })
  assert.equal(run.status, 'blocked')
  assert.equal(run.tasks[0].status, 'uncertain')
  const other = await h.api.orchestrate({ ...args, tasks: [{ ...job('other'), files: ['first.js'] }], timeoutMs: 420 })
  assert.equal(other.tasks[0].status, 'queued')
  assert.equal(h.requests.length, 1)
  const resume = () => h.api.workflow({ workflowId: run.workflowId, action: 'resume', timeoutMs: 3000 })
  await assert.rejects(resume(), /Uncertain/)
  await assert.rejects(
    h.api.workflow({ workflowId: run.workflowId, action: 'revise', task: 'first', feedback: 'again' }),
    /settled/,
  )
  h.service.hold = false
  h.finish(h.requests[0].sessionId)
  const resumed = await resume()
  assert.equal(resumed.status, 'awaiting_review', JSON.stringify(resumed))
  assert.equal((await h.api.workflow({ workflowId: other.workflowId, timeoutMs: 3000 })).status, 'awaiting_review')
  assert.equal(h.requests.length, 3)
  assert.equal(resumed.tasks[0].attempts, 1)
})

test('paused runs collect late receipts across restart, release slots, and never auto-dispatch', async (t) => {
  const h = await fixture(t, { maxWorkers: 1 })
  h.service.hold = true
  const run = await h.api.batch({ tasks: [job('first'), job('second', ['first'])], timeoutMs: 170, concurrency: 1 })
  h.state.disposed = true
  await h.state.saving
  h.finish(h.requests[0].sessionId)
  const state = {}
  const api = createApi(h.ctx, state, h.settings)
  t.after(async () => {
    state.disposed = true
    await state.saving
  })
  await loadWorkers(h.settings, state)
  h.service.hold = false
  const next = await api.batch({ cwd: '/other', tasks: [job('next')], concurrency: 1, timeoutMs: 2000 })
  assert.equal(next.status, 'completed')
  const first = await api.workflow({ workflowId: run.workflowId })
  assert.equal(first.status, 'paused')
  assert.equal(first.tasks[0].status, 'completed')
  assert.equal(first.tasks[1].status, 'queued')
  assert.equal(h.requests.length, 2)
  assert.equal((await api.listWorkers({ status: 'completed' })).length, 2)
  assert.ok((await api.listWorkers({ status: 'closed' })).every((w) => w.closed && w.phase === 'completed'))
})

test('a later abort finalizes cancellation in the registry and in the list without a detail query', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  h.service.cancel = () => ({ accepted: true })
  const run = await h.api.batch({ tasks: [job('first'), job('second', ['first'])], timeoutMs: 130 })
  const receipt = await h.api.workflow({ workflowId: run.workflowId, action: 'cancel', timeoutMs: 25 })
  assert.equal(receipt.status, 'cancelling')
  h.finish(h.requests[0].sessionId, '', 'aborted')
  for (let i = 0; i < 100 && h.state.workflows.get(run.workflowId).status !== 'cancelled'; i++) await delay(10)
  assert.equal(h.state.workflows.get(run.workflowId).status, 'cancelled')
  assert.equal((await h.api.workflow({}))[0].status, 'cancelled')
  assert.equal(h.requests.length, 1)
  await h.state.saving
  assert.equal((await (await h.cold()).workflow({}))[0].status, 'cancelled')
})

test('steer splits accounting at actual RPC delivery, including a reply after acknowledgement', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': { input: 1, output: 1 } } })
  h.service.hold = true
  const first = await h.api.spawn({ taskName: 'run', message: 'first', model: 'p/a' })
  const s = h.sessions.get(first.sessionId)
  let message
  h.service.prompt = async (req) => {
    message = req
    return { accepted: true }
  }
  const second = await h.api.followup({ worker: 'run', mode: 'steer', message: 'new' })
  h.emit(s, 'assistant/message', {
    message: { content: [{ type: 'text', text: 'before delivery' }] },
    usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
  })
  h.emit(s, 'step/start', { turn: 1, step: 2 })
  h.emit(s, 'user/message', { source: { kind: 'user', rpcId: message.requestId } })
  h.finish(s.id, 'after delivery', 'completed', { inputTokens: 1, outputTokens: 1, totalTokens: 2 })
  const read = (op) => h.api.result({ operationId: op.operationId })
  assert.equal((await read(first)).usage.totalTokens, 8)
  assert.equal((await read(second)).usage.totalTokens, 2)
  assert.equal((await read(first)).text, 'before delivery')
  assert.equal((await read(second)).text, 'after delivery')
  assert.ok(Math.abs((await h.api.usage()).today - 10e-6) < 1e-12)
  await h.state.saving
  assert.equal(
    (await (await h.cold()).usage()).groups.reduce((n, g) => n + g.totalTokens, 0),
    10,
  )
})

test('revision reruns direct and transitive checks once and leaves unrelated work alone', async (t) => {
  const h = await fixture(t, { routes: { review: 'p/reviewer' } })
  let reviews = 0
  h.service.reply = (req) =>
    req.content[0].text.startsWith('Review only')
      ? ++reviews === 1
        ? JSON.stringify({ accept: false, task: 'server', reason: 'missing assertion' })
        : ['```json', '{"accept":true,"evidence":"independent verification"}', '```', '',
            'Review notes (outside the JSON): 14/14 passed.'].join('\n')
      : 'ok'
  const run = await h.api.orchestrate({
    cwd: h.dir,
    goal: 'ship',
    tasks: [job('docs', ['test']), job('test', ['server']), job('server'), job('other')],
    timeoutMs: 6000,
    independentReview: true,
  })
  assert.equal(run.status, 'awaiting_review')
  const opts = { workflowId: run.workflowId, timeoutMs: 6000 }
  const again = await h.api.workflow({ ...opts, action: 'revise', task: 'server', feedback: 'add check' })
  assert.equal(again.status, 'awaiting_review')
  assert.equal(reviews, 2)
  assert.equal(again.reviews.at(-1).revision, 1)
  assert.equal(again.review, 'independent verification')
  assert.equal(again.canReparse, undefined)
  assert.deepEqual(
    again.tasks.map((j) => j.attempts),
    [2, 2, 2, 1],
  )
  assert.deepEqual(
    again.tasks.map((j) => j.worker),
    run.tasks.map((j) => j.worker),
  )
  const done = await h.api.workflow({ ...opts, action: 'accept', feedback: 'verified integration' })
  assert.deepEqual(
    done.reviews.map((r) => r.feedback),
    ['missing assertion', 'add check', 'independent verification', 'verified integration'],
  )
  assert.deepEqual(
    (await (await h.cold()).workflow(opts)).reviews,
    done.reviews.map((r) => JSON.parse(JSON.stringify(r))),
  )
})

test('DSH planner replans a blocked worker without expanding file scope and cannot escalate twice', async (t) => {
  const h = await fixture(t, {
    orchestrator: { planner: 'p/planner', executor: 'p/base', maxRevisions: 0, escalate: true },
    routes: { complex: 'p/complex' },
  })
  h.service.reply = (req) => {
    const input = req.content[0].text
    if (input.startsWith('Replan only'))
      return JSON.stringify({ task: 'server', reason: 'use existing method', files: ['unowned'] })
    if (input.includes('use existing method')) return 'ok'
    return 'BLOCKED: unavailable method'
  }
  const run = await h.api.orchestrate({
    cwd: h.dir,
    goal: 'ship',
    tasks: [job('server'), job('second', ['server'])],
    timeoutMs: 5000,
  })
  assert.equal(run.status, 'blocked', JSON.stringify(run))
  assert.equal(run.revisions, 1)
  assert.deepEqual(run.tasks[0].files, ['server.js'])
  assert.deepEqual(h.selections, ['base', 'planner', 'complex', 'base'])
  await assert.rejects(
    h.api.workflow({ workflowId: run.workflowId, action: 'revise', task: 'second', feedback: 'again' }),
    /limit/,
  )
})

const costs = { input: 1, output: 2, cacheRead: 0.5 }
test('one budget covers all tasks, prevents further dispatch and survives restart', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': costs, 'p/b': costs } })
  const run = await h.api.batch({ budget: 15e-6, tasks: [job('a'), job('b'), job('c')], timeoutMs: 4000 })
  assert.equal(run.status, 'blocked', JSON.stringify(run))
  assert.equal(run.budgetExceeded, true)
  assert.equal(h.requests.length, 2)
  assert.ok(Math.abs(run.spent - 21e-6) < 1e-12)
  assert.ok(Math.abs((await h.api.result({ worker: run.tasks[1].worker })).budget - 4.5e-6) < 1e-12)
  const cold = await h.cold()
  const opts = { workflowId: run.workflowId }
  assert.equal((await cold.workflow(opts)).spent, run.spent)
  await assert.rejects(cold.workflow({ ...opts, action: 'resume' }), /budget/)
  await assert.rejects(h.api.batch({ budget: 0, tasks: [job('bad')] }), /positive/)
  const missing = await h.api.batch({ budget: 1, tasks: [{ ...job('bad'), model: 'p/unpriced' }], timeoutMs: 2000 })
  assert.equal(missing.status, 'blocked')
  assert.match(missing.tasks[0].error, /prices/)
  assert.equal(h.requests.length, 2)
})

test('plans, reviews and revisions share one cumulative budget even on reused workers', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': costs, 'p/reviewer': costs }, routes: { review: 'p/reviewer' } })
  h.service.reply = (req) =>
    req.content[0].text.startsWith('Review only') ? JSON.stringify({ accept: true, evidence: 'checks' }) : 'done'
  const run = await h.api.orchestrate({
    cwd: h.dir,
    goal: 'ship',
    budget: 25e-6,
    tasks: [job('first')],
    independentReview: true,
    timeoutMs: 5000,
  })
  assert.equal(run.status, 'awaiting_review')
  const again = await h.api.workflow({
    workflowId: run.workflowId,
    action: 'revise',
    task: 'first',
    feedback: 'add test',
    timeoutMs: 3000,
  })
  assert.equal(again.status, 'blocked')
  assert.equal(again.budgetExceeded, true)
  assert.equal(h.requests.length, 3)
  assert.ok(Math.abs(again.spent - 31.5e-6) < 1e-12)
})

function failFirst(h, { sideEffect = false, code = 'RATE_LIMIT' } = {}) {
  const prompt = h.service.prompt
  h.service.hold = true
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    const s = h.sessions.get(req.sessionId)
    if (h.requests.length === 1) {
      if (sideEffect) h.emit(s, 'tool/call', { name: 'edit', callId: 'call' })
      h.ctx.get('agents').get(s.id).status = 'idle'
      h.emit(s, 'turn/end', { turn: s.turn, reason: { kind: 'error', error: { code } } })
    } else h.finish(s.id, 'fallback ok')
    return receipt
  }
}
for (const kind of ['batch', 'task', 'spawn'])
  test(kind + ' switches on a settled rate limit once, linking immutable attempts', async (t) => {
    const h = await fixture(t, { orchestrator: { executor: { pool: ['p/a', 'p/a'], fallback: ['p/b'] } } })
    failFirst(h)
    if (kind === 'batch') {
      const batch = await h.api.batch({ tasks: [job('main')], timeoutMs: 4000 })
      assert.equal(batch.status, 'completed', JSON.stringify(batch))
      assert.equal(batch.tasks[0].history.length, 2)
    } else if (kind === 'task') {
      const task = await h.api.task({ prompt: 'test', type: 'coding' })
      assert.equal(task.status, 'completed')
      assert.equal(task.created, true)
    } else {
      await h.api.spawn({ taskName: 'main', message: 'test', type: 'coding' })
      assert.equal((await h.api.wait({ targets: ['main'], timeoutMs: 2000 })).status.main.completed, 'fallback ok')
    }
    assert.deepEqual(h.selections, ['a', 'b'])
    const [first, last] = h.state.operations.values()
    assert.equal(first.errorCode, 'RATE_LIMIT')
    assert.equal(first.nextOperationId, last.operationId)
    assert.equal(last.retryOf, first.operationId)
    assert.equal(last.sessionId, first.sessionId)
    assert.equal(h.requests.length, 2)
  })
test('runtime fallback never repeats work after tool calls, ambiguous failures or an explicit model', async (t) => {
  for (const options of [{ sideEffect: true }, { code: 'UNKNOWN' }, { model: 'p/a' }]) {
    const h = await fixture(t)
    failFirst(h, options)
    const res = await h.api.task({ prompt: 'test', type: 'coding', model: options.model })
    assert.equal(res.status, 'turn-error')
    assert.equal(h.requests.length, 1)
  }
})

test('restored workflows read passive history, dispose the lease and never wake a model', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  const run = await h.api.batch({ tasks: [job('held')], timeoutMs: 200 })
  h.state.disposed = true
  await h.state.saving
  h.finish(h.requests[0].sessionId, 'finished while disconnected')
  const events = [...h.sessions.values()][0].events.map((e, seq) => ({ ...e, seq }))
  let disposed = 0
  const query = {
    observeSession: async () => ({
      cursor: events.length - 1,
      data: { readEvents: async (start, end) => events.slice(start, end) },
      [Symbol.dispose]() {
        disposed++
      },
    }),
  }
  const state = {}
  const api = createApi({ get: (n) => (n === 'sessionQuery' ? query : undefined) }, state, h.settings)
  await loadWorkers(h.settings, state)
  const result = await api.workflow({ workflowId: run.workflowId })
  assert.equal(result.status, 'completed')
  assert.equal(result.tasks[0].text, 'finished while disconnected')
  assert.equal(disposed, 1)
  assert.equal(h.requests.length, 1)
  await state.saving
})

test('nested working directories cannot bypass active file ownership or controlled follow-ups', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  const run = await h.api.orchestrate({
    cwd: h.dir,
    goal: 'a',
    tasks: [{ ...job('a'), files: ['lib'] }],
    timeoutMs: 150,
  })
  const next = await h.api.orchestrate({ cwd: join(h.dir, 'lib'), goal: 'b', tasks: [job('b')], timeoutMs: 350 })
  assert.equal(next.tasks[0].status, 'queued')
  const worker = run.tasks[0].worker
  const sessionId = h.requests[0].sessionId
  await assert.rejects(h.api.followup({ worker, message: 'accidental repeat' }), /owned by an active workflow/)
  await assert.rejects(h.api.task({ sessionId, prompt: 'direct', mode: 'steer' }), /owned by an active workflow/)
  await assert.rejects(h.api.dispatch({ sessionId, text: 'direct' }), /owned by an active workflow/)
  assert.equal(h.requests.length, 1)
  await h.api.workflow({ workflowId: next.workflowId, action: 'cancel' })
  await h.api.workflow({ workflowId: run.workflowId, action: 'cancel' })
})

test('standalone followup retries on a confirmed capacity error, without moving the original operation', async (t) => {
  const h = await fixture(t)
  await h.api.spawn({ taskName: 'one', message: 'start' })
  h.requests.length = 0
  failFirst(h, { code: 'SERVER' })
  const first = await h.api.followup({ worker: 'one', type: 'coding', message: 'next' })
  const waited = await h.api.wait({ targets: ['one'], timeoutMs: 2500 })
  assert.equal(waited.status.one.completed, 'fallback ok', JSON.stringify(waited))
  const op = await h.api.result({ operationId: first.operationId })
  assert.equal(op.errorCode, 'SERVER')
  assert.equal(op.nextOperationId, waited.report.one.operationId)
  assert.deepEqual(h.selections, ['a', 'b'])
})

test('a steer waiting for RPC delivery cannot capture an unrelated prior turn', async (t) => {
  const h = await fixture(t)
  h.service.hold = true
  const first = await h.api.spawn({ taskName: 'same', message: 'one', model: 'p/a' })
  const s = h.sessions.get(first.sessionId)
  let msg
  h.service.prompt = async (req) => {
    msg = req
    return { accepted: true }
  }
  const follow = await h.api.followup({ worker: 'same', mode: 'steer', message: 'two' })
  h.finish(s.id, 'prior reply')
  assert.equal((await h.api.result({ operationId: first.operationId })).usage.totalTokens, 10)
  const read = () => h.api.result({ operationId: follow.operationId })
  assert.equal((await read()).status, 'queued')
  h.emit(s, 'turn/start', { turn: ++s.turn })
  h.emit(s, 'user/message', { source: { kind: 'user', rpcId: msg.requestId } })
  h.finish(s.id, 'actual reply')
  assert.equal((await read()).text, 'actual reply')
  assert.equal((await read()).usage.totalTokens, 10)
})

test('a confirmed retry uses the same session and a new operation under the workflow budget', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': costs } })
  const prompt = h.service.prompt
  h.service.hold = true
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    h.finish(
      req.sessionId,
      h.requests.length === 1 ? 'attempt failed' : 'ok',
      h.requests.length === 1 ? 'error' : 'completed',
    )
    return receipt
  }
  const run = await h.api.batch({ tasks: [job('a')], retries: 1, budget: 30e-6, timeoutMs: 3500 })
  assert.equal(run.status, 'completed', JSON.stringify(run))
  assert.equal(h.requests.length, 2)
  assert.equal(h.requests[0].sessionId, h.requests[1].sessionId)
  assert.notEqual(h.requests[0].requestId, h.requests[1].requestId)
  assert.ok(Math.abs(run.spent - 21e-6) < 1e-12)
})

test('retries of retired planning and review jobs stay on the workflow after a cold load', async (t) => {
  const h = await fixture(t)
  const prompt = h.service.prompt
  const accept = JSON.stringify({ accept: true, evidence: 'verified' })
  const replies = [null, JSON.stringify({ tasks: [job('a')] }), 'implemented', null, accept, accept]
  h.service.hold = true
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    const reply = replies.shift()
    h.finish(req.sessionId, reply ?? 'failed', reply ? 'completed' : 'error')
    return receipt
  }
  const run = await h.api.orchestrate({
    goal: 'test control retries', cwd: h.dir, planner: 'p/main', independentReview: true, retries: 1, timeoutMs: 6500,
  })
  assert.equal(run.status, 'completed', JSON.stringify(run))
  const retries = [...h.state.operations.values()].filter((op) => op.kind === 'followup')
  assert.equal(retries.length, 2)
  await h.state.saving
  const restored = {}
  const api = createApi(h.ctx, restored, h.settings)
  await loadWorkers(h.settings, restored)
  const board = await boardSnapshot(h.ctx, restored, h.settings)
  assert.deepEqual(board.workers, [])
  assert.deepEqual(board.workflows.map((w) => w.workflowId), [run.workflowId])
  for (const { operationId } of retries)
    assert.equal((await api.result({ operationId })).workflowId, run.workflowId)
})

test('a running retry does not carry the failed report under its new operation ID', async (t) => {
  const h = await fixture(t)
  const prompt = h.service.prompt
  h.service.hold = true
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    if (h.requests.length === 1) h.finish(req.sessionId, 'old failed report', 'error')
    return receipt
  }
  const { workflowId } = await h.api.orchestrate({
    goal: 'retry', cwd: h.dir, tasks: [job('a')], retries: 1, independentReview: false,
  })
  const flow = h.state.workflows.get(workflowId)
  for (let i = 0; i < 150 && !(flow.tasks[0].attempts === 2 && flow.tasks[0].status === 'running'); i++)
    await delay(20)
  const [retry] = (await h.api.workflow({ workflowId })).tasks
  assert.equal(retry.status, 'running')
  assert.notEqual(retry.operationId, retry.history[0].operationId)
  assert.equal(retry.text, undefined)
  h.finish(h.requests[1].sessionId, 'new report')
  const run = await h.api.workflow({ workflowId, timeoutMs: 3000 })
  assert.equal(run.status, 'awaiting_review')
  assert.equal(run.tasks[0].text, 'new report')
  assert.equal(run.tasks[0].history.length, 2)
})

test('a paid workflow with missing usage cannot mark success or admit another worker', async (t) => {
  const h = await fixture(t, { prices: { 'p/a': costs, 'p/b': costs } })
  const prompt = h.service.prompt
  h.service.hold = true
  h.service.prompt = async (req) => {
    const receipt = await prompt(req)
    h.finish(req.sessionId, 'done', 'completed', null)
    return receipt
  }
  const run = await h.api.batch({ tasks: [job('a'), job('b')], budget: 1, timeoutMs: 3000 })
  assert.equal(run.status, 'blocked')
  assert.equal(run.unpriced, 1)
  assert.equal(h.requests.length, 1)
})

function hostServices(h, services) {
  const get = h.ctx.get
  h.ctx.get = name => services[name] ?? get(name)
}

test('catalog preflight skips unavailable models before creating any checkout or blank session', async t => {
  const h = await fixture(t, {
    routes: { review: { pool: ['p/offline'], fallback: ['p/misconfigured', 'p/working'] } },
  })
  const calls = []
  hostServices(h, { llm: {
    isModelInCatalog(provider, model) {
      calls.push([model, h.sessions.size])
      return model !== 'offline'
    },
    resolveCallConfig(choice) {
      if (choice.model === 'misconfigured') throw new Error('not configured')
      return choice
    },
  } })
  await assert.rejects(h.api.task({ model: 'p/offline', prompt: 'x', isolation: 'worktree' }), /unavailable/)
  await assert.rejects(h.api.spawn({ model: 'p/offline', type: 'review', taskName: 'pin', message: 'x' }), /unavailable/)
  assert.equal(h.sessions.size, 0)
  assert.equal(h.state.reserved.size, 0)
  const result = await h.api.spawn({ taskName: 'verify', type: 'review', message: 'x' })
  assert.deepEqual(result.skippedModels, ['p/offline', 'p/misconfigured'])
  assert.deepEqual(h.selections, ['working'])
  assert.equal(calls.length, 5)
  assert.ok(calls.every(([, size]) => size === 0))
  assert.equal(h.sessions.size, 1)
  assert.equal(h.requests.length, 1)
  assert.deepEqual((await h.api.result({ operationId: result.operationId })).skippedModels, result.skippedModels)
})

test('a named route without a reserve falls back only to configured executors', async t => {
  const h = await fixture(t, { routes: { review: 'p/missing' } })
  hostServices(h, { llm: { listModels: () => [{ id: 'a' }] } })
  const reply = await h.api.task({ type: 'review', prompt: 'x' })
  assert.equal(reply.model.model, 'a')
  assert.deepEqual(reply.skippedModels, ['p/missing'])
  const other = await fixture(t, { orchestrator: {}, routes: { review: 'p/missing' } })
  hostServices(other, { llm: { isModelInCatalog: () => false } })
  await assert.rejects(other.api.task({ type: 'review', prompt: 'x' }), /Configure a fallback/)
  assert.equal(other.sessions.size, 0)
})

test('a late selector failure archives only a newly created, confirmed idle blank', async t => {
  const h = await fixture(t)
  const archived = []
  hostServices(h, { workspaceRegistry: { archiveSession: id => archived.push(id) } })
  h.service.list = () => ({ items: [...h.sessions.keys()].map(sessionId => ({ sessionId, blank: true })) })
  await assert.rejects(h.api.spawn({ taskName: 'bad', message: 'x', model: 'p/down' }), /unavailable/)
  await assert.rejects(h.api.task({ prompt: 'x', model: 'p/down' }), /unavailable/)
  h.state.owned.add('session-1')
  await assert.rejects(h.api.task({ sessionId: 'session-1', prompt: 'x', model: 'p/down' }), /unavailable/)
  h.service.fork = () => ({ sessionId: 'session-1' })
  await assert.rejects(h.api.spawn({ taskName: 'fork', message: 'x', forkTurns: 'all', from: 'session-1', model: 'p/down' }), /unavailable/)
  const select = h.service.selectModel
  h.service.selectModel = req => {
    h.emit(h.sessions.get(req.sessionId), 'user/message', {})
    return select(req)
  }
  await assert.rejects(h.api.task({ prompt: 'x', model: 'p/down' }), /unavailable/)
  h.service.prompt = () => { throw new Error('lost receipt') }
  await assert.rejects(h.api.task({ prompt: 'x' }), /unknown/)
  assert.deepEqual(archived, ['session-1', 'session-2'])
})

test('summary exposes a retained result link, two independent truncation limits and bounded dependency data', async t => {
  const h = await fixture(t)
  const answer = 'head-' + 'x'.repeat(4200) + '-critical limitation'
  h.service.reply = () => answer
  const run = await h.api.orchestrate({
    cwd: h.dir, goal: 'work', tasks: [job('a'), job('b', ['a'])], timeoutMs: 4000,
  })
  const a = run.tasks[0]
  assert.equal(a.truncated, true)
  assert.equal(a.retainedChars, answer.length)
  assert.equal(a.text.length, 1500)
  assert.equal(a.result.tool, 'dsh_result')
  assert.equal((await (await h.cold()).result(a.result.arguments)).text, answer)
  const prompt = h.requests[1].content[0].text
  assert.match(prompt, /critical limitation/)
  assert.doesNotMatch(prompt, /x{1001}/)
  assert.match(prompt, /"truncated":true/)
  h.settings.maxResultChars = 200
  const short = await h.api.batch({ tasks: [job('c')], timeoutMs: 3000 })
  assert.equal(short.tasks[0].retentionLimitReached, true)
  assert.equal((await h.api.result(short.tasks[0].result.arguments)).truncated, true)
})

test('workers and reviewers request standalone checks and collect only attributable results', async t => {
  const h = await fixture(t, { routes: { review: 'p/reviewer' } })
  h.service.reply = req => {
    const session = h.sessions.get(req.sessionId)
    const command = 'node --test check.test.mjs'
    const run = (callId, command, count) => {
      h.emit(session, 'tool/call', { name: 'bash', callId, arguments: { command } })
      h.emit(session, 'tool/result', {
        meta: { exitCode: 0 },
        message: { toolCallId: callId, content: [{ type: 'text',
          text: `ℹ tests ${count}\nℹ pass ${count}\nℹ fail 0` }] },
      })
    }
    // A successful tail or trailing command cannot vouch for the test runner.
    run('pipe', command + ' 2>&1 | tail -25', 9)
    run('chain', 'cd "$(pwd)" && node --version && ' + command, 9)
    run('direct', command, 12)
    return req.content[0].text.startsWith('Review only') ? '{"accept":true,"evidence":"verified"}' : 'done'
  }
  const args = { cwd: h.dir, goal: 'verify', tasks: [job('cases')], independentReview: true, timeoutMs: 5000 }
  const first = await h.api.orchestrate(args)
  assert.equal(first.status, 'awaiting_review')
  const retry = await h.api.workflow({
    workflowId: first.workflowId, action: 'revise', task: 'cases', feedback: 'add boundary', timeoutMs: 5000,
  })
  assert.equal(retry.status, 'awaiting_review')
  assert.equal(h.requests.length, 4)
  assert.equal(h.requests.filter(req => req.content[0].text.includes('Run the requested joint checks once')).length, 2)
  for (const req of h.requests)
    assert.match(req.content[0].text, /separate foreground bash call.*pipes, redirects or chained commands/)
  for (const flow of [first, retry]) {
    for (const job of [flow.tasks[0], flow.control]) {
      const { checks } = await h.api.result({ operationId: job.operationId })
      assert.deepEqual(checks, [{
        runner: 'node --test', source: 'bash', exitCode: 0, status: 'passed', counts: { tests: 12, pass: 12, fail: 0 },
      }])
    }
  }
})

test('an observed failure overrides a success claim until that exact check passes', async t => {
  const h = await fixture(t)
  const prompt = h.service.prompt
  h.service.hold = true
  h.service.prompt = async req => {
    const receipt = await prompt(req)
    const s = h.sessions.get(req.sessionId)
    const run = (callId, suite, fail) => {
      h.emit(s, 'tool/call', { name: 'bash', callId, arguments: { command: 'node --test ' + suite } })
      h.emit(s, 'tool/result', { message: { toolCallId: callId, content: [{ type: 'text',
        text: 'private log\nℹ tests 5\nℹ pass ' + (5 - fail) + '\nℹ fail ' + fail }] } })
    }
    run('first', 'private-suite', 1)
    run('second', h.requests.length === 1 ? 'other' : 'private-suite', 0)
    h.finish(s.id, 'Everything passed')
    return receipt
  }
  const run = await h.api.orchestrate({ cwd: h.dir, goal: 'work', tasks: [job('a')], timeoutMs: 3000 })
  assert.equal(run.status, 'blocked')
  assert.match(run.tasks[0].error, /Observed check failed/)
  assert.equal(run.tasks[0].checks[0].counts.fail, 1)
  assert.doesNotMatch(JSON.stringify(run), /private-suite|private log/)
  await assert.rejects(h.api.workflow({ workflowId: run.workflowId, action: 'accept', feedback: 'pass' }), /not ready/)
  const fixed = await h.api.workflow({ workflowId: run.workflowId, action: 'revise', task: 'a', feedback: 'fix', timeoutMs: 3000 })
  assert.equal(fixed.status, 'awaiting_review')
  assert.equal(fixed.tasks[0].checks[0].retried, true)
  assert.equal(fixed.tasks[0].checks[1].counts.pass, 5)
})

test('unknown price is null in usage, workflow list and details, including mixed rates and restarts', async t => {
  const h = await fixture(t)
  const run = await h.api.orchestrate({ cwd: h.dir, goal: 'work', tasks: [job('a')], timeoutMs: 3000 })
  assert.equal(run.spent, null)
  assert.equal((await h.api.workflow({}))[0].spent, null)
  assert.equal((await h.api.usage()).groups[0].estimatedCost, null)
  h.settings.prices = { 'p/a': { input: 1, output: 1 }, 'p/free': { input: 0, output: 0 } }
  await h.api.task({ prompt: 'x', type: 'coding', cwd: h.dir, model: 'p/a' })
  await h.api.task({ prompt: 'x', model: 'p/free' })
  const usage = await (await h.cold()).usage()
  assert.equal(usage.today, null)
  assert.equal(usage.todayUnpriced, 1)
  assert.ok(usage.todayPricedSubtotal > 0)
  assert.equal(usage.groups[0].estimatedCost, null)
  assert.equal(usage.groups[0].pricedSubtotal, usage.todayPricedSubtotal)
  assert.equal(usage.groups[1].estimatedCost, 0)
})

test('reload reconciles a completed final receipt to caller review without dispatching or accepting it', async t => {
  const h = await fixture(t)
  h.service.hold = true
  const run = await h.api.orchestrate({ cwd: h.dir, goal: 'work', tasks: [job('a')], timeoutMs: 180 })
  h.state.disposed = true
  await h.state.saving
  h.finish(h.requests[0].sessionId, 'finished')
  const state = {}
  const api = createApi(h.ctx, state, h.settings)
  await loadWorkers(h.settings, state)
  const opts = { workflowId: run.workflowId }
  const after = await api.workflow(opts)
  assert.equal(after.status, 'awaiting_review')
  assert.equal(after.canResume, false)
  assert.equal(h.requests.length, 1)
  assert.equal((await api.workflow({ ...opts, action: 'accept', feedback: 'verified' })).status, 'completed')
  await state.saving
})

test('compact tools are scoped per turn, released on completion and optional', async t => {
  const h = await fixture(t, { routes: { review: 'p/reviewer' } })
  const create = h.service.create
  const scopes = []
  let released = 0
  h.service.create = async req => {
    const result = await create(req)
    const agent = h.ctx.get('agents').get(result.sessionId)
    agent.ctx = { tools: {
      getAll: () => ['bash', 'read', 'write', 'remote_search', 'web_search', 'run_code', 'other'].map(name => ({ name })),
      restrict: ({ allow }) => { scopes.push(allow); return () => { released++ } },
    } }
    return result
  }
  h.service.reply = req => req.content[0].text.startsWith('Review only') ? '{"accept":true,"evidence":"ok"}' : 'done'
  const args = { cwd: h.dir, goal: 'ship', tasks: [job('a')], timeoutMs: 5000 }
  const run = await h.api.orchestrate({ ...args, independentReview: true })
  assert.deepEqual(scopes, [['bash', 'read', 'write'], ['bash', 'read']])
  assert.equal(released, 2)
  assert.equal(run.tasks[0].toolScope.selected, 3)
  await h.api.workflow({ workflowId: run.workflowId, action: 'revise', task: 'a', feedback: 'new condition', timeoutMs: 5000 })
  assert.match(h.requests.at(-1).content[0].text, /new condition/)
  assert.equal(released, 4)
  await h.api.orchestrate({ ...args, compactTools: false })
  assert.equal(scopes.length, 4)
  await h.api.orchestrate({ ...args, tasks: [{ ...job('lookup'), type: 'research', files: [] }] })
  assert.deepEqual(scopes.at(-1), ['bash', 'read', 'web_search'])
  assert.equal(h.state.scopedTools.size, 0)
})

test('a completed independent receipt restores caller review once without starting a second reviewer', async t => {
  const h = await fixture(t, { routes: { review: 'p/review' } })
  h.service.reply = req => req.content[0].text.startsWith('Review only')
    ? '{"accept":true,"evidence":"verified file and test"}' : 'done'
  const run = await h.api.orchestrate({
    cwd: h.dir, goal: 'ship', tasks: [job('a')], independentReview: true, timeoutMs: 5000,
  })
  assert.equal(run.status, 'awaiting_review')
  await h.state.saving
  const saved = JSON.parse(await readFile(h.settings.workersFile, 'utf8'))
  const flow = saved.workflows[0]
  // Recreate a restart between journaling the final operation and processing its verdict.
  flow.status = 'running'
  flow.reviews = []
  delete flow.review
  await writeFile(h.settings.workersFile, JSON.stringify(saved))
  for (let i = 0; i < 2; ++i) {
    const api = await h.cold()
    const restored = await api.workflow({ workflowId: run.workflowId })
    assert.equal(restored.status, 'awaiting_review')
    assert.equal(restored.reviews.length, 1)
    assert.equal(restored.reviews[0].operationId, run.control.operationId)
    assert.equal(restored.reviews[0].feedback, 'verified file and test')
    assert.equal(restored.canResume, false)
  }
  assert.equal(h.requests.length, 2)
})

test('orchestration creates a project only on explicit opt-in', async t => {
  const h = await fixture(t)
  const created = []
  hostServices(h, { workspaceRegistry: {
    resolveByPath: () => undefined,
    create: cwd => { created.push(cwd); return { id: 'demo', path: cwd } },
  } })
  const run = workspace => h.api.orchestrate({
    cwd: h.dir, goal: 'project isolation', tasks: [job('one')], workspace, timeoutMs: 5000,
  })
  const first = await run()
  assert.equal(first.status, 'awaiting_review')
  assert.deepEqual(created, [])
  await h.api.workflow({ action: 'accept', workflowId: first.workflowId, feedback: 'checked' })
  assert.equal((await run(true)).status, 'awaiting_review')
  assert.deepEqual(created, [h.dir])
})

test('workflow warns about lost durability and does not echo host secrets', async t => {
  const h = await fixture(t)
  h.settings.workersFile = h.dir
  h.state.onPersistenceError = () => {}
  const args = { cwd: h.dir, goal: 'audit', tasks: [job('one')], timeoutMs: 5000 }
  const run = await h.api.orchestrate(args)
  assert.match(run.persistenceWarning, /registry persistence failed/)
  assert.equal(run.persistenceWarning.includes(h.dir), false)
  assert.equal((await h.api.workflow({ workflowId: run.workflowId })).persistenceWarning, run.persistenceWarning)
  h.settings.workersFile = join(h.dir, 'restored.json')
  h.service.create = () => { throw new Error('Bearer secret-from-host') }
  const fail = await h.api.orchestrate(args)
  assert.equal(fail.tasks[0].errorCode, 'hostSession')
  assert.equal(fail.persistenceWarning, undefined)
  const { result } = await handleJsonRpc({ id: 7, method: 'tools/call', params: { name: 'dsh_task', arguments: { prompt: 'x' } } }, h.api)
  assert.equal(result._meta.diagnostic.code, 'hostSession')
  assert.doesNotMatch(JSON.stringify([result, fail, await readFile(h.settings.workersFile, 'utf8')]), /secret-from-host/)
})

test('Codex provider is scoped out for direct and noncompact turns without masking unrelated tools', async t => {
  const h = await fixture(t)
  const create = h.service.create
  const active = new Set()
  h.service.create = async req => {
    const result = await create(req)
    const agent = h.ctx.get('agents').get(result.sessionId)
    agent.ctx = { tools: {
      getAll: () => ['read', 'bash', 'subagent_codex', 'remote_search'].map(name => ({ name })),
      restrict: ({ deny }) => {
        assert.deepEqual(deny, ['subagent_codex'])
        active.add(agent.id)
        return () => active.delete(agent.id)
      },
    } }
    return result
  }
  const seen = []
  h.service.reply = req => { seen.push(active.has(req.sessionId)); return 'ok' }
  await h.api.task({ prompt: 'once' })
  await h.api.orchestrate({ cwd: h.dir, goal: 'audit', tasks: [job('audit')], compactTools: false, timeoutMs: 5000 })
  assert.deepEqual(seen, [true, true])
  assert.equal(active.size, 0)
})

test('keyed workflow submissions join across waits, survive restart and reject conflicting inputs', async t => {
  const h = await fixture(t)
  const key = { cwd: h.dir, request_id: 'release-test' }
  const args = { ...key, goal: 'verify', tasks: [job('first')], timeoutMs: 5000 }
  const [first, second] = await Promise.all([h.api.orchestrate(args), h.api.orchestrate({
    ...args, tasks: [Object.fromEntries(Object.entries(job('first')).reverse())], timeoutMs: 0,
  })])
  assert.equal(first.workflowId, second.workflowId)
  assert.equal(second.replayed, true)
  assert.equal(first.status, 'awaiting_review')
  assert.equal(h.state.replayHits, 1)
  assert.equal(h.requests.length, 1)
  await assert.rejects(h.api.orchestrate({ ...args, goal: 'different' }), /conflict/)
  await assert.rejects(h.api.batch(args), /conflict/)
  await assert.rejects(h.api.workflow({ ...key, action: 'cancel' }), /workflowId required/)
  await assert.rejects(h.api.workflow({ ...key, cwd: join(h.dir, 'other') }), /workflow/i)
  const fresh = await h.cold()
  assert.equal((await fresh.workflow(key)).workflowId, first.workflowId)
  assert.equal((await fresh.orchestrate(args)).workflowId, first.workflowId)
  assert.deepEqual((await fresh.workflow({ cwd: h.dir, attention: true })).map(r => r.workflowId), [first.workflowId])
  assert.deepEqual(await fresh.workflow({ createdAfter: Date.now() + 1000 }), [])
  const batch = { ...args, cwd: join(h.dir, 'other') }
  const run = await h.api.batch(batch)
  assert.notEqual(run.workflowId, first.workflowId)
  assert.equal((await h.api.batch(batch)).replayed, true)
  assert.equal(h.requests.length, 2)
})

test('keyed workflows fail closed on missing durable admission and never leak grants', async t => {
  const h = await fixture(t)
  const args = { cwd: h.dir, tasks: [job('x')], request_id: 'durable' }
  await assert.rejects(h.api.batch({ ...args, cwd: undefined }), /absolute/)
  await assert.rejects(h.api.batch({ ...args, request_id: ' ' }), /request_id/)
  const file = h.settings.workersFile
  h.settings.workersFile = h.dir
  h.state.onPersistenceError = () => {}
  await assert.rejects(h.api.batch(args), /registry persistence failed/)
  assert.equal(h.state.workflows.size, 0)
  assert.equal(h.requests.length, 0)
  h.settings.workersFile = file
  const run = await h.api.batch({ ...args, manualGrant: 'private-grant', timeoutMs: 5000 })
  assert.doesNotMatch(await readFile(file, 'utf8'), /private-grant/)
  await h.api.configure({ profile: { mode: 'manual', executor: 'p/a', planner: 'caller' } })
  await assert.rejects(h.api.batch(args), /explicit DSH/)
  assert.equal((await h.api.workflow({ cwd: h.dir, request_id: args.request_id })).workflowId, run.workflowId)
})

test('incremental reads wake on questions and only send changed tasks, with a cold reset', async t => {
  const h = await fixture(t)
  h.service.hold = true
  const { workflowId } = await h.api.batch({ tasks: [job('a'), job('b', ['a'])], timeoutMs: 0 })
  const get = h.ctx.get
  h.ctx.get = name => name === 'userQuestions' ? { continued: () => [{ callId: 'question' }] } : get(name)
  const read = { workflowId, compact: true }
  for (let i = 0; i < 100 && !h.requests.length; i++) await delay(10)
  await delay(25)
  const initial = await h.api.workflow(read)
  assert.equal(initial.tasks.length, 2)
  assert.equal(initial.reset, true)
  const same = await h.api.workflow({ workflowId, since: initial.revision, timeoutMs: 150 })
  assert.equal(same.changed, false)
  assert.equal(same.tasks, undefined)
  const wait = h.api.workflow({ workflowId, since: initial.revision, timeoutMs: 3000 })
  await delay(30)
  h.emit(h.sessions.get(h.requests[0].sessionId), 'tool/call', {
    name: 'ask_user_question', callId: 'question',
    arguments: JSON.stringify({ questions: [{ id: 'scope', question: 'Choose' }] }),
  })
  const delta = await wait
  assert.equal(delta.changed, true)
  assert.deepEqual(delta.tasks.map(t => t.name), ['a'])
  assert.equal(delta.tasks[0].pendingQuestion.callId, 'question')
  assert.match(delta.next, /current conversation/)
  assert.equal((await h.api.workflow({ attention: true }))[0].workflowId, workflowId)
  await h.api.workflow({ workflowId, action: 'cancel' })
  const done = await h.api.workflow({ workflowId, since: delta.revision })
  assert.equal(done.status, 'cancelled')
  assert.ok(!done.tasks.some(t => t.pendingQuestion))
  const cold = await (await h.cold()).workflow({ workflowId, since: done.revision })
  assert.equal(cold.reset, true)
  assert.equal(cold.tasks.length, 2)
  assert.equal(h.state.compactReads.count, 4)
  assert.ok(h.state.compactReads.fullBytes > h.state.compactReads.sentBytes)
})

test('GitHub observations are scoped, expire with revisions and never accept or start work', async t => {
  const h = await fixture(t)
  const { workflowId, revisions } = await h.api.orchestrate({
    goal: 'release', cwd: h.dir, tasks: [job('fix')], timeoutMs: 5000,
  })
  const head = 'a'.repeat(40)
  const evidence = { repo: 'owner/project', pr: 42, head, runId: 99, runHead: head, revisions,
    ci: 'success', observedAt: Date.now() }
  const attach = patch => h.api.workflow({ workflowId, action: 'evidence', evidence: { ...evidence, ...patch } })
  for (const bad of [{ repo: 'evil.org/../../repo' }, { head: 'abc' }, { runHead: undefined }, { runId: 0 },
    { ci: 'passed' }, { revisions: 5 }, { observedAt: Date.now() + 90000 }])
    await assert.rejects(attach(bad), /observation|revision/)
  await assert.rejects(h.api.workflow({ workflowId, action: 'evidence', evidence }, true))
  const run = await attach({ token: 'do-not-save', pullUrl: 'javascript:bad' })
  assert.equal(run.status, 'awaiting_review')
  assert.equal(run.evidence.stale, false)
  assert.equal(run.evidence.pullUrl, 'https://github.com/owner/project/pull/42')
  assert.equal(run.evidence.runUrl, 'https://github.com/owner/project/actions/runs/99')
  assert.equal(boardWorkflow(h.ctx, h.state, run).evidence.source, 'caller')
  assert.doesNotMatch(await readFile(h.settings.workersFile, 'utf8'), /do-not-save|javascript:bad/)
  await assert.rejects(attach({ pr: 43 }), /same pull request/)
  await delay(3)
  const next = { head: 'b'.repeat(40), observedAt: Date.now() }
  assert.equal((await attach(next)).evidence.stale, true)
  await assert.rejects(attach({}), /newer observation/)
  await delay(3)
  assert.equal((await attach({ ...next, runHead: next.head, runId: 100, observedAt: Date.now() })).evidence.stale, false)
  assert.equal(h.requests.length, 1)
  const revised = await h.api.workflow({ workflowId, action: 'revise', task: 'fix', feedback: 'add tests', timeoutMs: 5000 })
  assert.equal(revised.evidence.stale, true)
  await assert.rejects(attach({ observedAt: Date.now() }), /revision/)
  const restored = await (await h.cold()).workflow({ workflowId })
  assert.equal(restored.evidence.stale, true)
  assert.equal(restored.evidence.runId, 100)
})

test('retained outcome metrics distinguish first-pass acceptance, revisions, batch and fallback', async t => {
  const { collaborationStats } = await import('../lib/server/routing.js')
  const h = await fixture(t)
  await h.api.batch({ tasks: [job('plain')], timeoutMs: 5000 })
  for (const name of ['clean', 'rework', 'pending']) {
    const { workflowId } = await h.api.orchestrate({ goal: name, cwd: h.dir, tasks: [job(name)], timeoutMs: 5000 })
    if (name === 'rework') await h.api.workflow({ workflowId, action: 'revise', task: name, feedback: 'fix', timeoutMs: 5000 })
    if (name !== 'pending') await h.api.workflow({ workflowId, action: 'accept', feedback: 'verified' })
  }
  const metrics = collaborationStats(h.state)
  assert.equal(metrics.accepted, 2)
  assert.equal(metrics.firstPass, 1)
  assert.equal(metrics.revisions, 1)
  assert.equal(metrics.fallbacks, 0)
  assert.equal(metrics.compact, undefined)
})

test('MCP callers can recover an observed review across connections without resending the plan', async t => {
  const h = await fixture(t)
  const call = async (api, name, args) => {
    const { result } = await handleJsonRpc({ id: 1, method: 'tools/call', params: { name, arguments: args } }, api)
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const key = { cwd: h.dir, request_id: 'release-audit' }
  const first = await call(h.api, 'dsh_orchestrate', { ...key, goal: 'audit', tasks: [job('check')], timeoutMs: 5000 })
  const reader = await h.cold()
  const row = await call(reader, 'dsh_workflow', { ...key, compact: true })
  assert.equal(row.workflowId, first.workflowId)
  assert.equal(row.status, 'awaiting_review')
  assert.equal(row.reset, true)
  const lookup = { workflowId: row.workflowId, since: row.revision }
  assert.equal((await call(reader, 'dsh_workflow', lookup)).changed, false)
  const evidence = { repo: 'owner/repo', pr: 1, head: '1'.repeat(40), ci: 'unknown',
    revisions: row.revisions, observedAt: Date.now() }
  await call(reader, 'dsh_workflow', { workflowId: row.workflowId, action: 'evidence', evidence })
  const update = await call(reader, 'dsh_workflow', lookup)
  assert.equal(update.evidence.ci, 'unknown')
  assert.equal(update.status, 'awaiting_review')
  assert.equal(update.changed, true)
  assert.equal(update.reset, false)
  assert.deepEqual(update.tasks, [])
  assert.equal(h.requests.length, 1)
})

async function brokenReview(t, second) {
  const h = await fixture(t, { routes: { review: 'p/review' } })
  let runs = 0
  const filters = []
  const create = h.service.create
  h.service.create = async req => {
    const session = await create(req)
    h.ctx.get('agents').get(session.sessionId).ctx = { tools: {
      getAll: () => ['bash', 'read', 'job_output', 'todo_write', 'skill', 'subagent_codex'].map(name => ({ name })),
      restrict: ({ allow }) => { filters.push(allow); return () => {} },
    } }
    return session
  }
  h.service.reply = req => !req.content[0].text.startsWith('Review only') ? 'done' : ++runs === 1
    ? 'Here is my verdict.\n{"accept":true,"evidence":"checked"}' : second
  const run = await h.api.orchestrate({
    cwd: h.dir, goal: 'ship', tasks: [job('a')], independentReview: true, retries: 2, timeoutMs: 5000,
  })
  assert.equal(run.status, 'blocked')
  assert.equal(run.errorCode, 'reviewFormat')
  assert.equal(run.canRetryReview, true)
  assert.equal(run.canReparse, undefined)
  const args = { workflowId: run.workflowId, action: 'retry_review', operationId: run.control.operationId, confirm: true, timeoutMs: 5000 }
  return { ...h, run, args, filters }
}

test('format repair uses the same reviewer once, keeps original evidence and still needs acceptance', async t => {
  const h = await brokenReview(t, '{"accept":true,"evidence":"checked"}')
  const { args, api, run } = h
  assert.equal(boardWorkflow(h.ctx, h.state, run).canRetryReview, true)
  await assert.rejects(api.workflow(args, true), /Confirm/)
  for (const override of [{ confirm: false }, { operationId: run.tasks[0].operationId }])
    await assert.rejects(api.workflow({ ...args, ...override }), /Confirm|matching live/)
  h.state.preferences = { '*': { mode: 'off' } }
  await assert.rejects(api.workflow(args), /disabled|off/i)
  h.state.preferences = {}
  const results = await Promise.allSettled([api.workflow(args), api.workflow(args)])
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
  const fixed = results.find(r => r.status === 'fulfilled').value
  assert.equal(fixed.status, 'awaiting_review')
  assert.equal(fixed.revisions, 0)
  assert.equal(fixed.tasks[0].operationId, run.tasks[0].operationId)
  assert.equal(fixed.control.repairFor, args.operationId)
  assert.deepEqual(fixed.control.history.map(v => v.operationId), [args.operationId, fixed.control.operationId])
  assert.deepEqual(fixed.reviews.map(v => v.verdict), ['blocked', 'accept'])
  assert.match(h.state.operations.get(args.operationId).text, /^Here is/)
  assert.equal(h.requests.length, 3)
  assert.equal(h.requests[1].sessionId, h.requests[2].sessionId)
  assert.deepEqual(h.filters.slice(1), [['bash', 'read'], []])
  assert.equal(fixed.control.toolScope.selected, 0)
  const repair = h.requests[2].content[0].text
  assert.match(repair, /No tools/)
  assert.ok(repair.length < 500 && !repair.includes('implement a'))
  await assert.rejects(api.workflow(args), /matching live/)
  assert.equal((await (await h.cold()).workflow({ workflowId: args.workflowId })).status, 'awaiting_review')
})

test('format repair rejects stale sessions and failed checks, and never retries a second malformed verdict', async t => {
  const h = await brokenReview(t, 'ambiguous {"accept":true,"evidence":"bad"}')
  const op = h.state.operations.get(h.args.operationId)
  const s = h.sessions.get(op.sessionId)
  for (const [target, key, value] of [[s, 'seq', s.seq + 1], [op, 'failedChecks', true], [op, 'truncated', true],
    [op, 'workflowId', 'different'], [op, 'wasUncertain', true], [op, 'handedOff', true]]) {
    const original = target[key]
    target[key] = value
    await assert.rejects(h.api.workflow(h.args), /matching live/)
    target[key] = original
  }
  const again = await h.api.workflow(h.args)
  assert.equal(again.status, 'blocked')
  assert.equal(again.canRetryReview, undefined)
  await assert.rejects(h.api.workflow({ ...h.args, operationId: again.control.operationId }), /matching live/)
  assert.equal(h.requests.length, 3)
})

test('tool filtering reports missing, global, busy and failed scopes without leaking details', async t => {
  const h = await fixture(t)
  const { scopeTools } = await import('../lib/server/context.js')
  const run = await h.api.orchestrate({ cwd: h.dir, goal: 'work', tasks: [job('a')], timeoutMs: 5000 })
  assert.deepEqual(run.tasks[0].toolScope, { unsupported: true, reason: 'scopeMissing' })
  assert.deepEqual(boardWorkflow(h.ctx, h.state, run).scopeWarnings, ['scopeMissing'])
  assert.equal(collaboration(h.state, run.workflowId, h.ctx).space.agents[0].attempt.scopeWarning, 'scopeMissing')
  const op = h.state.operations.get(run.tasks[0].operationId)
  const agent = h.ctx.get('agents').get(op.sessionId)
  agent.ctx = h.ctx
  scopeTools(h.ctx, h.state, op)
  assert.equal(op.toolScope.reason, 'scopeShared')
  agent.ctx = { tools: {
    getAll: () => [{ name: 'subagent_codex' }],
    restrict() { throw new Error('PRIVATE') },
  } }
  for (const queued of [true, false]) {
    op.queued = queued
    scopeTools(h.ctx, h.state, op)
    assert.deepEqual(op.toolScope, { unsupported: true, reason: queued ? 'scopeBusy' : 'scopeFailed' })
    const info = await h.api.workflow({ workflowId: run.workflowId })
    assert.deepEqual(info.tasks[0].toolScope, op.toolScope)
  }
  assert.equal(h.state.scopedTools?.size ?? 0, 0)
})

test('receipt excerpts preserve caveats, all observed checks and explicit constraints without raw commands', () => {
  const checks = Array.from({ length: 7 }, (_, n) =>
    ({ runner: 'node --test', command: 'private', status: n ? 'passed' : 'unknown', counts: { pass: n } }))
  const task = { ...job('a'), text: 'start' + 'x'.repeat(4200) + ' important caveat', checks }
  const prompt = reviewPrompt({ goal: 'rules', tasks: [task], stage: 'independent', independentReview: true })
  assert.match(prompt, /important caveat/)
  assert.match(prompt, /"acceptance":"tests pass"/)
  assert.match(prompt, /"status":"unknown"/)
  assert.equal(prompt.match(/"runner"/g).length, 7)
  assert.doesNotMatch(prompt, /private|x{501}/)
  assert.match(prompt, /Do not rerun passed worker checks/)
})

const requiredCheck = { command: "node --test --test-name-pattern='public API' tests/api.test.js", minPassed: 2 }
const okVerdict = '{"accept":true,"evidence":"reviewed"}'
function reviewRun(h, extra = {}) {
  return h.api.orchestrate({
    cwd: h.dir, goal: 'Verify delivery', tasks: [job('a')], independentReview: true,
    reviewChecks: [requiredCheck], timeoutMs: 5000, ...extra,
  })
}
function observedRun(h, req, command, pass = 2, exitCode = 0, callId = 'test') {
  const s = h.sessions.get(req.sessionId)
  h.emit(s, 'tool/call', { name: 'bash', callId, arguments: JSON.stringify({ command }) })
  h.emit(s, 'tool/result', { message: {
    toolCallId: callId, content: [{ type: 'text', text: '# tests ' + pass + '\n# pass ' + pass + '\n# fail 0' }],
  }, meta: { exitCode } })
}

function fillCheckWindow(h, req) {
  for (let i = 0; i < 40; i++) observedRun(h, req, 'npm run lint -- ' + i, 1, 0, 'lint-' + i)
}

test('worker and independent evidence survive the display window and restart, but not a revision', async t => {
  const h = await fixture(t)
  let revised = false
  h.service.reply = req => {
    const review = req.content[0].text.startsWith('Review only')
    if (!revised) observedRun(h, req, requiredCheck.command)
    observedRun(h, req, requiredCheck.command, 1, 0, 'short')
    fillCheckWindow(h, req)
    return review ? okVerdict : 'done'
  }
  const first = await reviewRun(h, { tasks: [{ ...job('a'), requiredChecks: [requiredCheck] }] })
  assert.equal(first.status, 'awaiting_review', first.error)
  const { workflowId } = first
  await h.state.saving
  const cold = await h.cold()
  const restored = await cold.workflow({ workflowId })
  for (const result of [first, restored]) {
    for (const attempt of [result.tasks[0], result.control]) {
      assert.deepEqual(attempt.evidence.missing, [])
      assert.equal(attempt.checks.length, 40)
      assert.ok(attempt.checks.every(c => c.runner === 'npm run lint'))
    }
    assert.doesNotMatch(JSON.stringify(result), /api\.test\.js|lint --|earlierChecks/)
  }
  revised = true
  const revision = await h.api.workflow({ workflowId, action: 'revise', task: 'a', feedback: 'check again', timeoutMs: 5000 })
  assert.equal(revision.status, 'blocked')
  assert.deepEqual(revision.tasks[0].evidence.missing, [1])
})

test('a revision awaiting dispatch cannot reuse the previous supplemental check by index', async t => {
  const h = await fixture(t)
  const { workflowId } = await h.api.orchestrate({
    cwd: h.dir, goal: 'verify', tasks: [job('a')], maxRevisions: 2, timeoutMs: 5000,
  })
  const revise = { workflowId, action: 'revise', task: 'a', feedback: 'verify' }
  h.service.reply = req => {
    observedRun(h, req, 'npm test')
    fillCheckWindow(h, req)
    return 'done'
  }
  const first = await h.api.workflow({ ...revise, additionalChecks: [{ command: 'npm test' }], timeoutMs: 5000 })
  assert.equal(first.status, 'awaiting_review')
  assert.deepEqual(first.tasks[0].evidence.missing, [])
  const get = h.ctx.get
  h.ctx.get = key => key === 'sessionController' ? undefined : get(key)
  const next = await h.api.workflow({ ...revise, additionalChecks: [{ command: 'go test ./...' }] })
  const refused = await h.api.workflow({ workflowId, timeoutMs: 5000 })
  assert.equal(refused.status, 'blocked')
  for (const result of [next, refused]) {
    assert.equal(result.tasks[0].operationId, first.tasks[0].operationId)
    assert.deepEqual(result.tasks[0].evidence.missing, [1])
  }
})

test('an early failed or unresolved review check cannot be hidden by later checks', async t => {
  const h = await fixture(t)
  for (const failed of [true, false]) {
    h.service.reply = req => {
      if (!req.content[0].text.startsWith('Review only')) return 'done'
      if (failed) observedRun(h, req, requiredCheck.command, 2, 1)
      else h.emit(h.sessions.get(req.sessionId), 'tool/call', {
        name: 'bash', callId: 'pending', arguments: { command: requiredCheck.command },
      })
      fillCheckWindow(h, req)
      return okVerdict
    }
    const result = await reviewRun(h)
    assert.equal(result.status, 'blocked')
    assert.equal(result.errorCode, failed ? 'checkFailed' : 'reviewEvidence')
    assert.ok(!result.canRetryReview)
  }
})

test('a pass cannot cover an unfinished repeat of the same required check across the history window', async t => {
  const h = await fixture(t)
  for (const review of [false, true]) {
    h.service.reply = req => {
      const isReview = req.content[0].text.startsWith('Review only')
      observedRun(h, req, requiredCheck.command)
      if (review !== isReview) return isReview ? okVerdict : 'done'
      const s = h.sessions.get(req.sessionId)
      if (review) fillCheckWindow(h, req)
      const sub = { rootCallId: 'p', parentCallId: 'p', subCallId: 'check', name: 'bash',
        arguments: { command: requiredCheck.command } }
      h.emit(s, 'tool/call', { name: 'run_code', callId: 'p' })
      h.emit(s, 'tool/ptc-dispatch-start', sub)
      h.emit(s, 'tool/ptc-dispatch', { ...sub, isError: false, content: [
        { type: 'text', text: '[still running after 30000ms; moved to background job 01]' },
      ] })
      h.emit(s, 'tool/result', { message: { toolCallId: 'p', content: [] } })
      if (!review) fillCheckWindow(h, req)
      return isReview ? okVerdict : 'done'
    }
    const run = await reviewRun(h, { tasks: [{ ...job('a'), requiredChecks: [requiredCheck] }] })
    const { workflowId } = run
    await h.state.saving
    const cold = await h.cold()
    for (const result of [run, await cold.workflow({ workflowId })]) {
      assert.equal(result.status, 'blocked')
      const attempt = review ? result.control : result.tasks[0]
      assert.equal((review ? result : attempt).errorCode, review ? 'reviewEvidence' : 'taskEvidence')
      assert.deepEqual(attempt.evidence.missing, [1])
      assert.ok(!result.canRetryReview)
    }
    await assert.rejects(cold.workflow({ workflowId, action: 'accept', feedback: 'ok' }))
  }
})

test('run_code retries follow Bash execution order even when long output is logged late', async t => {
  const h = await fixture(t)
  const command = 'npm test'
  for (const twice of [false, true]) {
    h.service.reply = req => {
      const s = h.sessions.get(req.sessionId)
      const sub = id => ({ rootCallId: 'p', parentCallId: 'p', subCallId: id, name: 'bash', arguments: { command } })
      const start = id => h.emit(s, 'tool/ptc-dispatch-start', sub(id))
      const end = (id, text) => h.emit(s, 'tool/ptc-dispatch', {
        ...sub(id), isError: false, content: [{ type: 'text', text }],
      })
      h.emit(s, 'tool/call', { name: 'run_code', callId: 'p' })
      start('a')
      start('b')
      end('b', twice ? '[exit code: 1]' : 'ok')
      if (twice) {
        start('c')
        end('c', 'ok')
      }
      end('a', 'start\n\n[...]\n\nfailed\n[exit code: 1]\n\n(Omitted 80000 bytes. Full formatted result stored at: /tmp/log. Read it.)')
      h.emit(s, 'tool/result', { message: { toolCallId: 'p', content: [] } })
      return 'done'
    }
    const run = await h.api.orchestrate({ cwd: h.dir, goal: 'verify', timeoutMs: 5000,
      tasks: [{ ...job('a'), requiredChecks: [{ command }] }] })
    assert.equal(run.status, twice ? 'blocked' : 'awaiting_review')
    if (twice) assert.equal(run.tasks[0].errorCode, 'repeatedCheck')
    else assert.equal(run.tasks[0].checks[0].retried, true)
  }
})

test('a failed Bash check before a spill notice blocks worker and independent acceptance', async t => {
  const h = await fixture(t)
  const command = 'npm test'
  const content = [{ type: 'text', text: 'private log\n\n[...]\n\nfailed\n[exit code: 1]\n\n' +
    '(Omitted 40000 bytes. Full formatted result stored at: /private/suite.log. Read for details.)' }]
  for (const review of [false, true]) {
    h.service.reply = req => {
      const s = h.sessions.get(req.sessionId)
      if (req.content[0].text.startsWith('Review only')) {
        const sub = { rootCallId: 'p', parentCallId: 'p', subCallId: 'check', name: 'bash', arguments: { command } }
        h.emit(s, 'tool/call', { name: 'run_code', callId: 'p' })
        h.emit(s, 'tool/ptc-dispatch-start', sub)
        h.emit(s, 'tool/ptc-dispatch', { ...sub, isError: false, content })
        h.emit(s, 'tool/result', { message: { toolCallId: 'p', content: [{ type: 'text', text: 'OK' }] } })
        return okVerdict
      }
      if (review) observedRun(h, req, command)
      else {
        h.emit(s, 'tool/call', { name: 'bash', callId: 'check', arguments: { command } })
        h.emit(s, 'tool/result', { message: { toolCallId: 'check', content } })
      }
      return 'All tests passed'
    }
    const run = await reviewRun(h, { tasks: [{ ...job('a'), requiredChecks: [{ command }] }], reviewChecks: [{ command }] })
    assert.equal(run.status, 'blocked')
    assert.equal((review ? run : run.tasks[0]).errorCode, 'checkFailed')
    const attempt = review ? run.control : run.tasks[0]
    assert.equal(attempt.checks[0].exitCode, 1)
    assert.deepEqual(attempt.evidence.missing, [1])
    assert.doesNotMatch(JSON.stringify(run), /suite\.log|private log/)
    await assert.rejects(h.api.workflow({ workflowId: run.workflowId, action: 'accept', feedback: 'ok' }))
  }
})

test('run_code trusts only matching host subcalls, even across plugin messages and a cold read', async t => {
  const h = await fixture(t)
  h.service.reply = req => {
    const s = h.sessions.get(req.sessionId)
    const root = 'program'
    const sub = { rootCallId: root, parentCallId: root, subCallId: 'one', name: 'bash',
      arguments: { command: requiredCheck.command } }
    const other = { ...sub, subCallId: 'two', arguments: { command: 'npm run lint' } }
    const content = [{ type: 'text', text: '# tests 2\n# pass 2\n# fail 0' }]
    h.emit(s, 'tool/call', { name: 'run_code', callId: root, arguments: '{}' })
    for (const call of [sub, other]) h.emit(s, 'tool/ptc-dispatch-start', call)
    h.emit(s, 'user/message', { source: { kind: 'plugin:memory', form: 'notice' } })
    h.emit(s, 'tool/ptc-dispatch', { ...other, isError: false, content: [{ type: 'text', text: 'OK' }] })
    for (const patch of [{ rootCallId: 'wrong' }, { parentCallId: 'wrong' }, { name: 'other' },
      { arguments: other.arguments }]) {
      h.emit(s, 'tool/ptc-dispatch', { ...sub, ...patch, isError: true, content })
    }
    h.emit(s, 'tool/ptc-dispatch', { ...sub, isError: false, content })
    h.emit(s, 'tool/ptc-dispatch', { ...sub, isError: true, content })
    h.emit(s, 'tool/result', { message: { toolCallId: root, content: [] } })
    return req.content[0].text.startsWith('Review only') ? okVerdict : 'done'
  }
  const run = await reviewRun(h, { tasks: [{ ...job('a'), requiredChecks: [requiredCheck] }] })
  assert.equal(run.status, 'awaiting_review')
  for (const attempt of [run.tasks[0], run.control]) {
    assert.deepEqual(attempt.evidence.missing, [])
    assert.deepEqual(attempt.checks.map(c => c.status), ['passed', 'passed'])
    assert.equal(attempt.checks[0].counts.pass, 2)
    assert.equal(attempt.checks[1].counts, undefined)
  }
  assert.doesNotMatch(JSON.stringify(run), /api\.test\.js|# tests|subCallId/)
  await h.state.saving
  const cold = await h.cold()
  const accepted = await cold.workflow({ workflowId: run.workflowId, action: 'accept', feedback: 'verified' })
  assert.equal(accepted.status, 'completed')
})

test('outer program success cannot certify failed, missing, late or background subcalls', async t => {
  const h = await fixture(t)
  for (const kind of ['failed', 'missing', 'late', 'background', 'orphan']) {
    h.service.reply = req => {
      const s = h.sessions.get(req.sessionId)
      const sub = { rootCallId: 'p', parentCallId: 'p', subCallId: 's', name: 'bash',
        arguments: { command: requiredCheck.command, run_in_background: kind === 'background' } }
      const content = [{ type: 'text', text: '# tests 2\n# pass 2\n# fail 0' }]
      const end = () => h.emit(s, 'tool/ptc-dispatch', { ...sub, isError: kind === 'failed', content })
      h.emit(s, 'tool/call', { name: 'run_code', callId: 'p', arguments: JSON.stringify(sub.arguments) })
      if (kind !== 'orphan') h.emit(s, 'tool/ptc-dispatch-start', sub)
      if (!['missing', 'late'].includes(kind)) end()
      h.emit(s, 'tool/result', { message: { toolCallId: 'p', content } })
      if (kind === 'late') end()
      return 'passed'
    }
    const run = await reviewRun(h, { tasks: [{ ...job('a'), requiredChecks: [requiredCheck] }] })
    assert.equal(run.status, 'blocked', kind)
    assert.equal(run.tasks[0].errorCode, kind === 'failed' ? 'checkFailed' : 'taskEvidence', kind)
  }
})

test('review contract rejects invalid or ambiguous expectations before dispatch', async t => {
  const h = await fixture(t)
  for (const input of [{ independentReview: false }, { isolation: 'worktree' }, { reviewChecks: [] },
    { reviewChecks: [requiredCheck, requiredCheck] }, { reviewChecks: [{ command: 'npm test | cat' }] },
    { reviewChecks: [{ command: 'unknown --test' }] }, { reviewChecks: [{ command: 'npm test', minPassed: 1 }] },
    { reviewChecks: [{ ...requiredCheck, minPassed: -1 }] }])
    await assert.rejects(reviewRun(h, input), /reviewChecks|commands|minimum|minPassed/)
  assert.equal(h.requests.length, 0)
})

test('observation gap blocks claims, even if workers ran the exact joint suite, and retries only the reviewer once', async t => {
  const h = await fixture(t)
  let reviews = 0
  h.service.reply = req => {
    if (!req.content[0].text.startsWith('Review only')) {
      observedRun(h, req, requiredCheck.command)
      return 'passed'
    }
    if (++reviews > 1) observedRun(h, req, requiredCheck.command)
    return okVerdict
  }
  const first = await reviewRun(h)
  assert.equal(first.status, 'blocked')
  assert.equal(first.errorCode, 'reviewEvidence')
  assert.equal(first.control.toolCalls, 0)
  assert.equal(first.canRetryReview, true)
  assert.deepEqual(first.control.evidence, { required: 1, missing: [1] })
  assert.equal(first.tasks[0].checks[0].reviewCheck, undefined)
  const { workflowId } = first
  await assert.rejects(h.api.workflow({ workflowId, action: 'accept', feedback: 'ok' }))
  const args = { workflowId, action: 'retry_review', operationId: first.control.operationId, timeoutMs: 5000 }
  await assert.rejects(h.api.workflow(args), /Confirm/)
  const fixed = await h.api.workflow({ ...args, confirm: true })
  assert.equal(fixed.status, 'awaiting_review', fixed.error)
  assert.deepEqual(fixed.control.evidence, { required: 1, missing: [] })
  assert.equal(fixed.control.checks[0].reviewCheck, 1)
  assert.equal(fixed.tasks[0].operationId, first.tasks[0].operationId)
  assert.equal(h.requests.length, 3)
  assert.equal(h.requests[1].sessionId, h.requests[2].sessionId)
  assert.ok(h.requests[2].content[0].text.includes(requiredCheck.command))
  assert.doesNotMatch(h.requests[2].content[0].text, /No tools/)
  assert.equal(fixed.revisions, 0)
  await h.state.saving
  const api = await h.cold()
  const restored = await api.workflow({ workflowId })
  assert.deepEqual(restored.control.evidence, fixed.control.evidence)
  assert.equal((await api.workflow({ workflowId, action: 'accept', feedback: 'checked' })).status, 'completed')
})

test('joint review rejects another suite, insufficient counts, failed checks and stale revisions', async t => {
  const h = await fixture(t)
  for (const [command, count, exitCode] of [
    ['node --test unrelated.js', 2, 0], [requiredCheck.command, 1, 0], [requiredCheck.command, 2, 1],
  ]) {
    h.service.reply = req => {
      if (!req.content[0].text.startsWith('Review only')) return 'done'
      observedRun(h, req, command, count, exitCode)
      return okVerdict
    }
    const denied = await reviewRun(h)
    assert.equal(denied.status, 'blocked')
    assert.equal(denied.errorCode, exitCode ? 'checkFailed' : 'reviewEvidence')
    assert.doesNotMatch(JSON.stringify(denied), /unrelated\.js|api\.test\.js/)
  }
  let rounds = 0
  h.service.reply = req => {
    if (!req.content[0].text.startsWith('Review only')) return 'ok'
    if (++rounds === 1) observedRun(h, req, requiredCheck.command)
    return okVerdict
  }
  const first = await reviewRun(h)
  assert.equal(first.status, 'awaiting_review')
  const next = await h.api.workflow({ workflowId: first.workflowId, action: 'revise', task: 'a', feedback: 'add tests', timeoutMs: 5000 })
  assert.equal(next.status, 'blocked')
  assert.equal(next.errorCode, 'reviewEvidence')
})

test('verified checks survive a format-only correction, pending checks cannot be replayed as passed', async t => {
  const h = await fixture(t)
  let n = 0
  h.service.reply = req => {
    if (!req.content[0].text.startsWith('Review only')) return 'done'
    if (++n > 1) return okVerdict
    observedRun(h, req, requiredCheck.command)
    return 'preface ' + okVerdict
  }
  const run = await reviewRun(h)
  assert.equal(run.errorCode, 'reviewFormat')
  const fix = await h.api.workflow({ workflowId: run.workflowId, action: 'retry_review', confirm: true,
    operationId: run.control.operationId, timeoutMs: 5000 })
  assert.equal(fix.status, 'awaiting_review')
  assert.deepEqual(fix.control.evidence.missing, [])
  assert.match(h.requests.at(-1).content[0].text, /No tools/)
  h.state.operations.get(run.control.operationId).checks[0].status = 'unknown'
  await assert.rejects(h.api.workflow({ workflowId: run.workflowId, action: 'accept', feedback: 'ok' }), /not verified/)
})

test('review without declared checks reports tool activity without scoring the review', async t => {
  const h = await fixture(t)
  h.service.reply = req => {
    if (req.content[0].text.startsWith('Review only')) return okVerdict
    observedRun(h, req, 'npm test')
    return 'ok'
  }
  const run = await reviewRun(h, { reviewChecks: undefined })
  assert.equal(run.status, 'awaiting_review')
  assert.equal(run.control.evidence, undefined)
  assert.equal(run.control.toolCalls, 0)
  assert.match(h.requests.at(-1).content[0].text, /"result":"ok"/)
  assert.equal((await h.api.workflow({ workflowId: run.workflowId, action: 'accept', feedback: 'checked' })).status, 'completed')
})

test('evidence handoff retains middle references, limitations, scoped paths and previous check counts', () => {
  const task = { ...job('fix'), correction: 'cover a new case', text: 'x'.repeat(3000) +
    '\nsrc/core.ts:124-128 found a defect\nRisk: partial retry\n' + 'y'.repeat(3000) + 'final caveat',
    status: 'completed', worker: 'ours', operationId: 'op', history: [{ operationId: 'op', status: 'completed' }] }
  const flow = { id: 'flow', goal: 'ship', stage: 'independent', independentReview: true, tasks: [task] }
  const op = { workflowId: flow.id, taskName: task.worker, checks: [{ runner: 'node --test', status: 'passed', counts: { pass: 3 } }],
    activities: [{ kind: 'read', file: 'src/foo.js', status: 'returned' }, { kind: 'read', file: 'failed.js', status: 'failed' }] }
  const state = { operations: new Map([['op', op]]) }
  const prompt = reviewPrompt(flow, state)
  assert.match(prompt, /core.ts:124-128/)
  assert.match(prompt, /Risk: partial retry/)
  assert.match(prompt, /final caveat/)
  assert.match(prompt, /observedPaths.*src\/foo.js/)
  assert.doesNotMatch(prompt, /failed\.js|y{1201}/)
  assert.match(assignment(flow, task, state), /"pass":3/)
  assert.match(assignment(flow, task, state), /src\/foo.js/)
  op.workflowId = 'foreign'
  assert.doesNotMatch(assignment(flow, task, state), /"pass":3/)
  assert.doesNotMatch(reviewPrompt(flow, state), /src\/foo.js/)
})

test('joint review follows up only on missing checks and preserves the reviewer’s dissent', async t => {
  const h = await fixture(t)
  let n = 0
  h.service.reply = req => {
    if (!req.content[0].text.startsWith('Review only')) return 'ok'
    if (++n === 1) {
      observedRun(h, req, requiredCheck.command)
      return okVerdict
    }
    observedRun(h, req, 'npm run lint')
    return '{"accept":false,"task":"a","reason":"wrong logic in a.js"}'
  }
  const first = await reviewRun(h, { reviewChecks: [requiredCheck, { command: 'npm run lint' }] })
  assert.deepEqual(first.control.evidence.missing, [2])
  const retry = await h.api.workflow({ workflowId: first.workflowId, action: 'retry_review',
    operationId: first.control.operationId, confirm: true, timeoutMs: 5000 })
  assert.deepEqual(retry.control.evidence.missing, [])
  assert.equal(retry.status, 'awaiting_review')
  assert.equal(retry.reviews.at(-1).verdict, 'revise')
  const last = h.requests.at(-1).content[0].text
  assert.match(last, /npm run lint/)
  assert.ok(!last.includes(requiredCheck.command))
  assert.equal(h.requests.length, 3)
})

test('unverified exploratory checks warn without blocking dependencies or acceptance', async t => {
  const h = await fixture(t)
  h.service.reply = req => {
    if (req.content[0].text.startsWith('Review only')) {
      observedRun(h, req, requiredCheck.command)
      return okVerdict
    }
    observedRun(h, req, 'node --test private.test.js 2>&1 | tail -25', 10)
    observedRun(h, req, 'node --test other.test.js', 10, 0, 'other')
    return 'All ten passed'
  }
  const row = await reviewRun(h, { tasks: [job('a'), job('b', ['a'])] })
  assert.equal(row.status, 'awaiting_review')
  assert.deepEqual(row.tasks[0].evidence, { required: 0, missing: [], unverified: 1 })
  assert.equal(row.tasks[0].checks.length, 1)
  assert.equal(row.tasks[1].status, 'completed')
  assert.equal(h.requests.length, 3)
  assert.match(h.requests[2].content[0].text, /"unverified":1/)
  await h.state.saving
  const saved = await readFile(h.settings.workersFile, 'utf8')
  assert.doesNotMatch(saved, /private\.test|tail -25|other\.test/)
  const cold = await h.cold()
  assert.equal((await cold.workflow({ workflowId: row.workflowId })).tasks[0].evidence.unverified, 1)
  assert.equal((await cold.workflow({ workflowId: row.workflowId, action: 'accept', feedback: 'verified' })).status, 'completed')
})

test('worker receipts require every exact command on the current attempt and recheck on acceptance', async t => {
  const h = await fixture(t)
  const other = { command: 'npm run lint' }
  const tasks = [{ ...job('a'), requiredChecks: [requiredCheck, other] }]
  let turn = 0
  h.service.reply = req => {
    if (req.content[0].text.startsWith('Review only')) {
      observedRun(h, req, requiredCheck.command)
      return okVerdict
    }
    turn++
    if (turn !== 3) observedRun(h, req, requiredCheck.command, turn === 1 ? 1 : 2)
    if (turn > 1) observedRun(h, req, other.command, 1, 0, 'lint')
    if (turn === 3) observedRun(h, req, 'npm test', 1, 0, 'extra')
    return 'All passed'
  }
  const first = await reviewRun(h, { tasks, maxRevisions: 2 })
  assert.equal(first.status, 'blocked')
  assert.deepEqual(first.tasks[0].evidence.missing, [1, 2])
  assert.equal(h.requests.length, 1)
  assert.ok(h.requests[0].content[0].text.includes(requiredCheck.command))
  const workflowId = first.workflowId
  const revise = { workflowId, action: 'revise', task: 'a', feedback: 'verify', timeoutMs: 5000 }
  const next = await h.api.workflow(revise)
  assert.equal(next.status, 'awaiting_review', next.error)
  assert.deepEqual(next.tasks[0].evidence.missing, [])
  assert.deepEqual(next.tasks[0].checks.map(c => c.taskCheck), [1, 2])
  assert.equal(next.control.checks[0].taskCheck, undefined)
  assert.doesNotMatch(JSON.stringify(next), /api\.test\.js/)
  await h.state.saving
  const cold = await h.cold()
  assert.deepEqual((await cold.workflow({ workflowId })).tasks[0].evidence.missing, [])
  const op = h.state.operations.get(next.tasks[0].operationId)
  op.checks[0].status = 'unknown'
  await assert.rejects(h.api.workflow({ workflowId, action: 'accept', feedback: 'OK' }), /Worker verification/)
  op.checks[0].status = 'passed'
  await assert.rejects(h.api.workflow({ ...revise, additionalChecks: [other] }), /distinct/)
  const third = await h.api.workflow({ ...revise, additionalChecks: [{ command: 'npm test' }] })
  assert.equal(third.revisions, 2)
  assert.equal(third.status, 'blocked')
  assert.deepEqual(third.tasks[0].evidence.missing, [1])
  assert.equal(h.requests.length, 4)
})

test('worker checks require exact foreground receipts only for declared commands', async t => {
  const h = await fixture(t)
  const tasks = [{ ...job('a'), requiredChecks: [requiredCheck] }, job('b', ['a'])]
  await assert.rejects(reviewRun(h, { tasks: [{ ...job('a'), requiredChecks: [{ command: 'npm test | tail' }] }] }), /commands/)
  h.service.reply = req => {
    observedRun(h, req, requiredCheck.command + ' | tail')
    return 'passed'
  }
  const blocked = await reviewRun(h, { tasks })
  assert.equal(blocked.tasks[0].errorCode, 'taskEvidence')
  assert.deepEqual(blocked.tasks[0].evidence.missing, [1])
  assert.equal(blocked.tasks[1].status, 'queued')
  assert.equal(h.requests.length, 1)
  h.service.reply = req => {
    observedRun(h, req, 'npm test | tail')
    observedRun(h, req, requiredCheck.command, 2, 0, 'verified')
    return 'Results and limitations'
  }
  const ok = await reviewRun(h, { tasks, independentReview: false, reviewChecks: undefined })
  assert.equal(ok.status, 'awaiting_review')
  assert.deepEqual(ok.tasks[0].evidence, { required: 1, missing: [], unverified: 1 })
  assert.equal(ok.tasks[1].status, 'completed')
})

test('revision-only checks expire on the next attempt without rerunning unrelated work', async t => {
  const h = await fixture(t)
  const tasks = [{ ...job('a'), requiredChecks: [requiredCheck] }, job('b')]
  h.service.reply = req => {
    const prompt = req.content[0].text
    if (prompt.includes(requiredCheck.command)) observedRun(h, req, requiredCheck.command)
    if (prompt.split('\n').includes('npm run lint')) observedRun(h, req, 'npm run lint', 1, 0, 'lint')
    return prompt.startsWith('Review only') ? okVerdict : 'Risk: incomplete logs'
  }
  const run = await reviewRun(h, { tasks, maxRevisions: 2 })
  const revise = { workflowId: run.workflowId, action: 'revise', task: 'a', feedback: 'verify', timeoutMs: 5000 }
  const extra = await h.api.workflow({ ...revise, additionalChecks: [{ command: 'npm run lint' }] })
  assert.equal(extra.status, 'awaiting_review', extra.error)
  assert.equal(extra.tasks[0].evidence.required, 2)
  await h.state.saving
  const cold = await h.cold()
  assert.equal((await cold.workflow({ workflowId: run.workflowId })).tasks[0].evidence.required, 2)
  const next = await h.api.workflow(revise)
  assert.equal(next.status, 'awaiting_review', next.error)
  assert.equal(next.tasks[0].evidence.required, 1)
  assert.deepEqual(next.tasks[0].checks.map(c => c.runner), ['node --test'])
  assert.equal(next.tasks[1].operationId, run.tasks[1].operationId)
  assert.equal(h.requests.filter(r => r.content[0].text.split('\n').includes('npm run lint')).length, 1)
  assert.match(h.requests.at(-1).content[0].text, /Risk: incomplete logs/)
})

test('reviewers can explain a veto without doing unnecessary checks, but missing checks still forbid acceptance', async t => {
  const h = await fixture(t)
  h.service.reply = req => req.content[0].text.startsWith('Review only')
    ? '{"accept":false,"task":"a","reason":"missing error handling"}' : 'done'
  const row = await reviewRun(h)
  assert.equal(row.status, 'awaiting_review')
  assert.equal(row.reviews.at(-1).verdict, 'revise')
  assert.equal(row.review, 'missing error handling')
  assert.deepEqual(row.control.evidence.missing, [1])
  assert.equal(row.canRetryReview, undefined)
  await assert.rejects(h.api.workflow({ workflowId: row.workflowId, action: 'accept', feedback: 'ignore' }), /not verified/)
})
