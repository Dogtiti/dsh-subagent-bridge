import type { Scene } from '../../../shared/collaboration.js'

// This fixture never has a workflow/session identifier. Only the local replay
// engine consumes it. Both workers start within the first second of playback.
export function example(): Scene {
  const agents: Scene['agents'] = [
    { status: 'completed', name: 'api', type: 'coding', files: ['search.ts'], fileCount: 1 },
    { status: 'completed', name: 'ui', type: 'ui', files: ['Search.vue'], fileCount: 1 },
    { status: 'completed', role: 'independent' },
  ]
  const models = ['DeepSeek Flash', 'Kimi', 'GPT']
  const events: Scene['events'] = [{ kind: 'created', at: 0 }]
  function turn(index: number, at: number, end: number, tokens: number) {
    const model = models[index]
    const attempt = { durationMs: end - at, tokens }
    events.push({ kind: 'start', at, index, model },
      { kind: 'finish', at: end, index, model, status: 'completed', attempt })
    Object.assign(agents[index], { model, attempt })
  }
  turn(0, 100, 14100, 3290)
  turn(1, 250, 18250, 4831)
  turn(2, 19000, 26000, 1420)
  events.push({ at: 26100, kind: 'suggest', role: 'independent', index: 2, task: 'ui' },
    { at: 27000, kind: 'revise', role: 'caller', task: 'ui' })
  turn(1, 28000, 36000, 1805)
  turn(2, 37000, 42000, 730)
  events.push({ at: 42100, kind: 'accept', role: 'independent', index: 2 },
    { at: 43000, kind: 'accept', role: 'caller' })
  return { sample: true, caller: true, agents, status: 'completed', events: events.sort((a, b) => a.at - b.at) }
}
