import { diagnostic, t } from './subagent-bridge?asset=i18n.js'
import { button, duration, el, number } from './subagent-bridge?asset=common.js'

function metric(label, value) {
  const box = el('div')
  box.append(el('span', t(label)), el('strong', value))
  return box
}

export function inspect(agent, { label, color, sample, close }) {
  const card = el('div', null, 'artifact')
  card.style.setProperty('--tone', color)
  const top = el('div', null, 'identity')
  const title = el('strong', label)
  title.title = label
  top.append(title, el('span', t(agent.status)))
  card.append(top)
  if (agent.model) {
    const model = el('div', agent.model, 'engine-name')
    model.title = agent.model
    card.append(model)
  }
  const { durationMs, startedAt, tokens, sessionId } = agent.attempt ?? {}
  const stats = el('div', null, 'metrics')
  const clock = metric('duration', duration(durationMs))
  stats.append(clock, metric('tokens', tokens == null ? '—' : number(tokens)))
  card.append(stats)
  if (startedAt != null) {
    const tick = () => {
      clock.lastChild.textContent = duration(Math.max(0, Date.now() - startedAt))
      if (card.isConnected) setTimeout(tick, 1000)
    }
    queueMicrotask(tick)
  }
  const { questions, issue } = agent.attention ?? {}
  if (issue || questions?.length) {
    const notice = el('div', null, 'attention ' + agent.status)
    notice.append(el('strong', t(questions?.length ? 'waiting' : 'issue')))
    for (const text of questions?.length ? questions : [diagnostic(issue)]) notice.append(el('p', text))
    card.append(notice)
  }
  if (agent.activity && ['accepted', 'dispatching', 'running'].includes(agent.status))
    card.append(el('small', t(agent.activity)))
  if (agent.dependsOn?.length) card.append(el('small', t('needs') + ' · ' + agent.dependsOn.join(', ')))
  if (agent.files?.length) {
    const extra = agent.fileCount - agent.files.length
    const files = el('small', t('inScope') + ' · ' + agent.files.join(', ') + (extra ? ' +' + extra : ''))
    files.title = files.textContent
    card.append(files)
  } else if (agent.fileCount === 0) card.append(el('small', t('noWrites')))
  for (const check of agent.checks ?? []) {
    const row = el('div', null, 'proof')
    const counts = check.total != null ? check.passed + '/' + check.total + ' ' : ''
    row.append(el('code', check.runner), el('span', counts + t(check.status), check.status))
    card.append(row)
  }
  const actions = el('div', null, 'node-actions')
  actions.append(button(t('inspection'), close))
  if (!sample) {
    const chat = button(t('openChat') + ' ↗', () => {
      if (window.frameElement?.bridgeSession?.(sessionId, true)) return
      chat.disabled = true
      card.append(el('small', t('unavailableChat')))
    }, 'open-chat')
    chat.disabled = !sessionId || !window.frameElement?.bridgeSession?.(sessionId)
    if (chat.disabled) chat.title = t('noSession')
    actions.append(chat)
  }
  card.append(actions)
  return card
}
