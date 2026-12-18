import { diagnostic, language, locale, setLanguage, setText, t, translate } from './subagent-bridge?asset=i18n.js'

// The conversation tab shares DSH's origin. Use the actual UI language, even
// when the saved locale follows the system. Keep the frame and form state alive.
const host = window.frameElement?.ownerDocument.documentElement
let preference = host?.lang || document.documentElement.dataset.locale || null
const entry = new URLSearchParams(location.search).get('lang')
setLanguage(preference || entry || navigator.language)
document.body.hidden = false

function syncLanguage(next) {
  next = host?.lang || next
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
const number = (value) => value.toLocaleString(locale)
const time = (value) => new Date(value).toLocaleTimeString(locale)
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
const lanes = ['running', 'awaiting_review', 'blocked', 'completed', 'cancelled']
for (const key of lanes) $('phase').add(option(key))
$('query').oninput = $('phase').onchange = $('projects').onchange = $('sort').onchange = () => renderBoard(true)
$('refresh').onclick = refresh
const drawer = $('detail')
$('dismiss').onclick = () => drawer.close()
// Backdrop events target the dialog too. Both ends of the click must be
// outside so selecting text or dragging a scrollbar cannot dismiss it.
let pressedOutside = false
function outside(event) {
  if (event.target !== drawer || event.button !== 0) return false
  const { left, right, top, bottom } = drawer.getBoundingClientRect()
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
}
drawer.onpointerdown = (event) => {
  pressedOutside = outside(event)
}
drawer.onpointercancel = () => {
  pressedOutside = false
}
drawer.onclick = (event) => {
  if (pressedOutside && outside(event)) drawer.close()
  pressedOutside = false
}
drawer.onclose = () => {
  pressedOutside = false
  if (!drawer.open) selected = undefined
}

function cell(title, subtitle) {
  const node = el('span')
  if (typeof title === 'string') node.title = title
  node.append(el('strong', title))
  if (subtitle) node.append(el('small', subtitle))
  return node
}
function row(items, header = false) {
  const r = el('div')
  r.className = header ? 'row labels' : 'row'
  r.append(...items.map((n) => (n instanceof Node ? n : el('span', n))))
  return r
}
const folder = (path) => project(path.split(/[\\/]/).filter(Boolean).pop() || path)

function reviewLabel(review) {
  return () =>
    [t(review.verdict === 'revise' ? 'reviewChanges' : 'reviewPassed'), review.task].filter(Boolean).join(' · ')
}

function taskCard(task) {
  const { workflowId, operationId, goal, title, task_name, root, models, status, lane, total, done } = task
  const card = button(null, () => show(workflowId ? { workflowId } : { operationId }), 'task-card')
  card.dataset.key = workflowId ? 'flow-' + workflowId : 'op-' + operationId
  const heading = el('strong', goal || title || task_name || msg('directTask'))
  heading.title = heading.textContent
  const tags = el('span', null, 'tags')
  const repo = el('span', folder(root), 'repo')
  if (root !== '(default)') repo.title = root
  tags.append(repo)
  if (models.length) {
    const model = el('span', models[0], 'engine')
    model.title = models.join(', ')
    tags.append(model)
    if (models.length > 1) {
      const more = el('span', '+' + (models.length - 1), 'extra')
      more.title = models.slice(1).join(', ')
      tags.append(more)
    }
  }
  card.append(heading, tags)
  if (lane === 'blocked') {
    card.append(
      el(
        'span',
        () => {
          const reason = task.budgetExceeded ? t('budgetPaused') : t(status)
          const info = diagnostic(task.issue) || task.focus
          return info && status === 'blocked' ? info : [reason, info].filter(Boolean).join(' · ')
        },
        'reason',
      ),
    )
  } else if (lane === 'awaiting_review') {
    const review = task.review
    const revise = review?.verdict === 'revise'
    card.append(el('span', review ? reviewLabel(review) : msg('needsReview'), revise ? 'reason' : 'hint'))
    if (revise && review.feedback) card.append(el('span', review.feedback, 'hint'))
  } else if (lane === 'running') {
    const focus = status !== 'running' ? msg(status) : task.focus || (task.stage && (() => stageName(task.stage)))
    if (focus) card.append(el('span', focus, 'hint'))
  }
  const footer = el('span', null, 'meta')
  if (total) {
    const meter = el('progress')
    meter.max = total
    meter.value = done
    meter.setAttribute('aria-hidden', 'true')
    footer.append(meter, el('span', msg('subtasks', done, total)))
  } else if (!workflowId) footer.append(el('span', () => typeName(task.type) || t('directTask')))
  if (Number.isFinite(task.completedAt ?? task.createdAt)) {
    const date = new Date(task.completedAt || task.createdAt)
    const stamp = el('time')
    setText(stamp, () => {
      stamp.title = t(task.completedAt ? 'finishedOn' : 'createdOn', date.toLocaleString(locale))
      return date.toLocaleString(locale, {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    })
    stamp.dateTime = date.toISOString()
    footer.append(stamp)
  }
  if (footer.childElementCount) card.append(footer)
  return card
}

function renderBoard(reset = false) {
  if (!snapshot) return
  const board = $('board')
  const tasks = [...snapshot.workflows, ...snapshot.workers]
  const projects = $('projects')
  if (!reset) {
    const selectedRoot = projects.value
    const roots = [...new Set(tasks.map((task) => task.root))].sort()
    if (selectedRoot && !roots.includes(selectedRoot)) roots.push(selectedRoot)
    projects.replaceChildren(option('allProjects', ''))
    for (const root of roots) {
      const name = folder(root)
      const duplicate = typeof name === 'string' && roots.some((other) => root !== other && folder(other) === name)
      const item = el('option', duplicate ? root : name)
      item.value = root
      if (root !== '(default)') item.title = root
      projects.add(item)
    }
    projects.value = selectedRoot
  }
  const query = $('query').value.trim().toLowerCase()
  const filter = $('phase').value
  const order = $('sort').value === 'old' ? 1 : -1
  const visible = tasks
    .filter(
      (task) =>
        (!filter || task.lane === filter) &&
        (!projects.value || task.root === projects.value) &&
        [
          task.goal,
          task.title,
          task.task_name,
          task.root,
          task.focus,
          task.issue,
          task.review?.task,
          task.review?.feedback,
          ...task.models,
        ]
          .join(' ')
          .toLowerCase()
          .includes(query),
    )
    .sort((a, b) => order * (a.createdAt - b.createdAt))
  board.setAttribute('aria-busy', 'false')
  if (!visible.length) {
    const empty = el('div', null, 'empty')
    empty.append(
      el('h2', msg(tasks.length ? 'noneMatch' : 'noRuns')),
      el('p', msg(tasks.length ? 'tryFilter' : 'firstRun')),
      tasks.length
        ? button(msg('clear'), () => {
            $('query').value = $('phase').value = projects.value = ''
            renderBoard(true)
          })
        : button(msg('setup'), () => navigate('settings'), 'primary'),
    )
    board.replaceChildren(empty)
    return
  }
  const left = reset ? 0 : board.scrollLeft
  const top = reset ? 0 : board.scrollTop
  const positions = new Map(
    [...board.querySelectorAll('.stack')].map((stack) => [stack.parentElement.dataset.lane, stack.scrollTop]),
  )
  board.replaceChildren(
    ...(filter ? [filter] : lanes).map((key) => {
      const group = visible.filter((task) => task.lane === key)
      const lane = el('section', null, 'lane')
      lane.dataset.lane = key
      const header = el('h2')
      header.append(el('span', msg(key)), el('small', group.length))
      lane.append(header)
      if (group.length) {
        const stack = el('div', null, 'stack')
        stack.append(...group.map(taskCard))
        lane.append(stack)
      }
      return lane
    }),
  )
  board.scrollLeft = left
  board.scrollTop = top
  if (!reset)
    for (const stack of board.querySelectorAll('.stack'))
      stack.scrollTop = positions.get(stack.parentElement.dataset.lane) ?? 0
}

function render() {
  renderBoard()
  const { usage } = snapshot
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
      if (host?.lang) return syncLanguage(host.lang)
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
    if (selected && $('detail').open && !pendingActions.has(selected)) await show(selected)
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
const pendingActions = new Set()
let readFailed = false
function feedback(text, danger = false, transient = false) {
  readFailed = transient
  $('feedback').hidden = !text
  $('feedback').className = danger ? 'danger' : ''
  setText($('feedback'), text || '')
}
async function change(action, args) {
  const target = selected
  if (!target || pendingActions.has(target)) return
  if (!confirm(action === 'cancel' || args.action === 'cancel' ? t('stop') : t('resumePrompt'))) return
  pendingActions.add(target)
  const controls = $('content').querySelectorAll('.actions button')
  for (const control of controls) control.disabled = true
  feedback()
  try {
    await call(action, args)
    if (target !== selected || !drawer.open) return
    await show(target)
    await refresh()
  } catch (e) {
    if (target === selected && drawer.open) feedback(problem(e), true)
  } finally {
    pendingActions.delete(target)
    for (const control of controls) control.disabled = false
  }
}

function taskHeading(goal) {
  const title = goal?.trim() || t('detailTitle')
  const long = title.length > 32 || /[\r\n]/.test(title)
  const first = long ? title.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0] : title
  setText($('detailTitle'), first)
  $('description').hidden = !long && $('detailTitle').scrollHeight <= $('detailTitle').clientHeight
  if ($('goalText').textContent !== title) setText($('goalText'), title)
}

function conversationLinks(box, links) {
  if (!links.length) return
  box.append(el('h3', msg('conversations')))
  const list = el('div', null, 'links')
  for (const { name, sessionId } of links) {
    const link = button(name || msg('openChat'), () => {
      if (window.frameElement?.bridgeSession?.(sessionId, true)) drawer.close()
      else feedback(msg('unavailableChat'), true)
    })
    link.append(el('span', '↗'))
    list.append(link)
  }
  box.append(list)
}

let detailRequest = 0
let renderedDetail
async function show(args) {
  if (!args) return
  const request = ++detailRequest
  const box = $('content')
  if (selected !== args) {
    selected = args
    renderedDetail = undefined
    feedback()
    drawer.scrollTop = 0
    $('description').open = false
    $('description').hidden = true
    setText($('detailTitle'), msg('detailTitle'))
    box.replaceChildren(el('p', msg('reading')))
    if (!drawer.open) drawer.showModal()
  }
  try {
    const flow = !!args.workflowId
    const info = await call(flow ? 'workflow' : 'result', args)
    if (!drawer.open || selected !== args || request !== detailRequest) return
    if (readFailed) feedback()
    const links = info.conversations.filter(({ sessionId }) => window.frameElement?.bridgeSession?.(sessionId))
    const signature = JSON.stringify([info, links])
    if (signature === renderedDetail) return
    const scroll = drawer.scrollTop
    const status = info.questions.length && info.status === 'running' ? 'waiting' : info.status
    taskHeading(info.goal)
    const meta = el('div', null, 'meta')
    meta.append(phase(status))
    if (info.total) meta.append(el('span', msg('subtasks', info.done, info.total)))
    if (info.root) {
      const repo = el('span', folder(info.root))
      repo.title = info.root
      meta.append(repo)
    }
    box.replaceChildren(meta)
    if (status === 'cancelling') box.append(el('p', msg('stopping')))
    if (info.budgetExceeded) box.append(el('p', info.unpriced ? msg('unknownCost') : msg('limit'), 'danger'))
    if (info.questions.length)
      box.append(el('h3', msg('question')), el('p', info.questions.join('\n'), 'answer'), el('p', msg('askHint')))
    if (info.issue)
      box.append(
        el('h3', msg('issue')),
        el('p', () => diagnostic(info.issue), 'danger'),
      )
    if (status === 'awaiting_review') {
      const review = info.review
      const revise = review?.verdict === 'revise'
      if (review) {
        box.append(el('h3', reviewLabel(review), revise ? 'danger' : 'completed'))
        if (review.feedback) box.append(el('p', review.feedback, 'answer'))
      }
      box.append(el('p', msg(revise ? 'reviseHint' : 'reviewHint')))
    }
    if (info.result) box.append(el('h3', msg('result')), el('p', info.result, 'answer'))
    conversationLinks(box, links)
    const actions = el('div', null, 'actions')
    if (info.canResume) actions.append(button(msg('resume'), () => change('workflow', { ...args, action: 'resume' })))
    if (flow && ['running', 'paused', 'blocked', 'awaiting_review'].includes(info.status))
      actions.append(button(msg('cancelFlow'), () => change('workflow', { ...args, action: 'cancel' }), 'danger'))
    if (info.canCancel) actions.append(button(msg('cancel'), () => change('cancel', args), 'danger'))
    if (actions.childElementCount) box.append(actions)
    renderedDetail = signature
    drawer.scrollTop = scroll
  } catch (e) {
    if (drawer.open && selected === args && request === detailRequest) {
      if (renderedDetail) feedback(problem(e), true, true)
      else box.replaceChildren(el('p', problem(e), 'danger'))
    }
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
