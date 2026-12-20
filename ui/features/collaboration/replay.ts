import { affected } from '../../../shared/dependencies.ts'
import type { Agent, Scene, SceneEvent as Event } from '../../../shared/collaboration.js'
import type { Frame } from '../../graphics/types.js'

// The hub is the dispatching conversation. Other indices refer to the
// original workflow, including when a different group is on screen.
export const hub = -1
const review = (a: Agent) => a.role === 'review' || a.role === 'independent'

// Review stages are invalidated by any revision, including a leaf task.
// Only include roles that are actually present in this workflow.
export function revisionImpact(agents: Agent[], task: string, batch?: boolean) {
  const dirty = affected(agents, task)
  const ids = new Set<number>()
  agents.forEach((a, i) => {
    if (a.role ? !batch && review(a) : a.name && dirty.has(a.name)) ids.add(i)
  })
  return ids
}

function apply(agents: Agent[], event: Event, batch?: boolean) {
  if (event.kind === 'revise') {
    for (const i of revisionImpact(agents, event.task ?? '', batch)) {
      const a = agents[i]
      a.status = review(a) ? 'pending' : 'queued'
      if (review(a)) a.model = undefined
      a.checks = undefined
      a.attempt = undefined
    }
  }
  const job = agents[event.index ?? hub]
  if (job && review(job)) {
    if (event.kind === 'blocked') job.status = 'blocked'
    if (event.kind === 'accept' || event.kind === 'suggest') job.status = 'completed'
  }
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
    attempt: undefined, attention: undefined, activities: undefined, prompt: undefined, route: undefined,
  }))
  for (let i = 0; i <= cursor; i++) apply(agents, space.events[i], space.batch)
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
    apply(agents, event, space.batch)
    const verdict = approval(space, event, i)
    const awaiting = space.caller && event.role === 'independent' && (verdict === 'recommend' || event.kind === 'suggest')
    const hubState = verdict === 'accept' ? 'completed' : awaiting ? 'awaiting_review' :
      event.kind === 'blocked' ? 'blocked' : 'running'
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
