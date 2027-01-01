import test from 'node:test'
import assert from 'node:assert/strict'
import { createApi, createBridgeServer } from '../lib/server/index.js'
import { resolveSettings } from '../lib/server/settings.js'
import { onSessionEvent } from '../lib/server/tracking.js'
import { setTimeout as delay } from 'node:timers/promises'

async function fixture(t, extended = true) {
  const state = {}, agents = new Map(), sessions = new Map(), listeners = new Set()
  const settings = { ...resolveSettings({}), workersFile: '' }
  const services = {
    agents, sessions,
    sessionController: {
      create() {
        const id = 'session-' + agents.size
        const events = [], handlers = new Map()
        const session = { id, seq: 0, snapshotEvents: () => events }
        const agent = {
          id, status: 'running', ctx: { on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name) } },
          send(type, data) {
            const event = { type, seq: ++session.seq, data }
            events.push(event)
            onSessionEvent(ctx, state, settings, session, event)
            for (const fn of listeners) fn(session, event)
          },
          ask(questions, signal) {
            return handlers.get('user-questions/request')({ agent, questions, signal }, () => assert.fail('unclaimed'))
          },
          approve(signal, next = () => assert.fail('unclaimed')) {
            return handlers.get('approval/request')({ agent, toolName: 'bash', callId: 'c', reason: 'test reason', signal }, next)
          },
        }
        agents.set(id, agent)
        sessions.set(id, session)
        return { sessionId: id }
      },
      prompt(req) {
        const agent = agents.get(req.sessionId)
        agent.send('turn/start', { turn: 1 })
        agent.send('user/message', { source: { rpcId: req.requestId } })
        return { accepted: true }
      },
    },
  }
  const ctx = { get: key => services[key], on(name, fn) { listeners.add(fn); return () => listeners.delete(fn) } }
  const api = createApi(ctx, state, settings)
  const bridge = createBridgeServer({ api, port: 0, token: 'test-token' })
  await bridge.listen()
  t.after(async () => {
    state.disposed = true
    await bridge.close()
  })
  let id = 1
  async function connect() {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    const post = (body, signal) => fetch(bridge.url, {
      method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...body }), signal,
    })
    const res = await post({ id: id++, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: { elicitation: { form: {} },
        ...(extended && { extensions: { 'openai/elicitation': { form: {} } } }) },
    } })
    await res.json()
    headers['mcp-session-id'] = res.headers.get('mcp-session-id')
    assert.ok(headers['mcp-session-id'])
    const invoke = (name, args, threadId = 'origin', signal) =>
      post({ id: id++, method: 'tools/call', params: { name, arguments: args, _meta: { threadId } } }, signal)
    const value = ({ result }) => result.isError ? result.content[0].text : JSON.parse(result.content[0].text)
    const call = async (...args) => value(await (await invoke(...args)).json())
    const respond = (id, content, action = 'accept') => post({ id, result: { action, content } })
    async function card(args) {
      const res = await invoke('dsh_decide', args)
      assert.match(res.headers.get('content-type'), /text\/event-stream/)
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      async function packet() {
        while (!buffer.includes('\n\n')) {
          const chunk = await reader.read()
          assert.ok(!chunk.done)
          buffer += chunk.value
        }
        const n = buffer.indexOf('\n\n')
        const data = JSON.parse(buffer.slice(buffer.indexOf('data: ') + 6, n))
        buffer = buffer.slice(n + 2)
        return data
      }
      const first = await packet()
      return { ...first, packet, reader, async submit(content, action) {
        assert.equal((await respond(first.id, content, action)).status, 202)
        return value(await packet())
      } }
    }
    return { call, card, respond, headers, post }
  }
  const client = await connect()
  async function spawn(name) {
    const { sessionId } = await client.call('dsh_spawn', { task_name: name, message: 'test' })
    return agents.get(sessionId)
  }
  return { ...client, api, state, agents, connect, spawn, bridge }
}

const question = { id: 'pick', question: 'Choose', options: [{ label: 'A' }, { label: 'B' }] }
const targets = { targets: ['worker'] }

test('approval is live, isolated to dispatch session + thread, explicit and single use', async t => {
  const f = await fixture(t)
  const agent = await f.spawn('worker')
  agent.send('tool/call', { callId: 'c', name: 'bash', arguments: '{"command":"echo sample"}' })
  agent.send('approval/asked', { id: 'audit' })
  assert.equal((await f.call('dsh_status', { worker: 'worker' })).pendingDecisions, undefined)
  const pending = agent.approve()
  const wait = await f.call('dsh_wait', { ...targets, timeoutMs: 9000 })
  assert.equal(wait.status.worker, 'waiting')
  assert.equal(wait.pendingDecisions[0].toolName, 'bash')
  assert.equal(wait.pendingDecisions[0].reason, 'test reason')
  assert.equal((await f.call('dsh_decide', targets, 'other')).status, 'no_new_form')
  const other = await f.connect()
  assert.equal((await other.call('dsh_decide', targets)).status, 'no_new_form')
  assert.match(await f.call('dsh_decide', { ...targets, answers: ['yes'] }), /Only the user/)
  assert.match(await f.call('dsh_answer', { worker: 'worker', answers: [{ id: 'permission', selected: ['yes'] }] }), /cannot approve/)
  const first = await f.card(targets)
  assert.equal(first.method, 'openai/elicitation/create')
  assert.match(first.params.message, /echo sample/)
  const allow = first.params.requestedSchema.properties.q0.enum.find(v => v.includes('Allow once'))
  assert.ok(allow)
  assert.equal((await other.respond(first.id, { q0: allow })).status, 404)
  assert.equal((await f.call('dsh_decide', { ...targets, reopen: true })).status, 'no_new_form')
  assert.equal((await first.submit({ q0: allow }, 'cancel')).status, 'deferred')
  assert.equal((await f.respond(first.id, { q0: allow })).status, 404)
  assert.equal((await f.call('dsh_decide', targets)).status, 'no_new_form')
  const next = await f.card({ ...targets, reopen: true })
  assert.equal((await next.submit({ q0: 'yes' })).status, 'deferred')
  const current = await f.card({ ...targets, reopen: true })
  assert.equal((await current.submit({ q0: allow })).status, 'answered')
  assert.equal(await pending, 'allowed-once')
  assert.equal((await f.call('dsh_status', { worker: 'worker' })).pendingDecisions, undefined)
  const denial = agent.approve()
  const fresh = await f.card(targets)
  await fresh.submit({ q0: fresh.params.requestedSchema.properties.q0.enum[0] })
  assert.equal(await denial, 'rejected')
})

test('ten independent workers can submit eight answers, without splitting an original batch', async t => {
  const f = await fixture(t)
  const workers = Array.from({ length: 10 }, (_, i) => 'w' + i)
  const pending = []
  for (const worker of workers) {
    const agent = await f.spawn(worker)
    pending.push(agent.ask(worker === 'w9' ? [question, { id: 'free', question: 'Text' }] : [question]))
  }
  const args = { targets: workers }
  const form = await f.card(args)
  assert.equal(form.params.requestedSchema['x-openai-groups'].length, 11)
  const data = Object.fromEntries(workers.slice(0, 8).map((_, i) => ['q' + i, i % 2 ? 'A' : 'B']))
  const reply = await form.submit({ ...data, q9: 'A', q10: ' ' })
  assert.equal(reply.answered.length, 8)
  assert.deepEqual(reply.deferred, ['w8', 'w9'])
  for (let i=0; i<8; i++) assert.deepEqual((await pending[i]).answers[0].selected, [data['q' + i]])
  assert.equal(f.state.openQuestions.size, 2)
  assert.match(await f.call('dsh_answer', { worker: 'w8', answers: [{ id: 'pick', selected: ['A'] }] }), /already shown/)
  const again = await f.card({ ...args, reopen: true })
  await again.submit({ q0_text: 'Custom', q1: 'B', q2: 'text' })
  assert.equal((await pending[8]).answers[0].custom, 'Custom')
  assert.equal((await pending[9]).answers[1].custom, 'text')
})

test('plain MCP supports a separate full plan and no automatic approvals or persistent permission', async t => {
  const f = await fixture(t, false)
  const agent = await f.spawn('worker')
  const plan = agent.ask([{ ...question, detail: 'Complete plan', intent: { kind: 'plan-review', approve: 'B' } }])
  const first = await f.card(targets)
  assert.equal(first.method, 'elicitation/create')
  assert.match(first.params.message, /Complete plan/)
  assert.match(first.params.message, /Approve plan.*B/)
  assert.equal(first.params.requestedSchema['x-openai-groups'], undefined)
  await first.submit({ q0: 'B' })
  assert.deepEqual((await plan).answers, [{ id: 'pick', selected: ['B'] }])
  const approval = agent.ask([{ ...question, detail: 'Scope', intent: { kind: 'approval', approve: 'B', reject: 'A' } }])
  const second = await f.card(targets)
  assert.equal((await second.submit({})).status, 'deferred')
  const fresh = await f.card({ ...targets, reopen: true })
  await fresh.submit({ q0: fresh.params.requestedSchema.properties.q0.enum[0] })
  assert.deepEqual((await approval).answers[0].selected, ['A'])
})

test('withdrawal closes a live form, invalidates late replies and never grants the next approval', async t => {
  const f = await fixture(t)
  const agent = await f.spawn('worker')
  const controller = new AbortController()
  const waiting = agent.approve(controller.signal)
  const form = await f.card(targets)
  controller.abort()
  assert.equal(await waiting, 'cancelled')
  assert.equal((await form.packet()).method, 'notifications/cancelled')
  assert.equal((await form.packet()).result.isError, undefined)
  const next = agent.approve()
  assert.equal((await f.respond(form.id, { q0: 'Allow once' })).status, 404)
  const fresh = await f.card(targets)
  await fresh.submit({ q0: fresh.params.requestedSchema.properties.q0.enum[0] })
  assert.equal(await next, 'rejected')
})

test('a non-interactive caller can observe a real host waiter without replacing its answerer', async t => {
  const f = await fixture(t)
  const job = await f.api.spawn({ taskName: 'worker', message: 'work' })
  const agent = f.agents.get(job.sessionId)
  const host = Promise.withResolvers()
  const result = agent.approve(undefined, () => host.promise)
  const wait = await f.api.wait({ ...targets, timeoutMs: 5000 })
  assert.equal(wait.pendingDecisions[0].presentation, 'host')
  host.resolve('rejected')
  assert.equal(await result, 'rejected')
  assert.equal((await f.api.status({ worker: 'worker' })).pendingDecisions, undefined)
})

test('a workflow wakes for a sandbox request, retains its slot and can be queried during a form', async t => {
  const f = await fixture(t)
  const { workflowId } = await f.call('dsh_batch', {
    tasks: ['a', 'b'].map(name => ({ name, message: 'work' })), cwd: process.cwd(),
    timeoutMs: 100, concurrency: 1, autoClose: false,
  })
  const query = { workflowId, timeoutMs: 6000 }
  const wait = f.call('dsh_workflow', query)
  await delay(30)
  const agent = f.agents.get('session-0')
  const result = agent.approve()
  const row = await wait
  assert.equal(row.pendingDecisions[0].kind, 'approval')
  assert.equal(row.tasks[1].status, 'queued')
  const snapshot = await f.call('dsh_workflow', { ...query, compact: true })
  const delta = await f.call('dsh_workflow', { ...query, since: snapshot.revision })
  assert.equal(delta.changed, false)
  assert.equal(delta.pendingDecisions[0].kind, 'approval')
  const form = await f.card({ workflowId })
  assert.equal((await f.call('dsh_workflow', query)).pendingDecisions[0].presentation, 'open')
  assert.equal(f.agents.size, 1)
  await form.submit({ q0: form.params.requestedSchema.properties.q0.enum[0] })
  assert.equal(await result, 'rejected')
})

test('replacing the DSH agent invalidates a reply even when its session id is reused', async t => {
  const f = await fixture(t)
  const agent = await f.spawn('worker')
  const controller = new AbortController()
  const pending = agent.approve(controller.signal)
  const form = await f.card(targets)
  f.agents.set(agent.id, { ...agent })
  const allow = form.params.requestedSchema.properties.q0.enum[1]
  assert.equal((await form.submit({ q0: allow })).status, 'deferred')
  controller.abort()
  assert.equal(await pending, 'cancelled')
})
