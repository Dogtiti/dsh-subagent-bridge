import type { SceneEvent } from '../../shared/collaboration.js'

export type Frame = {
  event: SceneEvent
  time: number
  paths: number[][]
  verdict?: 'recommend' | 'accept'
  hubState: string
}
export type Cue = Frame & { color: string; label?: string }
