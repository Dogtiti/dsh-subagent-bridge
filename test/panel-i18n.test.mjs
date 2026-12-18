import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { dashboardRoute } from '../src/dashboard.js'
import { diagnostic, language, messages, setLanguage, setText, t } from '../panel/i18n.js'

const url = 'http://dsh.internal/api/subagent-bridge'

test('the panel reads only the DSH language from redacted settings and refreshes it on a locale change', async () => {
  let preference = 'zh-Hans'
  let reads = 0
  let notify
  const ctx = {
    on(name, fn) {
      assert.equal(name, 'settings/document-updated')
      notify = fn
    },
    get(name) {
      assert.equal(name, 'settings')
      return {
        describe(options) {
          assert.deepEqual(options, { redactSecrets: true })
          reads++
          return [
            { ns: 'other', value: { preference: 'en', internal: 'private-setting' } },
            { ns: 'locale', value: { preference, internal: 'private-setting' } },
          ]
        },
      }
    },
  }
  const route = dashboardRoute(ctx, { usage: () => ({}) }, undefined, { workers: new Map(), workflows: new Map() })
  const hint = async () => (await route.fetch(new Request(url + '?asset=locale'))).json()
  assert.deepEqual(await hint(), { locale: 'zh' })
  const page = await (await route.fetch(new Request(url + '?lang=en'))).text()
  assert.match(page, /data-locale="zh"/)
  assert.doesNotMatch(page, /private-setting/)
  notify('unrelated')
  assert.deepEqual(await hint(), { locale: 'zh' })
  assert.equal(reads, 1)
  preference = 'en-US'
  notify('locale')
  const response = await route.fetch(
    new Request(url, {
      method: 'POST',
      headers: { 'x-bridge-panel': '1' },
      body: JSON.stringify({ action: 'snapshot' }),
    }),
  )
  assert.deepEqual(await response.json(), { locale: 'en', workers: [], workflows: [], usage: {} })
  assert.equal(reads, 2)
  preference = 'fr'
  notify('locale')
  assert.deepEqual(await hint(), { locale: 'en' })
  preference = undefined
  notify('locale')
  assert.deepEqual(await hint(), { locale: null })
  for (const host of [
    {},
    {
      get() {
        throw new Error('unavailable')
      },
    },
  ]) {
    const fallback = dashboardRoute(host, {})
    const html = await (await fallback.fetch(new Request(url + '?lang=%22%3E%3Cscript%3E'))).text()
    assert.match(html, /data-locale=""/)
    assert.doesNotMatch(html, /<script>/)
  }
})

test('all panel labels have matching Chinese and English templates', async () => {
  const html = await readFile(new URL('../panel/index.html', import.meta.url), 'utf8')
  const app = (await Promise.all(['app.js', 'common.js', 'board.js', 'detail.js', 'settings.js', 'usage.js', 'space.js'].map(name =>
    readFile(new URL('../panel/' + name, import.meta.url), 'utf8'),
  ))).join('\n')
  for (const [, key] of [
    ...html.matchAll(/data-(?:i18n|label|placeholder)="([^"]+)"/g),
    ...app.matchAll(/\b(?:t|msg|invalid)\('([^']+)'/g),
  ]) {
    assert.ok(Object.hasOwn(messages, key), key)
  }
  const placeholders = (s) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort()
  for (const [key, [zh, en]] of Object.entries(messages)) {
    assert.ok(zh && en, key)
    assert.doesNotMatch(en, /\p{Script=Han}/u, key)
    assert.deepEqual(placeholders(zh), placeholders(en), key)
  }
  assert.doesNotMatch(html, /\p{Script=Han}/u)
  assert.equal(language('zh-TW'), 'zh-CN')
  assert.equal(language('ZH'), 'zh-CN')
  assert.equal(language('en-GB'), 'en')
  assert.equal(language('de'), 'en')
})

test('live translation updates bindings, keeps unsaved input and never translates task text', (context) => {
  const title = { dataset: { i18n: 'detailTitle' } }
  const input = {
    dataset: { placeholder: 'modelHint', label: 'dshModel' },
    value: 'custom/unsaved',
    setAttribute(k, v) {
      this[k] = v
    },
  }
  const status = { dataset: {} }
  context.after(() => {
    delete globalThis.document
  })
  globalThis.document = { documentElement: {}, querySelectorAll: () => [title, input, status] }
  setText(status, () => t('seen', '12:30'))
  setLanguage('zh-CN')
  assert.equal(title.textContent, '任务详情')
  assert.equal(input['aria-label'], 'DSH 模型')
  assert.equal(status.textContent, '最近收到策略查询 · 12:30')
  assert.equal(diagnostic('Expected an absolute project directory'), '请输入项目的绝对路径。')
  setText(title, '模型分工 <raw>')
  setLanguage('en')
  assert.equal(title.textContent, '模型分工 <raw>')
  assert.equal(document.documentElement.lang, 'en')
  assert.equal(status.textContent, 'Last policy check · 12:30')
  assert.equal(input.placeholder, 'Select or enter provider/model')
  assert.equal(input['aria-label'], 'DSH model')
  assert.equal(input.value, 'custom/unsaved')
  assert.match(diagnostic('请从本机 DSH 打开面板配置 Codex Hook。'), /local DSH/)
  assert.equal(diagnostic('Provider error #38'), 'Provider error #38')
})

async function client(fetch, services = {}) {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const root = { lang: 'zh-CN' }
  let dispose,
    retry,
    failed = false
  const slots = new Map()
  const events = new EventTarget()
  const react = {
    createElement: (type, props, ...children) =>
      typeof type === 'function' ? type(props ?? {}) : { type, ...props, children },
    useState: () => [
      failed,
      (value) => {
        failed = value
      },
    ],
  }
  const ctx = {
    get: (name) => services[name],
    effect(fn) {
      dispose = fn()
    },
    slots: {
      inject(name, fn) {
        assert.ok(['main', 'sidebar.panellist'].includes(name))
        return fn()
      },
      register(options, render) {
        assert.ok(!slots.has(options.name))
        slots.set(options.name, { options, render })
        return () => slots.delete(options.name)
      },
    },
  }
  runInNewContext(source, {
    window: {
      addEventListener: events.addEventListener.bind(events),
      __ModuleLoader__: { load: (spec) => spec.factory(() => react).apply(ctx) },
    },
    document: { documentElement: root, addEventListener: events.addEventListener.bind(events) },
    AbortController,
    fetch,
    setTimeout(fn) {
      retry = fn
    },
    clearTimeout() {
      retry = undefined
    },
  })
  await new Promise((resolve) => setImmediate(resolve))
  return {
    root,
    dispose,
    focus: () => events.dispatchEvent(new Event('focus')),
    slots,
    get retry() {
      return retry
    },
  }
}

test('the owner gets one global sidebar entry that opens the board without a session', async () => {
  const app = await client(async (path) => {
    assert.equal(path, 'api/subagent-bridge?asset=probe')
    return Response.json({ enabled: true })
  })
  assert.deepEqual([...app.slots.keys()], ['main', 'sidebar.panellist'])
  const { options, render: icon } = app.slots.get('sidebar.panellist')
  const { options: main, render } = app.slots.get('main')
  assert.equal(options.id, 'dsh-subagent-bridge')
  assert.equal(main.key, options.id)
  assert.equal(options.order, 30)
  assert.equal(options.label(), '任务看板')
  const svg = icon({ size: 18 })
  assert.equal(svg.type, 'svg')
  assert.equal(svg.width, 18)
  assert.equal(svg.height, 18)
  assert.equal(svg['aria-hidden'], true)
  const frame = render()
  assert.equal(frame.type, 'iframe')
  assert.equal(frame.src, 'api/subagent-bridge?embed=1')
  assert.match(frame.title, /任务看板/)
  assert.match(frame.style.marginTop, /--dsh-frame-top-clearance/)
  app.root.lang = 'en-US'
  assert.equal(options.label(), 'Task board')
  assert.equal(render().src, frame.src)
  app.dispose()
  assert.equal(app.slots.size, 0)
})

test('the global board can retry a failed load in place', async () => {
  const app = await client(() => Response.json({ enabled: true }))
  const { render } = app.slots.get('main')
  const frame = render()
  frame.onLoad({ currentTarget: { contentDocument: null } })
  const error = render()
  assert.equal(error.role, 'alert')
  error.children.find((child) => child.type === 'button').onClick()
  assert.equal(render().type, 'iframe')
  app.dispose()
  assert.equal(app.slots.size, 0)
})

test('the panel links to available DSH conversations only and rechecks when clicked', async () => {
  const opened = []
  const archived = []
  const app = await client(() => Response.json({ enabled: true }), {
    sessions: { list: { getSnapshot: () => ({ ids: ['s1'] }) } },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: archived }) } },
    uiWorkspace: { openSession: (id) => opened.push(id) },
  })
  const frame = {}
  app.slots.get('main').render().ref(frame)
  assert.equal(frame.bridgeSession('s1'), true)
  assert.equal(frame.bridgeSession('missing', true), false)
  assert.deepEqual(opened, [])
  assert.equal(frame.bridgeSession('s1', true), true)
  archived.push('s1')
  assert.equal(frame.bridgeSession('s1', true), false)
  archived.pop()
  app.dispose()
  assert.equal(frame.bridgeSession('s1', true), false)
  assert.deepEqual(opened, ['s1'])
})

test('the sidebar and main page are gated on the owner probe and never registers after client disposal', async () => {
  for (const response of [
    Response.json({ enabled: false }),
    new Response(null, { status: 401 }),
    new Response(null, { status: 403 }),
  ]) {
    let count = 0
    const app = await client(() => {
      count++
      return response
    })
    app.focus()
    assert.equal(count, 1)
    assert.equal(app.slots.size, 0)
    assert.equal(app.retry, undefined)
    app.dispose()
  }
  let attempts = 0
  const starting = await client(() =>
    ++attempts === 1 ? new Response(null, { status: 503 }) : Response.json({ enabled: true }),
  )
  assert.equal(starting.slots.size, 0)
  await starting.retry()
  assert.equal(starting.slots.size, 2)
  starting.dispose()
  const pending = Promise.withResolvers()
  let controller
  const stale = await client((path, { signal }) => {
    controller = signal
    return pending.promise
  })
  stale.dispose()
  assert.equal(controller.aborted, true)
  pending.resolve(Response.json({ enabled: true }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(stale.slots.size, 0)
})

test('a late host recovers once on focus after bounded startup retries', async () => {
  let count = 0
  const app = await client(() =>
    ++count <= 7 ? new Response(null, { status: 503 }) : Response.json({ enabled: true }),
  )
  for (let i = 0; i < 6; i++) await app.retry()
  assert.equal(count, 7)
  assert.equal(app.slots.size, 0)
  app.focus()
  app.focus()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(count, 8)
  assert.equal(app.slots.size, 2)
  app.dispose()
  app.focus()
  assert.equal(count, 8)
})

test('only the embedded HTML accepts same-origin framing', async () => {
  const route = dashboardRoute({}, {})
  for (const suffix of ['', '?embed=1', '?embed=1&asset=app.js', '?embed=1&asset=probe', '?embed=0']) {
    const res = await route.fetch(new Request(url + suffix))
    const policy = res.headers.get('content-security-policy')
    assert.equal(res.status, 200)
    assert.match(policy, suffix === '?embed=1' ? /frame-ancestors 'self'/ : /frame-ancestors 'none'/)
    assert.match(policy, /default-src 'self'/)
    assert.match(policy, /object-src 'none'/)
  }
})
