// Offline browser contract for the single-file DSH client. Nothing here reads a user profile.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import { example } from '../ui/example.js'

const { STUDIO_SHOTS, DSH_REACT_DIR, BRIDGE_PACKAGE } = process.env
const client = BRIDGE_PACKAGE ? join(BRIDGE_PACKAGE, 'client.js') : 'dist/client.js'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 996, height: 760 }, offline: true })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e)
    console.error(e)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text())
  })
  if (STUDIO_SHOTS) await mkdir(STUDIO_SHOTS, { recursive: true })
  async function shot(name) {
    if (STUDIO_SHOTS) await page.waitForTimeout(190)
    if (STUDIO_SHOTS) await page.screenshot({ path: join(STUDIO_SHOTS, name + '.png') })
  }
  await page.setContent(
    '<style>body{margin:0}main{height:100vh;display:flex}aside{position:fixed;left:-400px}</style><aside><button class="flex hidden">Host control</button></aside><main></main>',
  )
  await page.evaluate(() => {
    window.modules = {}
    window.__ModuleLoader__ = {
      load({ chunk, factory }) {
        window.modules[chunk ? './' + chunk : 'bridge'] = factory((id) => {
          if (!window.modules[id]) throw Error('Unexpected import ' + id)
          return window.modules[id]
        })
      },
    }
  })
  if (DSH_REACT_DIR) {
    for (const part of ['rolldown-runtime', 'react', 'react-dom', 'react-jsx-runtime', 'react-dom-client']) {
      const file = 'client.' + part + '.js'
      await page.addScriptTag({ content: await readFile(join(DSH_REACT_DIR, file), 'utf8') })
      await page.evaluate(
        ({ file, part }) => {
          const id = part.replace('-jsx-runtime', '/jsx-runtime').replace('-client', '/client')
          window.modules[id] = window.modules['./' + file]
        },
        { file, part },
      )
    }
  } else {
    const { output } = await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'test-host',
          resolveId: (id) => (id === 'host.js' ? id : null),
          load: (id) =>
            id === 'host.js'
              ? ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']
                  .map(
                    (mod, i) =>
                      'import * as m' + i + ' from "' + mod + '";window.modules["' + mod + '"]=m' + i,
                  )
                  .join('\n')
              : null,
        },
      ],
      build: { write: false, rollupOptions: { input: 'host.js', output: { format: 'iife' } } },
    })
    await page.addScriptTag({ content: output[0].code })
  }
  await page.addScriptTag({ content: await readFile(client, 'utf8') })
  await page.evaluate((sample) => {
    const { react, 'react-dom/client': dom, bridge } = window.modules
    const root = dom.createRoot(document.querySelector('main'))
    const projects = ['/work/alpha/studio', '/work/beta/studio', '/work/ops']
    const models = ['cloud/deepseek-flash', 'cloud/deepseek-pro', 'local/kimi']
    const profile = {
      planner: 'caller',
      mode: 'manual',
      executor: models[0],
      routes: {},
      concurrency: 3,
      maxRevisions: 2,
      independentReview: true,
      escalate: false,
    }
    const workflows = ['优化搜索结果排序', '验证搜索缓存', '修复同步状态提示'].map((goal, i) => ({
      goal,
      workflowId: 'id' + i,
      createdAt: Date.now() - i * 3600000,
      status: i ? 'completed' : 'running',
      lane: i ? 'completed' : 'running',
      root: projects[i],
      models: [models[i]],
      agents: sample.agents.map((a) => ({ ...a, name: a.name || 'Review' })),
    }))
    const groups = ['zai/glm', 'opencode-go/kimi'].map((model, i) => ({
      model,
      root: projects[i],
      cacheReadTokens: 6500 + i * 5000,
      cacheWriteTokens: 200,
      inputTokens: 1100,
      outputTokens: 2100,
      count: 3 + i,
      totalTokens: 9900 + i * 5000,
      durationMs: 25000 + i * 14000,
      unpriced: 3 + i,
    }))
    const state = (window.fixture = { lang: 'zh', dark: false, empty: false, requests: [] })
    const services = {
      locale: {
        getSnapshot: () => ({ active: state.lang }),
        subscribe: (f) => {
          state.notify = f
          return () => {}
        },
      },
      theme: { getTheme: () => ({ active: { mode: state.dark ? 'dark' : 'light' } }) },
      sessions: { list: { getSnapshot: () => ({ ids: ['s0'] }) } },
      workspaces: { list: { getSnapshot: () => ({}) } },
      uiWorkspace: {
        openSession: (id) => {
          state.opened = id
        },
      },
    }
    window.fetch = async (url, options) => {
      if (url.endsWith('=probe')) return Response.json({ enabled: true })
      if (url.endsWith('=rev')) return Response.json({ rev: 1 })
      if (url.endsWith('=events'))
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('data: 1\n\n'))
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        )
      if (url.startsWith('api/usage-panel?'))
        return Response.json({ configured: true, windows: [{ id: 'weekly', usedPercent: 25 }] })
      const { action, args = {} } = JSON.parse(options.body)
      state.requests.push(action)
      const data = {
        projects: { projects },
        models,
        policy: { profile },
        codexHooks: { installed: true },
        board: { workflows, workers: [] },
        workflow: { ...workflows[0], questions: [], conversations: [{ sessionId: 's0', name: 'API' }] },
        usage: { priced: false, usage: { groups, today: null, todayUnpriced: 7, currency: 'USD' } },
        collaboration: state.empty
          ? { items: [] }
          : { items: workflows, space: { ...sample, sample: false, workflowId: args.workflowId || 'id0' } },
      }
      if (action === 'configure') return Response.json((state.saved = args.profile))
      if (!(action in data)) throw Error('Unexpected call ' + action)
      return Response.json(data[action], { headers: { 'x-bridge-rev': '1' } })
    }
    bridge.apply({
      get: (name) => services[name],
      on: () => () => {},
      effect: (fn) => {
        state.dispose = fn()
      },
      slots: {
        inject: (_, fn) => fn(),
        register: ({ name }, render) => {
          if (name === 'main') root.render(react.createElement(render))
          return () => {
            if (name === 'main') root.unmount()
          }
        },
      },
    })
  }, example())
  const locate = (selector) => page.locator(selector)
  const nav = (id) => locate('[data-page="' + id + '"]').click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = locate('dialog:visible')
  const popup = locate('[popover]:popover-open')
  const option = (scope, name) => scope.getByRole('option').filter({ hasText: name }).first()
  const escape = () => page.keyboard.press('Escape')
  const nodes = locate('[data-role]')
  const boxes = () =>
    nodes.evaluateAll((items) =>
      items.map((node) => {
        const { x, y, width, height } = node.firstElementChild.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )
  const appearance = (lang, dark) =>
    page.evaluate(
      ({ lang, dark }) => {
        Object.assign(window.fixture, { lang, dark })
        window.fixture.notify()
      },
      { lang, dark },
    )
  await locate('[data-member="0"]').waitFor()
  assert.equal(await locate('aside button').evaluate((el) => getComputedStyle(el).display), 'inline-block')
  assert.equal(await locate('[data-page="space"]').getAttribute('aria-current'), 'page')
  for (const dark of [false, true]) {
    await appearance('zh', dark)
    for (const [id, selector] of [
      ['space', '[data-member="0"]'],
      ['roles', '[data-role="ui"]'],
      ['usage', 'time'],
      ['tasks', 'article'],
    ]) {
      await nav(id)
      await locate(selector).first().waitFor()
      assert.equal(await locate('[data-page="' + id + '"]').getAttribute('aria-current'), 'page')
      assert.equal(await locate('[data-studio]').getAttribute('data-theme'), dark ? 'dark' : 'light')
      await shot(id + (dark ? '-dark' : '-light'))
    }
  }
  await appearance('zh', false)
  await nav('roles')
  await nodes.first().waitFor()
  // A background headless window can emit pointerover without setting :hover.
  // Force the state as well, so a sizing rule fails this test on any runner.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-role]' })
  for (const width of [996, 560, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.mouse.move(0, 0)
    const baseline = await boxes()
    assert.equal(baseline.length, 8)
    for (let i = 0; i < 8; i++) {
      await nodes.nth(i).hover()
      await cdp.send('CSS.forcePseudoState', { nodeId: nodeIds[i], forcedPseudoClasses: ['hover'] })
      assert.deepEqual(await boxes(), baseline, 'hover ' + width + ' / ' + i)
      await cdp.send('CSS.forcePseudoState', { nodeId: nodeIds[i], forcedPseudoClasses: [] })
      await nodes.nth(i).focus()
      assert.deepEqual(await boxes(), baseline, 'focus ' + width + ' / ' + i)
    }
    if (width === 560) await shot('narrow')
  }
  await cdp.detach()
  console.log('Stable topology at three widths')
  await page.setViewportSize({ width: 996, height: 760 })
  await nav('tasks')
  await button('按项目筛选').click()
  await popup.getByRole('combobox').fill('studio')
  await shot('projects')
  assert.equal(await popup.getByRole('option').count(), 2)
  assert.equal(await popup.evaluate((el) => el.closest('[data-studio]') !== null), true)
  assert.equal(await locate('aside').evaluate((el) => el.getAttributeNames().length), 0)
  await popup.getByRole('combobox').fill('beta')
  await page.keyboard.press('Enter')
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await locate('time').count(), 1)
  await button('按项目筛选').click()
  await option(popup, '全部项目').click()
  await locate('article').waitFor()
  await locate('article button').first().click()
  await dialog.waitFor()
  await button('取消编排').click()
  await button('确认').waitFor()
  await escape()
  await button('确认').waitFor({ state: 'hidden' })
  assert.equal(await dialog.count(), 1)
  await button('API').click()
  assert.equal(await page.evaluate(() => window.fixture.opened), 's0')
  await page.mouse.click(12, 240)
  await dialog.waitFor({ state: 'hidden' })
  await nav('roles')
  await button('Codex Hook').hover()
  await locate('[role=tooltip]').waitFor()
  await button('Codex Hook').click()
  await button('检查状态').click()
  await escape()
  await locate('[data-role="execution"]').click()
  await dialog.getByRole('combobox').fill('kimi')
  await page.keyboard.press('Enter')
  await button('推理强度').first().click()
  await option(popup, '高').click()
  await button('分配方式').click()
  await option(popup, '随机分配').click()
  await dialog.getByRole('button', { name: /备用模型/ }).click()
  await dialog.getByRole('combobox').fill('custom/new-model')
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: /执行模型/ }).click()
  await shot('pool')
  await button('应用').click()
  await button('执行规则').click()
  await dialog.getByRole('switch').first().click()
  await escape()
  await button('全部项目').click()
  await option(dialog, 'beta').click()
  await button('读取配置').click()
  await button('确认').waitFor()
  await escape()
  await escape()
  await button('保存分工').click()
  await page.waitForFunction(() => window.fixture.saved)
  const saved = await page.evaluate(() => window.fixture.saved)
  assert.equal(saved.executor.pool[0].reasoningEffort, 'high')
  assert.equal(saved.executor.pool[1].model, 'local/kimi')
  assert.equal(saved.executor.fallback[0].model, 'custom/new-model')
  assert.equal(saved.executor.strategy, 'random')
  assert.equal(saved.independentReview, false)
  await button('全部项目').click()
  await option(dialog, 'alpha').click()
  await button('读取配置').click()
  await button('studio').waitFor()
  await button('studio').click()
  await dialog.getByRole('combobox').fill('/work/manual')
  await button('读取配置').click()
  await button('manual').waitFor()
  await nav('usage')
  assert.equal(await page.getByText(/USD|未计价/).count(), 0)
  await button('供应商').click()
  await option(popup, 'zai').click()
  await button('查询额度').click()
  await page.getByText(/75.0%/).waitFor()
  await appearance('en', true)
  await button('Check quota').waitFor()
  await nav('space')
  await locate('[data-member="0"]').click()
  await dialog.waitFor()
  await escape()
  await page.evaluate(() => (window.fixture.empty = true))
  await nav('tasks')
  await nav('space')
  await button('Play sample workflow').waitFor()
  const requests = await page.evaluate(() => window.fixture.requests.length)
  await button('Play sample workflow').click()
  await locate('[data-member="0"]').waitFor()
  assert.equal(await page.evaluate(() => window.fixture.requests.length), requests)
  assert.equal(await locate('main select, main datalist, main iframe').count(), 0)
  await page.evaluate(() => window.fixture.dispose())
  assert.equal(await locate('style[data-plugin],main > *, [popover]').count(), 0)
  assert.equal(await page.locator('aside').evaluate((el) => el.getAttributeNames().length), 0)
  assert.deepEqual(errors, [])
  console.log('Studio controls, navigation, session, language, sample and disposal passed')
} catch (error) {
  if (STUDIO_SHOTS)
    await browser
      .contexts()[0]
      .pages()[0]
      .screenshot({ path: join(STUDIO_SHOTS, 'failure.png') })
      .catch(() => {})
  throw error
} finally {
  await browser.close()
}
