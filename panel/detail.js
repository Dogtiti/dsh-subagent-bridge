import { diagnostic, setText, t } from './subagent-bridge?asset=i18n.js'
import { msg, problem, $, el, button, phase, call, folder, reviewLabel } from './subagent-bridge?asset=common.js'

let selected, navigate, refresh, currentPage
export function connect(actions) {
  navigate = actions.navigate
  refresh = actions.refresh
  currentPage = actions.currentPage
}
export async function syncDetail() {
  if (selected && drawer.open && !pendingActions.has(selected)) await show(selected)
}
const drawer = $('detail')
$('dismiss').onclick = () => drawer.close()
drawer.addEventListener('close', () => { if (!drawer.open) selected = undefined })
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
export async function show(args) {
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
    if (flow && currentPage() !== 'space') actions.append(button(msg('viewSpace'), () => {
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
