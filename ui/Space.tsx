import { Button, Segments } from './components/controls'
import { Picker } from './components/combobox'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { example } from './example.js'
import { orbit, type Member } from './orbit.js'
import type { Agent, Scene } from '../shared/collaboration.js'
import { hub, position, revisionImpact, timeline, indexAt, type Frame, type Cue } from './replay.js'
import { Icon, ink, stageName, Status, tone, useStudio } from './shared'
import { useReturn } from './useReturn'
import { Live, AgentCard, Delivery, useReplies, active, label, role } from './Live'
import { Pulse, upstream } from './Pulse'
import c from './live.module.css'
import { t } from './i18n.js'
import s from './studio.module.css'

export type SpaceData = {
  space?: Scene
  items: { workflowId: string; goal: string; status: string; createdAt: number }[]
}
const eventKey = (e: Scene['events'][number]) => e.id ?? [e.at, e.kind, e.index, e.role].join('/')
const warning = (state: string) =>
  ['waiting', 'blocked', 'failed', 'uncertain', 'errored', 'revise', 'suggest'].includes(state)
const short = (goal: string) => goal?.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0] || t('flow')
const file = (a?: Agent) => a?.files?.[0]?.split('/').pop()

export function Space({
  data,
  pick,
  focus,
}: {
  data: SpaceData
  focus?: string
  pick: (id?: string) => void
}) {
  const [sample, demo] = useState(false)
  const fixture = useMemo(() => example(), [])
  const space = data.space || (sample && !data.items.length ? fixture : undefined)
  if (!space)
    return (
      <div className={s.empty}>
        <span className={s.emptyArt}>
          <Icon name="space" size={40} />
        </span>
        <h2>{t('noFlows')}</h2>
        <p>{t('flowHint')}</p>
        <Button variant="default" onClick={() => demo(true)}>
          <Icon name="play" />
          {t('playExample')}
        </Button>
      </div>
    )
  return (
    <Stage
      key={space.workflowId || 'example'}
      focus={focus}
      space={space}
      items={data.items}
      pick={pick}
      exit={() => demo(false)}
    />
  )
}

function Stage({
  space,
  focus,
  items,
  pick,
  exit,
}: {
  space: Scene
  focus?: string
  items: SpaceData['items']
  pick: (id?: string) => void
  exit: () => void
}) {
  const { dark, lang, detail } = useStudio()
  const [view, setView] = useState<'streams' | 'orbits'>(space.sample ? 'orbits' : 'streams')
  const live = view === 'streams'
  const reply = useReplies(space)
  const { delta, returning, dismissNotice } = useReturn(space)
  const [preview, predict] = useState(false)
  const [receipt, showReceipt] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const [selected, select] = useState<number>()
  const [cursor, seek] = useState<number | undefined>(space.sample ? 0 : undefined)
  const [playing, play] = useState(!!space.sample)
  const [ended, end] = useState(false)
  const [page, setPage] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null),
    bar = useRef<HTMLInputElement>(null)
  const painter = useRef<ReturnType<typeof orbit> | null>(null)
  const draw = useRef<(time: number, reduced: boolean) => boolean>(() => false)
  const redraw = useRef<() => void>(() => {})
  const elapsed = useRef(0),
    liveStart = useRef(0),
    seen = useRef(new Set(space.events.map(eventKey)))
  const liveCues = useRef<Cue[]>([])
  const replay = cursor != null
  const track = useMemo(() => {
    const { cues, duration } = timeline(space)
    const styled: Cue[] = cues.map((c: Frame) => {
      const { event: e, paths } = c,
        i = e.index ?? hub,
        a = space.agents[i]
      const source = space.agents[paths[0]?.[0]]
      const color =
        warning(e.kind) || warning(e.status || '') ? tone(e.status || e.kind) : a ? role(a, i) : '#5488f6'
      const text =
        e.kind === 'revise'
          ? t('handoffBack')
          : e.kind === 'start'
            ? file(source || a) || (a && label(a))
            : e.kind === 'suggest'
              ? t('reviewChanges')
              : c.verdict
                ? t(c.verdict === 'recommend' ? 'handRecommend' : 'handAccept')
                : t(e.status || 'unknown')
      return { ...c, color, label: text }
    })
    return { cues: styled, duration }
  }, [space, lang])
  const index = Math.min(cursor ?? track.cues.length - 1, track.cues.length - 1)
  const cue = track.cues[index]
  const event = cue?.event
  const agents: Agent[] = useMemo(() => position(space, replay ? index : undefined), [space, replay, index])
  const lead = t(space.caller ? 'handOwner' : space.batch ? 'handBatch' : 'handLead')
  const total = Math.ceil(agents.length / 6)
  const target = event?.kind === 'revise' ? agents.findIndex((a) => a.name === event.task) : event?.index
  const group =
    replay && playing && target != null && target >= 0
      ? Math.floor(target / 6)
      : Math.min(page, Math.max(total - 1, 0))
  const visible = agents.slice(group * 6, group * 6 + 6)
  const jobs = visible.filter((a) => !a.role).length
  const split = jobs > 3 || !jobs ? Math.ceil(visible.length / 2) : jobs
  const size = visible.length
  const columns = useMemo(() => {
    const ids = Array.from({ length: size }, (_, i) => group * 6 + i)
    return [[hub], ids.slice(0, split), ids.slice(split)].filter((g) => g.length)
  }, [group, size, split])
  // orbit uses the identity of this map to invalidate its geometry cache.
  const members = useMemo(() => new Map<number, Member>(), [columns])
  const info = (i: number) => {
    const a = agents[i],
      state = a?.status || (replay ? cue?.hubState || 'running' : space.status)
    const color = a ? role(a, i) : '#558bf5'
    const alert = warning(state) || a?.checks?.at(-1)?.status === 'failed'
    const tint = alert ? (state === 'waiting' ? tone(state) : tone('blocked')) : color
    return { a, state, color, alert, ink: tint, busy: active(state), label: a ? file(a) || label(a) : lead }
  }
  const headline =
    event?.kind === 'revise'
      ? t('handBack', event.task)
      : event?.kind === 'start'
        ? t(
            'handAssign',
            event.index != null && agents[event.index] ? label(agents[event.index]) : event.task || lead,
          )
        : event?.kind === 'suggest'
          ? t('handSuggest', event.task || t('flow'))
          : event?.kind === 'created'
            ? t('flowCreated')
            : cue?.verdict
              ? cue.label
              : event?.status
                ? t(event.status)
                : ''
  const jobsAll = agents.filter((a) => !a.role)
  const summary = t('handSummary', jobsAll.filter((a) => a.status === 'completed').length, jobsAll.length)
  const animated = active(space.status) || agents.some((a) => active(a.status))
  // Keep the clock and browser listeners alive across cue and selection changes.
  useLayoutEffect(() => {
    if (live) return
    const p = orbit(canvas.current!)
    painter.current = p
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    function tick(time: number) {
      if (!document.hidden && draw.current(time, reduce.matches)) frame = requestAnimationFrame(tick)
    }
    redraw.current = () => {
      cancelAnimationFrame(frame)
      tick(performance.now())
    }
    function restart() {
      liveStart.current = 0
      redraw.current()
    }
    document.addEventListener('visibilitychange', restart)
    reduce.addEventListener('change', restart)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', restart)
      reduce.removeEventListener('change', restart)
      p.set(null)
      painter.current = null
    }
  }, [live])
  useLayoutEffect(() => {
    if (live) return
    for (const node of canvas.current!.parentElement!.querySelectorAll<HTMLElement>('[data-member]')) {
      const id = Number(node.dataset.member)
      members.set(id, { node, badge: node.firstElementChild!, ...info(id) })
    }
  }, [members, live])
  const links = useMemo(() => {
    const edges: number[][] = []
    const ids = columns.flat()
    const roster = space.agents
    for (const i of ids) {
      if (i === hub) continue
      for (const from of upstream(roster, roster[i])) if (ids.includes(from)) edges.push([from, i])
    }
    return edges
  }, [columns, space.agents])
  const selectedAgent = selected == null ? undefined : agents[selected]
  const impact = useMemo(() => {
    if (selected == null || !selectedAgent) return
    if (preview && selectedAgent.name) return revisionImpact(agents, selectedAgent.name, space.batch)
    const ids = new Set([selected])
    for (const [from, to] of links) {
      if (from === selected) ids.add(to)
      if (to === selected) ids.add(from)
    }
    return ids
  }, [selected, selectedAgent, preview, agents, links, space.batch])
  function clear() {
    select(undefined)
    predict(false)
    showReceipt(false)
  }
  function inspect(i: number, predicted = false) {
    setView('orbits')
    play(false)
    showReceipt(false)
    select(i)
    setPage(Math.floor(i / 6))
    predict(predicted)
  }
  const actions = { scene: space, inspect, reply }
  useEffect(() => {
    if (selected == null && !receipt) return
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !detailOpen()) clear()
    }
    const detailOpen = () => !!panel.current?.closest('[data-studio]')?.querySelector('dialog[open]')
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [selected, receipt])
  useLayoutEffect(() => {
    if (selected == null || !panel.current) return
    const badge = members.get(selected)?.badge
    if (!badge) return
    const node = panel.current
    const sky = node.parentElement!
    function place() {
      const rect = sky.getBoundingClientRect(),
        b = badge!.getBoundingClientRect()
      const x = b.left + b.width / 2 - rect.left,
        y = b.top + b.height / 2 - rect.top
      // Measure the free lanes, not just the canvas midpoint. Prefer the
      // upstream side when both fit, leaving the downstream paths visible.
      let start = 10, end = rect.width - 10
      for (const member of members.values()) {
        const box = member.node.getBoundingClientRect()
        if (box.right < b.left) start = Math.max(start, box.right - rect.left + 10)
        if (box.left > b.right) end = Math.min(end, box.left - rect.left - 10)
      }
      const radius = b.width / 2 + 11
      const gap = radius + 22
      const before = x - gap - start, after = end - x - gap
      const minWidth = 260
      const right = before < minWidth && after > before
      const room = right ? after : before
      const dock = rect.width <= 760 || room < minWidth
      node.toggleAttribute('data-docked', dock)
      node.style.maxWidth = dock ? '' : Math.floor(room) + 'px'
      if (dock) return
      const width = node.offsetWidth
      const desired = right ? x + gap : x - gap - width
      const left = Math.max(10, Math.min(rect.width - width - 10, desired))
      const reach = Math.max(0, (right ? left - x : x - left - width) - radius)
      const top = Math.max(10, Math.min(rect.height - node.offsetHeight - 10, y - node.offsetHeight / 2))
      node.style.left = left + 'px'
      node.style.top = top + 'px'
      node.style.setProperty('--edge', (right ? -reach : width) + 'px')
      node.style.setProperty('--reach', reach + 'px')
      node.style.setProperty('--dy', y - top + 'px')
    }
    const observer = new ResizeObserver(place)
    observer.observe(node)
    observer.observe(sky)
    place()
    // On a narrow panel the inspector is docked below the canvas.
    if (getComputedStyle(node).position === 'relative') node.scrollIntoView({ block: 'nearest' })
    return () => observer.disconnect()
  }, [selected, members])
  useLayoutEffect(() => {
    const paint = painter.current
    for (const [i, member] of members) Object.assign(member, info(i))
    const now = performance.now()
    const added = track.cues.filter((c) => !seen.current.has(eventKey(c.event)))
    seen.current = new Set(space.events.map(eventKey))
    if (!paint) {
      liveCues.current = []
      return
    }
    if (!replay && added.some((c) => c.event.kind === 'revise' || c.verdict === 'accept')) clear()
    if (!replay && added.length && !document.hidden && !returning) {
      liveCues.current = [
        ...liveCues.current.filter((c) => now - c.time < 1580),
        ...added.map((c, i) => ({ ...c, time: now + i * 90 })),
      ]
    }
    const cues = replay
      ? track.cues.slice(0, index + 1).filter((c) => track.cues[index].time - c.time < 1580)
      : liveCues.current
    paint.set({ members, links, cues, dark, focus: impact, preview })
    draw.current = (time, reduced) => {
      if (playing) {
        if (liveStart.current)
          elapsed.current = Math.min(track.duration, elapsed.current + Math.max(0, time - liveStart.current))
        liveStart.current = time
        const next = indexAt(track.cues, elapsed.current)
        if (next !== index) seek(next)
        if (elapsed.current >= track.duration) {
          end(true)
          play(false)
        }
      }
      bar.current!.value = String(replay ? elapsed.current : track.duration)
      paint.draw(replay ? elapsed.current : time, reduced)
      return (
        playing ||
        (!replay && !reduced && (animated || preview || time < (cues.at(-1)?.time ?? -Infinity) + 1580))
      )
    }
    redraw.current()
  }, [
    members,
    links,
    track,
    index,
    replay,
    playing,
    dark,
    animated,
    space,
    agents,
    lead,
    cue,
    live,
    impact,
    preview,
  ])
  function move(ms?: number, start = false) {
    elapsed.current = ms ?? 0
    liveStart.current = 0
    clear()
    end(ms === track.duration)
    play(start)
    const next = ms == null ? undefined : indexAt(track.cues, ms)
    seek(next)
    // Scrubbing inside a paused cue changes only the time, not the scene.
    if (replay && next === index && !playing && !start) redraw.current()
    const target = next == null ? undefined : track.cues[next]?.event.index
    if (target != null) setPage(Math.floor(target / 6))
  }
  const revisions = track.cues.filter((c) => c.event.kind === 'revise')
  const started = new Map<number, number>()
  const title = items.find((x) => x.workflowId === space.workflowId)?.goal
  const accepted = !replay && track.cues.at(-1)?.verdict === 'accept' && !!space.delivery?.decision
  return (
    <div className={s.workspace} onClickCapture={dismissNotice} onKeyDownCapture={dismissNotice}>
      <div className={s.sceneBar}>
        {space.sample ? (
          <>
            <strong>{t('sample')}</strong>
            <Button onClick={exit}>{t('exitSample')}</Button>
          </>
        ) : (
          <>
            <Picker
              label={t('pickFlow')}
              icon="space"
              value={space.workflowId || ''}
              onPick={pick}
              items={items.map((item) => ({
                value: item.workflowId,
                label: short(item.goal),
                detail: new Date(item.createdAt).toLocaleString(lang),
              }))}
            >
              {short(title || '')}
            </Picker>
            <Button onClick={() => detail({ workflowId: space.workflowId })}>
              {t('detailTitle')} <Icon name="arrow" />
            </Button>
          </>
        )}
        <span className={s.spacer} />
        <Status value={ended ? 'replayEnded' : replay ? 'replayState' : space.status} />
        {!space.sample && (
          <Segments
            label={t('perspective')}
            value={view}
            items={(['streams', 'orbits'] as const).map((id) => ({ id, label: t(id) }))}
            onChange={(id) => {
              if (id !== view) {
                move()
                setView(id)
              }
            }}
          />
        )}
        {!live && total > 1 && (
          <>
            <Button
              size="icon"
              aria-label={t('previousPage')}
              onClick={() => {
                play(false)
                clear()
                setPage((group + total - 1) % total)
              }}
            >
              <Icon name="previous" />
            </Button>
            {group + 1}/{total}
            <Button
              size="icon"
              aria-label={t('nextPage')}
              onClick={() => {
                play(false)
                clear()
                setPage((group + 1) % total)
              }}
            >
              <Icon name="next" />
            </Button>
          </>
        )}
      </div>
      {delta && !receipt && (
        <div role="status" className={c.notice} style={{ bottom: live ? 16 : 84 }}>
          {t('changesSince', delta.keys.length, delta.pending)}
        </div>
      )}
      {live ? (
        <div className={c.stream}>
          <Pulse agents={agents} lead={lead} open={() => setView('orbits')} />
          <Live {...actions} focus={focus} changed={delta?.keys ?? []} />
        </div>
      ) : (
        <>
          <div
            className={s.sky}
            data-impact={preview}
            onClick={(e) => {
              if (!(e.target as Element).closest('button, article, [data-inspect]')) clear()
            }}
          >
            <canvas ref={canvas} aria-hidden />
            <div className={s.cast}>
              {columns.map((group) => (
                <div key={group[0]}>
                  {group.map((i) => {
                    const { a, ink: color, state, alert, busy } = info(i)
                    const icon = !a ? 'planning' : a.role ? 'review' : a.type || 'coding'
                    return (
                      <Button
                        key={i}
                        variant="plain"
                        size="bare"
                        className={s.member}
                        data-member={i}
                        data-dim={!!impact && !impact.has(i)}
                        data-changed={a?.key && delta?.keys.includes(a.key)}
                        data-state={state}
                        data-busy={busy}
                        style={ink(color)}
                        aria-pressed={selected === i}
                        onClick={() => {
                          if (i === hub)
                            return space.sample ? move() : detail({ workflowId: space.workflowId })
                          if (selected === i) clear()
                          else inspect(i)
                        }}
                      >
                        <span className={s.badge}>
                          <Icon name={icon} size={24} />
                          {state === 'completed' && (
                            <b>
                              <Icon name="check" size={12} />
                            </b>
                          )}
                        </span>
                        <strong>{a ? label(a) : lead}</strong>
                        <span>
                          {a?.model ||
                            (!a ? summary : a.role ? t('notStarted') : stageName(a.type || 'unknown'))}
                        </span>
                        <small data-alert={alert}>
                          {alert ? (state === 'waiting' ? '?  ' : '!  ') : ''}
                          {t(state)}
                          {a && (a.activity || file(a)) ? ' · ' + (a.activity ? t(a.activity) : file(a)) : ''}
                        </small>
                      </Button>
                    )
                  })}
                </div>
              ))}
            </div>
            {selectedAgent && selected != null && (
              <div className={c.anchor} ref={panel} data-inspect="">
                <AgentCard
                  {...actions}
                  agent={selectedAgent}
                  index={selected}
                  replay={replay}
                  close={clear}
                  preview={
                    preview
                      ? Array.from(impact ?? [])
                          .filter((i) => i !== selected)
                          .map((i) => label(agents[i]))
                      : undefined
                  }
                />
              </div>
            )}
            {accepted && (
              <Button
                className={c.diamond}
                size="icon"
                aria-label={t('delivery')}
                onClick={() => {
                  clear()
                  showReceipt(!receipt)
                }}
              >
                <Icon name="complex" size={19} />
              </Button>
            )}
          </div>
          {accepted && receipt && (
            <div data-inspect="" className={c.dock} ref={panel}>
              <Delivery {...actions} />
              <Button aria-label={t('dismiss')} size="icon" onClick={clear}>
                <Icon name="close" />
              </Button>
            </div>
          )}
          <div className={s.transport} hidden={receipt && accepted} data-replay={replay}>
            <div className={s.line}>
              <Button
                variant="default"
                title={t('receiptHint')}
                onClick={() => (playing ? play(false) : move(!replay || ended ? 0 : elapsed.current, true))}
              >
                <Icon name={playing ? 'pause' : 'play'} />
                {t(playing ? 'pauseSpace' : ended ? 'restartSpace' : replay ? 'resumeSpace' : 'playSpace')}
              </Button>
              <div className={s.caption}>
                {event?.index != null && agents[event.index] ? label(agents[event.index]) : lead}{' '}
                <span>{replay ? headline : summary}</span>
              </div>
              {revisions.length > 0 && (
                <Button
                  className={s.revise}
                  title={t('jumpBack')}
                  onClick={() =>
                    move(
                      (revisions.find((c) => !replay || c.time > elapsed.current) ?? revisions[0]).time + 520,
                    )
                  }
                >
                  <Icon name="back" />
                  {t('handoffBack')} {revisions.length}
                </Button>
              )}
              <Button hidden={!replay} disabled={!replay} onClick={() => move()}>
                {t('jumpLive')}
              </Button>
            </div>
            <div className={s.tracks}>
              {track.cues.map(({ time, event, color }, i) => {
                if (event.kind === 'start') started.set(event.index!, time)
                const from = event.kind === 'finish' ? started.get(event.index!) : undefined
                return (
                  <span key={i} style={{ ...ink(color), left: (time / track.duration) * 100 + '%' }}>
                    {from != null && (
                      <i
                        style={{
                          width: ((time - from) / track.duration) * 100 + 'cqw',
                          top: 9 + (event.index! % 6) * 3,
                        }}
                      />
                    )}
                  </span>
                )
              })}
              <input
                ref={bar}
                aria-label={t('seekSpace')}
                type="range"
                min={0}
                max={track.duration}
                step={1}
                onInput={(e) => move(e.currentTarget.valueAsNumber)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
