import { diagnostic, locale, setText, t } from './subagent-bridge?asset=i18n.js'
import { msg, option, $, el, button, typeName, stageName, folder, reviewLabel, glyph } from './subagent-bridge?asset=common.js'

let snapshot, show, navigate
export function connect(actions) {
  show = actions.show
  navigate = actions.navigate
}
export function update(data) {
  if (JSON.stringify(snapshot) === JSON.stringify(data)) return
  snapshot = data
  const focused = document.activeElement?.dataset?.key
  renderBoard()
  if (focused) [...document.querySelectorAll('[data-key]')].find(b => b.dataset.key === focused)?.focus({ preventScroll: true })
}

const lanes = ['running', 'awaiting_review', 'blocked', 'completed', 'cancelled']
for (const key of lanes) $('phase').add(option(key))
$('query').oninput = $('phase').onchange = $('projects').onchange = $('sort').onchange = () => renderBoard(true)
$('emptyLanes').onchange = () => renderBoard(true)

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
  if (!workflowId) return card
  const group = el('div', null, 'workflow-card')
  const jump = button(null, () => navigate('space', workflowId), 'space-shortcut')
  jump.dataset.key = 'space-' + workflowId
  jump.dataset.label = 'viewSpace'
  jump.setAttribute('aria-label', t('viewSpace'))
  jump.title = t('viewSpace')
  jump.append(document.querySelector('[data-page="space"] svg').cloneNode(true))
  group.append(card, jump)
  return group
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
