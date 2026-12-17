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
  const route = dashboardRoute(ctx, { listWorkers: () => [], workflow: () => [], usage: () => ({}) })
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
  const app = await readFile(new URL('../panel/app.js', import.meta.url), 'utf8')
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

test('the DSH entry tracks the document language, updates the link and releases its observer', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const root = { lang: 'zh-CN' }
  let watch,
    disconnected,
    entry,
    current,
    index = 0
  const effects = []
  const react = {
    createElement(type, props, label) {
      return typeof type === 'function' ? type() : { ...props, label }
    },
    useState(init) {
      if (index++ === 0) return [true, () => {}]
      return [
        current ?? init(),
        (v) => {
          current = v
        },
      ]
    },
    useEffect(fn) {
      effects.push(fn)
    },
  }
  const slots = {
    inject(name, fn) {
      fn()
    },
    register(opts, fn) {
      entry = () => {
        index = 0
        return fn()
      }
    },
  }
  const loader = {
    load(spec) {
      spec.factory(() => react).apply({ slots })
    },
  }
  runInNewContext(source, {
    window: { __ModuleLoader__: loader },
    document: { documentElement: root },
    navigator: { language: 'en-US' },
    MutationObserver: class {
      constructor(fn) {
        watch = fn
      }
      observe(target, opts) {
        assert.equal(target, root)
        assert.equal(opts.attributeFilter[0], 'lang')
      }
      disconnect() {
        disconnected = true
      }
    },
  })
  assert.equal(entry().label, '任务')
  const dispose = effects[0]()
  root.lang = 'en'
  watch()
  const link = entry()
  assert.equal(link.href, 'api/subagent-bridge?lang=en')
  assert.equal(link.label, 'Tasks')
  root.lang = 'zh-Hans'
  watch()
  assert.equal(entry().href, 'api/subagent-bridge?lang=zh')
  dispose()
  assert.equal(disconnected, true)
})
