import type { Diagnostic } from '../server/diagnostics.js'

// Only the panel projection crosses the bridge. Raw operation data stays on the server.
export type Agent = {
  name?: string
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
  attention?: { issue?: string; diagnostic?: Diagnostic; questions?: string[] }
}
export type SceneEvent = {
  at: number
  kind: string
  index?: number
  task?: string
  status?: string
  role?: string
  model?: string
  sessionId?: string
  checks?: Agent['checks']
  attempt?: Agent['attempt']
}
export type Scene = {
  stage?: string
  workflowId?: string
  caller?: boolean
  batch?: boolean
  status: string
  agents: Agent[]
  events: SceneEvent[]
  sample?: boolean
}
