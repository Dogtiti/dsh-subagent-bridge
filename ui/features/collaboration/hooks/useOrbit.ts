import { useState, useRef, useLayoutEffect, useMemo } from 'react'
import { useStudio } from '@/app/context'
import { t } from '@/i18n'
import { tone } from '@/lib/palette'
import { orbit, type Member } from '@/graphics/orbit'
import type { Frame, Cue } from '@/graphics/types'
import { useInspector } from './useInspector'
import { label, role, active, upstream, file } from '../agents'
import { hub, position, revisionImpact, timeline, indexAt } from '../replay'
import type { Agent, Scene } from '../../../../shared/collaboration.js'

const eventKey = (e: Scene['events'][number]) => e.id ?? [e.at, e.kind, e.index, e.role].join('/')
const warning = (state: string) =>
  ['waiting', 'blocked', 'failed', 'uncertain', 'errored', 'revise', 'suggest'].includes(state)

export function useOrbit(space: Scene, returning?: boolean) {
  const [view, setView] = useState<'streams' | 'orbits'>(space.sample ? 'orbits' : 'streams')
  const live = view === 'streams'
  const { dark, lang } = useStudio()
  const [preview, predict] = useState(false)
  const [requested, showReceipt] = useState(false)
  const [selected, select] = useState<number>()
  const [cursor, seek] = useState<number | undefined>(space.sample ? 0 : undefined)
  const [playing, play] = useState(!!space.sample)
  const [ended, end] = useState(false)
  const [page, setPage] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null),
    cast = useRef<HTMLDivElement>(null),
    bar = useRef<HTMLInputElement>(null)
  const painter = useRef<ReturnType<typeof orbit> | null>(null)
  const draw = useRef<(time: number, reduced: boolean) => boolean>(() => false)
  const redraw = useRef<() => void>(() => {})
  const elapsed = useRef(0),
    liveStart = useRef(0),
    seen = useRef(new Set(space.events.map(eventKey)))
  const liveCues = useRef<Cue[]>([])
  const replay = cursor != null
  const delivery = space.delivery
  const available = !replay && !!(delivery?.observed.length || delivery?.report || delivery?.decision)
  const receipt = requested && available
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
                : t(e.kind === 'blocked' ? 'blocked' : e.status || 'unknown')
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
    const p = orbit(canvas.current!, cast.current!)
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
  const panel = useInspector(selected, receipt, clear)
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
  function toggleReceipt() {
    clear()
    showReceipt(!receipt)
  }

  return {
    view, setView, live,
    canvas, cast, columns, info, group, total, setPage,
    selected, selectedAgent, inspect, clear, panel, preview, impact,
    controls: {
      receipt, available, toggleReceipt, replay, playing, play, move, ended, elapsed, event,
      agents, lead, headline, summary, revisions, track, bar,
    },
  }
}

export type Playback = ReturnType<typeof useOrbit>['controls']
