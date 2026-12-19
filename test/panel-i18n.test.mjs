import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { readFile, readdir } from 'node:fs/promises'
import { language, messages, t, diagnostic, setLanguage } from '../ui/i18n/index.ts'
import { dashboardRoute } from '../lib/server/dashboard.js'

test('all panel labels have matching Chinese and English templates', async () => {
  const root = new URL('../ui/', import.meta.url)
  for (const f of await readdir(root, { recursive: true })) {
    if (!/\.tsx?$/.test(f)) continue
    const code = await readFile(new URL(f, root), 'utf8')
    for (const [, key] of code.matchAll(/\bt\('([^']+)'/g)) assert.ok(Object.hasOwn(messages, key), f + ' ' + key)
  }
  const placeholders = (s) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort()
  for (const [key, [zh, en]] of Object.entries(messages)) {
    assert.ok(zh && en, key)
    assert.doesNotMatch(en, /\p{Script=Han}/u, key)
    assert.deepEqual(placeholders(zh), placeholders(en), key)
  }
  assert.equal(language('ZH-tw'), 'zh-CN')
  assert.equal(language('de'), 'en')
  setLanguage('zh')
  assert.equal(t('space'), '协作空间')
  assert.equal(diagnostic('Expected an absolute project directory'), '请输入项目的绝对路径。')
  setLanguage('en')
  assert.equal(t('space'), 'Collaboration')
  assert.equal(diagnostic('Provider error #38'), 'Provider error #38')
})

async function client(probe, services = {}) {
  const source = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8')
  const events = new EventTarget(),
    document = new EventTarget()
  const styles = new Set(),
    slots = new Map(),
    imports = new Set()
  Object.assign(document, {
    body: { hasAttribute: () => false },
    documentElement: { lang: 'zh-CN' },
    head: { append: (style) => styles.add(style) },
    createElement: () => ({
      dataset: {},
      remove() {
        styles.delete(this)
      },
    }),
  })
  const require = createRequire(import.meta.url)
  let retry, dispose, definition
  events.__ModuleLoader__ = {
    load: (value) => {
      definition = value
    },
  }
  runInNewContext(source, {
    window: events,
    document,
    AbortController,
    TextDecoder,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout(fn) {
      retry = fn
    },
    clearTimeout() {},
    fetch(url, options) {
      if (url.endsWith('=probe')) return probe(url, options)
      if (url.endsWith('=events')) return Promise.resolve(new Response(null, { status: 404 }))
      return Promise.resolve(Response.json({ rev: 100, active: false }))
    },
  })
  assert.equal(definition.id, 'dsh-subagent-bridge')
  const plugin = definition.factory((id) => {
    assert.ok(['react', 'react-dom', 'react/jsx-runtime'].includes(id))
    imports.add(id)
    return require(id)
  })
  assert.ok(imports.has('react') && imports.has('react/jsx-runtime'))
  const ctx = {
    get: (name) => services[name],
    on: () => () => {},
    slots: {
      register(options, render) {
        slots.set(options.name, { options, render })
        return () => slots.delete(options.name)
      },
      inject: (_, mount) => mount(),
    },
    effect(fn) {
      dispose = fn()
    },
  }
  plugin.apply(ctx)
  await new Promise((resolve) => setImmediate(resolve))
  return {
    slots,
    styles,
    dispose,
    focus: () => events.dispatchEvent(new Event('focus')),
    get retry() {
      return (
        retry &&
        (async () => {
          retry()
          await new Promise((resolve) => setImmediate(resolve))
        })
      )
    },
  }
}

test('native client shares host React and releases both slots, locale and scoped styles', async () => {
  let lang = 'zh',
    notify
  const app = await client(() => Response.json({ enabled: true }), {
    locale: {
      getSnapshot: () => ({ active: lang }),
      subscribe(fn) {
        notify = fn
        return () => {
          notify = null
        }
      },
    },
  })
  const { options } = app.slots.get('sidebar.panellist')
  assert.equal(options.label(), '协作空间')
  assert.equal(options.id, app.slots.get('main').options.key)
  assert.equal(typeof app.slots.get('main').render().type, 'function')
  assert.equal(app.styles.size, 1)
  const css = [...app.styles][0].textContent
  assert.match(css, /--dsw-alias-label-primary/)
  assert.match(css, /\.dsb\\:inline-flex/)
  assert.doesNotMatch(css, /:root\b|:host\b|@property\b|(?:^|[{}])\s*(?:html|body|\*)(?=[,{:])/)
  lang = 'en'
  notify()
  assert.equal(options.label(), 'Collaboration')
  app.dispose()
  assert.equal(notify, null)
  assert.equal(app.styles.size, 0)
  assert.equal(app.slots.size, 0)
})

test('the JSON API never embeds a document or serves arbitrary files', async () => {
  const route = dashboardRoute({}, {})
  for (const query of [
    '',
    '?embed=1',
    '?asset=index.html',
    '?asset=../index.js',
    '?asset=locale',
    '?asset=probe',
  ]) {
    const r = await route.fetch(new Request('http://dsh.internal/api/subagent-bridge' + query))
    assert.equal(r.status, query === '?asset=probe' ? 200 : 404)
    assert.match(r.headers.get('content-type'), /application\/json/)
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  }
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
