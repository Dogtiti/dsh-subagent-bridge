import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createApi, handleJsonRpc, loadWorkers } from '../lib/server/index.js'

/**
 * A fake DSH host: one session controller, live sessions, and a prompt whose events are
 * scripted per test. No real Host, CLI, socket, or user session is touched.
 */
async function fakeHost(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-hardening-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const settings = {
    workersFile: join(dir, 'workers.json'),
    maxResultChars: 4000,
    maxWorkers: 300,
    workerTtlMs: 24 * 60 * 60 * 1000,
    maxHops: 1,
    dispatchPerMinute: 1000,
    dispatchWindowMs: 60000,
    taskTimeoutSeconds: 5,
    waitTimeoutMs: 2000,
    readWaitSeconds: 5,
    assumeDefaults: false,
  }
  const sessions = new Map()
  const listeners = new Set()
  const prompts = []
  const promptRequests = []
  const cancels = []
  const logs = []
  let counter = 0
  let promptMode = options.promptMode ?? 'plain'
  const addSession = (id) => {
    const session = { id, seq: 0, events: [], running: false, snapshotEvents() { return session.events } }
    sessions.set(id, session)
    return session
  }
  const emit = (session, event) => {
    session.events.push(event)
    session.seq = event.seq
    if (event.type === 'turn/end') {
      session.running = false
      for (const listener of listeners) listener(session, event)
    }
  }
  const service = {
    create: async () => {
      counter += 1
      const sessionId = `session-${String(counter)}`
      addSession(sessionId)
      return { sessionId }
    },
    fork: async () => {
      counter += 1
      const sessionId = `session-fork-${String(counter)}`
      addSession(sessionId)
      return { sessionId }
    },
    cancel: async ({ sessionId }) => {
      cancels.push(sessionId)
      const session = sessions.get(sessionId)
      if (session !== undefined) session.running = false
      return { accepted: true }
    },
    prompt: async (request) => {
      const { sessionId } = request
      prompts.push(sessionId)
      promptRequests.push(request)
      const session = sessions.get(sessionId) ?? addSession(sessionId)
      const base = session.seq
      const turn = session.events.filter((event) => event.type === 'turn/start').length + 1
      if (promptMode === 'throw') throw new Error('response lost')
      if (promptMode === 'reject') return { accepted: false }
      emit(session, { seq: base + 1, type: 'turn/start', data: { turn } })
      session.running = promptMode === 'running'
      if (promptMode === 'running') return { accepted: true }
      if (promptMode === 'usage') {
        emit(session, {
          seq: base + 2,
          type: 'assistant/message',
          data: { usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 }, message: { content: [{ type: 'text', text: 'first' }] } },
        })
        emit(session, { seq: base + 3, type: 'tool/call', data: { name: 'read' } })
        emit(session, {
          seq: base + 4,
          type: 'assistant/message',
          data: { usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 }, message: { content: [{ type: 'text', text: `answer-${String(turn)}` }] } },
        })
        emit(session, { seq: base + 5, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
      } else {
        emit(session, {
          seq: base + 2,
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: `answer-${String(turn)}` }] } },
        })
        emit(session, { seq: base + 3, type: 'tool/call', data: { name: 'read' } })
        emit(session, { seq: base + 4, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
      }
      return { accepted: true }
    },
  }
  const ctx = {
    logger: { warn: (message) => logs.push(String(message)) },
    on: (name, listener) => {
      if (name !== 'session/event') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: (name) => {
      if (name === 'sessionController') return service
      if (name === 'sessions') return { get: (id) => sessions.get(id) }
      if (name === 'agents') return { get: (id) => ({ status: sessions.get(id)?.running === true ? 'running' : 'idle' }) }
      return undefined
    },
  }
  const state = { dispatched: new Set() }
  const api = createApi(ctx, state, settings)
  return {
    api, state, settings, ctx, sessions, prompts, promptRequests, cancels, logs, dir, addSession,
    setPromptMode: (mode) => { promptMode = mode },
  }
}

const toolCall = (name, args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

test('dsh_task replays a completed request_id without a second turn', async (t) => {
  const h = await fakeHost(t)
  const first = await h.api.task({ prompt: 'do the thing', request_id: 'req-1' })
  assert.equal(first.requestId, 'req-1')
  assert.equal(first.sessionId, 'session-1')
  assert.equal(first.text, 'answer-1')
  assert.equal(h.prompts.length, 1)
  assert.notEqual(h.promptRequests[0].requestId, 'req-1', 'the host RPC ID is unique per attempt')

  const second = await h.api.task({ prompt: 'do the thing', request_id: 'req-1' })
  assert.equal(second.requestId, 'req-1')
  assert.equal(second.sessionId, first.sessionId)
  assert.equal(second.text, first.text)
  assert.equal(second.replayed, true)
  assert.equal(second.idempotent, true)
  assert.equal(h.prompts.length, 1, 'the replay must not prompt a second time')

  const persisted = JSON.parse(await readFile(h.settings.workersFile, 'utf8'))
  assert.equal(persisted.operations.length, 1)
  assert.equal(persisted.operations[0].client.key, 'req-1')
  assert.equal(persisted.operations[0].sessionId, 'session-1')
})

test('a completed request_id survives a restart and still replays', async (t) => {
  const h = await fakeHost(t)
  await h.api.task({ prompt: 'persist me', request_id: 'req-restart' })
  const restored = { workers: new Map(), baseline: new Map(), dispatched: new Set() }
  await loadWorkers(h.settings, restored)
  const cold = createApi({ get: () => undefined }, restored, h.settings)
  const replay = await cold.task({ prompt: 'persist me', request_id: 'req-restart' })
  assert.equal(replay.replayed, true)
  assert.equal(replay.sessionId, 'session-1')
  assert.equal(replay.text, 'answer-1')
})

test('concurrent calls with the same request_id share one turn', async (t) => {
  const h = await fakeHost(t)
  const [left, right] = await Promise.all([
    h.api.task({ prompt: 'only once', request_id: 'req-concurrent' }),
    h.api.task({ prompt: 'only once', request_id: 'req-concurrent' }),
  ])
  assert.equal(h.prompts.length, 1)
  assert.equal(left.sessionId, right.sessionId)
  assert.equal(left.text, right.text)
  assert.equal([left, right].filter((value) => value.replayed === true).length, 1)
})

test('reusing a request_id for a different payload is refused', async (t) => {
  const h = await fakeHost(t)
  await h.api.task({ prompt: 'first payload', request_id: 'req-conflict' })
  await assert.rejects(
    h.api.task({ prompt: 'different payload', request_id: 'req-conflict' }),
    /request_id conflict/,
  )
  await assert.rejects(
    h.api.spawn({ taskName: 'other', message: 'first payload', forkTurns: 'none', request_id: 'req-conflict' }),
    /request_id conflict/,
  )
  assert.equal(h.prompts.length, 1)
})

test('dsh_spawn replays the same task and session for one request_id', async (t) => {
  const h = await fakeHost(t)
  const first = await h.api.spawn({ taskName: 'worker_one', message: 'one job', forkTurns: 'none', request_id: 'spawn-1' })
  assert.equal(first.task_name, 'worker_one')
  assert.equal(first.sessionId, 'session-1')
  assert.equal(first.requestId, 'spawn-1')
  assert.equal(first.usage.usageSource, 'unavailable')
  const second = await h.api.spawn({ taskName: 'worker_one', message: 'one job', forkTurns: 'none', request_id: 'spawn-1' })
  assert.equal(second.task_name, first.task_name)
  assert.equal(second.sessionId, first.sessionId)
  assert.equal(second.replayed, true)
  assert.equal(h.prompts.length, 1)
  const row = (await h.api.listWorkers())[0]
  assert.equal(row.requestId, 'spawn-1')
  assert.equal(row.sessionId, 'session-1')
})

test('unknown dispatch exposes dispatchState, and abort unlocks a retry with the same request_id', async (t) => {
  const h = await fakeHost(t)
  h.setPromptMode('throw')
  await assert.rejects(h.api.task({ prompt: 'uncertain work', request_id: 'req-retry' }), (error) => {
    assert.equal(error.dispatchState, 'unknown')
    assert.equal(error.requestId, 'req-retry')
    assert.equal(error.sessionId, 'session-1')
    return true
  })
  const uncertain = (await h.api.listWorkers())[0]
  assert.equal(uncertain.dispatchState, 'unknown')
  assert.equal(uncertain.sessionId, 'session-1')

  /* The uncertain key is not silently replayed or redelivered. */
  await assert.rejects(h.api.task({ prompt: 'uncertain work', request_id: 'req-retry' }), /unknown outcome/)
  assert.equal(h.prompts.length, 1)

  const aborted = await h.api.abort({ worker: uncertain.task_name })
  assert.equal(aborted.cleared, true)
  assert.equal(aborted.dispatchState, 'cleared')
  assert.equal((await h.api.listWorkers())[0].dispatchState, undefined)

  h.setPromptMode('plain')
  await assert.rejects(h.api.task({ prompt: 'uncertain work', request_id: 'req-retry' }), /retry:true/)
  const retried = await h.api.task({ retry: true, prompt: 'uncertain work', request_id: 'req-retry' })
  assert.equal(retried.sessionId, 'session-1', 'the retry keeps the original session')
  assert.equal(retried.text, 'answer-1')
  assert.equal(h.prompts.length, 2, 'exactly one new turn after the explicit abort')
  assert.equal([...h.state.operations.values()].at(-1).status, 'completed')
})

test('an unknown spawn retries with the same request_id on the original session', async (t) => {
  const h = await fakeHost(t)
  h.setPromptMode('throw')
  await assert.rejects(h.api.spawn({ taskName: 'retry_spawn', message: 'job', forkTurns: 'none', request_id: 'spawn-retry' }), /unknown outcome/)
  assert.equal((await h.api.listWorkers())[0].dispatchState, 'unknown')
  const aborted = await h.api.abort({ worker: 'retry_spawn' })
  assert.equal(aborted.cleared, true)
  h.setPromptMode('plain')
  const retried = await h.api.spawn({ retry: true, taskName: 'retry_spawn', message: 'job', forkTurns: 'none', request_id: 'spawn-retry' })
  assert.equal(retried.task_name, 'retry_spawn')
  assert.equal(retried.sessionId, 'session-1')
  assert.equal(h.prompts.length, 2)
})

test('missing worker ownership fails closed even with an exact key', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  const args = { prompt: 'lost record', request_id: 'req-orphan' }
  await assert.rejects(h.api.task(args), /unknown outcome/)
  h.state.workers.clear()
  await assert.rejects(h.api.abort(args), /Cannot verify/)
  await assert.rejects(h.api.task({ ...args, retry: true }), /unknown outcome/)
  assert.equal(h.prompts.length, 1)
})

test('compact worker list omits answer text and stays under 64 KB for 200 workers', async (t) => {
  const h = await fakeHost(t)
  const now = Date.now()
  for (let index = 0; index < 200; index += 1) {
    const taskName = `worker_${String(index)}_${'x'.repeat(30)}`
    const sessionId = `session-${String(index)}-${'s'.repeat(24)}`
    const record = {
      taskName,
      sessionId,
      status: 'open',
      root: `/very/long/workspace/path/${String(index)}/${'r'.repeat(80)}`,
      createdAt: now + index,
      updatedAt: now + index,
      requestId: `request-${String(index)}-${'q'.repeat(30)}`,
      outcome: { completed: `FINAL ANSWER ${String(index)} ${'a'.repeat(400)}` },
    }
    h.state.workers.set(taskName, record)
    h.state.dispatched.add(sessionId)
  }

  const reply = await handleJsonRpc(toolCall('dsh_list_workers', { include_text: false }), h.api)
  const body = reply.result.content[0].text
  assert.ok(Buffer.byteLength(body, 'utf8') < 64 * 1024, `compact list was ${String(Buffer.byteLength(body, 'utf8'))} bytes`)
  assert.equal(body.includes('FINAL ANSWER'), false, 'answer text must be omitted')
  const rows = JSON.parse(body)
  assert.equal(rows.length, 200)
  for (const row of rows) {
    assert.equal(typeof row.sessionId, 'string')
    assert.equal(typeof row.requestId, 'string')
    assert.equal(row.status, 'completed')
    assert.equal(row.hasResult, true)
  }

  assert.equal((await h.api.listWorkers()).length, 50)
  const full = await h.api.listWorkers({ limit: 200 })
  assert.equal(full.length, 200)
  assert.match(full[0].status.completed, /FINAL ANSWER/)
})

test('flat usage counters, observed metadata and unavailable usage are distinct', async (t) => {
  const present = await fakeHost(t)
  present.setPromptMode('usage')
  const task = await present.api.task({ prompt: 'measure me' })
  assert.equal(task.usage.usageSource, 'dsh')
  assert.deepEqual(task.usage, { inputTokens: 12, outputTokens: 5, totalTokens: 17, usageSource: 'dsh', toolCalls: 1, turns: 1 })
  assert.equal(task.usage.toolCalls, 1)
  assert.equal(task.usage.turns, 1)
  assert.equal(typeof task.durationMs, 'number')
  const waited = await present.api.wait({ targets: [task.sessionId], timeoutMs: 1000 })
  assert.equal(waited.report[task.sessionId].usage.usageSource, 'dsh')
  assert.equal(waited.report[task.sessionId].usage.inputTokens, 12)

  const absent = await fakeHost(t)
  const plain = await absent.api.task({ prompt: 'no counters' })
  assert.deepEqual(plain.usage, {
    toolCalls: 1, turns: 1,
    usageSource: 'unavailable',
  })
  assert.equal(typeof plain.durationMs, 'number')
  assert.equal(typeof plain.text, 'string')
  const missing = await absent.api.wait({ targets: [plain.sessionId], timeoutMs: 1000 })
  assert.equal(missing.report[plain.sessionId].usage.usageSource, 'unavailable')
  assert.equal(missing.report[plain.sessionId].usage.totalTokens, undefined)
})

test('compact pages omit provider counters and answer content', async (t) => {
  const h = await fakeHost(t)
  h.setPromptMode('usage')
  await h.api.task({ prompt: 'log check' })
  await h.api.listWorkers({ include_text: false })
  await h.api.listWorkers()
  const captured = JSON.stringify(h.logs)
  assert.equal(captured.includes('inputTokens'), false)
  const compact = await handleJsonRpc(toolCall('dsh_list_workers', { include_text: false }), h.api)
  assert.doesNotMatch(compact.result.content[0].text, /inputTokens|answer-1/)
})

test('Cairn can match full identifiers in a 200-worker MCP response', async (t) => {
  const h = await fakeHost(t)
  for (let i = 0; i < 200; i++) {
    const taskName = ('cairn_' + i).padEnd(48, 'a')
    h.state.workers.set(taskName, {
      taskName, sessionId: ('session-' + i).padEnd(44, 'b'),
      requestId: ('cairn:' + i).padEnd(48, 'c'), root: '/'.repeat(60),
      status: 'open', updatedAt: Date.now(), outcome: { completed: 'done' },
    })
  }
  const reply = await handleJsonRpc(toolCall('dsh_list_workers', { include_text: false }), h.api)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 65536)
  const rows = JSON.parse(reply.result.content[0].text)
  assert.equal(rows.length, 200)
  for (const row of rows) {
    const original = h.state.workers.get(row.task_name)
    assert.equal(row.requestId, original.requestId)
    assert.equal(row.sessionId, original.sessionId)
  }
})

test('MCP request_id covers routing fields and supports replay with a different timeout', async (t) => {
  const h = await fakeHost(t)
  const args = { prompt: 'work', request_id: 'route-key' }
  const call = (extra) => handleJsonRpc(toolCall('dsh_task', { ...args, ...extra }), h.api)
  const first = await call({})
  const replay = await call({ timeoutSeconds: 2 })
  assert.equal(JSON.parse(replay.result.content[0].text).replayed, true)
  assert.equal(JSON.parse(first.result.content[0].text).requestId, args.request_id)
  for (const change of [{ type: 'review' }, { isolation: 'worktree' }, { budget: 3 }]) {
    const reply = await call(change)
    assert.equal(reply.result.isError, true)
    assert.match(reply.result.content[0].text, /request_id conflict/)
  }
  assert.equal(h.prompts.length, 1)
})

async function restart(h) {
  const state = { workers: new Map(), baseline: new Map(), dispatched: new Set() }
  await loadWorkers(h.settings, state)
  h.state = state
  h.api = createApi(h.ctx, state, h.settings)
}

function appendTurn(h, rpcId, sessionId = 'session-1') {
  const s = h.sessions.get(sessionId)
  for (const [type, data] of [
    ['user/message', { source: { rpcId } }], ['turn/start', { turn: 1 }],
    ['assistant/message', { message: { content: [{ type: 'text', text: 'late result' }] } }],
    ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
  ]) s.events.push({ seq: ++s.seq, type, data })
}

const lost = { prompt: 'do not repeat', request_id: 'lost' }
test('manual takeover after clearing blocks both followup and keyed recovery across restart', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  await assert.rejects(h.api.task(lost), /unknown outcome/)
  assert.equal((await h.api.abort(lost)).cleared, true)
  await restart(h)
  appendTurn(h, 'human')
  h.setPromptMode('plain')
  await assert.rejects(h.api.followup({ worker: 'session-1', message: 'no' }), /Cannot verify|outside/)
  await assert.rejects(h.api.task({ ...lost, retry: true }), /outside/)
  assert.equal(h.prompts.length, 1)
})

for (const clear of [false, true]) {
  test('exact late receipt wins over retry, including after clearance=' + clear, async t => {
    const h = await fakeHost(t, { promptMode: 'throw' })
    await assert.rejects(h.api.task(lost), /unknown outcome/)
    if (clear) await h.api.abort(lost)
    appendTurn(h, h.promptRequests[0].requestId)
    const result = await h.api.task({ ...lost, retry: true })
    assert.equal(result.text, 'late result')
    assert.equal(result.replayed, true)
    assert.equal((await h.api.abort(lost)).cleared, false)
    await restart(h)
    h.sessions.clear()
    assert.equal((await h.api.task(lost)).text, 'late result')
    assert.equal(h.prompts.length, 1)
  })
}

test('dsh_result reconciles the exact operation even after a newer followup', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  await assert.rejects(h.api.task(lost), /unknown outcome/)
  appendTurn(h, h.promptRequests[0].requestId)
  const op = [...h.state.operations.values()][0]
  assert.equal((await h.api.result({ operationId: op.operationId })).text, 'late result')
  h.setPromptMode('plain')
  await h.api.followup({ worker: op.taskName, message: 'new' })
  await restart(h)
  const replay = await h.api.task(lost)
  assert.equal(replay.operationId, op.operationId)
  assert.equal(replay.text, 'late result')
  assert.equal(h.prompts.length, 2)
})

for (const kind of ['task', 'spawn']) {
  test(kind + ' retries a definitive refusal once on a fresh worker', async t => {
    const h = await fakeHost(t, { promptMode: 'reject' })
    const args = { request_id: 'refused', ...(kind === 'task' ? { prompt: 'p' } : { taskName: 'unit', message: 'p' }) }
    const call = retry => h.api[kind]({ ...args, retry })
    assert.equal((await call()).accepted, false)
    await restart(h)
    assert.equal((await call()).accepted, false)
    h.setPromptMode('plain')
    const [a,b] = await Promise.all([call(true), call(true)])
    assert.equal(a.accepted, true)
    assert.equal(a.sessionId, 'session-2')
    assert.equal(b.sessionId, a.sessionId)
    assert.equal((await call(true)).replayed, true)
    assert.deepEqual(h.prompts, ['session-1', 'session-2'])
  })
}

test('unresolved keys stay pinned through 200 settled requests and reload', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  await assert.rejects(h.api.task(lost), /unknown outcome/)
  h.setPromptMode('plain')
  for (let i = 0; i < 201; i++) await h.api.task({ prompt: 'x', request_id: String(i) })
  await restart(h)
  await assert.rejects(h.api.task(lost), e => e.sessionId === 'session-1')
  assert.equal(h.prompts.length, 202)
  assert.equal([...h.state.operations.values()].filter(o => o.client).length, 201)
  // Evict by settlement time. A very late result should not immediately evict itself.
  appendTurn(h, h.promptRequests[0].requestId)
  assert.equal((await h.api.task(lost)).text, 'late result')
  await restart(h)
  assert.equal((await h.api.task(lost)).text, 'late result')
  assert.equal(h.prompts.length, 202)
})

test('all active keys survive pruning and cannot be implicitly retried', async t => {
  const h = await fakeHost(t, { promptMode: 'running' })
  const args = i => ({ taskName: 'w' + i, message: 'x', request_id: String(i) })
  for (let i = 0; i < 202; i++) await h.api.spawn(args(i))
  await restart(h)
  assert.equal((await h.api.spawn(args(0))).sessionId, 'session-1')
  assert.equal(h.prompts.length, 202)
})

test('compact pages round trip escaped, multibyte and shared-prefix IDs through MCP abort', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  const call = async (name, args) => (await handleJsonRpc(toolCall(name, args), h.api)).result
  const keys = new Map()
  for (let i = 0; i < 100; i++) {
    const request_id = '测"\\'.repeat(60) + i
    const task_name = 'a'.repeat(130) + i
    const result = await call('dsh_spawn', { request_id, task_name, message: 'x' })
    assert.equal(result.isError, true)
    keys.set(request_id, [task_name, h.prompts.at(-1)])
  }
  let offset = 0
  do {
    const page = await call('dsh_list_workers', { include_text: false, offset })
    const rows = JSON.parse(page.content[0].text)
    assert.ok(rows.length < 100)
    for (const row of rows) {
      assert.deepEqual(keys.get(row.requestId), [row.task_name, row.sessionId])
      keys.delete(row.requestId)
    }
    offset = page._meta.nextOffset
  } while (offset !== null)
  assert.equal(keys.size, 0)
  const request_id = '测"\\'.repeat(60) + '42'
  const result = await call('dsh_abort', { request_id })
  assert.equal(JSON.parse(result.content[0].text).sessionId, 'session-43')
})

test('a receipt lost at restart reconciles by host RPC ID before abort', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  await assert.rejects(h.api.task(lost), /unknown outcome/)
  const raw = JSON.parse(await readFile(h.settings.workersFile, 'utf8'))
  raw.operations[0].status = raw.workers[0].dispatchState = 'dispatching'
  await writeFile(h.settings.workersFile, JSON.stringify(raw))
  await restart(h)
  appendTurn(h, h.promptRequests[0].requestId)
  const result = await h.api.abort(lost)
  assert.equal(result.cleared, false)
  assert.equal(result.status, 'completed')
  assert.equal((await h.api.task({ ...lost, retry: true })).text, 'late result')
  assert.equal(h.prompts.length, 1)
})

test('offline or changed sessions cannot clear an unresolved receipt', async t => {
  const h = await fakeHost(t, { promptMode: 'throw' })
  await assert.rejects(h.api.task(lost), /unknown outcome/)
  const session = h.sessions.get('session-1')
  session.running = true
  await assert.rejects(h.api.abort(lost), /Cannot verify/)
  session.running = false
  appendTurn(h, undefined)
  await assert.rejects(h.api.abort(lost), /Cannot verify/)
  h.sessions.clear()
  await assert.rejects(h.api.abort(lost), /Cannot verify/)
  assert.equal(h.prompts.length, 1)
})

test('a rejected continuation still checks ownership when retried', async t => {
  const h = await fakeHost(t)
  const { sessionId } = await h.api.task({ prompt: 'first' })
  h.setPromptMode('reject')
  const args = { ...lost, sessionId }
  assert.equal((await h.api.task(args)).accepted, false)
  appendTurn(h, 'manual')
  await assert.rejects(h.api.task({ ...args, retry: true }), /outside/)
  assert.equal(h.prompts.length, 2)
})

test('invalid keys, missing retry receipts and conflicting concurrent calls never dispatch twice', async t => {
  const h = await fakeHost(t)
  for (const request_id of ['', ' ', 'x'.repeat(201), 'a\nb', 12]) {
    await assert.rejects(h.api.task({ ...lost, request_id }), /request_id/)
  }
  await assert.rejects(h.api.task({ ...lost, retry: true }), /Unknown request_id/)
  const first = h.api.task(lost)
  await assert.rejects(h.api.task({ ...lost, prompt: 'other' }), /conflict/)
  await first
  assert.equal(h.prompts.length, 1)
})
