import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { dashboardRoute } from '../lib/server/dashboard.js'
import { panelEvents } from '../lib/server/panel-events.js'
import { onSessionEvent } from '../lib/server/tracking.js'
import { watch } from '../ui/services/sync.ts'

const url = 'http://dsh.internal/api/subagent-bridge'
function panel() {
  const state = { dispatched: new Set(['owned']), operations: new Map(), workers: new Map(), workflows: new Map() }
  const route = dashboardRoute({}, { usage: () => ({ today: 0 }) }, undefined, state, { projectRoutes: { '/dir': {} } })
  const get = (key, signal) => route.fetch(new Request(url + '?asset=' + key, { signal }))
  const post = action => route.fetch(new Request(url, {
    method: 'POST', headers: { 'x-bridge-panel': '1' }, body: JSON.stringify({ action }),
  }))
  return { state, get, post }
}

test('legacy SSE is version only, ignores unrelated sessions, coalesces and ends on abort or unload', async () => {
  const { state, get, post } = panel()
  const controller = new AbortController()
  const res = await get('events', controller.signal)
  assert.equal(res.headers.get('content-type'), 'text/event-stream')
  const reader = res.body.getReader()
  const first = Number((await post('board')).headers.get('x-bridge-rev'))
  const frame = async () => new TextDecoder().decode((await reader.read()).value)
  assert.equal(await frame(), 'data: ' + first + '\n\n')
  const notify = id => onSessionEvent({}, state, {}, { id }, { type: 'tool/call', data: 'secret' })
  notify('unrelated')
  assert.deepEqual(await (await get('rev')).json(), { rev: first, active: false, flowActive: false })
  notify('owned')
  notify('owned')
  assert.equal(await frame(), 'data: ' + (first + 2) + '\n\n')
  controller.abort()
  assert.ok((await reader.read()).done)
  await (await get('events')).body.cancel()
  const other = (await get('events')).body.getReader()
  await other.read()
  state.panelEvents.close()
  assert.ok((await other.read()).done)
})

test('sidebar consumes SSE activity without probing rev and a mounted page still refreshes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { state } = panel()
  const route = dashboardRoute({}, {}, undefined, state)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    calls.push(path)
    return route.fetch(new Request(path, init))
  })
  let mounted = false, refreshes = 0
  const flags = []
  const sync = watch(() => refreshes++, url, undefined, flag => {
    if (mounted) return false
    flags.push(flag)
    return true
  })
  t.after(sync.stop)
  sync.start()
  await flush()
  async function push(status) {
    state.workflows.set('private-task', { status })
    state.panelEvents.touch()
    t.mock.timers.tick(180)
    await flush()
  }
  for (const status of ['running', 'running', 'cancelling', 'completed']) await push(status)
  assert.deepEqual(flags, [false, true, true, true, false])
  assert.equal(refreshes, 0)
  mounted = true
  sync.acknowledge({ rev: state.panelEvents.rev, active: false })
  await push('running')
  assert.equal(refreshes, 1)
  mounted = false
  await push('completed')
  assert.equal(refreshes, 1)
  assert.equal(flags.at(-1), false)
  assert.deepEqual(calls, [url + '?asset=events'])
})

test('the panel serves only data, suggests only known project roots and reports missing prices', async () => {
  const { state, get, post } = panel()
  for (const name of ['common', 'sync', 'board', 'usage', 'settings', 'detail'])
    assert.equal((await get(name + '.js')).status, 404)
  state.preferences = { '*': {}, '/dir': {}, '/work': {} }
  state.workers.set('worker', { root: '/third' })
  state.workflows.set('a', { status: 'running', cwd: '/fourth' })
  assert.deepEqual((await (await post('projects')).json()).projects, ['/dir', '/fourth', '/third', '/work'])
  assert.equal((await (await post('usage')).json()).priced, false)
  assert.equal((await (await get('rev')).json()).active, true)
  assert.equal((await post('projects')).headers.get('x-bridge-flow'), 'true')
  state.workflows.clear()
  state.operations.set('b', { status: 'accepted' })
  assert.equal((await post('usage')).headers.get('x-bridge-active'), 'true')
  state.operations.get('b').endedAt = Date.now()
  assert.equal((await post('usage')).headers.get('x-bridge-active'), 'false')
})

test('a disconnected stream cannot interrupt delivery or shutdown for other subscribers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = panelEvents()
  const open = async () => {
    const { signal } = new AbortController()
    const detach = t.mock.method(signal, 'removeEventListener')
    const reader = events.stream(signal).getReader()
    await reader.read()
    return { reader, detach }
  }
  const first = await open(), second = await open(), last = await open()
  await flush()
  const closed = () => { throw new TypeError('Invalid state: Controller is already closed') }
  // Fail the first write from the batch timer, then the first remaining close.
  const prototype = ReadableStreamDefaultController.prototype
  t.mock.method(prototype, 'enqueue', closed, { times: 1 })
  events.touch()
  t.mock.timers.tick(180)
  assert.equal(first.detach.mock.callCount(), 1)
  for (const { reader } of [second, last])
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: ' + events.rev + '\n\n')
  t.mock.method(prototype, 'close', closed, { times: 1 })
  events.close()
  assert.equal(second.detach.mock.callCount(), 1)
  assert.equal(last.detach.mock.callCount(), 1)
  assert.ok((await last.reader.read()).done)
  await first.reader.cancel()
  await second.reader.cancel()
  assert.equal(first.detach.mock.callCount(), 1)
  assert.equal(second.detach.mock.callCount(), 1)
})

test('split SSE frames work when idle, and the first update cannot race the initial read', async t => {
  let stream, refreshes = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(
    new ReadableStream({ start(c) { stream = c } }), { headers: { 'content-type': 'text/event-stream' } },
  ))
  const sync = watch(() => refreshes++)
  sync.start()
  stream.enqueue(new TextEncoder().encode('data: 1\n\ndata: '))
  stream.enqueue(new TextEncoder().encode('2\n\n'))
  await flush()
  sync.acknowledge({ rev: 1, active: false })
  assert.equal(refreshes, 1)
  sync.acknowledge({ rev: 2, active: false })
  stream.enqueue(new TextEncoder().encode('data: 2\n\ndata: 3\n\n'))
  await flush()
  assert.equal(refreshes, 2)
  assert.equal(fetch.mock.callCount(), 1)
  sync.stop()
  stream.close()
})

test('unsupported streams probe only while active and stop after the final change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let refreshes = 0, rev = 1
  t.mock.method(globalThis, 'fetch', async path => {
    calls.push(path)
    return Response.json({ rev, active: rev === 1 })
  })
  const sync = watch(() => refreshes++)
  sync.start()
  await flush()
  sync.acknowledge({ rev, active: false })
  t.mock.timers.tick(6000)
  await flush()
  assert.deepEqual(calls, ['?asset=events'])
  sync.acknowledge({ rev, active: true })
  t.mock.timers.tick(1750)
  await flush()
  assert.equal(refreshes, 0)
  rev++
  t.mock.timers.tick(1750)
  await flush()
  assert.equal(refreshes, 1)
  t.mock.timers.tick(6000)
  await flush()
  assert.deepEqual(calls, ['?asset=events', '?asset=rev', '?asset=rev'])
  sync.stop()
})

test('an idle stream reconnects with capped backoff, resyncs once and observes new work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let stream, online = true, refreshes = 0
  const send = rev => stream.enqueue(new TextEncoder().encode('data: ' + rev + '\n\n'))
  t.mock.method(globalThis, 'fetch', async path => {
    calls.push(path)
    if (!online) return new Response(null, { status: 503 })
    return new Response(new ReadableStream({ start(c) { stream = c } }),
      { headers: { 'content-type': 'text/event-stream' } })
  })
  const sync = watch(() => refreshes++)
  t.after(sync.stop)
  sync.start()
  send(50)
  sync.acknowledge({ rev: 50, active: false })
  await flush()
  online = false
  stream.close()
  await flush()
  // A view that was already in flight must not cancel the pending reconnect.
  sync.acknowledge({ rev: 50, active: false })
  async function retryAfter(ms) {
    const count = calls.length
    t.mock.timers.tick(ms - 1)
    await flush()
    assert.equal(calls.length, count)
    t.mock.timers.tick(1)
    await flush()
    assert.equal(calls.length, count + 1)
    assert.equal(calls.at(-1), '?asset=events')
  }
  for (const ms of [1000, 2000, 4000, 8000, 16000, 30000]) await retryAfter(ms)
  online = true
  await retryAfter(30000)
  assert.equal(refreshes, 0)
  send(50)
  await flush()
  assert.equal(refreshes, 1, 'the same revision still requires a catch-up read')
  sync.acknowledge({ rev: 50, active: false })
  send(51)
  await flush()
  assert.equal(refreshes, 2)
  sync.acknowledge({ rev: 51, active: true })
  stream.error(new Error('lost connection'))
  await flush()
  await retryAfter(1000)
  send(1)
  await flush()
  assert.equal(refreshes, 3, 'a replacement plugin can start with a lower revision')
  sync.acknowledge({ rev: 1, active: false })
  assert.equal(refreshes, 3)
  stream.close()
  await flush()
  sync.stop()
  const count = calls.length
  t.mock.timers.tick(60000)
  await flush()
  assert.equal(calls.length, count)
})
