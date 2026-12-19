import type { Agent, Scene, SceneEvent as Event } from '../shared/collaboration.js'

export type Frame = {
  event: Event
  time: number
  paths: number[][]
  verdict?: 'recommend' | 'accept'
  hubState: string
}
export type Cue = Frame & { color: string; label?: string }

// The hub is the dispatching conversation. Other indices refer to the
// original workflow, including when a different group is on screen.
export const hub = -1
const review = (a: Agent) => a.role === 'review' || a.role === 'independent'

function apply(agents: Agent[], event: Event) {
  if (event.kind === 'revise') {
    const dirty = new Set([event.task])
    for (let n = 0; n !== dirty.size;) {
      n = dirty.size
      for (const a of agents) if (a.dependsOn?.some(dep => dirty.has(dep))) dirty.add(a.name)
    }
    for (const a of agents) if (dirty.has(a.name) || review(a)) {
      a.status = review(a) ? 'pending' : 'queued'
      a.checks = undefined
      a.attempt = undefined
    }
  }
  const job = agents[event.index ?? hub]
  if (job && ['start', 'finish'].includes(event.kind)) {
    job.status = event.kind === 'start' ? 'running' : event.status!
    job.model = event.model
    job.checks = event.checks
    job.attempt = event.kind === 'finish' ? event.attempt : { sessionId: event.sessionId }
  }
}

// A historical position must not inherit a later model, verdict or check.
export function position(space: Scene, cursor?: number): Agent[] {
  if (cursor == null) return space.agents
  const agents = space.agents.map(a => ({
    ...a, status: 'pending', checks: undefined, model: undefined, activity: undefined,
    attempt: undefined, attention: undefined,
  }))
  for (let i = 0; i <= cursor; i++) apply(agents, space.events[i])
  return agents
}

// The paths depict dependencies, not extra messages between workers.
function routes(agents: Agent[], event: Event) {
  const id = event.index ?? hub
  const agent = agents[id]
  if (event.kind === 'revise') {
    const to = agents.findIndex(a => a.name && a.name === event.task)
    return to === hub ? [] : [[id, to]]
  }
  if (event.kind === 'start' && agent) {
    const sources: number[] = []
    agents.forEach((a, i) => {
      if (!a.role && i !== id && a.status === 'completed' &&
          (review(agent) || a.name && agent.dependsOn?.includes(a.name))) sources.push(i)
    })
    return (sources.length ? sources : [hub]).map(from => [from, id])
  }
  if (!agent) return []
  if (['suggest', 'accept'].includes(event.kind)) return [[id, hub]]
  if (event.kind === 'finish' && !review(agent)) {
    const hasNext = agents.some(review) || agents.some(a => a.dependsOn?.includes(agent.name ?? ''))
    if (!hasNext || event.status !== 'completed') return [[id, hub]]
  }
  return []
}

// Compress long waits, keep overlapping starts close together and leave
// decisions on screen long enough to follow the return path.
function spacing(prev: Event | undefined, event: Event) {
  if (!prev) return 0
  if (prev.kind === 'created') return 460
  if (prev.kind === 'revise') return 1580
  if (prev.kind === 'suggest' || prev.kind === 'accept') return 1740
  if (prev.kind === 'finish') return event.kind === 'finish' ? 320 : 680
  if (event.kind === 'start' && event.at - prev.at < 1000) return 200
  return 1150 + Math.min(1050, Math.round(Math.sqrt(Math.max(0, event.at - prev.at)) * 5))
}

// Reviewers can recommend approval even when the owner later requests changes.
// Keep the recorded verdict and return path intact, including for old runs.
function approval(space: Scene, event: Event, index: number) {
  if (event.kind !== 'accept') return
  if (event.role === 'independent') return 'recommend'
  const owner = space.caller ? 'caller' : 'review'
  if (event.role === owner && space.status === 'completed' && index === space.events.length - 1)
    return 'accept'
}

export function timeline(space: Scene) {
  const agents = position(space, -1)
  let time = 0
  const cues = space.events.map<Frame>((event, i) => {
    time += spacing(space.events[i - 1], event)
    const prev = space.events[i - 1]
    const retry = prev?.kind === 'revise' && event.kind === 'start' && prev.task === agents[event.index ?? hub]?.name
    const paths = retry ? [] : routes(agents, event)
    apply(agents, event)
    const verdict = approval(space, event, i)
    const awaiting = space.caller && event.role === 'independent' && (verdict === 'recommend' || event.kind === 'suggest')
    const hubState = verdict === 'accept' ? 'completed' : awaiting ? 'awaiting_review' : 'running'
    return { time, event, paths, verdict, hubState }
  })
  return { cues, duration: time + 1700 }
}

export function indexAt(cues: Pick<Frame, 'time'>[], time: number) {
  let lo = 0, hi = cues.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cues[mid].time > time) hi = mid
    else lo = mid + 1
  }
  return lo - 1
}
