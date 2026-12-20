import { stageName } from '@/lib/format'
import { colors } from '@/lib/palette'
import type { Agent, Scene } from '../../../shared/collaboration.js'

export type Actions = {
  scene: Scene
  inspect: (index: number, preview?: boolean) => void
}

export const label = (a: Agent) => (a.role ? stageName(a.role) : (a.name ?? ''))
export const role = (a: Agent, i: number) => (a.role ? '#e16e89' : colors[i % colors.length])
export const active = (status: string) => ['running', 'dispatching', 'accepted'].includes(status)
export const priority = (a: Agent) =>
  a.status === 'waiting'
    ? 0
    : ['failed', 'blocked', 'uncertain'].includes(a.status)
      ? 1
      : active(a.status)
        ? 2
        : 3

export const file = (a?: Agent) => a?.files?.[0]?.split('/').pop()

// Agent indices are shared with the canvas. -1 is the parent conversation.
export function upstream(agents: Agent[], a: Agent) {
  const sources = agents.flatMap((b, i) =>
    (a.role === 'independent' || a.role === 'review' ? !b.role : b.name && a.dependsOn?.includes(b.name))
      ? [i]
      : [],
  )
  return sources.length ? sources : [-1]
}
