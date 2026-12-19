import { Button } from './components/controls'
import { Picker } from './components/combobox'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { example } from './example.js'
import { orbit } from './orbit.js'
import { hub, position, timeline, indexAt } from './replay.js'
import { Chat, colors, duration, Icon, ink, Modal, stageName, Status, tone, useStudio } from './shared'
import { diagnostic, t } from './i18n.js'
import s from './studio.module.css'

type Agent = {
  name: string
  type?: string
  role?: string
  model?: string
  status: string
  activity?: string
  files?: string[]
  fileCount?: number
  dependsOn?: string[]
  checks?: { runner: string; status: string; passed?: number; total?: number }[]
  attempt?: { startedAt?: number; durationMs?: number; tokens?: number; sessionId?: string }
  attention?: { issue?: string; questions?: string[] }
}
type Event = { at: number; kind: string; index?: number; task?: string; status?: string; role?: string }
type Scene = {
  workflowId?: string
  caller?: boolean
  batch?: boolean
  status: string
  agents: Agent[]
  events: Event[]
  sample?: boolean
}
type Frame = {
  event: Event
  time: number
  paths: number[][]
  verdict?: 'recommend' | 'accept'
  hubState: string
}
type Cue = Frame & { color: string; label?: string }
export type SpaceData = {
  space?: Scene
  items: { workflowId: string; goal: string; status: string; createdAt: number }[]
}
const active = (status: string) => ['running', 'dispatching', 'accepted'].includes(status)
const label = (a: Agent) => (a.role ? stageName(a.role) : a.name)
const role = (a: Agent, i: number) => (a.role ? '#e56d94' : colors[i % colors.length])
const warning = (state: string) =>
  ['waiting', 'blocked', 'failed', 'uncertain', 'errored', 'revise', 'suggest'].includes(state)
const short = (goal: string) => goal?.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/, 1)[0] || t('flow')
const file = (a?: Agent) => a?.files?.[0]?.split('/').pop()

export function Space({ data, pick }: { data: SpaceData; pick: (id?: string) => void }) {
  const [sample, demo] = useState(false)
  const fixture = useMemo(() => example() as Scene, [])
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
      space={space}
      items={data.items}
      pick={pick}
      exit={() => demo(false)}
    />
  )
}

function Stage({
  space,
  items,
  pick,
  exit,
}: {
  space: Scene
  items: SpaceData['items']
  pick: (id?: string) => void
  exit: () => void
}) {
  const { dark, lang, detail } = useStudio()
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
    count = useRef(space.events.length)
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
  const members = useMemo(() => new Map<number, { node: HTMLElement; badge: Element }>(), [columns])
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
  }, [])
  useLayoutEffect(() => {
    for (const node of canvas.current!.parentElement!.querySelectorAll<HTMLElement>('[data-member]')) {
      members.set(Number(node.dataset.member), { node, badge: node.firstElementChild! })
    }
  }, [members])
  const links = useMemo(() => {
    const edges: number[][] = []
    const ids = columns.flat()
    const roster = space.agents
    for (const i of ids) {
      if (i === hub) continue
      const a = roster[i]
      const deps = ['independent', 'review'].includes(a.role || '')
        ? roster.filter((j) => !j.role).map((j) => j.name)
        : a.dependsOn || []
      if (!deps.length) edges.push([hub, i])
      for (const dep of deps) {
        const from = roster.findIndex((j) => j.name === dep)
        if (from >= 0 && ids.includes(from)) edges.push([from, i])
      }
    }
    return edges
  }, [columns, space.agents])
  useLayoutEffect(() => {
    const paint = painter.current!
    for (const [i, member] of members) Object.assign(member, info(i))
    const now = performance.now()
    if (!replay && space.events.length > count.current) {
      const added = track.cues.slice(count.current)
      liveCues.current = [
        ...liveCues.current.filter((c) => now - c.time < 1580),
        ...added.map((c, i) => ({ ...c, time: now + i * 90 })),
      ]
    }
    count.current = space.events.length
    const cues = replay
      ? track.cues.slice(0, index + 1).filter((c) => track.cues[index].time - c.time < 1580)
      : liveCues.current
    paint.set({ members, links, cues, dark })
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
      return playing || (!replay && !reduced && (animated || time < (cues.at(-1)?.time ?? -Infinity) + 1580))
    }
    redraw.current()
  }, [members, links, track, index, replay, playing, dark, animated, space, agents, lead, cue])
  function move(ms?: number, start = false) {
    elapsed.current = ms ?? 0
    liveStart.current = 0
    select(undefined)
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
  const selectedAgent = selected == null ? undefined : agents[selected]
  return (
    <div className={s.workspace}>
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
        {total > 1 && (
          <>
            <Button
              size="icon"
              aria-label={t('previousPage')}
              onClick={() => {
                play(false)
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
                setPage((group + 1) % total)
              }}
            >
              <Icon name="next" />
            </Button>
          </>
        )}
      </div>
      <div className={s.sky}>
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
                    data-state={state}
                    data-busy={busy}
                    style={ink(color)}
                    aria-pressed={selected === i}
                    onClick={() => {
                      if (i === hub) return space.sample ? move() : detail({ workflowId: space.workflowId })
                      play(false)
                      setPage(Math.floor(i / 6))
                      select(i)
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
                      {a?.model || (!a ? summary : a.role ? t('notStarted') : stageName(a.type || 'unknown'))}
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
      </div>
      <div className={s.transport}>
        <div className={s.line}>
          <Button
            variant="default"
            title={t('receiptHint')}
            onClick={() =>
              playing
                ? play(false)
                : move(!replay || ended ? 0 : elapsed.current, true)
            }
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
                move((revisions.find((c) => !replay || c.time > elapsed.current) ?? revisions[0]).time + 520)
              }
            >
              <Icon name="back" />
              {t('handoffBack')} {revisions.length}
            </Button>
          )}
          <Button disabled={!replay} onClick={() => move()}>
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
      {selectedAgent && (
        <Inspection
          signature={JSON.stringify(selectedAgent)}
          agent={selectedAgent}
          sample={!!space.sample}
          close={() => select(undefined)}
          lang={lang}
        />
      )}
    </div>
  )
}

const Inspection = memo(
  function Inspection({
    agent: a,
    close,
    sample,
    lang,
  }: {
    agent: Agent
    signature: string
    close: () => void
    sample: boolean
    lang: string
  }) {
    const { durationMs, startedAt, sessionId, tokens } = a.attempt || {}
    const [now, setNow] = useState(Date.now)
    useEffect(() => {
      if (!startedAt) return
      const timer = setInterval(() => setNow(Date.now()), 1000)
      return () => clearInterval(timer)
    }, [startedAt])
    return (
      <Modal title={label(a)} close={close}>
        <div className={s.line}>
          <Status value={a.status} />
          <span>{a.model}</span>
        </div>
        <div className={s.stats}>
          <div>
            {t('duration')}
            <strong>{duration(startedAt ? Math.max(0, now - startedAt) : durationMs)}</strong>
          </div>
          <div>
            {t('tokens')}
            <strong>{tokens?.toLocaleString(lang) ?? '—'}</strong>
          </div>
        </div>
        {a.attention?.issue && <p className={s.error}>{diagnostic(a.attention.issue)}</p>}
        {a.attention?.questions?.map((q, i) => (
          <p key={i} className={s.notice}>
            {q}
          </p>
        ))}
        {a.activity && <p>{t(a.activity)}</p>}
        {a.dependsOn?.length ? (
          <p>
            {t('needs')} · {a.dependsOn.join(', ')}
          </p>
        ) : null}
        {a.files?.length ? (
          <p>
            {t('inScope')} · {a.files.join(', ')}
            {a.fileCount! > a.files.length ? ' +' + (a.fileCount! - a.files.length) : ''}
          </p>
        ) : null}
        {a.checks?.map((c, i) => (
          <div className={s.line} key={i}>
            <code>{c.runner}</code>
            {c.total != null && c.passed + '/' + c.total}
            <Status value={c.status} />
          </div>
        ))}
        {!sample && (
          <footer>
            <Chat id={sessionId || ''} />
          </footer>
        )}
      </Modal>
    )
  },
  (a, b) => a.signature === b.signature && a.lang === b.lang && a.sample === b.sample,
)
