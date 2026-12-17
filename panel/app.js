import { diagnostic, language, locale, setLanguage, setText, t, translate } from './subagent-bridge?asset=i18n.js'

let preference = document.documentElement.dataset.locale || null
const entry = new URLSearchParams(location.search).get('lang')
setLanguage(preference || entry || navigator.language)
document.body.hidden = false

function syncLanguage(next) {
  if (next === undefined || next === preference) return
  preference = next
  const current = language(next || navigator.language)
  if (current !== locale) setLanguage(current)
}

function msg(key, ...args) {
  return () => t(key, ...args)
}
const problem = (e) => () => diagnostic(e.message) || t('requestFailed')
const option = (key, value = key) => {
  const node = new Option('', value)
  setText(node, msg(key))
  return node
}
const $ = (id) => document.getElementById(id)
const el = (tag, text, cls) => {
  const node = document.createElement(tag)
  if (text != null) setText(node, text)
  if (cls) node.className = cls
  return node
}
const button = (label, click, cls) => {
  const b = el('button', label, cls)
  b.type = 'button'
  b.onclick = click
  return b
}
const statuses = [
  'running',
  'queued',
  'pending',
  'awaiting_review',
  'waiting',
  'blocked',
  'completed',
  'errored',
  'failed',
  'closed',
  'cancelled',
  'cancelling',
  'aborted',
  'interrupted',
  'accepted',
  'rejected',
  'offline',
  'paused',
  'dispatching',
  'unknown',
  'uncertain',
  'error',
]
const types = ['coding', 'ui', 'documentation', 'review', 'complex', 'research']
const taskKinds = [...types, 'spawn', 'followup', 'task', 'task-continue', 'dispatch']
const typeName = (key) => (taskKinds.includes(key) ? t(key) : key)
const project = (path) => (path === '(default)' ? msg('defaultProject') : path)
const stageName = (key) => t({ caller: 'main', independent: 'independentReview', review: 'approval' }[key] ?? key)
const phase = (s) => el('span', msg(s), 'phase ' + s)
const duration = (ms) =>
  ms == null
    ? '—'
    : ms < 60000
      ? t('seconds', Math.floor(ms / 1000))
      : t('minutes', Math.floor(ms / 60000), Math.floor((ms % 60000) / 1000))
const joinList = (items) => items.join(locale === 'en' ? ', ' : '、')
const number = (value) => value.toLocaleString(locale)
const time = (value) => new Date(value).toLocaleTimeString(locale)
const activity = (label) => {
  const key = {
    started: 'started',
    step: 'step',
    delivered: 'delivered',
    model: 'modelEvent',
    reply: 'reply',
    tool: 'tool',
    'tool finished': 'toolDone',
  }
  return statuses.includes(label) ? t(label) : Object.hasOwn(key, label) ? t(key[label]) : label
}
const modelName = (m) => (m ? m.provider + '/' + m.model : '—')
const tokens = (u) =>
  u
    ? (
        u.totalTokens ??
        ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].reduce((n, k) => n + (u[k] ?? 0), 0)
      ).toLocaleString(locale)
    : '—'
const money = (n, code) =>
  n == null ? t('unpriced') : code + ' ' + n.toLocaleString(locale, { maximumFractionDigits: 6 })
async function call(action, args = {}) {
  const res = await fetch(location.pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-panel': '1' },
    body: JSON.stringify({ action, args }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? '')
  return data
}
const error = (e) => {
  $('error').hidden = !e
  setText($('error'), e ? problem(e) : '')
}
let page = 'runs',
  snapshot,
  loaded = false,
  loading = false,
  selected
async function navigate(next) {
  page = next
  for (const tab of document.querySelectorAll('nav button')) {
    const current = tab.dataset.page === next
    $(tab.dataset.page).hidden = !current
    if (current) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  }
  error()
  if (page === 'settings') void updateHooks('status')
  if (page === 'settings' && !loaded) {
    try {
      await loadProfile()
      loaded = true
      const models = await call('models')
      $('models').replaceChildren(...models.map((m) => new Option(m, m)))
    } catch (e) {
      error(e)
    }
  } else if (page !== 'settings') await refresh()
}
for (const tab of document.querySelectorAll('nav button')) tab.onclick = () => navigate(tab.dataset.page)
for (const key of statuses) $('phase').add(option(key))
$('query').oninput = $('phase').onchange = render
$('refresh').onclick = refresh
$('dismiss').onclick = () => $('detail').close()
$('detail').onclose = () => {
  selected = undefined
}

function cell(title, subtitle) {
  const node = el('span')
  if (typeof title === 'string') node.title = title
  node.append(el('strong', title))
  if (subtitle) node.append(el('small', subtitle))
  return node
}
function row(items, click, header = false) {
  const r = click ? button('', click) : el('div')
  r.className = header ? 'row labels' : 'row'
  r.append(...items.map((n) => (n instanceof Node ? n : el('span', n))))
  return r
}
function render() {
  if (!snapshot) return
  const { workers, workflows, usage } = snapshot
  const q = $('query').value.trim().toLowerCase()
  const match = (s, ...terms) =>
    (!$('phase').value || $('phase').value === s) && terms.join(' ').toLowerCase().includes(q)
  const visible = workers.filter((w) =>
    match(
      $('phase').value === 'closed' && w.closed ? 'closed' : w.phase,
      w.task_name,
      w.root,
      modelName(w.model),
      w.type,
    ),
  )
  $('count').textContent = visible.length + ' / ' + workers.length
  $('flows').replaceChildren(
    ...workflows
      .filter((w) => match(w.status, w.goal))
      .map((w) =>
        row(
          [
            cell(w.goal, msg('flow')),
            phase(w.status),
            () => stageName(w.stage),
            () => (w.budgetExceeded ? t('budgetPaused') : w.budget != null ? money(w.spent, w.currency) : ''),
            () => time(w.createdAt),
          ],
          () => show({ workflowId: w.workflowId }),
        ),
      ),
  )
  $('workers').replaceChildren()
  if (visible.length) {
    $('workers').append(
      row(
        ['taskProject', 'status', 'model', 'duration', 'tokens'].map((key) => msg(key)),
        null,
        true,
      ),
    )
    for (const w of visible) {
      const entry = row(
        [
          cell(w.task_name, project(w.root)),
          phase(w.phase),
          cell(modelName(w.model), () => typeName(w.type) ?? activity(w.lastActivity) ?? ''),
          () => duration(w.elapsedMs),
          () => tokens(w.usage),
        ],
        w.operationId ? () => show({ operationId: w.operationId }) : null,
      )
      entry.dataset.key = w.task_name
      $('workers').append(entry)
    }
  } else {
    const empty = el('div', null, 'empty')
    empty.append(
      el('h2', msg(workers.length ? 'noneMatch' : 'noRuns')),
      el('p', msg(workers.length ? 'tryFilter' : 'firstRun')),
      workers.length
        ? button(msg('clear'), () => {
            $('query').value = $('phase').value = ''
            render()
          })
        : button(msg('setup'), () => navigate('settings'), 'primary'),
    )
    $('workers').append(empty)
  }
  setText($('daily'), () =>
    [
      t('today', money(usage.today, usage.currency)) +
        (usage.dailyBudget == null ? '' : ' / ' + money(usage.dailyBudget, usage.currency)),
      usage.todayPricedSubtotal != null && t('subtotal', money(usage.todayPricedSubtotal, usage.currency)),
      usage.todayUnpriced && t('missingPrice', usage.todayUnpriced),
    ]
      .filter(Boolean)
      .join(' · '),
  )
  $('breakdown').replaceChildren(
    row(
      ['modelProject', 'typeCount', 'tokenBreakdown', 'totalTime', 'estimated'].map((key) => msg(key)),
      null,
      true,
    ),
  )
  const choices = [
    ...new Set(
      usage.groups.map((g) => g.model.split('/')[0]).filter((p) => /opencode|zai|glm|zhipu|bigmodel/i.test(p)),
    ),
  ]
  $('quotaOptions').hidden = !choices.length
  if (choices.join() !== [...$('provider').options].map((o) => o.value).join())
    $('provider').replaceChildren(...choices.map((p) => new Option(p, p)))
  for (const g of usage.groups)
    $('breakdown').append(
      row([
        cell(g.model === '(unknown)' ? msg('unknownModel') : g.model, project(g.root)),
        () => (typeName(g.type) ?? '—') + ' × ' + number(g.count),
        cell(
          () => number(g.inputTokens) + ' / ' + number(g.outputTokens),
          () => t('cache', number(g.cacheReadTokens), number(g.cacheWriteTokens)),
        ),
        () => duration(g.durationMs),
        cell(
          () =>
            g.pricedSubtotal != null
              ? t('subtotal', money(g.pricedSubtotal, usage.currency))
              : money(g.estimatedCost, usage.currency),
          g.unpriced ? msg('missingPrice', g.unpriced) : '',
        ),
      ]),
    )
  if (!usage.groups.length) $('breakdown').append(el('div', msg('noUsage'), 'empty'))
}

$('quota').onclick = async () => {
  $('quota').disabled = true
  const provider = $('provider').value
  try {
    const url = new URL('usage-panel', location.href)
    url.searchParams.set('provider', provider)
    const result = await fetch(url)
    const data = result.ok && (await result.json())
    if (!data?.configured || !data.windows?.length) throw new Error()
    setText($('remaining'), () =>
      [
        provider,
        ...data.windows.map((w) =>
          t(
            'remaining',
            t(w.id),
            Number.isFinite(w.usedPercent) ? Math.max(0, 100 - w.usedPercent).toFixed(1) + '%' : '—',
          ),
        ),
      ].join(' · '),
    )
  } catch {
    setText($('remaining'), msg('noQuota'))
  } finally {
    $('quota').disabled = false
  }
}

async function refresh() {
  if (loading) return
  loading = true
  try {
    // Settings edits stay local. Only check for a language change on this tab.
    if (page === 'settings') {
      // An unavailable language hint must not replace a configuration error.
      try {
        const res = await fetch('?asset=locale')
        if (res.ok) syncLanguage((await res.json()).locale)
      } catch {
        // Retry with the next scheduled refresh.
      }
      return
    }
    const { locale: active, ...current } = await call('snapshot')
    syncLanguage(active)
    if (JSON.stringify(snapshot) !== JSON.stringify(current)) {
      snapshot = current
      const focused = document.activeElement?.dataset?.key
      render()
      if (focused)
        [...document.querySelectorAll('[data-key]')]
          .find((b) => b.dataset.key === focused)
          ?.focus({ preventScroll: true })
    }
    if (
      selected &&
      $('detail').open &&
      !$('content').contains(document.activeElement) &&
      !$('content').querySelector('[data-fixed]')
    )
      await show(selected)
    const updated = Date.now()
    setText($('sync'), () => t('updated', time(updated)))
    error()
  } catch (e) {
    error(e)
    setText($('sync'), msg('disconnected'))
  } finally {
    loading = false
  }
}
async function change(action, args) {
  if (!confirm(action === 'cancel' || args.action === 'cancel' ? t('stop') : t('resumePrompt'))) return
  try {
    const result = await call(action, args)
    await show(selected)
    if (result.confirmed === false) $('content').prepend(el('p', msg('stopping')))
    await refresh()
  } catch (e) {
    $('content').prepend(el('p', problem(e), 'danger'))
  }
}
function evidence(box, info) {
  if (info.changesWarning) box.append(el('p', info.changesWarning, 'danger'))
  const changes = info.changes
  if (changes) {
    box.append(el('h3', msg('changes', changes.files.length)))
    if (changes.conflicts) box.append(el('p', msg('conflict'), 'danger'))
    if (changes.files.length) box.append(el('pre', [changes.stat, ...changes.files].join('\n')))
  }
  if (info.checks?.length) {
    box.append(el('h3', msg('checks')))
    for (const check of info.checks) {
      const row = el('p', null, 'check')
      row.append(
        phase({ passed: 'completed', failed: 'failed', unknown: 'unknown' }[check.status]),
        el('code', check.runner),
        ...(check.counts ? [el('small', msg('passed', check.counts.pass, check.counts.tests))] : []),
        el('small', check.exitCode == null ? msg('recorded') : msg('exitCode', check.exitCode)),
      )
      box.append(row)
    }
  }
}

function reviewHistory(box, info) {
  if (!info.reviews?.length) {
    if (info.review) box.append(el('pre', info.review))
    return
  }
  box.append(el('h3', msg('reviews')))
  for (const review of info.reviews) {
    const item = el('div', null, 'review')
    item.append(
      el('small', () =>
        [new Date(review.at).toLocaleString(locale), stageName(review.role), t(review.verdict), review.task]
          .filter(Boolean)
          .join(' · '),
      ),
      el('p', review.feedback),
    )
    box.append(item)
  }
}
async function show(args) {
  if (!args) return
  selected = args
  const box = $('content')
  if (!$('detail').open) {
    setText($('detailTitle'), msg('detailTitle'))
    box.replaceChildren(el('p', msg('reading')))
    $('detail').showModal()
  }
  try {
    const flow = !!args.workflowId
    const [info, logs] = await Promise.all([call(flow ? 'workflow' : 'result', args), flow ? null : call('logs', args)])
    if (selected !== args) return
    setText($('detailTitle'), info.task_name ?? info.goal)
    box.replaceChildren(el('h3', msg('status')), phase(info.status))
    if (info.error) box.append(el('pre', () => diagnostic(info.error)))
    if (info.pendingQuestion) box.append(el('pre', info.pendingQuestion.questions.map((q) => q.question).join('\n')))
    const actions = el('div', null, 'actions')
    if (flow) {
      if (info.budget != null || info.spent || info.unpriced) {
        box.append(
          el('h3', msg('flowCosts')),
          el('p', () =>
            [
              info.spent != null && t('spent', money(info.spent, info.currency)),
              info.pricedSubtotal != null && t('subtotal', money(info.pricedSubtotal, info.currency)),
              info.budget != null && t('totalBudget', money(info.budget, info.currency)),
              info.unpriced && t('missingPrice', info.unpriced),
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        )
      }
      if (info.budgetExceeded) box.append(el('p', info.unpriced ? msg('unknownCost') : msg('limit'), 'danger'))
      reviewHistory(box, info)
      for (const job of [info.control, ...info.tasks].filter(Boolean)) {
        box.append(el('h3', job.name ?? msg('planning')))
        if (job.status) box.append(phase(job.status))
        if (job.model) box.append(el('p', () => (typeName(job.type) ?? t('execution')) + ' · ' + modelName(job.model)))
        if (job.files) box.append(el('p', job.files.length ? () => t('allowed', joinList(job.files)) : msg('readOnly')))
        if (job.dependsOn?.length) box.append(el('p', () => t('depends', joinList(job.dependsOn))))
        if (job.acceptance) box.append(el('p', msg('criteria', job.acceptance)))
        if (job.skippedModels?.length) box.append(el('p', () => t('skipped', joinList(job.skippedModels))))
        evidence(box, job)
        if (job.error) box.append(el('p', () => diagnostic(job.error), 'danger'))
        if (job.text) box.append(el('h3', job.truncated ? msg('reportShort') : msg('report')), el('pre', job.text))
        if (job.history?.length > 1) {
          box.append(el('h3', msg('attempts')))
          for (const [index, attempt] of job.history.entries())
            box.append(
              el('p', () =>
                [
                  t('attempt', index + 1),
                  modelName(attempt.model),
                  attempt.errorCode ?? t(attempt.status),
                  money(attempt.cost, info.currency),
                ].join(' · '),
              ),
            )
        }
        if (job.operationId)
          box.append(
            button(
              job.truncated ? (job.retentionLimitReached ? msg('retained') : msg('fullReport')) : msg('viewRun'),
              () => show({ operationId: job.operationId }),
            ),
          )
      }
      if (info.canResume) actions.append(button(msg('resume'), () => change('workflow', { ...args, action: 'resume' })))
      if (['running', 'paused', 'cancelling', 'blocked', 'awaiting_review'].includes(info.status))
        actions.append(button(msg('cancelFlow'), () => change('workflow', { ...args, action: 'cancel' }), 'danger'))
    } else {
      box.append(
        el('h3', msg('modelUsage')),
        el('p', () =>
          [
            modelName(info.model),
            duration(info.elapsedMs),
            tokens(info.usage) + ' ' + t('tokens'),
            money(info.estimatedCost, info.currency),
          ].join(' · '),
        ),
        el('h3', msg('directory')),
        el('p', info.worktree?.path ?? info.root),
        el('h3', msg('runs')),
        el(
          'pre',
          () =>
            logs.events
              .map((e) => e.seq + '   ' + (e.event === 'tool/call' ? e.label : activity(e.label)))
              .join('\n') || t('noEvents'),
        ),
      )
      if (info.workflowId) actions.append(button(msg('back'), () => show({ workflowId: info.workflowId })))
      if (info.errorCode) box.append(el('p', info.errorCode, 'danger'))
      if (info.fallbackError) box.append(el('p', info.fallbackError, 'danger'))
      if (info.nextOperationId) actions.append(button(msg('next'), () => show({ operationId: info.nextOperationId })))
      if (info.retryOf) actions.append(button(msg('previous'), () => show({ operationId: info.retryOf })))
      evidence(box, info)
      if (info.text) box.append(el('h3', info.truncated ? msg('resultShort') : msg('result')), el('pre', info.text))
      if (info.worktree && !info.worktree.removed && !info.changes)
        actions.append(
          button(msg('inspect'), async () => {
            try {
              const s = await call('status', args)
              if (selected === args) {
                box.querySelector('[data-fixed]')?.remove()
                const changes = el('pre', s.changesWarning ?? JSON.stringify(s.changes, null, 2))
                changes.dataset.fixed = 'true'
                box.append(changes)
              }
            } catch (e) {
              box.append(el('p', problem(e)))
            }
          }),
        )
      if (['running', 'waiting'].includes(info.status))
        actions.append(button(msg('cancel'), () => change('cancel', args), 'danger'))
    }
    box.append(actions)
  } catch (e) {
    if (selected === args) box.replaceChildren(el('p', problem(e), 'danger'))
  }
}

function modelInput(parent, entry, removable = true) {
  const r = el('div', null, 'model')
  const input = el('input')
  input.setAttribute('list', 'models')
  input.dataset.label = 'dshModel'
  input.dataset.placeholder = 'modelHint'
  translate(input)
  input.value = typeof entry === 'string' ? entry : (entry?.model ?? '')
  const effort = el('select')
  effort.dataset.label = 'effort'
  translate(effort)
  for (const key of new Set(['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', entry?.reasoningEffort ?? '']))
    effort.add(option(key || 'defaultEffort', key))
  effort.value = entry?.reasoningEffort ?? ''
  r.append(input, effort)
  if (removable) r.append(button(msg('remove'), () => r.remove()))
  parent.append(r)
}
function readModels(parent) {
  return [...parent.querySelectorAll('.model')]
    .map((r) => ({
      model: r.querySelector('input').value.trim(),
      reasoningEffort: r.querySelector('select').value || undefined,
    }))
    .filter((m) => m.model)
}
function pool(target, route, required) {
  const entries = route?.pool ?? (Array.isArray(route) ? route : route ? [route] : [])
  const models = el('div'),
    fallback = el('div'),
    strategy = el('select')
  fallback.append(el('small', msg('fallback')))
  fallback.className = 'fallback'
  strategy.dataset.label = 'strategy'
  translate(strategy)
  strategy.add(option('round_robin'))
  strategy.add(option('random'))
  strategy.value = route?.strategy ?? 'round_robin'
  for (const item of entries) modelInput(models, item)
  if (required && !entries.length) modelInput(models)
  for (const item of route?.fallback ?? []) modelInput(fallback, item)
  const controls = el('div', null, 'actions')
  controls.append(
    button(msg('add'), () => modelInput(models)),
    strategy,
    button(msg('addFallback'), () => modelInput(fallback)),
  )
  target.replaceChildren(models, controls, fallback)
  target.read = () => ({ pool: readModels(models), fallback: readModels(fallback), strategy: strategy.value })
}
const modeInputs = $('profile').elements.namedItem('mode')
function describeMode() {
  setText($('modeHelp'), msg(modeInputs.value + 'Help'))
}
for (const input of modeInputs) input.onchange = describeMode

let checkingHooks = false
async function updateHooks(action) {
  if (checkingHooks) return
  if (action === 'remove' && !confirm(t('removePrompt'))) return
  checkingHooks = true
  const state = $('hookState'),
    help = $('hookHelp'),
    install = $('installHooks'),
    remove = $('removeHooks')
  $('checkHooks').disabled = install.disabled = remove.disabled = true
  try {
    const data = await call('codexHooks', { action, confirm: action !== 'status' })
    const seen = data.installed && data.lastSeenAt && !data.needsUpdate
    setText(
      state,
      msg(data.needsUpdate ? 'updateNeeded' : seen ? 'received' : data.installed ? 'installed' : 'unconfigured'),
    )
    state.className = 'phase ' + (seen ? 'completed' : data.installed ? 'waiting' : '')
    install.hidden = data.installed && !data.needsUpdate
    setText(install, msg(data.needsUpdate ? 'update' : 'installHooks'))
    remove.hidden = !data.installed
    install.disabled = !!data.issue
    setText(help, () => {
      if (data.issue) return diagnostic(data.issue)
      if (data.needsUpdate) return t('updateHelp')
      if (seen) return t('seen', new Date(data.lastSeenAt).toLocaleString(locale))
      if (data.installed) return t('trust')
      return (action === 'remove' ? t('removed') : '') + t('setupHelp')
    })
  } catch (e) {
    setText(state, msg('checkFailed'))
    state.className = 'phase danger'
    setText(help, problem(e))
  } finally {
    checkingHooks = false
    $('checkHooks').disabled = remove.disabled = false
  }
}
$('checkHooks').onclick = () => updateHooks('status')
$('installHooks').onclick = () => updateHooks('install')
$('removeHooks').onclick = () => updateHooks('remove')

let scope
async function loadProfile() {
  const cwd = $('project').value.trim()
  const { profile: p } = await call('policy', { cwd })
  scope = cwd
  modeInputs.value = p.mode ?? 'auto'
  describeMode()
  setText($('notice'), '')
  $('leader').value = p.planner === 'caller' ? 'caller' : 'model'
  $('planner').replaceChildren()
  modelInput($('planner'), p.planner === 'caller' ? null : p.planner, false)
  $('leader').onchange = () => {
    $('planner').hidden = $('leader').value === 'caller'
  }
  $('leader').onchange()
  pool($('executor'), p.executor, true)
  $('routes').replaceChildren()
  for (const key of new Set([...types, ...Object.keys(p.routes)])) {
    const container = el('div')
    container.dataset.route = key
    $('routes').append(
      el('h3', () => typeName(key)),
      container,
    )
    pool(container, p.routes[key], false)
  }
  $('revisions').value = p.maxRevisions
  $('concurrency').value = p.concurrency
  $('independent').checked = !!p.independentReview
  $('escalate').checked = !!p.escalate
}
$('load').onclick = () => loadProfile().catch(error)
$('profile').onsubmit = async (e) => {
  e.preventDefault()
  const notice = $('notice')
  const invalid = (key) => {
    setText(notice, msg(key))
    notice.className = 'danger'
  }
  $('save').disabled = true
  try {
    if ($('project').value.trim() !== scope) return invalid('loadFirst')
    const routes = {}
    for (const node of document.querySelectorAll('[data-route]')) {
      const route = node.read()
      if (route.pool.length) routes[node.dataset.route] = route
    }
    const executor = $('executor').read()
    const mode = modeInputs.value
    if (mode !== 'off' && !executor.pool.length) return invalid('needExecutor')
    const planner = $('leader').value === 'caller' ? 'caller' : readModels($('planner'))[0]
    if (!planner) return invalid('needPlanner')
    await call('configure', {
      cwd: scope,
      profile: {
        mode,
        planner,
        executor: executor.pool.length ? executor : undefined,
        routes,
        concurrency: +$('concurrency').value,
        maxRevisions: +$('revisions').value,
        independentReview: $('independent').checked,
        escalate: $('escalate').checked,
      },
    })
    setText(notice, msg('saved'))
    notice.className = ''
  } catch (e) {
    setText(notice, problem(e))
    notice.className = 'danger'
  } finally {
    $('save').disabled = false
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
refresh()
setInterval(() => {
  if (!document.hidden) refresh()
}, 4000)
