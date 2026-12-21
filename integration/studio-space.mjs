// Scripted DSH events in a disposable, in-memory host. Use the production
// projection and caller API. No user sessions, inference or network.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.env.BRIDGE_PACKAGE ?? '.'
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
const modules = pkg.files.find((path) => path.endsWith('/**/*.js')).split('/')[0]
const plugin = (file) => import(pathToFileURL(resolve(root, modules, 'server', file)))
const { createBridge } = await plugin('api.js')
const { dashboardRoute } = await plugin('dashboard.js')
const { attachQuestionAnswerer } = await plugin('questions.js')
const { DEFAULTS } = await plugin('settings.js')
const { refresh } = await plugin('tracking.js')

function fixture() {
  const sessions = new Map(),
    agents = new Map()
  const ctx = { get: (key) => ({ sessions, agents })[key] }
  const { state, api } = createBridge(ctx, {}, { ...DEFAULTS, workersFile: '' })
  const flow = {
    id: 'search-flow',
    planner: 'caller',
    orchestrated: true,
    status: 'running',
    stage: 'execute',
    tasks: [],
    goal: '搜索结果高亮与键盘导航',
    revisions: 0,
    reviews: [],
    createdAt: Date.now() - 120000,
    cwd: '/work/ops',
  }
  state.workflows.set(flow.id, flow)
  state.reconcile = undefined
  const route = dashboardRoute(ctx, api, undefined, state)
  const start = flow.createdAt
  let n = 0
  function turn(name, type, file, model, seconds, tokens, deps = [], control = false) {
    const id = 's' + n++,
      events = []
    const worker = control ? 'run_' + flow.id.slice(0, 12) + '_' + name : name
    const job = {
      name,
      worker,
      type,
      operationId: id,
      dependsOn: deps,
      files: file ? [file] : [],
      status: 'running',
    }
    const op = {
      workflowId: flow.id,
      taskName: worker,
      sessionId: id,
      operationId: id,
      seqStart: 0,
      root: flow.cwd,
      startedAt: start + seconds * 1000,
      status: 'accepted',
    }
    const session = {
      id,
      get seq() {
        return events.length
      },
      snapshotEvents: () => events,
    }
    sessions.set(id, session)
    const agent = {
      id,
      ctx: {
        on: (_, fn) => {
          agent.ask = fn
        },
      },
    }
    agents.set(id, agent)
    state.owned.add(id)
    state.workers.set(worker, { sessionId: id, operationId: id, status: 'open', workflowId: flow.id })
    state.operations.set(id, op)
    if (control) flow.control = job
    else flow.tasks.push(job)
    attachQuestionAnswerer(state, agent, ctx)
    const emit = (type, data) => events.push({ seq: events.length + 1, type, data })
    emit('user/message', {})
    emit('request/context', { provider: 'test', model })
    emit('assistant/message', { usage: { totalTokens: tokens } })
    const tool = (name, path, done = true) => {
      const callId = String(events.length)
      const args = name === 'bash' ? { command: path } : { file_path: path }
      emit('tool/call', { name, callId, arguments: JSON.stringify(args) })
      if (done) emit('tool/result', { callId, exitCode: 0 })
      return callId
    }
    return {
      op,
      job,
      agent,
      emit,
      tool,
      finish: (seconds) => {
        emit('turn/end', { reason: { kind: 'completed' } })
        refresh(ctx, state, DEFAULTS, op)
        op.endedAt = start + seconds * 1000
        op.durationMs = op.endedAt - op.startedAt
        job.status = 'completed'
      },
    }
  }
  const core = turn('search-core', 'coding', 'src/search.ts', 'DeepSeek Flash', 1, 6212)
  core.tool('read', 'src/tokenize.ts')
  core.tool('grep', 'src/search')
  core.tool('edit', 'src/search.ts')
  core.tool('bash', 'node --test search.test.js')
  core.finish(46)
  const ui = turn('highlight', 'ui', 'ui/Result.tsx', 'Kimi K3', 48, 3486, ['search-core'])
  ui.tool('read', 'src/search.ts')
  ui.tool('read', 'ui/Result.tsx')
  ui.tool('edit', 'ui/Result.tsx')
  const keys = turn('shortcuts', 'ui', 'ui/Keys.ts', 'DeepSeek Pro', 50, 2568, ['search-core'])
  keys.tool('grep', 'ui/hooks')
  keys.tool('read', 'ui/Keys.ts')
  keys.tool('edit', 'ui/Keys.ts')
  const check = keys.tool('bash', 'npm run typecheck', false)
  const questions = [
    {
      id: 'match',
      question: '多处命中时，高亮哪些匹配项？',
      options: [{ label: '全部命中' }, { label: '仅首个' }],
    },
  ]
  const ask = (batch) => {
    ui.emit('tool/call', {
      name: 'ask_user_question',
      callId: 'question',
      arguments: JSON.stringify({ questions: batch }),
    })
    ui.job.pendingQuestion = { questions: batch }
    return ui.agent.ask({ agent: ui.agent, questions: batch })
  }
  const first = ask(questions)
  const respond = () => {
    ui.emit('tool/result', { callId: 'question' })
    delete ui.job.pendingQuestion
  }
  const post = async (action, args) => {
    const res = await route.fetch(
      new Request('http://dsh.internal/api/subagent-bridge', {
        method: 'POST',
        headers: { 'x-bridge-panel': '1' },
        body: JSON.stringify({ action, args }),
      }),
    )
    assert.equal(res.status, 200)
    if (args.checkBuild) {
      assert.equal(res.headers.get('x-bridge-build'), pkg.bridgeBuildId ?? 'bridge-source')
      assert.equal(res.headers.get('x-bridge-installed'), pkg.bridgeBuildId ?? 'bridge-source')
    }
    return res.json()
  }
  const review = () => {
    ui.finish(91)
    keys.emit('tool/result', { callId: check, exitCode: 0 })
    keys.finish(94)
    flow.stage = 'independent'
    const reviewer = turn('bridge_independent_0', 'review', '', 'DeepSeek Pro', 95, 5310, [], true)
    reviewer.tool('read', 'src/search.ts')
    reviewer.tool('bash', 'node --test')
    reviewer.finish(113)
    flow.status = 'awaiting_review'
    flow.reviews.push({
      role: 'independent',
      operationId: reviewer.op.operationId,
      revision: 0,
      verdict: 'accept',
      at: start + 114000,
      feedback: '**建议通过**。重复匹配与空查询已覆盖，方向键切换后焦点保持在当前结果。',
    })
  }
  function archive() {
    sessions.clear()
    for (const op of state.operations.values()) delete op.activities
  }
  return { api, post, first, ask, respond, review, flow, keys, archive, workflows: state.workflows }
}

async function checkInspector(page) {
  const issues = await page.locator('[data-inspect]').evaluate(async (panel) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const stage = panel.closest('[data-stage]')
    const bounds = stage.getBoundingClientRect()
    const bar = stage.firstElementChild.getBoundingClientRect()
    const sky = stage.querySelector('canvas').getBoundingClientRect()
    const hud = stage.querySelector('[data-transport]').getBoundingClientRect()
    const box = panel.getBoundingClientRect()
    const overlay = stage.closest('[data-studio]').clientWidth <= 960
    const problems = []
    if (stage.scrollTop || stage.scrollHeight > stage.clientHeight || bar.top < bounds.top || bar.top < 0)
      problems.push('scrolled stage')
    if (Math.abs(box.right - bounds.right) > 1 || box.top < bar.bottom || box.bottom > bounds.bottom + 1)
      problems.push('clipped rail')
    if ((getComputedStyle(panel).position === 'absolute') !== overlay) problems.push('wrong layout')
    if (overlay ? sky.right < bounds.right - 1 : sky.right > box.left + 1) problems.push('canvas width')
    if (!hud.height || hud.bottom > bounds.bottom + 1 || (box.bottom > hud.top + 1 && box.left < hud.right - 1))
      problems.push('covered HUD')
    for (const member of stage.querySelectorAll('[data-member]')) {
      for (const label of member.children) {
        const r = label.getBoundingClientRect()
        if (r.width && (r.right > box.left || r.left < sky.left || r.top < sky.top || r.bottom > sky.bottom))
          problems.push('clipped ' + member.dataset.member)
      }
      const badge = member.firstElementChild
      if (CSS.supports('corner-shape', 'round') && !['round', 'superellipse(1)'].includes(getComputedStyle(badge).cornerTopLeftShape))
        problems.push('non-circular badge ' + getComputedStyle(badge).cornerTopLeftShape)
    }
    return problems
  })
  assert.deepEqual(issues, [], 'inspector at width ' + page.viewportSize().width + ': ' + issues.join(', '))
}

export async function liveSuite({ page, nav, shot, appearance, button, locate, escape, feedback }) {
  const f = fixture()
  await page.exposeFunction('spaceRequest', f.post)
  await page.setViewportSize({ width: 1232, height: 860 })
  await appearance('zh', true)
  await page.evaluate(() => {
    window.fixture.realProjection = true
  })
  await nav('tasks')
  await button('查看问题').click()
  const respond = async (answers) => {
    const snapshot = await f.api.workflow({ workflowId: f.flow.id })
    const { worker, workflowId, operationId, instance } = snapshot.tasks.find((t) => t.pendingQuestion).pendingQuestion
    assert.equal((await f.api.answer({ worker, workflowId, operationId, instance, answers })).answered, true)
  }
  const ask = locate('[data-decision]')
  const refresh = () => page.evaluate(() => window.fixture.emit(1))
  await ask.waitFor()
  await ask.getByText('多处命中时，高亮哪些匹配项？').waitFor()
  assert.equal(await ask.locator('input,button,textarea').count(), 0)
  assert.equal(await button('全部命中').count(), 0)
  assert.equal(await locate('[data-agent]').count(), 3)
  assert.equal(await locate('[data-member]').count(), 0)
  const pulse = locate('[data-stream] button[data-busy]')
  assert.equal(await pulse.count(), 4)
  const checkPulse = async (maxHeight) => {
    assert.ok(await pulse.evaluateAll((nodes, limit) => {
      const band = nodes[0].parentElement.parentElement
      const bounds = band.getBoundingClientRect()
      if (band.scrollHeight > band.clientHeight || bounds.height > limit) return false
      return nodes.every((node, i) => {
        const box = node.getBoundingClientRect()
        return box.top >= bounds.top && box.bottom <= bounds.bottom &&
          nodes.slice(0, i).every((previous) => {
            const other = previous.getBoundingClientRect()
            return other.right <= box.left || other.left >= box.right || other.bottom <= box.top
          })
      })
    }, maxHeight))
  }
  await checkPulse(128)
  await shot('01-stream-dark')
  await appearance('zh', false)
  await shot('01-stream-light')
  const group = button('组内对话')
  await group.click()
  const chats = page.getByRole('option')
  await chats.first().waitFor()
  assert.equal(await chats.count(), 3)
  await shot('01-group-chats')
  await page.getByRole('combobox', { name: '组内对话' }).fill('highlight')
  await chats.filter({ hasText: 'highlight' }).click()
  assert.equal(await page.evaluate(() => window.fixture.opened), 's1')
  await appearance('en', false)
  await ask.getByText(/lead agent will ask/).waitFor()
  await page.setViewportSize({ width: 420, height: 740 })
  const fits = () => locate('[data-studio]').evaluate((el) => el.scrollWidth <= el.clientWidth)
  assert.equal(await fits(), true)
  assert.equal(
    await locate('[data-agent]')
      .first()
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  )
  await page.setViewportSize({ width: 1232, height: 860 })
  await appearance('zh', false)
  await pulse.filter({ hasText: 'highlight' }).click()
  const member = (i) => locate('[data-member="' + i + '"]')
  await member(1).and(locate('[aria-pressed=true]')).waitFor()
  await ask.waitFor()
  await checkInspector(page)
  await page.setViewportSize({ width: 420, height: 740 })
  await checkInspector(page)
  await shot('02-question-narrow')
  await appearance('en', true)
  await checkInspector(page)
  await shot('02-question-narrow-dark')
  await appearance('zh', false)
  await page.setViewportSize({ width: 1232, height: 860 })
  assert.equal(await ask.locator('input,button,textarea').count(), 0)
  await respond([{ id: 'match', selected: ['全部命中'] }])
  assert.deepEqual((await f.first).answers, [{ id: 'match', selected: ['全部命中'] }])
  f.respond()
  await refresh()
  await ask.waitFor({ state: 'hidden' })
  await escape()
  await member(2).click()
  await locate('[data-inspect]').waitFor()
  await shot('02-focus-light')
  await appearance('zh', true)
  await shot('02-focus-dark')
  const badge = member(2).locator('span').first()
  const before = await badge.boundingBox()
  await button('打开对话').click()
  assert.equal(await page.evaluate(() => window.fixture.opened), 's2')
  await member(2).hover()
  assert.deepEqual(await badge.boundingBox(), before)
  await escape()
  await nav('usage')
  const second = f.ask([
    {
      id: 'checks',
      question: '验证哪些输入方式？',
      multiSelect: true,
      options: [{ label: '键盘' }, { label: '鼠标' }],
    },
  ])
  await nav('space')
  await page.getByText(/新增 1 项待处理/).waitFor()
  await locate('[data-agent="task:highlight"][data-changed="true"]').waitFor()
  await ask.getByText('验证哪些输入方式？').waitFor()
  assert.equal(await button('提交回答').count(), 0)
  await respond([{ id: 'checks', selected: ['键盘', '鼠标'], custom: '触控' }])
  assert.deepEqual((await second).answers, [{ id: 'checks', selected: ['键盘', '鼠标'], custom: '触控' }])
  f.respond()
  f.review()
  const accepted = f.flow.reviews.pop()
  f.flow.status = 'blocked'
  f.flow.reviews.push({ ...accepted, verdict: 'blocked', feedback: 'Invalid JSON',
    operationId: f.flow.control.operationId })
  await refresh()
  const delivery = locate('[data-delivery]')
  await delivery.getByText('独立审查受阻').waitFor()
  assert.equal(await delivery.getByText('独立审查建议返工').count(), 0)
  assert.equal(await delivery.getByText('独立审查通过').count(), 0)
  await page.getByText('完整星轨', { exact: true }).click()
  await button('交付摘要').click()
  await delivery.getByText('独立审查受阻').waitFor()
  await checkInspector(page)
  // The same long receipt should read like the task drawer in either view.
  f.flow.status = 'awaiting_review'
  f.flow.reviews.pop()
  f.flow.reviews.push({ ...accepted, verdict: 'revise', feedback })
  await refresh()
  const checkReview = async () => {
    await delivery.getByText('独立审查建议返工').waitFor()
    const body = delivery.locator('[data-markdown]')
    assert.equal(await body.textContent(), feedback.replaceAll('`', ''))
    assert.ok(await body.locator('p').count() >= 5)
    assert.ok(await body.evaluate(el => {
      const style = getComputedStyle(el)
      return el.scrollWidth <= el.clientWidth + 1 && parseFloat(style.lineHeight) >= 1.7 * parseFloat(style.fontSize)
        && [...el.querySelectorAll('code')].every(code => code.getClientRects().length === 1)
    }))
  }
  for (const [width, dark] of [[1000, false], [420, true]]) {
    await page.setViewportSize({ width, height: 820 })
    await appearance('zh', dark)
    await checkReview()
    await checkInspector(page)
    await shot('03-revise-' + (dark ? 'dark' : 'light'))
  }
  await page.setViewportSize({ width: 1232, height: 860 })
  await button('实时流').click()
  await checkReview()
  f.flow.reviews.pop()
  accepted.feedback += '\n\n' + 'Reviewed keyboard navigation, empty queries and repeated matches in the highlighted results. '.repeat(23)
  f.flow.reviews.push(accepted)
  f.flow.status = 'awaiting_review'
  await refresh()
  await locate('[data-delivery] [data-markdown]').waitFor()
  await delivery.getByRole('button', { name: /查看返工影响范围/ }).click()
  await locate('[data-impact=true]').waitFor()
  const inspector = locate('[data-inspect]')
  await inspector.getByText('highlight · shortcuts · 独立审查', { exact: true }).waitFor()
  assert.equal(await member(3).getAttribute('data-dim'), 'false')
  await checkInspector(page)
  assert.equal(await locate('dialog').count(), 0)
  assert.equal(await button('交付摘要').getAttribute('aria-pressed'), 'false')
  await shot('03-impact-dark')
  await appearance('zh', false)
  await shot('03-impact-light')
  for (const width of [1152, 996, 961, 960, 766, 590, 420, 1232]) {
    await page.setViewportSize({ width, height: 860 })
    await checkInspector(page)
    if (width === 766) await shot('03-impact-narrow')
  }
  await page.setViewportSize({ width: 996, height: 600 })
  await checkInspector(page)
  await button('交付摘要').click()
  await checkInspector(page)
  await page.setViewportSize({ width: 1232, height: 860 })
  await delivery.locator('[data-markdown]').waitFor()
  assert.equal(await delivery.locator('details').count(), 0)
  assert.equal(await button('交付摘要').getAttribute('aria-pressed'), 'true')
  await shot('03-review-light')
  await group.click()
  await chats.filter({ hasText: '独立审查' }).waitFor()
  assert.equal(await chats.count(), 4)
  await chats.filter({ hasText: 'search-core' }).click()
  assert.equal(await page.evaluate(() => window.fixture.opened), 's0')
  await button('打开审查对话').click()
  assert.equal(await page.evaluate(() => window.fixture.opened), 's3')
  await member(1).click()
  await button('查看返工影响范围').click()
  await inspector.getByText('独立审查', { exact: true }).waitFor()
  assert.equal(await member(3).getAttribute('data-dim'), 'false')
  assert.equal(await member(2).getAttribute('data-dim'), 'true')
  await checkInspector(page)
  await escape()
  f.flow.status = 'completed'
  f.flow.reviews.push({
    role: 'caller',
    revision: 0,
    at: Date.now(),
    verdict: 'accept',
    feedback: '已复核 **搜索高亮**、键盘导航及空状态，接受本轮交付。',
  })
  await refresh()
  await button('交付摘要').click()
  await checkInspector(page)
  const report = delivery.locator('details')
  assert.equal(await report.evaluate((el) => el.open), false)
  await report.locator('summary').click()
  assert.ok(await report.locator('div').first().evaluate((el) => el.scrollHeight > el.clientHeight))
  await report.getByRole('button', { name: '打开审查对话' }).waitFor()
  await shot('04-delivery-light')
  await appearance('zh', true)
  await shot('04-delivery-dark')
  await page.setViewportSize({ width: 420, height: 740 })
  await checkInspector(page)
  await report.evaluate((el) => { el.parentElement.scrollTop = el.parentElement.scrollHeight })
  await checkInspector(page)
  await shot('04-delivery-narrow-dark')
  await page.setViewportSize({ width: 1232, height: 860 })
  await escape()
  await button('实时流').click()
  await shot('05-stream-complete')
  await report.locator('summary').click()
  const stream = locate('[data-stream]')
  const barTop = () => locate('[data-stage] > :first-child').evaluate((el) => el.getBoundingClientRect().top)
  const top = await barTop()
  assert.ok(await stream.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop > 0
  }))
  assert.equal(await barTop(), top)
  await page.getByText('完整星轨', { exact: true }).click()
  assert.equal(await barTop(), top)
  await button('实时流').click()
  assert.equal(await stream.evaluate((el) => el.scrollTop), 0)
  await locate('button[aria-label="完整星轨"]').click({ position: { x: 6, y: 6 } })
  await button('交付摘要').waitFor()
  await button('实时流').click()
  f.keys.job.skippedModels = ['test/missing']
  await refresh()
  await button('检查模型分工').click()
  await page.getByText(/仅影响后续任务/).waitFor()
  await page.waitForFunction(() => document.activeElement.dataset.role === 'ui')
  assert.equal(await page.evaluate(() => window.fixture.scope), '/work/ops')
  // Historical receipts may outlive both the session and the live activity buffer.
  f.archive()
  f.flow.tasks = f.flow.tasks.filter((task) => task.name !== 'highlight')
  delete f.keys.job.skippedModels
  await nav('space')
  await refresh()
  await delivery.locator('summary').waitFor()
  await locate('[data-agent="task:highlight"]').waitFor({ state: 'detached' })
  assert.equal(await button('打开对话').count(), 0)
  await appearance('zh', false)
  assert.equal(await group.count(), 0)
  assert.equal(await button('打开审查对话').count(), 0)
  await shot('06-archived-stream')
  await button('星轨定位 · shortcuts').click()
  await inspector.getByText('search-core → shortcuts → 独立审查').waitFor()
  await checkInspector(page)
  await shot('06-archived-node')
  await button('交付摘要').click()
  await report.locator('summary').click()
  await shot('06-archived-delivery')
  await button('交付摘要').click()
  assert.equal(await inspector.count(), 0)
  await nav('usage')
  f.workflows.set('batch', {
    ...f.flow,
    id: 'batch',
    orchestrated: false,
    control: undefined,
    reviews: [],
    tasks: [{ name: 'batch-check', status: 'completed', checks: [{ runner: 'node --test', status: 'passed' }] }],
  })
  await nav('space')
  await delivery.getByText('batch-check').waitFor()
  const picker = locate('[data-stage] [data-picker]')
  assert.match(await picker.textContent(), /^批量任务/)
  await delivery.getByText('node --test').waitFor()
  assert.equal(await delivery.locator('[data-markdown], button, details').count(), 0)
  await nav('usage')
  // Three peers at the same dependency depth used to clip the last node.
  f.workflows.set('parallel', {
    ...f.flow,
    id: 'parallel',
    goal: 'SDK 并行只读审查',
    status: 'running',
    stage: 'execute',
    reviews: [],
    control: undefined,
    tasks: ['identity', 'commerce', 'platform'].map(name => ({ name, type: 'review', status: 'running' })),
  })
  await nav('space')
  const platform = pulse.filter({ hasText: 'platform' })
  await platform.waitFor()
  assert.match(await picker.textContent(), /^编排任务 · SDK 并行只读审查/)
  await picker.click()
  await shot('07-workflow-picker')
  await page.keyboard.press('Escape')
  const identity = locate('[data-agent="task:identity"]')
  assert.equal(await identity.getByText('0', { exact: true }).count(), 0)
  assert.equal(await identity.getByText('方案验收', { exact: true }).count(), 1)
  assert.equal(await pulse.count(), 4)
  for (const width of [996, 420]) {
    await page.setViewportSize({ width, height: 760 })
    await appearance('zh', width === 420)
    await checkPulse(184)
    await shot('07-parallel-' + width)
  }
  await platform.click()
  await locate('[data-inspect] [data-agent="task:platform"]').waitFor()
  assert.match(await picker.textContent(), /^编排任务 · SDK 并行只读审查/)
  await page.setViewportSize({ width: 1232, height: 860 })
  await appearance('zh', false)
  await nav('usage')
  // A separate large roster exercises the fold without changing the screenshots.
  const tasks = Array.from({ length: 8 }, (_, i) => ({
    name: 'worker-' + i,
    status: ['queued', 'completed', 'completed', 'queued', 'queued', 'running', 'blocked', 'waiting'][i],
  }))
  f.workflows.set('large', {
    ...f.flow,
    id: 'large',
    tasks,
    status: 'running',
    stage: 'execute',
    reviews: [],
    control: undefined,
  })
  await nav('space')
  await button('另有 4 个成员').waitFor()
  const cards = locate('[data-agent]')
  assert.deepEqual(await cards.evaluateAll((nodes) => nodes.map((n) => n.dataset.agent)), [
    'task:worker-7',
    'task:worker-6',
    'task:worker-5',
    'task:worker-0',
  ])
  await button('另有 4 个成员').click()
  assert.equal(await cards.count(), 8)
  await page.evaluate(() => {
    window.fixture.realProjection = false
  })
  console.log('Projected activity, read-only questions and caller answers, focused orbit, impact, delivery and routing passed')
}
