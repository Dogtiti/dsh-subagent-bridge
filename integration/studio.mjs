// Offline browser contract for the single-file DSH client. Nothing here reads a user profile.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import { liveSuite } from './studio-space.mjs'
import { example } from '../ui/features/collaboration/example.ts'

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
    '<style>*{corner-shape:squircle}body{margin:0}main{height:100vh;display:flex}aside{position:fixed;left:-400px}</style><aside><button class="flex hidden">Host control</button></aside><main></main>',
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
    const state = (window.fixture = {
      lang: 'zh', dark: false, empty: false, requests: [], groups, probes: 0, rev: 1, scene: sample, sample,
    })
    const services = {
      locale: {
        getSnapshot: () => ({ active: state.lang }),
        subscribe: (f) => {
          state.notify = f
          return () => {}
        },
      },
      theme: { getTheme: () => ({ active: { mode: state.dark ? 'dark' : 'light' } }) },
      sessions: { list: { getSnapshot: () => ({ ids: state.realProjection ? ['s0', 's1', 's2', 's3'] : ['s0'] }) } },
      workspaces: { list: { getSnapshot: () => ({}) } },
      uiWorkspace: {
        openSession: (id) => {
          state.opened = id
        },
      },
    }
    window.fetch = async (url, options) => {
      if (url.endsWith('=probe')) return Response.json({ enabled: true })
      if (url.endsWith('=rev')) {
        state.probes++
        return Response.json({ rev: 1 })
      }
      if (url.endsWith('=events'))
        return new Response(
          new ReadableStream({
            start(c) {
              state.emit = (active) => c.enqueue(new TextEncoder().encode('data: ' + state.rev++ + ' ' + active + '\n\n'))
              state.emit(0)
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        )
      if (url.startsWith('api/usage-panel?'))
        return Response.json({ configured: true, windows: [{ id: 'weekly', usedPercent: 25 }] })
      const { action, args = {} } = JSON.parse(options.body)
      if (action === 'workflow' && args.action === 'reparse') {
        state.reparse = args
        state.detail = { status: 'awaiting_review', review: { verdict: 'accept', feedback: '14/14' } }
      }
      if (action === 'workflow' && args.action === 'rerun') {
        state.rerun = args
        return Response.json({ workflowId: 'id1' })
      }
      if (action === 'collaboration') state.selected = args.workflowId
      if (action === 'policy') state.scope = args.cwd
      state.requests.push(action)
      if (action === 'codexHooks' && state.hookError)
        return Response.json(state.hookError, { status: 400 })
      const data = state.realProjection && ['board', 'collaboration'].includes(action)
        ? { [action]: await window.spaceRequest(action, args) }
        : {
        projects: { projects },
        models,
        policy: { profile },
        codexHooks: { installed: true },
        board: { workflows: state.cards || workflows, workers: [] },
        workflow: { ...workflows[0], ...state.detail, questions: [], conversations: [{ sessionId: 's0', name: 'API' }] },
        usage: { priced: false, stats: { firstPass: 6, accepted: 8, reviews: 9, revisions: 2, fallbacks: 3,
            recovered: 2, replayHits: 4, compact: { count: 16, fullBytes: 98600, sentBytes: 12800 } }, usage: { groups, today: null, todayUnpriced: 7, currency: 'USD' } },
        collaboration: state.empty
          ? { items: [] }
          : { items: workflows, space: { ...state.scene, sample: false, workflowId: args.workflowId || 'id0' } },
      }
      if (action === 'configure') return Response.json((state.saved = args.profile))
      if (!(action in data)) throw Error('Unexpected call ' + action)
      const headers = { 'x-bridge-rev': String(state.rev - 1) }
      if (args.checkBuild) {
        const build = document.querySelector('[data-studio]').dataset.buildId
        headers['x-bridge-build'] = state.server ?? build
        headers['x-bridge-installed'] = state.installed ?? build
      }
      return Response.json(data[action], { headers })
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
          if (name === 'main') {
            root.render(react.createElement(render))
            state.leave = () => root.render(null)
          }
          if (name === 'sidebar.panellist') {
            const sidebar = dom.createRoot(document.querySelector('aside').appendChild(document.createElement('div')))
            sidebar.render(react.createElement(render, { size: 16 }))
            return () => sidebar.unmount()
          }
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
  await locate('[data-agent]').first().waitFor()
  assert.equal(await locate('aside button').evaluate((el) => getComputedStyle(el).display), 'inline-block')
  assert.equal(await locate('[data-page="space"]').getAttribute('aria-current'), 'page')
  for (const key of ['server', 'installed']) {
    await page.evaluate(key => { window.fixture[key] = 'other-build' }, key)
    await button('刷新').click()
    const warning = page.getByText('插件版本不一致', { exact: false })
    await warning.waitFor()
    await page.evaluate(key => { delete window.fixture[key] }, key)
    await button('刷新').click()
    await warning.waitFor({ state: 'hidden' })
  }
  for (const dark of [false, true]) {
    await appearance('zh', dark)
    for (const [id, selector] of [
      ['space', '[data-agent]'],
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
  // The rounded button mask used to shave off glyphs at both ends of a card title.
  await page.evaluate(() => {
    window.fixture.cards = ['RC.3 卡内答题与返工验收', 'PR #11 整体独立评审'].map((name, i) => ({
      workflowId: 'id' + i, createdAt: Date.now(), status: 'blocked', lane: 'blocked',
      root: 'studio-check', models: [], agents: [],
      goal: name + ' · 缓存命中率报告。只在当前测试目录内作业，核对真实用量与原始数据，确认所有边界条件和验收结果。',
      issue: 'Unexpected non-whitespace character after JSON at position 1995. ' + 'weekly.test.mjs/'.repeat(6),
    }))
  })
  await nav('tasks')
  const cards = locate('article')
  await cards.nth(1).waitFor()
  for (const width of [1000, 420]) {
    await page.setViewportSize({ width, height: 820 })
    await appearance('zh', width === 420)
    assert.ok(await cards.evaluateAll((items, width) => {
      const boxes = items.map(el => el.getBoundingClientRect())
      return (boxes[0].top === boxes[1].top) === (width === 1000) && items.every(el => {
        const heading = el.querySelector('button')
        const style = getComputedStyle(heading)
        return parseFloat(style.borderTopLeftRadius) === 0 && el.scrollWidth <= el.clientWidth + 1 &&
          [heading, el.querySelector('p')].every(node => getComputedStyle(node).webkitLineClamp === 'none' &&
            node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1)
      })
    }, width))
    await shot('task-cards-' + width)
  }
  await page.evaluate(() => { delete window.fixture.cards })
  await appearance('zh', false)
  await page.setViewportSize({ width: 996, height: 760 })
  await nav('roles')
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
  assert.equal(await dialog.locator('h2').textContent(), '优化搜索结果排序')
  assert.equal(await dialog.locator('details').count(), 0)
  await button('取消编排').click()
  await button('确认').waitFor()
  await escape()
  await button('确认').waitFor({ state: 'hidden' })
  assert.equal(await dialog.count(), 1)
  await button('API').click()
  assert.equal(await page.evaluate(() => window.fixture.opened), 's0')
  await page.mouse.click(12, 240)
  await dialog.waitFor({ state: 'hidden' })
  for (const [lang, dark, width] of [['zh', false, 1100], ['en', true, 1000], ['zh', true, 420]]) {
    await page.setViewportSize({ width, height: 760 })
    await appearance(lang, dark)
    await nav('usage')
    await page.getByText(/75% .*6.8/).waitFor()
    await shot('quality-' + lang + '-' + width)
    await nav('tasks')
    await page.evaluate(stale => {
      const repo = stale ? 'example/' + 'long-repo-'.repeat(10) : 'example/search'
      const base = 'https://github.com/' + repo
      const head = 'fb8740b1'.repeat(5)
      window.fixture.detail = {
        goal: window.fixture.lang === 'en' ? 'Verify search ranking' : '优化搜索结果排序',
        status: 'blocked', canRetryReview: true, scopeWarnings: ['scopeMissing'],
        diagnostic: { code: stale ? 'reviewEvidence' : 'reviewFormat' },
        evidence: { repo, pr: 42, head, ci: 'success',
          pullUrl: base + '/pull/42', commitUrl: base + '/commit/' + head, runUrl: base + '/actions/runs/88',
          observedAt: Date.UTC(2026, 11, 20, 9), stale },
      }
    }, width === 420)
    await locate('article button').first().click()
    const link = dialog.locator('a[href$="/actions/runs/88"]')
    await link.waitFor()
    await dialog.getByText(lang === 'zh' ? /宿主未提供独立工具过滤/ : /Per-agent tool filtering unavailable/).waitFor()
    await dialog.getByText(width === 420 ? /补做缺失的检查/ : lang === 'zh' ? /仅补交一次结论/ : /one corrected verdict/).waitFor()
    assert.equal(await link.textContent(), width === 420 ? '记录已过期' : lang === 'zh' ? 'CI 通过' : 'CI passed')
    const copy = button(lang === 'zh' ? '复制只读查询指令' : 'Copy read-only query')
    assert.equal(await copy.getAttribute('aria-description'), 'dsh_workflow({"workflowId":"id0","action":"status"})')
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1))
    await shot('recovery-' + lang + '-' + width)
    if (lang === 'en') {
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async text => { window.fixture.copied = text } }, configurable: true,
      }))
      await copy.click()
      await button('Copied').waitFor()
      assert.equal(await page.evaluate(() => window.fixture.copied), 'dsh_workflow({"workflowId":"id0","action":"status"})')
      await page.evaluate(() => { delete navigator.clipboard })
    } else {
      await copy.click()
      await dialog.locator('code').filter({ hasText: 'dsh_workflow' }).waitFor()
    }
    await escape()
    await dialog.waitFor({ state: 'hidden' })
  }
  await page.setViewportSize({ width: 996, height: 760 })
  await appearance('zh', false)
  // A workflow goal can contain the entire assignment. Keep it accessible as
  // plain text without pushing the outcome below the fold.
  const goal = '缓存命中率与用量边界验收（联测合并）。仅在当前独立测试目录内完成。\n' +
    'stats.mjs 导出 summarize(rows)。'.repeat(12) + '\n<img src="x"> **text**'
  for (const [detail, heading] of [
    [{ goal }, '缓存命中率与用量边界验收（联测合并）'],
    [{ goal: 'Check stats.mjs in v1.1.0. Run the full suite.' }, 'Check stats.mjs in v1.1.0'],
    [{ goal, title: 'Custom title' }, 'Custom title'],
    [{ goal: '长'.repeat(200) }, '长'.repeat(32) + '…'],
  ]) {
    await page.evaluate(detail => { window.fixture.detail = { ...detail, result: '**验收通过**' } }, detail)
    await locate('article button').first().click()
    const label = dialog.locator('h2')
    const summary = dialog.locator('summary')
    const original = dialog.locator('details p')
    await summary.waitFor()
    assert.equal(await label.textContent(), heading)
    assert.ok(await label.evaluate(el => el.clientHeight > 0 && el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) * 2 + 1))
    assert.equal(await original.isVisible(), false)
    assert.ok(await dialog.locator('[data-markdown] strong').evaluate(el => el.getBoundingClientRect().bottom < innerHeight))
    await summary.click()
    assert.equal(await original.textContent(), detail.goal)
    assert.equal(await original.locator('img, strong').count(), 0)
    assert.equal(await original.evaluate(el => getComputedStyle(el).fontWeight), '400')
    await appearance('en', true)
    await dialog.getByText('Original instructions', { exact: true }).waitFor()
    await summary.press('Enter')
    assert.equal(await original.isVisible(), false)
    await appearance('zh', false)
    await escape()
    await dialog.waitFor({ state: 'hidden' })
  }
  // The offline host has no Markdown module. Exercise the safe drawer fallback.
  const result = [
    '**范围**：`a..b`',
    '- 一项\n- 二项',
    '行内 `<div>`',
    '![图片](https://example.invalid/a.png)',
    '<img src="x">',
    'x'.repeat(240),
  ].join('\n\n')
  for (const detail of [
    { result },
    { review: { verdict: 'revise', feedback: '**反馈**：`cache.ts`\n\n- 复核' } },
  ]) {
    await page.evaluate((detail) => { window.fixture.detail = detail }, detail)
    await locate('article button').first().click()
    const body = dialog.locator('[data-markdown="fallback"]')
    await body.locator('strong', { hasText: detail.result ? '范围' : '反馈' }).waitFor()
    await body.locator('code', { hasText: detail.result ? 'a..b' : 'cache.ts' }).waitFor()
    await body.locator('li', { hasText: detail.result ? '二项' : '复核' }).waitFor()
    if (detail.result) await body.locator('code', { hasText: '<div>' }).waitFor()
    assert.equal(await body.locator('img, iframe, script, style').count(), 0)
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await escape()
    await dialog.waitFor({ state: 'hidden' })
  }
  // A single-line review should remain readable without changing the evidence.
  const feedback = [
    '文件：weekly.mjs（第 23-24 行）及 weekly.test.mjs（第 15-32、98-100 行）。',
    '展示字符串被解析后再与阈值比较（`Number.parseFloat(rate) >= WEEKLY_TARGET_PERCENT`），导致临界值判断错误。',
    '已观察到的情况：395 completed / 99 failed = 79.9595%，展示为 80.0%，但 metTarget 为 true；',
    '794/199 和 795/199 也在原始值低于目标时返回 true。',
    '修正方案：使用原始计数计算达标情况，保留现有展示格式。',
    '另请注意：已验证 `node --check weekly.mjs` 以及 `node --test rate.test.mjs weekly.test.mjs`。',
  ].join('')
  await page.evaluate((feedback) => {
    window.fixture.detail = { status: 'awaiting_review', review: { verdict: 'revise', feedback } }
  }, feedback)
  await locate('article button').first().click()
  const review = dialog.locator('[data-result="review"] [data-markdown]')
  await review.locator('code').first().waitFor()
  assert.equal(await review.textContent(), feedback.replaceAll('`', ''))
  assert.ok(await review.locator('p').count() >= 5)
  for (const [width, dark] of [[1232, false], [420, true]]) {
    await page.setViewportSize({ width, height: 880 })
    await appearance('zh', dark)
    assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await review.locator('code').evaluateAll(nodes => nodes.every(el => el.getClientRects().length === 1)))
    await review.evaluate(el => el.parentElement.scrollIntoView({ block: 'start' }))
    await shot('review-' + (dark ? 'dark' : 'light'))
  }
  await escape()
  await dialog.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 996, height: 760 })
  await appearance('zh', false)
  await page.evaluate(() => {
    window.fixture.detail = { status: 'blocked', issue: 'Invalid JSON', reparseOperationId: 'review-1' }
  })
  await locate('article button').first().click()
  await button('重新解析审查回执').click()
  await dialog.getByText('独立审查通过').waitFor()
  assert.deepEqual(await page.evaluate(() => window.fixture.reparse),
    { workflowId: 'id0', action: 'reparse', operationId: 'review-1' })
  assert.equal(await button('重新解析审查回执').count(), 0)
  await escape()
  await dialog.waitFor({ state: 'hidden' })
  // A rerun is a newly confirmed dispatch. Escape must leave the old run intact.
  await page.evaluate(() => { window.fixture.detail = { status: 'cancelled', canRerun: true } })
  await locate('article button').first().click()
  await button('重新执行').click()
  await button('确认').waitFor()
  await escape()
  assert.equal(await page.evaluate(() => window.fixture.rerun), undefined)
  await button('重新执行').click()
  await button('确认').click()
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.fixture.selected === 'id1')
  assert.deepEqual(await page.evaluate(() => window.fixture.rerun), { workflowId: 'id0', action: 'rerun', confirm: true })
  await page.evaluate(() => { delete window.fixture.detail })
  await nav('roles')
  await button('Codex Hook').hover()
  await locate('[role=tooltip]').waitFor()
  await button('Codex Hook').click()
  await page.evaluate(() => {
    window.fixture.hookError = { code: 'hookNode', params: [22], error: 'Standalone Node.js 22 missing' }
  })
  await button('检查状态').click()
  await dialog.getByText(/请安装 Node.js 22/).waitFor()
  const hookCount = () => page.evaluate(() => window.fixture.requests.filter(action => action === 'codexHooks').length)
  const attempts = await hookCount()
  await appearance('en', true)
  await dialog.getByText('Standalone Node.js 22 missing').waitFor()
  await appearance('zh', false)
  await dialog.getByText(/请安装 Node.js 22/).waitFor()
  assert.equal(await hookCount(), attempts, 'language changes must not repeat a hook request')
  await page.evaluate(() => { delete window.fixture.hookError })
  await button('检查状态').click()
  await dialog.getByText('已写入').waitFor()
  await escape()
  await locate('aside button').focus()
  await page.keyboard.press('Control+k')
  assert.equal(await dialog.count(), 0, 'leave host shortcuts alone')
  await nodes.first().focus()
  await page.keyboard.press('Control+k')
  await dialog.getByRole('combobox').fill('deepseek')
  await page.keyboard.press('Enter')
  await dialog.locator('span[title="cloud/deepseek-pro"]').waitFor()
  await escape()
  await locate('[data-role="coding"]').click()
  await dialog.getByRole('button', { name: /备用模型/ }).click()
  await dialog.getByRole('combobox').fill('kimi')
  await page.keyboard.press('Enter')
  await dialog.getByRole('status').filter({ hasText: '主池' }).waitFor()
  assert.ok(await button('应用').isDisabled())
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
  for (const name of ['增加并发上限', '降低并发上限', '增加返工次数', '减少返工次数'])
    await button(name).waitFor()
  await dialog.getByRole('switch').first().click()
  await escape()
  await button('全部项目').click()
  await dialog.getByRole('combobox').fill('beta')
  assert.ok(await button('读取配置').isDisabled(), 'a search fragment is not a project path')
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
  await page.keyboard.press('Enter')
  await button('manual').waitFor()
  assert.equal(await page.evaluate(() => window.fixture.scope), '/work/manual')
  await nav('usage')
  assert.equal(await page.getByText(/USD|未计价/).count(), 0)
  const quota = page.locator('[data-quota]')
  await quota.waitFor()
  assert.equal(await quota.evaluate(el => getComputedStyle(el).marginTop), '22px', 'separate quota from usage rows')
  await button('查询额度').click()
  await page.getByText(/75.0%/).waitFor()
  await page.evaluate(() => (window.fixture.groups[0].totalTokens = 21000))
  await button('刷新').click()
  await page.getByText('35,900 Token').waitFor()
  assert.match(await button('供应商').innerText(), /opencode-go/)
  await page.evaluate(() => window.fixture.groups.pop())
  await button('刷新').click()
  await page.getByText('21,000 Token').waitFor()
  assert.match(await button('供应商').innerText(), /zai/)
  assert.equal(await page.getByText(/75.0%/).count(), 0, 'do not reuse quota for a different provider')
  await button('供应商').click()
  await option(popup, 'zai').click()
  await button('查询额度').click()
  await page.getByText(/75.0%/).waitFor()
  await appearance('en', true)
  await button('Check quota').waitFor()
  await page.getByText('21,000 tokens').waitFor()
  await page.evaluate(() => {
    const { sample } = window.fixture
    window.fixture.scene = {
      ...sample, events: sample.events.slice(0, 1), status: 'pending',
      agents: sample.agents.map((a) => ({ ...a, status: 'pending' })),
    }
  })
  await nav('space')
  await locate('button[aria-label="Orbit"]').click({ position: { x: 6, y: 6 } })
  await locate('[data-member="0"][data-state="pending"]').waitFor()
  await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const counts = (window.fixture.counts = { measures: 0, listeners: 0 })
    const canvas = document.querySelector('main canvas')
    const ctx = canvas.getContext('2d')
    const drawText = ctx.fillText.bind(ctx)
    window.fixture.transfers = 0
    ctx.fillText = (text, ...args) => {
      if (text === 'search.ts') window.fixture.transfers++
      return drawText(text, ...args)
    }
    const bounds = canvas.getBoundingClientRect.bind(canvas)
    canvas.getBoundingClientRect = () => {
      counts.measures++
      return bounds()
    }
    const add = document.addEventListener.bind(document)
    document.addEventListener = (name, ...args) => {
      if (name === 'visibilitychange') counts.listeners++
      return add(name, ...args)
    }
  })
  // An incoming transfer must animate even when the layout stays identical.
  await page.evaluate(() => {
    const { sample, scene, emit } = window.fixture
    scene.events.push(sample.events[1])
    scene.status = scene.agents[0].status = 'running'
    emit(1)
  })
  await page.waitForFunction(() => window.fixture.transfers > 1)
  await page.evaluate(() => {
    window.fixture.scene = window.fixture.sample
    window.fixture.emit(0)
  })
  await locate('[data-member="0"][data-state="completed"]').waitFor()
  const canvasSize = () => locate('main canvas').evaluate((el) => [el.clientWidth, el.clientHeight])
  const sizeBeforeInspection = await canvasSize()
  await locate('[data-member="0"]').click()
  await locate('[data-inspect]').waitFor()
  const [width, height] = await canvasSize()
  assert.ok(width < sizeBeforeInspection[0] && width > 620 && width < 680)
  assert.equal(height, sizeBeforeInspection[1])
  assert.equal(await button('Open conversation').count(), 0)
  await locate('[data-inspect]').getByText('Completed on first round').waitFor()
  await locate('[data-member="1"]').click()
  await locate('[data-inspect]').getByText('Revisions · 1').waitFor()
  await shot('02-history-en')
  assert.equal(await dialog.count(), 0)
  await escape()
  await page.waitForFunction((w) => document.querySelector('main canvas').clientWidth === w, sizeBeforeInspection[0])
  // Opening and closing the rail resizes the canvas. Playback itself must not remeasure per cue.
  await button('Replay').click()
  await button('Pause').click()
  await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    window.fixture.counts.measures = 0
  })
  const slider = locate('main input[type=range]')
  const seek = (ms) => slider.evaluate((el, ms) => {
    el.valueAsNumber = ms < 0 ? Number(el.max) + ms : ms
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, ms)
  await seek(510)
  const badge = (id, state) =>
    locate('[data-member="' + id + '"][data-state="' + state + '"]').evaluate(
      (el) => getComputedStyle(el.firstElementChild).backgroundImage,
    )
  assert.equal(await badge(0, 'running'), 'none')
  assert.match(await badge(1, 'pending'), /radial-gradient/)
  await seek(-150)
  await button('Play').click()
  await button('Replay from start').waitFor()
  await page.getByText('Replay finished').waitFor()
  await button('Replay from start').click()
  await button('Pause').waitFor()
  assert.ok(await slider.evaluate((el) => el.valueAsNumber < Number(el.max) / 2))
  assert.deepEqual(await page.evaluate(() => window.fixture.counts), { measures: 0, listeners: 0 })
  await liveSuite({ page, nav, shot, appearance, button, locate, escape, feedback })
  await appearance('en',true)
  await page.evaluate(() => (window.fixture.empty = true))
  await nav('tasks')
  await nav('space')
  await button('Play sample workflow').waitFor()
  const requests = await page.evaluate(() => window.fixture.requests.length)
  await button('Play sample workflow').click()
  await locate('[data-member="0"]').waitFor()
  assert.equal(await page.evaluate(() => window.fixture.requests.length), requests)
  assert.equal(await locate('main select, main datalist, main iframe').count(), 0)
  await page.evaluate(() => window.fixture.leave())
  await locate('[data-studio]').waitFor({ state: 'detached' })
  const probes = await page.evaluate(() => window.fixture.probes)
  await page.evaluate(() => window.fixture.emit(1))
  await locate('aside i').waitFor({ state: 'attached' })
  await page.evaluate(() => window.fixture.emit(0))
  await locate('aside i').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.fixture.probes), probes)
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
