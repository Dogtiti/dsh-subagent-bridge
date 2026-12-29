import test from 'node:test'
import assert from 'node:assert/strict'
import { createApi, handleJsonRpc } from '../lib/server/index.js'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { boardSnapshot } from '../lib/server/board.js'
import { resolveSettings } from '../lib/server/settings.js'
import { onSessionEvent } from '../lib/server/tracking.js'

function host() {
  let handler
  const state = {}, events = [], changes = []
  const settings = resolveSettings({})
  settings.workersFile = ''
  const session = { id: 'worker', seq: 0, snapshotEvents: () => events }
  const worker = {
    id: session.id, status: 'idle',
    ctx: { on(event, fn) { handler = fn; return () => { handler = undefined } } },
    session,
  }
  const normal = { id: 'normal', status: 'idle', session: { header: { id: 'normal', cwd: process.cwd() } } }
  const services = {
    agents: { get: id => id === worker.id ? worker : id === normal.id ? normal : undefined, list: () => [worker, normal] },
    sessions: { get: id => id === worker.id ? session : normal.session },
    sessionController: {
      list: () => [worker, normal].map(agent => ({ sessionId: agent.id })),
      create: () => ({ sessionId: worker.id }),
      fork() { changes.push('fork') },
      selectModel() { changes.push('model') },
      prompt(req) {
        if (req.sessionId !== worker.id) changes.push('prompt')
        send('turn/start', { turn: 1 })
        send('user/message', { source: { rpcId: req.requestId } })
        return { accepted: true }
      },
    },
    userQuestions: { answer() { changes.push('answer') } },
  }
  const ctx = { get: key => services[key] }
  function send(type, data) {
    const event = { seq: ++session.seq, type, data }
    events.push(event)
    onSessionEvent(ctx, state, settings, session, event)
  }
  return { api: createApi(ctx, state, settings), normal, worker, ctx, changes, send, state, handler: () => handler }
}

test('ordinary sessions are excluded from MCP list, dispatch, fork, model changes and answers', async () => {
  const { api, changes } = host()
  assert.deepEqual(await api.listSessions(), [])
  for (const request of [
    api.task({ sessionId: 'normal', prompt: 'test', model: 'provider/new' }),
    api.spawn({ taskName: 'fork', message: 'test', forkTurns: 'all', from: 'normal' }),
    api.dispatch({ sessionId: 'normal', text: 'test' }),
    api.answer({ worker: 'normal', answers: [] }),
  ]) await assert.rejects(request, /created by this Bridge/)
  assert.deepEqual(changes, [])
})

test('a priority listener only claims ordinary questions for its active worker', async () => {
  const { api, handler, state, worker, normal } = host()
  const job = await api.spawn({ taskName: 'test', message: 'check', forkTurns: 'none' })
  const ask = handler()
  const questions = [{ id: 'q', question: 'ready?' }]
  for (const request of [
    { questions },
    { agent: normal, questions },
    { agent: { ...worker }, questions },
    { agent: worker, questions: [...questions, { id: 'plan', intent: { kind: 'plan-review' } }] },
    { agent: worker, questions: [{ id: 'permission', intent: { kind: 'approval' } }] },
  ]) assert.equal(ask(request, () => 'DSH'), 'DSH')
  state.operations.get(job.operationId).cancelRequested = true
  assert.equal(ask({ agent: worker, questions }, () => 'DSH'), 'DSH')
  assert.equal(state.openQuestions.size, 0)
})

test('a worker registered after dispatch can still answer its first foreground question', async () => {
  const { api, ctx, worker, handler, send } = host()
  const agents = ctx.get('agents')
  const lookup = agents.get
  agents.get = () => undefined
  await api.spawn({ taskName: 'late', message: 'check' })
  assert.equal(handler(), undefined)
  agents.get = lookup
  const questions = [{ id: 'q', question: 'ready?' }]
  send('tool/call', { name: 'ask_user_question', callId: 'first', arguments: JSON.stringify({ questions }) })
  assert.equal(typeof handler(), 'function')
  const pending = handler()({ agent: worker, questions })
  const answers = [{ id: 'q', selected: ['yes'] }]
  assert.equal((await api.answer({ worker: 'late', answers })).answered, true)
  assert.deepEqual((await pending).answers, answers)
})

test('question handling and assistant reads end with the dispatched turn', async () => {
  const { api, send, state, handler, changes, worker } = host()
  const job = await api.spawn({ taskName: 'test', message: 'check', forkTurns: 'none' })
  const ask = handler()
  const pending = ask({ agent: worker, questions: [{ id: 'q', question: 'ready?' }] })
  await api.answer({ worker: 'test', answers: [{ id: 'q', selected: ['yes'] }] })
  assert.equal((await pending).answers[0].selected[0], 'yes')
  const reply = text => send('assistant/message', { message: { content: [{ type: 'text', text }] } })
  reply('worker answer')
  send('turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(handler(), undefined)
  send('turn/start', { turn: 2 })
  send('user/message', { source: { rpcId: 'outside' } })
  reply('private continuation')
  send('tool/call', { name: 'ask_user_question', callId: 'private', arguments: '{"questions":[{"id":"secret"}]}' })
  assert.equal(ask({ agent: worker, questions: [{ id: 'other' }] }, () => 'DSH'), 'DSH')
  assert.equal(state.openQuestions.size, 0)
  await assert.rejects(api.answer({ worker: 'test', answers: [] }), /outside/)
  await assert.rejects(api.followup({ worker: 'test', message: 'retry' }), /outside/)
  assert.equal((await api.readResult({ sessionId: job.sessionId, sinceSeq: 0, waitSeconds: 0 })).text, 'worker answer')
  assert.deepEqual(changes, [])
})

test('retired CLI tools have no module, API, panel or MCP entry point', async () => {
  const { ctx, api } = host()
  const bridge = await import('../lib/server/index.js')
  for (const key of ['runCodex', 'runClaude', 'enterChain', 'leaveChain', 'ambientDepth'])
    assert.equal(key in bridge, false)
  for (const key of ['reverse', 'disposeReverse', 'dispatchCodex', 'dispatchClaude'])
    assert.equal(key in api, false)
  const config = resolveSettings({ codexBin: 'bad', claudeBin: 'bad' })
  for (const key of ['codexBin', 'claudeBin', 'codexTimeoutMs', 'claudeTimeoutMs', 'codexSandbox', 'claudeModel'])
    assert.equal(key in config, false)
  const route = dashboardRoute(ctx, api)
  for (const action of ['status', 'apply']) {
    const response = await route.fetch(new Request('http://dsh.internal/api/subagent-bridge', {
      method: 'POST', headers: { 'x-bridge-panel': '1', origin: 'http://localhost:3000', host: 'localhost:3000' },
      body: JSON.stringify({ action: 'reverse', args: { action, confirm: true, codex: true, claude: true } }),
    }))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'Unknown action')
  }
  for (const name of ['reverse', 'codex_dispatch', 'claude_dispatch']) {
    const res = await handleJsonRpc({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: {} } }, api)
    assert.equal(res.error?.code, -32602)
  }
})

test('built-in and plugin context messages do not interrupt a worker or count as deliveries', async () => {
  const { api, send, handler } = host()
  const job = await api.spawn({ taskName: 'worker', message: 'x' })
  for (const source of [
    { kind: 'agent-instructions' },
    { kind: 'runtime-context' },
    { kind: 'skill-catalog' },
    { kind: 'engramory', speaker: { role: 'none' } },
    { kind: 'time-context' },
    { kind: 'plugin:hindsight', form: 'recall' },
    { kind: 'plugin:openviking-memory', plugin: 'openviking-memory' },
    { kind: 'plugin' },
  ]) {
    send('user/message', { source, role: 'user' })
    assert.equal(typeof handler(), 'function')
  }
  send('assistant/message', { message: { content: [{ type: 'text', text: 'done' }] }, usage: { totalTokens: 40 } })
  send('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const result = await api.result({ operationId: job.operationId })
  assert.equal(result.status, 'completed')
  assert.equal(result.text, 'done')
  assert.equal(result.usage.totalTokens, 40)
  const logs = await api.logs({ operationId: job.operationId })
  assert.equal(logs.events.filter(e => e.event === 'user/message').length, 1)
  send('user/message', { source: { kind: 'other-memory', speaker: { role: 'none' } } })
  await api.followup({ worker: 'worker', message: 'next' })
})

test('a nested check crossing a real takeover cannot claim its result after a plugin notice', async () => {
  const { api, send } = host()
  const job = await api.spawn({ taskName: 'worker', message: 'check' })
  const sub = { rootCallId: 'p', parentCallId: 'p', subCallId: 's', name: 'bash', arguments: { command: 'npm test' } }
  send('tool/call', { name: 'run_code', callId: 'p' })
  send('tool/ptc-dispatch-start', sub)
  send('user/message', { source: { kind: 'plugin:memory', form: 'notice' } })
  send('user/message', { source: { kind: 'user' } })
  send('tool/ptc-dispatch', { ...sub, isError: false, content: [{ type: 'text', text: 'private result' }] })
  const result = await api.result({ operationId: job.operationId })
  assert.equal(result.status, 'interrupted')
  assert.deepEqual(result.checks.map(c => c.status), ['unknown'])
  assert.doesNotMatch(JSON.stringify(result), /private result/)
})

test('human, ambiguous and request-bearing messages still stop access after plugin context', async () => {
  const speaker = { role: 'none' }
  const plugin = { kind: 'engramory', speaker }
  for (const data of [
    {},
    { source: { kind: 'user' } },
    { source: { kind: 'user', speaker } },
    { source: { kind: 'unrecognized' } },
    { source: { speaker } },
    { source: { kind: ' ', speaker } },
    { source: { kind: 'engramory', speaker: { role: 'user' } } },
    { source: { kind: 'plugin:hindsight', speaker: { role: 'user' } } },
    { source: { kind: 'plugin:hindsight', rpcId: 'other' } },
    { source: { kind: 'time-context', rpcId: 'other' } },
    { source: { ...plugin, rpcId: 'other' } },
    { source: plugin, requestId: 'other' },
    { source: plugin, message: { source: { rpcId: 'other' } } },
  ]) {
    const { api, send, handler } = host()
    const job = await api.spawn({ taskName: 'worker', message: 'x' })
    send('user/message', { source: plugin })
    assert.equal(typeof handler(), 'function')
    send('user/message', { ...data, content: [{ type: 'text', text: '<system-reminder>' }] })
    assert.equal(handler(), undefined, JSON.stringify(data))
    send('assistant/message', { message: { content: [{ type: 'text', text: 'private' }] } })
    const result = await api.result({ operationId: job.operationId })
    assert.equal(result.status, 'interrupted')
    assert.equal(result.text, '')
    await assert.rejects(api.followup({ worker: 'worker', message: 'next' }), /outside/)
  }
})

test('a non-Bridge steer ends access before private text, questions or later forks', async () => {
  const { api, worker, send, handler, changes } = host()
  const job = await api.spawn({ taskName: 'worker', message: 'x' })
  const reply = text => send('assistant/message', { message: { content: [{ type: 'text', text }] } })
  reply('public')
  send('user/message', { source: { kind: 'user', rpcId: 'private' } })
  assert.equal(handler(), undefined)
  reply('private')
  send('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const result = await api.result({ operationId: job.operationId })
  assert.equal(result.text, 'public')
  assert.equal(result.status, 'interrupted')
  assert.equal((await api.readResult({ sessionId: worker.id, sinceSeq: 0, waitSeconds: 0 })).text, 'public')
  await assert.rejects(api.spawn({ taskName: 'new', forkTurns: 'all', from: worker.id }), /outside/)
  await assert.rejects(api.answer({ worker: worker.id, answers: [] }), /outside/)
  await assert.rejects(api.task({ sessionId: worker.id, prompt: 'hi' }), /outside/)
  assert.deepEqual(changes, [])
})

test('offline history cannot authorize a fork or continued work', async () => {
  const { api, ctx, worker, send, changes } = host()
  await api.spawn({ taskName: 'task', message: 'x' })
  send('turn/end', { turn: 1, reason: { kind: 'completed' } })
  ctx.get('sessions').get = () => undefined
  await assert.rejects(api.spawn({ taskName: 'fork', forkTurns: 'all', from: worker.id }), /offline/)
  await assert.rejects(api.followup({ worker: 'task', message: 'again' }), /offline/)
  await assert.rejects(api.dispatch({ sessionId: worker.id, text: 'hi' }), /offline/)
  assert.deepEqual(changes, [])
})

test('a pending question keeps its original owner through attempted close or followup', async () => {
  const { api, state, handler, worker } = host()
  const first = await api.spawn({ taskName: 'hold', message: 'x' })
  const pending = handler()({ agent: worker, questions: [{ id: 'q' }] })
  await assert.rejects(api.close({ worker: 'hold' }), /dsh_answer/)
  await assert.rejects(api.followup({ worker: 'hold', message: 'oops' }), /dsh_answer/)
  assert.equal(state.workers.get('hold').operationId, first.operationId)
  await api.answer({ worker: 'hold', answers: [{ id: 'q', selected: ['yes'] }] })
  assert.equal((await pending).answers[0].selected[0], 'yes')
  await api.close({ worker: 'hold' })
  assert.equal(handler(), undefined)
})

test('unloading while waiting on a model selection does not issue a prompt or install listeners', async () => {
  const { api, state, ctx, handler, worker } = host()
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let prompts = 0
  const service = ctx.get('sessionController')
  service.prompt = () => { prompts++ }
  service.selectModel = async () => {
    entered.resolve()
    await gate.promise
    return { selected: { provider: 'p', model: 'x' } }
  }
  const running = api.spawn({ taskName: 'hold', message: 'x', model: 'p/x' })
  await entered.promise
  state.disposed = true
  gate.resolve()
  await assert.rejects(running, /Bridge stopped/)
  assert.equal(prompts, 0)
  assert.equal(handler(), undefined)
  assert.equal(state.pendingDispatch.has(worker.id), false)
})

async function withQueue() {
  const h = host()
  const job = await h.api.spawn({ taskName: 'first', message: 'one' })
  h.worker.status = 'running'
  h.ctx.get('sessionController').prompt = () => ({ accepted: true })
  const queued = await h.api.followup({ worker: 'first', message: 'later' })
  return { ...h, job, queued }
}

test('an uncertain queued followup remains visible unless the first turn needs an answer', async () => {
  const { api, ctx, state, worker } = host()
  await api.spawn({ taskName: 'first', message: 'one' })
  worker.status = 'running'
  ctx.get('sessionController').prompt = () => { throw new Error('timeout') }
  await assert.rejects(api.followup({ worker: 'first', message: 'later' }))
  const { workers } = await boardSnapshot(ctx, state, { workersFile: '' })
  assert.equal(workers.length, 1)
  assert.equal(workers[0].status, 'unknown')
  assert.equal(workers[0].lane, 'blocked')
})

test('the board opens the actual question owner ahead of a queued followup', async () => {
  const {api,ctx,state,handler,job,worker}=await withQueue()
  const pending = handler()({ agent: worker, questions: [{ id:'q', question:'Continue?' }] })
  const route=dashboardRoute(ctx,api,undefined,state,{workersFile:''})
  const post=async (action,args) => (await route.fetch(new Request('http://dsh.internal/api/subagent-bridge',{
    method:'POST', headers:{'x-bridge-panel':'1'}, body:JSON.stringify({action,args}),
  }))).json()
  const {workers}=await post('snapshot')
  assert.equal(workers.length,1)
  assert.equal(workers[0].operationId,job.operationId)
  assert.equal(workers[0].lane,'blocked')
  assert.equal(workers[0].issue,'Continue?')
  const detail=await post('result',{operationId:workers[0].operationId})
  assert.equal(detail.status,'waiting')
  assert.equal(detail.canCancel,false)
  await api.answer({worker:worker.id,answers:[{id:'q',selected:['yes']}]})
  await pending
})

test('a queued followup leaves the original active question answerable', async () => {
  const { api, handler, job, state, worker } = await withQueue()
  const pending = handler()({ agent: worker, questions: [{ id: 'q' }] })
  assert.equal(state.openQuestions.get(worker.id).operationId, job.operationId)
  await api.answer({ worker: 'first', answers: [{ id: 'q', selected: ['yes'] }] })
  assert.equal((await pending).answers[0].selected[0], 'yes')
  assert.equal(state.openQuestions.size, 0)
})

for (const end of [true, false]) test('external message with a queued followup cuts off access, previous turn ended = ' + end, async () => {
  const { api, worker, send, queued, changes, handler } = await withQueue()
  if (end) {
    send('turn/end', { turn: 1, reason: { kind: 'completed' } })
    send('turn/start', { turn: 2 })
  }
  send('user/message', { source: { rpcId: 'private' } })
  send('assistant/message', { message: { content: [{ type: 'text', text: 'private reply' }] } })
  assert.equal(handler(), undefined)
  assert.equal((await api.result({ operationId: queued.operationId })).status, 'interrupted')
  await assert.rejects(api.spawn({ taskName: 'fork', forkTurns: 'all', from: worker.id }), /outside/)
  await assert.rejects(api.followup({ worker: 'first', message: 'no' }), /outside/)
  assert.equal((await api.readResult({ sessionId: worker.id, sinceSeq: 0, waitSeconds: 0 })).text, '')
  assert.deepEqual(changes, [])
})
