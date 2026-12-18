import { diagnostic, language, locale, setLanguage, setText, t, translate } from './subagent-bridge?asset=i18n.js'

// The embedded board shares DSH's origin. Use the actual UI language, even
// when the saved locale follows the system. Keep the frame and form state alive.
const host = window.frameElement?.ownerDocument.documentElement
let space, spaceRequest = 0
// DSH resolves "system" itself. An absent dark attribute in the frame's
// parent means light, including when the OS prefers dark.
const system = matchMedia('(prefers-color-scheme: dark)')
function syncTheme() {
  const dark = host ? host.ownerDocument.body.hasAttribute('data-ds-dark-theme') : system.matches
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  space?.themeChanged()
}
const themeObserver = new MutationObserver(syncTheme)
function watchTheme() {
  if (host) themeObserver.observe(host.ownerDocument.body, { attributeFilter: ['data-ds-dark-theme'] })
  else system.addEventListener('change', syncTheme)
  syncTheme()
}
watchTheme()
window.addEventListener('pagehide', () => {
  themeObserver.disconnect()
  system.removeEventListener('change', syncTheme)
})
window.addEventListener('pageshow', (event) => {
  if (event.persisted) watchTheme()
})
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
async function navigate(next, workflowId) {
  spaceRequest++
  if (page === 'space') space?.stop()
  page = next
  for (const tab of document.querySelectorAll('nav button')) {
    const current = tab.dataset.page === next
    $(tab.dataset.page).hidden = !current
    if (current) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  }
  error()
  if (page === 'space') return refreshSpace(workflowId)
  if (page === 'settings') void updateHooks('status')
  if (page === 'settings' && !loaded) {
    try {
      await loadProfile()
      loaded = true
      catalog = await call('models')
      if (editor.open) $('findModel').oninput()
    } catch (e) {
      error(e)
    }
  } else if (page !== 'settings') await refresh()
}
for (const tab of document.querySelectorAll('nav button')) tab.onclick = () => navigate(tab.dataset.page)
const lanes = ['running', 'awaiting_review', 'blocked', 'completed', 'cancelled']
for (const key of lanes) $('phase').add(option(key))
$('query').oninput = $('phase').onchange = $('projects').onchange = $('sort').onchange = () => renderBoard(true)
$('emptyLanes').onchange = () => renderBoard(true)
$('refresh').onclick = refresh
const drawer = $('detail')
$('dismiss').onclick = () => drawer.close()
// Backdrop events target the dialog too. Both ends of the click must be
// outside so selecting text or dragging a scrollbar cannot dismiss it.
for (const dialog of document.querySelectorAll('dialog')) {
  let pressedOutside = false
  function outside(event) {
    if (event.target !== dialog || event.button !== 0) return false
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
  }
  dialog.onpointerdown = (event) => { pressedOutside = outside(event) }
  dialog.onpointercancel = () => { pressedOutside = false }
  dialog.onclick = (event) => {
    if (pressedOutside && outside(event)) dialog.close()
    pressedOutside = false
  }
  dialog.onclose = () => {
    pressedOutside = false
    if (dialog === drawer && !drawer.open) selected = undefined
  }
}

function cell(title, subtitle, tooltip) {
  const node = el('span')
  if (typeof title === 'string') node.title = title
  node.append(el('strong', title))
  if (subtitle) {
    const detail = el('small', subtitle)
    if (tooltip) detail.title = tooltip
    node.append(detail)
  }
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
  const text = goal || title || task_name
  const first = text?.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0]
  const brief = first && first.length >= 6 && first.length < text.length
  const heading = el('strong', brief ? first.replace(/[。.]+$/, '') : text || msg('directTask'))
  heading.title = text || ''
  const head = el('span', null, 'card-head')
  const repo = el('span', folder(root), 'repo')
  if (root !== '(default)') repo.title = root
  head.append(glyph('M2 16V4h6l2 2h8v10zM2 8h16'), repo)
  card.append(head, heading)
  if (brief && ['completed', 'cancelled'].includes(lane)) {
    const rest = text.slice(first.length).trim()
    // Board summaries can end mid-word. Prefer one complete sentence.
    const sentence = rest.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0]
    if (sentence) card.append(el('span', sentence + (sentence === rest && text.length === 120 ? '…' : ''), 'excerpt'))
  }
  const tags = el('span', null, 'tags')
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
  if (models.length) footer.append(tags)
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
    head.append(stamp)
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
  const occupied = new Set(visible.map((task) => task.lane))
  $('emptyLanes').parentElement.hidden = !!filter || !visible.length || occupied.size === lanes.length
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
    ...lanes.filter((key) => occupied.has(key) || (!filter && $('emptyLanes').checked)).map((key) => {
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

function renderShares(groups) {
  const totals = new Map()
  let total = 0
  for (const { model, totalTokens } of groups) {
    if (!(totalTokens > 0)) continue
    totals.set(model, (totals.get(model) || 0) + totalTokens)
    total += totalTokens
  }
  const models = [...totals].sort((a, b) => b[1] - a[1])
  const colors = ['blue', 'mint', 'violet', 'amber', 'rose', 'muted']
  if (models.length > colors.length) {
    const rest = models.splice(colors.length - 1)
    models.push([null, rest.reduce((sum, [, n]) => sum + n, 0)])
  }
  const shares = $('shares')
  shares.replaceChildren()
  if (!total) shares.append(el('small', msg('noTokens')))
  let start = 0
  const stops = []
  for (const [i, [model, tokens]] of models.entries()) {
    const color = 'var(--' + colors[i] + ')'
    const percent = (tokens / total) * 100
    stops.push(color + ' ' + start + '% ' + (start + percent) + '%')
    start += percent
    const item = el('div', null, 'share')
    item.style.setProperty('--swatch', color)
    const name = model === null ? msg('otherModels') : model === '(unknown)' ? msg('unknownModel') : model
    const label = el('span', name)
    if (model) label.title = model
    item.append(label, el('small', () => number(tokens)), el('strong', percent < .1 ? '<0.1%' : +percent.toFixed(1) + '%'))
    shares.append(item)
  }
  $('shareRing').style.background = total ? 'conic-gradient(' + stops.join(',') + ')' : ''
  setText($('tokenTotal'), () => {
    $('tokenTotal').title = number(total)
    return total.toLocaleString(locale, { notation: 'compact', maximumFractionDigits: 1 })
  })
}

function render() {
  renderBoard()
  const { usage } = snapshot
  renderShares(usage.groups)
  setText($('daily'), () => money(usage.today, usage.currency))
  setText($('pricing'), () =>
    [
      usage.dailyBudget != null && t('budget', money(usage.dailyBudget, usage.currency)),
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
        cell(g.model === '(unknown)' ? msg('unknownModel') : g.model, folder(g.root || '(default)'), g.root),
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

async function refreshSpace(workflowId) {
  const request = ++spaceRequest
  try {
    if (!space) {
      const { createSpace } = await import('./subagent-bridge?asset=space.js')
      if (request !== spaceRequest) return
      space = createSpace({ $, el, button, stageName, typeName, refreshSpace, show })
    }
    if (workflowId) space.pick(workflowId)
    const data = await call('collaboration', { workflowId: workflowId ?? space.id() })
    if (request !== spaceRequest) return
    syncLanguage(data.locale)
    space.update(data)
    if (selected && drawer.open && !pendingActions.has(selected)) await show(selected)
    if (request !== spaceRequest) return
    const updated = Date.now()
    setText($('sync'), () => t('updated', time(updated)))
    error()
  } catch (e) {
    if (request !== spaceRequest) return
    space?.stop()
    error(e)
    setText($('sync'), msg('disconnected'))
  }
}

async function refresh() {
  if (page === 'space') return refreshSpace()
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
    if (page === 'space') return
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
    if (page === 'space') return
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
    if (flow && page !== 'space') actions.append(button(msg('viewSpace'), () => {
      drawer.close()
      void navigate('space', args.workflowId)
    }, 'primary'))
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

// The overview shows the effective assignment. Only the open editor owns a
// working copy. Closing it never changes the draft or writes a policy.
const routeIcons = {
  coding: 'm6 5-4 5 4 5m8-10 4 5-4 5M12 3 8 17',
  ui: 'M3 3h14v14H3zM3 7h14m-9 0v10',
  documentation: 'M4 2h8l4 4v12H4zM12 2v5h4M7 10h6m-6 4h4',
  review: 'M10 2c2 2 5 2 7 3v5q0 5-7 8-7-3-7-8V5q4-1 7-3ZM7 10l2 2 4-4',
  complex: 'm10 2 8 5-8 5-8-5zM2 11l8 5 8-5',
  research: 'M14 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM13 13l5 5',
  other: 'M4 5h12M4 10h12M4 15h12',
}
function glyph(path) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS(ns, 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}
const shortName = (model) => model.slice(model.indexOf('/') + 1)
const candidate = (entry) => typeof entry === 'string' ? { model: entry } : { ...entry }
function pool(route) {
  return {
    pool: (route?.pool ?? (Array.isArray(route) ? route : route ? [route] : [])).map(candidate),
    fallback: (route?.fallback ?? []).map(candidate),
    strategy: route?.strategy === 'random' ? 'random' : 'round_robin',
  }
}
let catalog = [], planner, executor, routes, scope, dirty
const editor = $('editor')
function changed() {
  dirty = true
  $('notice').className = ''
  setText($('notice'), msg('unsaved'))
}
function assignment(node, route) {
  const names = route.pool.map((m) => m.model)
  node.title = names.join(', ')
  setText(node, names.length ? shortName(names[0]) + (names.length > 1 ? '  +' + (names.length - 1) : '') : msg('pickExecutor'))
}
function renderRoles() {
  if (planner === 'caller') {
    setText($('planName'), msg('caller'))
    $('planName').title = ''
  } else assignment($('planName'), pool(planner))
  assignment($('execName'), executor)
  $('executor').classList.toggle('unset', !executor.pool.length)
  for (const row of $('routes').children) {
    const route = routes[row.dataset.route]
    const inherited = !route.pool.length
    row.querySelector('small').hidden = !inherited
    if (inherited) row.title = executor.pool.map((m) => m.model).join(', ')
    else row.removeAttribute('title')
    const name = row.querySelector('strong')
    name.hidden = inherited && !executor.pool.length
    assignment(name, inherited ? executor : route)
  }
}
function editRole(kind, key) {
  const planning = kind === 'planner'
  const data = pool(planning ? planner === 'caller' ? null : planner : key ? routes[key] : executor)
  let list = data.pool
  const search = $('findModel')
  const choices = $('models')
  setText($('editTitle'), key ? () => typeName(key) : msg(planning ? 'planning' : 'execution'))
  $('poolTools').hidden = planning
  $('resetRoute').hidden = !key
  $('strategy').value = data.strategy
  search.value = ''

  function select(model) {
    if (planning) list.length = 0
    if (model) list.push({ model })
    search.value = ''
    renderSelection()
    search.focus()
  }
  function filterModels() {
    const query = search.value.trim()
    const match = (name) => name.toLowerCase().includes(query.toLowerCase())
    choices.replaceChildren()
    function choice(model, name) {
      const picked = model ? list.some(m => m.model === model) : !list.length
      const option = button(null, () => select(model))
      option.append(el('span', name), glyph(picked ? 'M3 10l5 5 9-10' : 'M4 10h12M10 4v12'))
      option.disabled = picked || list.length >= 32
      if (model) {
        option.title = model
        option.setAttribute('aria-label', model)
      }
      choices.append(option)
    }
    if (planning && match('codex ' + t('caller'))) choice(null, msg('caller'))
    if (/^[^/\s]+\/\S+$/.test(query) && !catalog.includes(query)) choice(query, msg('useModel', query))
    let provider
    for (const model of catalog) {
      if (!match(model)) continue
      const next = model.split('/')[0]
      if (next !== provider) choices.append(el('h3', next))
      provider = next
      choice(model, shortName(model))
    }
    if (!choices.childElementCount) choices.append(el('p', msg('modelHint')))
    choices.scrollTop = 0
  }
  function renderSelection() {
    const reserve = list === data.fallback
    setText($('primaryPool'), () => [t('candidates'), data.pool.length || ''].join(' ').trim())
    setText($('reservePool'), () => [t('reserves'), data.fallback.length || ''].join(' ').trim())
    $('primaryPool').setAttribute('aria-pressed', String(!reserve))
    $('reservePool').setAttribute('aria-pressed', String(reserve))
    $('reservePool').disabled = !data.pool.length && !data.fallback.length
    $('strategy').hidden = reserve || data.pool.length < 2
    const selected = $('selectedModels')
    selected.replaceChildren()
    if (!list.length) selected.append(el('p', msg(planning ? 'caller' : reserve ? 'fallback' : key ? 'routeHint' : 'executionHelp')))
    list.forEach((entry, index) => {
      const row = el('div', null, 'model')
      const name = el('span', entry.model)
      name.title = entry.model
      const effort = el('select')
      effort.dataset.label = 'effort'
      translate(effort)
      for (const level of new Set(['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', entry.reasoningEffort ?? '']))
        effort.add(option(level || 'defaultEffort', level))
      effort.value = entry.reasoningEffort ?? ''
      effort.onchange = () => { entry.reasoningEffort = effort.value || undefined }
      const remove = button(null, () => {
        list.splice(index, 1)
        renderSelection()
        search.focus()
      }, 'remove')
      remove.append(glyph('M5 5l10 10M15 5 5 15'))
      remove.dataset.label = 'remove'
      translate(remove)
      row.append(name, effort, remove)
      selected.append(row)
    })
    const missingPrimary = !data.pool.length && !!data.fallback.length
    $('applyEdit').disabled = missingPrimary
    $('poolWarning').hidden = !missingPrimary
    filterModels()
  }
  for (const [id, items] of [['primaryPool', data.pool], ['reservePool', data.fallback]]) {
    $(id).onclick = () => {
      list = items
      search.value = ''
      renderSelection()
    }
  }
  search.oninput = filterModels
  editor.onkeydown = e => {
    if (e.isComposing || (e.target !== search && !choices.contains(e.target))) return
    const buttons = [...choices.querySelectorAll('button:enabled')]
    if (e.target === search && e.key === 'Enter') {
      e.preventDefault()
      if (search.value.trim()) buttons[0]?.click()
    } else if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      const next = buttons.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)
      const target = buttons[next] ?? search
      target.focus()
    }
  }
  function apply() {
    data.strategy = $('strategy').value
    if (planning) planner = data.pool[0] || 'caller'
    else if (key) routes[key] = data
    else executor = data
    renderRoles()
    changed()
    editor.close()
  }
  $('resetRoute').onclick = () => {
    data.pool.length = data.fallback.length = 0
    apply()
  }
  $('applyEdit').onclick = apply
  renderSelection()
  editor.showModal()
}
$('closeEditor').onclick = $('cancelEdit').onclick = () => editor.close()
$('planner').onclick = () => editRole('planner')
$('executor').onclick = () => editRole('executor')
$('profile').oninput = changed
for (const input of document.querySelectorAll('.stepper input')) {
  for (const increase of [false, true]) {
    const control = button(null, () => {
      if (increase) input.stepUp()
      else input.stepDown()
      changed()
    })
    control.append(glyph(increase ? 'M4 10h12M10 4v12' : 'M4 10h12'))
    control.dataset.label = (increase ? 'increase' : 'decrease') + (input.id === 'revisions' ? 'Revisions' : 'Concurrency')
    translate(control)
    if (increase) input.after(control)
    else input.before(control)
  }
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

async function loadProfile(cwd = '') {
  const { profile: p } = await call('policy', { cwd })
  displayProfile(p, cwd)
}
function displayProfile(p, cwd) {
  scope = cwd
  dirty = false
  setText($('scopeName'), scope ? folder(scope) : msg('allProjects'))
  $('scopeName').title = scope
  modeInputs.value = p.mode ?? 'auto'
  describeMode()
  setText($('notice'), '')
  planner = p.planner ?? 'caller'
  executor = pool(p.executor)
  routes = Object.create(null)
  $('routes').replaceChildren()
  for (const key of new Set([...types, ...Object.keys(p.routes)])) {
    routes[key] = pool(p.routes[key])
    const row = button(null, () => editRole('route', key))
    row.dataset.route = key
    row.setAttribute('aria-haspopup', 'dialog')
    row.append(glyph(routeIcons[key] ?? routeIcons.other), el('span', () => typeName(key)),
      el('small', msg('defaultRoute')), el('strong'), glyph('m8 5 5 5-5 5'))
    $('routes').append(row)
  }
  renderRoles()
  $('revisions').value = p.maxRevisions
  $('concurrency').value = p.concurrency
  $('independent').checked = !!p.independentReview
  $('escalate').checked = !!p.escalate
  $('save').disabled = false
  $('profile').inert = false
}
$('changeScope').onclick = () => {
  $('project').value = scope ?? ''
  $('scopeDialog').showModal()
}
$('scopeForm').querySelector('button').onclick = () => $('scopeDialog').close()
$('scopeForm').onsubmit = async (e) => {
  e.preventDefault()
  if (dirty && !confirm(t('discardPrompt'))) return
  $('load').disabled = true
  try {
    await loadProfile($('project').value.trim())
    error()
  } catch (e) {
    error(e)
  } finally {
    $('load').disabled = false
    $('scopeDialog').close()
  }
}
$('profile').onsubmit = async (e) => {
  e.preventDefault()
  const notice = $('notice')
  const invalid = (key) => {
    setText(notice, msg(key))
    notice.className = 'danger'
  }
  $('save').disabled = true
  $('profile').inert = $('changeScope').disabled = true
  try {
    const mode = modeInputs.value
    if (mode !== 'off' && !executor.pool.length) return invalid('needDefaultExecutor')
    if (!planner) return invalid('needPlanner')
    const effective = await call('configure', {
      cwd: scope,
      profile: {
        mode,
        planner,
        executor: executor.pool.length ? executor : undefined,
        routes: Object.fromEntries(Object.entries(routes).filter(([, route]) => route.pool.length)),
        concurrency: +$('concurrency').value,
        maxRevisions: +$('revisions').value,
        independentReview: $('independent').checked,
        escalate: $('escalate').checked,
      },
    })
    // Clearing a project override can reveal a parent route.
    displayProfile(effective, scope)
    setText(notice, msg('saved'))
    notice.className = 'success'
  } catch (e) {
    setText(notice, problem(e))
    notice.className = 'danger'
  } finally {
    $('profile').inert = $('changeScope').disabled = false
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
