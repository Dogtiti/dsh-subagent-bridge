import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { dashboardRoute } from '../src/dashboard.js'
import { onSessionEvent } from '../src/tracking.js'
import { watch } from '../panel/sync.js'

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

test('SSE is version only, ignores unrelated sessions, coalesces and ends on abort or plugin unload', async () => {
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
  assert.deepEqual(await (await get('rev')).json(), { rev: first, active: false })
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

test('the panel loads individual pages, suggests only known project roots and reports missing prices', async () => {
  const { state, get, post } = panel()
  for (const name of ['common', 'sync', 'board', 'usage', 'settings', 'detail'])
    assert.match((await get(name + '.js')).headers.get('content-type'), /javascript/)
  state.preferences = { '*': {}, '/dir': {}, '/work': {} }
  state.workers.set('worker', { root: '/third' })
  state.workflows.set('a', { status: 'running', cwd: '/fourth' })
  assert.deepEqual((await (await post('projects')).json()).projects, ['/dir', '/fourth', '/third', '/work'])
  assert.equal((await (await post('usage')).json()).priced, false)
  assert.equal((await (await get('rev')).json()).active, true)
  state.workflows.clear()
  state.operations.set('b', { status: 'accepted' })
  assert.equal((await post('usage')).headers.get('x-bridge-active'), 'true')
  state.operations.get('b').endedAt = Date.now()
  assert.equal((await post('usage')).headers.get('x-bridge-active'), 'false')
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
