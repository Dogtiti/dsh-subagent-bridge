import { locale, t } from './subagent-bridge?asset=i18n.js'
import { $, el, button, stageName, typeName } from './subagent-bridge?asset=common.js'
import { inspect } from './subagent-bridge?asset=inspect.js'
import { example } from './subagent-bridge?asset=example.js'
import { orbit } from './subagent-bridge?asset=orbit.js'
import { hub, indexAt, position, timeline } from './subagent-bridge?asset=replay.js'

const active = s => ['running', 'dispatching', 'accepted'].includes(s)
const danger = s => ['blocked', 'failed', 'revise', 'suggest', 'uncertain', 'errored'].includes(s)
const pageSize = 6
const icons = {
  hub: 'M3 12h5m8 0h5M8 12a4 4 0 1 0 8 0 4 4 0 0 0-8 0M2 10v4m20-4v4',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  test: 'M9 3h6m-5 0v6l-6 10q-1 2 2 2h12q3 0 2-2L14 9V3m-7 11h10',
  review: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5Zm-4 10 3 3 5-6',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  done: 'm4 12 5 5L20 6',
}
function glyph(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 24 24')
  const shape = document.createElementNS(svg.namespaceURI, 'path')
  shape.setAttribute('d', path)
  svg.append(shape)
  return svg
}

export function createSpace({ refreshSpace, show }) {
  const picker = $('flowPicker'), scrub = $('scrub'), play = $('playSpace')
  const paint = orbit($('orbit')), reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let space, track, cursor, selected, signature, inspectionKey, requested, roster, members
  let page = 0, frame, previous, elapsed = 0, liveTime = 0, playing = false, liveCue
  const name = a => a.role ? stageName(a.role) : a.name
  const lead = () => t(space.caller ? 'handOwner' : space.batch ? 'handBatch' : 'handLead')
  const date = at => Number.isFinite(at) ? new Date(at).toLocaleTimeString(locale, { hour12: false }) : ''
  const id = () => requested ?? (selected != null || cursor != null ? space?.workflowId : undefined)
  const result = check => check?.total != null ? t('handCheck', check.passed, check.total) : check && t(check.status)
  const hasMotion = () => !reduced.matches && cursor == null && (active(space.status) || liveCue)
  const caption = $('handoff')
  let colors, green, coral, blue, rose
  const roleColor = (a, i) => !a ? blue : a.role ? rose : colors[i % colors.length]
  function themeChanged() {
    // Read the CSS palette once per theme change, never on an animation frame.
    const style = getComputedStyle($('space'))
    const ink = name => style.getPropertyValue('--' + name).trim()
    colors = ['mint', 'violet', 'amber', 'sky'].map(ink)
    green = ink('mint')
    coral = ink('red')
    blue = ink('sky')
    rose = ink('rose')
    if (!space || !track) return
    track.cues = track.cues.map(cueStyle)
    if (liveCue) liveCue = cueStyle(liveCue)
    for (const [i, member] of members ?? []) member.color = roleColor(space.agents[i], i)
    marks()
    draw()
  }
  themeChanged()

  function describe({ event: e, paths }) {
    const actor = space.agents[e.index]
    const source = space.agents[paths[0]?.[0]]
    const by = actor ? name(actor) : lead()
    switch (e.kind) {
      case 'created': return [lead(), t('flowCreated')]
      case 'start': {
        if (!paths.length) return [by, t('handStart')]
        const sender = paths.length > 1 ? t('handGroup', paths.length) : source ? name(source) : lead()
        const verb = !source ? 'handAssign' : actor.role ? 'handReview' : 'handNext'
        return [sender, t(verb, by)]
      }
      case 'finish': {
        const check = e.checks?.at(-1)
        return [by, [t(e.status), check?.runner, result(check)].filter(Boolean).join(' · ')]
      }
      case 'revise': return [by, t('handBack', e.task)]
      case 'suggest': return [by, t('handSuggest', e.task || t('flow'))]
      case 'accept': return [by, t(e.role === 'independent' ? 'passed' : 'handAccept')]
      default: return [by, t(e.kind)]
    }
  }
  function cueStyle(cue) {
    const e = cue.event, agent = space.agents[e.index]
    const color = danger(e.kind) || danger(e.status) ? coral : roleColor(agent, e.index)
    const source = space.agents[cue.paths[0]?.[0]]
    const label = e.kind === 'revise' ? t('handoffBack')
      : e.kind === 'start' ? (source ?? agent)?.files?.[0]?.split('/').pop() || (agent && name(agent))
      : e.kind === 'suggest' ? t('reviewChanges') : e.kind === 'accept' ? t('passed')
      : result(e.checks?.at(-1)) || t(e.status ?? 'unknown')
    return { ...cue, color, label }
  }

  function stopPlay() {
    cancelAnimationFrame(frame)
    previous = undefined
    playing = false
  }
  function stop() {
    stopPlay()
    paint.set(null)
    $('core').replaceChildren()
    signature = inspectionKey = liveCue = undefined
  }
  function reset() {
    stop()
    selected = cursor = roster = undefined
    page = elapsed = liveTime = 0
  }
  function choose(index) {
    stopPlay()
    const last = selected
    selected = index === selected ? undefined : index
    draw()
    if (selected != null) $('core').querySelector('button')?.focus({ preventScroll: true })
    else members.get(last)?.node.focus({ preventScroll: true })
  }
  $('core').onclick = e => {
    if (e.target === $('core')) choose(undefined)
  }
  $('core').onkeydown = e => {
    if (e.key === 'Escape') choose(undefined)
  }

  // Keep the same buttons, text slots and accessible focus for an entire
  // workflow page, even when the model, locale or receipt changes.
  function mount(agents) {
    const visible = agents.slice(page * pageSize, (page + 1) * pageSize)
    const key = JSON.stringify([space.workflowId, page, visible.map(a => [a.name, a.type, a.role])])
    if (roster === key) return
    roster = key
    members = new Map()
    const group = () => el('div', null, 'stations')
    const groups = [group(), group(), group()]
    const workerCount = visible.filter(a => !a.role).length
    const split = workerCount > 3 ? Math.ceil(visible.length / 2) : workerCount || Math.ceil(visible.length / 2)
    for (const [offset, a] of [null, ...visible].entries()) {
      const i = a ? page * pageSize + offset - 1 : hub
      const node = button(null, a ? () => choose(i) : () => {
        if (space.sample) return latest()
        $('spaceDetail').click()
      }, 'member')
      if (a) node.dataset.member = i
      else node.classList.add('leader')
      const badge = el('span', null, 'insignia')
      const icon = !a ? 'hub' : a.role || a.type === 'review' ? 'review'
        : /test|check|spec/i.test(a.name) ? 'test' : a.type === 'coding' ? 'code' : 'file'
      badge.append(glyph(icons[icon]), glyph(icons.done))
      const title = el('strong'), engine = el('span', null, 'engine'), state = el('small')
      node.append(badge, title, engine, state)
      groups[!a ? 0 : offset <= split ? 1 : 2].append(node)
      members.set(i, { badge, node, title, engine, state, color: roleColor(a, i) })
    }
    const columns = groups.filter(g => g.children.length)
    $('cast').replaceChildren(...columns)
    $('cast').dataset.columns = columns.length
    $('cast').dataset.rows = Math.max(...columns.map(g => g.children.length))
  }

  function updateMember(i, item, a, summary, event) {
    const { node, title, engine, state, color } = item
    const set = (target, text) => { if (target.textContent !== text) target.textContent = text }
    const status = a?.status ?? (cursor == null ? space.status : event.kind === 'accept' && event.index == null ? 'completed' : 'running')
    const change = cursor != null && event.kind === 'revise' && !!a && a.name === event.task
    const check = a?.checks?.at(-1)
    const scope = a?.files?.[0]?.split('/').pop()
    const role = !a ? lead() : a.role ? stageName(a.role) : typeName(a.type) || t('execute')
    const identity = a ? name(a) : lead()
    set(title, identity)
    set(engine, a ? a.model || (a.role ? t('notStarted') : role) : summary)
    const evidence = result(check) || (a?.activity && active(status) ? t(a.activity) : scope)
    set(state, [change ? t('handoffBack') : t(status), evidence].filter(Boolean).join(' · '))
    node.title = [identity, a?.model, scope && t('handScope', scope), state.textContent].filter(Boolean).join(' · ')
    item.label = scope || identity
    item.ink = status === 'waiting' ? colors[2] : change || danger(status) || check?.status === 'failed' ? coral : color
    item.busy = active(status)
    const bad = item.ink === coral
    node.dataset.state = status === 'blocked' ? status : bad ? 'error' : item.busy ? 'busy' : status
    if (a) node.setAttribute('aria-pressed', String(i === selected))
    node.style.setProperty('--tone', item.ink)
  }

  function marks() {
    const { cues, duration } = track
    const ticks = [], spans = [], started = new Map()
    const percent = time => 100 * time / duration + '%'
    for (const cue of cues) {
      const { event, time, color } = cue
      const tick = el('span', null, event.kind)
      tick.style.left = percent(time)
      tick.style.setProperty('--tone', color)
      ticks.push(tick)
      if (event.kind === 'start') started.set(event.index, time)
      if (event.kind === 'finish' && started.has(event.index)) {
        const start = started.get(event.index)
        const lane = el('span')
        lane.style.left = percent(start)
        lane.style.width = percent(time - start)
        lane.style.top = (event.index % 6) * 3 + 'px'
        lane.style.background = color
        spans.push(lane)
        started.delete(event.index)
      }
    }
    $('milestones').replaceChildren(...ticks)
    $('activityTracks').replaceChildren(...spans)
    scrub.max = duration
    $('jumpBack').hidden = !cues.some(c => c.event.kind === 'revise')
    $('jumpBack').title = t('jumpBack')
    play.disabled = scrub.disabled = cues.length < 2
  }

  function renderInspection(agent) {
    const core = $('core')
    core.hidden = !agent
    const color = agent && members.get(selected).ink
    // Preserve text selection and in-progress clicks across other workers' events.
    const key = agent && JSON.stringify([locale, selected, space.sample, color, agent])
    if (inspectionKey === key) return
    if (!agent) {
      core.replaceChildren()
      inspectionKey = undefined
      return
    }
    const focus = core.contains(document.activeElement) && document.activeElement
    const card = inspect(agent, {
      label: name(agent), color, sample: space.sample, close: () => choose(undefined),
    })
    core.replaceChildren(card)
    inspectionKey = key
    if (focus) {
      const chat = focus.classList.contains('open-chat') && card.querySelector('.open-chat:enabled')
      ;(chat || card.querySelector('button')).focus({ preventScroll: true })
    }
  }

  function render() {
    const replay = cursor != null
    const index = cursor ?? track.cues.length - 1
    const cue = track.cues[index], event = cue?.event
    const agents = position(space, cursor)
    const tasks = agents.filter(a => !a.role)
    const summary = tasks.length ? t('handSummary', tasks.filter(a => a.status === 'completed').length, tasks.length)
      : stageName(space.stage)
    const current = agents.findIndex(a => active(a.status) || a.status === 'waiting')
    const target = event?.kind === 'revise' ? agents.findIndex(a => a.name === event.task) : event?.index
    const focus = selected ?? (replay ? target : current)
    const pages = Math.max(1, Math.ceil(agents.length / pageSize))
    if (focus >= 0) page = Math.floor(focus / pageSize)
    page = Math.min(page, pages - 1)
    $('paging').hidden = pages === 1
    $('agentPage').textContent = (page + 1) + ' / ' + pages
    mount(agents)
    for (const [i, member] of members) updateMember(i, member, agents[i], summary, event)
    renderInspection(agents[selected])

    const accent = replay ? cue.color : danger(space.status) ? coral : space.status === 'completed' ? green : blue
    const [by, message] = replay ? describe(cue) : current >= 0
      ? [name(agents[current]), [t(agents[current].status), summary].join(' · ')] : [lead(), summary]
    caption.style.setProperty('--tone', accent)
    caption.replaceChildren(el('strong', by), el('span', message))
    caption.title = by + ' · ' + message
    $('spaceStatus').textContent = t(replay ? 'replayState' : active(space.status) ? 'liveState' : space.status)
    $('spaceStatus').style.setProperty('--tone', accent)
    $('eventTime').textContent = space.sample ? '+' + Math.floor(event.at / 1000) + 's' : date(event?.at)
    play.querySelector('span').textContent = t(playing ? 'pauseSpace' : replay ? 'resumeSpace' : 'playSpace')
    play.querySelector('path').setAttribute('d', playing ? 'M4 3h4v14H4zm8 0h4v14h-4z' : 'M5 2 18 10 5 18Z')
    scrub.setAttribute('aria-valuetext', $('eventTime').textContent + ' ' + caption.title)
    $('latest').disabled = !replay
    $('latest').textContent = t(replay ? 'latestState' : 'latestView')
    // Only retain transfers that can still be visible, including overlapping dispatches.
    const cues = []
    if (replay) {
      for (let i = index; i >= 0 && cue.time - track.cues[i].time < 1580; i--) cues.unshift(track.cues[i])
    } else if (liveCue) cues.push(liveCue)
    const links = []
    for (const i of members.keys()) {
      if (i === hub) continue
      const a = agents[i]
      const deps = a.role === 'independent' || a.role === 'review'
        ? tasks.map(job => job.name) : a.dependsOn ?? []
      if (!deps.length) links.push([hub, i])
      for (const dep of deps) {
        const from = agents.findIndex(job => job.name === dep)
        if (from >= 0) links.push([from, i])
      }
    }
    paint.set({ members, links, cues })
  }

  function paintFrame() {
    const replay = cursor != null
    const time = replay ? (reduced.matches ? track.cues[cursor].time : elapsed) : track.duration
    scrub.value = time
    paint.draw(replay ? time : liveTime, reduced.matches)
  }
  function tick(now) {
    if (document.hidden || $('space').hidden || !space) return
    const dt = previous == null ? 0 : now - previous
    previous = now
    if (playing) {
      elapsed += dt
      if (elapsed >= track.duration) {
        liveTime = track.duration
        return latest()
      }
      const index = indexAt(track.cues, elapsed)
      if (cursor !== index) {
        cursor = index
        render()
      } else if (reduced.matches) {
        frame = requestAnimationFrame(tick)
        return
      }
    } else {
      liveTime += dt
      if (liveCue && liveTime - liveCue.time > 1580) liveCue = undefined
    }
    paintFrame()
    if (playing || hasMotion()) frame = requestAnimationFrame(tick)
  }
  function draw() {
    cancelAnimationFrame(frame)
    if (!space || $('space').hidden || $('studio').hidden) return
    render()
    paintFrame()
    previous = undefined
    if (!document.hidden && (playing || hasMotion())) frame = requestAnimationFrame(tick)
  }
  function latest() {
    stopPlay()
    selected = cursor = liveCue = undefined
    draw()
  }
  function seek(time) {
    stopPlay()
    selected = undefined
    elapsed = time
    cursor = indexAt(track.cues, time)
    draw()
  }
  play.onclick = () => {
    if (playing) {
      stopPlay()
      return draw()
    }
    playing = true
    selected = undefined
    if (cursor == null || elapsed >= track.duration) cursor = elapsed = 0
    draw()
  }
  scrub.oninput = () => seek(scrub.valueAsNumber)
  scrub.onkeydown = e => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const i = cursor ?? track.cues.length - 1
    seek(track.cues[Math.max(0, Math.min(i + step, track.cues.length - 1))].time)
  }
  $('latest').onclick = latest
  $('jumpBack').onclick = () => {
    const revisions = track.cues.filter(c => c.event.kind === 'revise')
    const next = revisions.find(c => cursor == null || c.time > elapsed) ?? revisions[0]
    if (next) seek(next.time + 520)
  }
  $('playExample').onclick = () => {
    update({ items: [], space: example() })
    play.click()
    play.focus()
  }
  $('exitSample').onclick = () => {
    update({ items: [] }, true)
    $('playExample').focus()
  }
  $('spaceDetail').onclick = () => {
    if (!space || space.sample) return
    stopPlay()
    selected = undefined
    draw()
    show({ workflowId: space.workflowId })
  }
  for (const [id, delta] of [['prevAgents', -1], ['nextAgents', 1]]) $(id).onclick = () => {
    stopPlay()
    selected = -1
    const pages = Math.ceil(space.agents.length / pageSize)
    page = (page + pages + delta) % pages
    draw()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPlay()
    else draw()
  })
  reduced.addEventListener('change', draw)
  picker.onchange = () => {
    reset()
    requested = picker.value
    $('studio').hidden = true
    void refreshSpace(requested)
  }

  function update(data, exitSample = false) {
    if (!data.space && !data.items.length && space?.sample && !exitSample) return
    const sample = !!data.space?.sample
    picker.hidden = $('spaceDetail').hidden = sample
    $('sampleLabel').hidden = $('exitSample').hidden = !sample
    if (data.items.length && !data.space) {
      reset()
      requested = space = undefined
      $('studio').hidden = true
      return void refreshSpace()
    }
    const same = !!space && !!data.space && data.space.workflowId === space.workflowId
    if (!same) reset()
    $('spaceEmpty').hidden = !!data.space
    $('studio').hidden = !data.space
    const key = JSON.stringify([locale, data])
    if (signature === key) return
    const newEvent = signature && same && cursor == null && data.space?.events.length > space?.events.length
    signature = key
    space = data.space
    if (!space) {
      requested = undefined
      return
    }
    track = timeline(space)
    track.cues = track.cues.map(cueStyle)
    if (newEvent && !reduced.matches) liveCue = { ...track.cues.at(-1), time: liveTime }
    picker.replaceChildren(...data.items.map(f => {
      const date = f.createdAt ? new Date(f.createdAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : ''
      const title = (f.goal || t('flow')).split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0].replace(/[。.]+$/, '')
      return new Option([title, date, t(f.status)].filter(Boolean).join(' · '), f.workflowId)
    }))
    if (!sample) picker.value = space.workflowId
    picker.title = picker.selectedOptions[0]?.textContent ?? ''
    play.title = scrub.title = t(sample ? 'sample' : 'receiptHint')
    if (cursor >= space.events.length) reset()
    marks()
    draw()
  }
  return { id, stop() {
    if (space?.sample) update({ items: [] }, true)
    stop()
  }, update, themeChanged, pick(workflowId) {
    reset()
    requested = workflowId
    $('studio').hidden = true
  } }
}
